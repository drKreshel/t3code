import {
  isPendingDraftReady,
  PENDING_DONE_CHOICE,
  PENDING_OTHER_CHOICE,
  type PendingDraft,
  pendingDraftAnswer,
  pendingEntryKey,
} from "@t3tools/client-runtime/pending-items";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PendingItemDetail } from "@t3tools/contracts/forkPending";
import { useState } from "react";

import { toastManager } from "../ui/toast";
import { usePendingDismiss, usePendingDispatch, usePendingDraftsStore } from "../../state/pending";

export interface PendingAnswerControls {
  readonly draft: PendingDraft | undefined;
  /** The item changed after the user started this draft. */
  readonly stale: boolean;
  readonly ready: boolean;
  /** A send or question is on its way; the buttons wait for it. */
  readonly busy: boolean;
  readonly choose: (choice: string | null) => void;
  readonly setText: (text: string) => void;
  /** Accepts the item as it is now, so the draft can be sent. */
  readonly keepDraft: () => void;
  readonly send: () => Promise<void>;
  /** A todo's Done, with the note as it stands. */
  readonly markDone: () => Promise<void>;
  readonly ask: () => Promise<void>;
  /** Closes the item as no longer needed. */
  readonly dismiss: () => Promise<void>;
}

const reportFailures = (failed: ReadonlyArray<{ readonly reason: string }>) => {
  if (failed.length === 0) return;
  toastManager.add({
    type: "error",
    title: "The chat could not receive it",
    description: failed.map((entry) => entry.reason).join("\n"),
  });
};

/** The user's draft answer to one item and the actions on it, shared by the page and the banner. */
export function usePendingAnswer(
  environmentId: EnvironmentId,
  item: PendingItemDetail,
): PendingAnswerControls {
  const key = pendingEntryKey({ environmentId, id: item.id });
  const draft = usePendingDraftsStore((state) => state.drafts[key]);
  const setDraft = usePendingDraftsStore((state) => state.setDraft);
  const clearDrafts = usePendingDraftsStore((state) => state.clearDrafts);
  const dispatch = usePendingDispatch();
  const dismiss = usePendingDismiss();
  const stale = draft !== undefined && draft.version !== item.version;
  const [busy, setBusy] = useState(false);
  const hasOptions = item.kind === "decision" && item.options.length > 0;

  // An empty draft is no draft: it must not pin an old version and later warn of a change.
  const write = (next: PendingDraft) =>
    next.choice === null && next.text.trim().length === 0
      ? clearDrafts([key])
      : setDraft(key, next);
  const update = (next: Partial<PendingDraft>) =>
    write({
      choice: draft?.choice ?? null,
      text: draft?.text ?? "",
      version: draft?.version ?? item.version,
      ...next,
    });
  const whileBusy = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    await action();
    setBusy(false);
  };

  const sendDraft = async (toSend: PendingDraft) => {
    const result = await dispatch(environmentId, {
      type: "answer",
      answers: [pendingDraftAnswer(item.id, toSend)],
    });
    if (result === null) return;
    if (result.sent > 0) clearDrafts([key]);
    reportFailures(result.failed);
  };

  return {
    draft,
    stale,
    busy,
    ready: isPendingDraftReady(draft),
    choose: (choice) => update({ choice }),
    setText: (text) =>
      update(
        // Without options, writing is the answer; with options or on a todo it is only a note.
        item.kind === "decision" && !hasOptions
          ? { text, choice: text.trim().length > 0 ? PENDING_OTHER_CHOICE : null }
          : { text },
      ),
    keepDraft: () => {
      // The agent may have removed the chosen option; the user picks again then.
      const choice = draft?.choice ?? null;
      const stillValid =
        item.kind === "decision" &&
        (choice === PENDING_OTHER_CHOICE || item.options.some((option) => option.id === choice));
      update({ version: item.version, choice: stillValid ? choice : null });
    },
    send: () =>
      whileBusy(async () => {
        if (!isPendingDraftReady(draft) || stale) return;
        await sendDraft(draft);
      }),
    markDone: () =>
      whileBusy(async () => {
        if (stale) return;
        await sendDraft({
          choice: PENDING_DONE_CHOICE,
          text: draft?.text ?? "",
          version: draft?.version ?? item.version,
        });
      }),
    ask: () =>
      whileBusy(async () => {
        const text = draft?.text.trim() ?? "";
        if (text.length === 0) return;
        const result = await dispatch(environmentId, { type: "ask", id: item.id, text });
        if (result === null) return;
        // The user may have edited the draft while the question was on its way.
        const latest = usePendingDraftsStore.getState().drafts[key];
        if (result.sent > 0 && latest !== undefined && latest.text.trim() === text)
          write({ ...latest, text: "" });
        reportFailures(result.failed);
      }),
    dismiss: () =>
      whileBusy(async () => {
        await dismiss(environmentId, item);
      }),
  };
}
