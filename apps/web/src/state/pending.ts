/**
 * Pending items (fork). Each item lives on its owner chat's environment, so
 * the list merges the short rows of every connected environment; one item's
 * content loads only when it is shown.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  countOpenPending,
  openPendingByThread,
  type PendingCounts,
  type PendingDraft,
  type PendingEntry,
  pendingEntryKey,
  sortPendingEntries,
} from "@t3tools/client-runtime/pending-items";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  FORK_PENDING_WS_METHODS,
  type PendingCommand,
  type PendingCommandResult,
  type PendingItemDetail,
} from "@t3tools/contracts/forkPending";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { resolveStorage } from "../lib/storage";
import { environmentAtomList, environmentIdsKey } from "./environmentAtomList";
import { useConnectedEnvironmentIds } from "./environments";
import { useAtomCommand } from "./use-atom-command";

const scheduler = createAtomCommandScheduler();

const pendingEnvironment = {
  snapshot: createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
    label: "fork:pending:snapshot",
    tag: FORK_PENDING_WS_METHODS.subscribe,
  }),
  item: createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
    label: "fork:pending:item",
    tag: FORK_PENDING_WS_METHODS.subscribeItem,
  }),
  // Serial per environment: a send followed by a reopen must land in order.
  dispatch: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "fork:pending:dispatch",
    tag: FORK_PENDING_WS_METHODS.dispatch,
    scheduler,
    concurrency: { mode: "serial", key: ({ environmentId }) => environmentId },
  }),
};

const EMPTY: ReadonlyArray<PendingEntry> = [];

/** One environment's rows tagged with it; empty while loading or when the server lacks the feature. */
const environmentEntriesAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyArray<PendingEntry> => {
    const result = get(pendingEnvironment.snapshot({ environmentId, input: {} }));
    return Option.match(AsyncResult.value(result), {
      onNone: () => EMPTY,
      onSome: (snapshot) => snapshot.items.map((item) => ({ ...item, environmentId })),
    });
  }).pipe(Atom.withLabel(`fork-pending:${environmentId}`)),
);

const entriesListAtom = environmentAtomList("fork-pending-list", environmentEntriesAtom);

const sortedEntriesAtom = Atom.family((key: string) =>
  Atom.make((get) => sortPendingEntries(get(entriesListAtom(key)).flat())).pipe(
    Atom.withLabel(`fork-pending-sorted:${key}`),
  ),
);

/** Every connected environment's open items, plus its recent done ones, sorted for the list. */
export function usePendingEntries(): ReadonlyArray<PendingEntry> {
  return useAtomValue(sortedEntriesAtom(environmentIdsKey(useConnectedEnvironmentIds())));
}

const countsAtom = Atom.family((key: string) =>
  Atom.make((get) => countOpenPending(get(sortedEntriesAtom(key)))).pipe(
    Atom.withLabel(`fork-pending-counts:${key}`),
  ),
);

/** Open items and how many of them are high priority, for the sidebar badge. */
export function usePendingCounts(): PendingCounts {
  return useAtomValue(countsAtom(environmentIdsKey(useConnectedEnvironmentIds())));
}

const byThreadAtom = Atom.family((key: string) =>
  Atom.make((get) => openPendingByThread(get(sortedEntriesAtom(key)))).pipe(
    Atom.withLabel(`fork-pending-by-thread:${key}`),
  ),
);

// One atom per chat, holding a number, so a change re-renders only the rows whose count changed.
const threadCountAtom = Atom.family((key: string) => {
  const separator = key.indexOf("\u0001");
  const listKey = key.slice(0, separator);
  const threadKey = key.slice(separator + 1);
  return Atom.make((get) => get(byThreadAtom(listKey)).get(threadKey) ?? 0).pipe(
    Atom.withLabel(`fork-pending-thread:${threadKey}`),
  );
});

/** Open items a chat owns, by its scoped thread key (`environmentId:threadId`). */
export function useThreadPendingCount(threadKey: string | null): number {
  const listKey = environmentIdsKey(useConnectedEnvironmentIds());
  return useAtomValue(threadCountAtom(`${listKey}\u0001${threadKey ?? ""}`));
}

const itemAtom = Atom.family((key: string) => {
  const separator = key.indexOf("\u0000");
  const environmentId = key.slice(0, separator) as EnvironmentId;
  const id = key.slice(separator + 1);
  return Atom.make((get): PendingItemDetail | null | undefined => {
    const result = get(pendingEnvironment.item({ environmentId, input: { id } }));
    if (AsyncResult.isFailure(result)) return null;
    return Option.getOrUndefined(AsyncResult.value(result));
  }).pipe(Atom.withLabel(`fork-pending-item:${id}`));
});
const NO_ITEM_ATOM = Atom.make<PendingItemDetail | null | undefined>(null).pipe(
  Atom.withLabel("fork-pending-item:none"),
);

/** One item with its content and thread, live. Undefined while loading, null when gone. */
export function usePendingItem(
  ref: { readonly environmentId: EnvironmentId; readonly id: string } | null,
): PendingItemDetail | null | undefined {
  return useAtomValue(
    ref === null ? NO_ITEM_ATOM : itemAtom(`${ref.environmentId}\u0000${ref.id}`),
  );
}

const errorMessage = (error: unknown) =>
  typeof error === "object" && error !== null && "message" in error
    ? String((error as { readonly message: unknown }).message)
    : "An error occurred.";

/**
 * Sends one command to an environment. Resolves with its result, or null after
 * toasting why it was refused.
 */
export function usePendingDispatch(): (
  environmentId: EnvironmentId,
  command: PendingCommand,
) => Promise<PendingCommandResult | null> {
  const dispatch = useAtomCommand(pendingEnvironment.dispatch, { reportFailure: false });
  return async (environmentId: EnvironmentId, command: PendingCommand) => {
    const result = await dispatch({ environmentId, input: command });
    if (result._tag === "Success") return result.value;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: command.type === "ask" ? "Question not sent" : "Pending change failed",
        description: errorMessage(squashAtomCommandFailure(result)),
      });
    }
    return null;
  };
}

const PENDING_DRAFTS_STORAGE_KEY = "t3code:pending-drafts:v1";

interface PendingDraftsState {
  /** By `pendingEntryKey`. */
  readonly drafts: Readonly<Record<string, PendingDraft>>;
  readonly setDraft: (key: string, draft: PendingDraft) => void;
  readonly clearDrafts: (keys: ReadonlyArray<string>) => void;
}

/** Choices and notes not yet sent; they survive a reload in this browser. */
export const usePendingDraftsStore = create<PendingDraftsState>()(
  persist(
    (set) => ({
      drafts: {},
      setDraft: (key, draft) => set((state) => ({ drafts: { ...state.drafts, [key]: draft } })),
      clearDrafts: (keys) =>
        set((state) => {
          const drafts = { ...state.drafts };
          for (const key of keys) delete drafts[key];
          return { drafts };
        }),
    }),
    {
      name: PENDING_DRAFTS_STORAGE_KEY,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ drafts: state.drafts }),
    },
  ),
);

// A Pending window and the main window's composer banner write the same drafts.
if (typeof window !== "undefined")
  window.addEventListener("storage", (event) => {
    if (event.key === PENDING_DRAFTS_STORAGE_KEY) void usePendingDraftsStore.persist.rehydrate();
  });

/**
 * Closes an open item as no longer needed and drops its draft. The item closes
 * even when its chat cannot be told; a toast says so.
 */
export function usePendingDismiss(): (
  environmentId: EnvironmentId,
  item: { readonly id: string; readonly version: number },
) => Promise<PendingCommandResult | null> {
  const dispatch = usePendingDispatch();
  const clearDrafts = usePendingDraftsStore((state) => state.clearDrafts);
  return async (environmentId, { id, version }) => {
    const result = await dispatch(environmentId, { type: "dismiss", id, version });
    if (result === null) return null;
    clearDrafts([pendingEntryKey({ environmentId, id })]);
    if (result.failed.length > 0)
      toastManager.add({
        type: "warning",
        title: "Closed, but the chat was not told",
        description: result.failed.map((failure) => failure.reason).join("\n"),
      });
    return result;
  };
}
