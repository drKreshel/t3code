/**
 * Pending items (fork) as every client shows them: rows merged across
 * environments, sorted for the list, counted for badges, and the user's
 * unsent drafts turned into answers.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PendingAnswerInput,
  PendingItemPriority,
  PendingItemRow,
} from "@t3tools/contracts/forkPending";

export interface PendingEntry extends PendingItemRow {
  readonly environmentId: EnvironmentId;
}

/** Ids are per environment; this key is unique across them. */
export const pendingEntryKey = (entry: { environmentId: string; id: string }) =>
  `${entry.environmentId}\u0000${entry.id}`;

export const PENDING_PRIORITY_ORDER: ReadonlyArray<PendingItemPriority> = ["high", "normal", "low"];

/** Open items by priority, then oldest first; done items newest first. */
export function sortPendingEntries(entries: ReadonlyArray<PendingEntry>): PendingEntry[] {
  const rank = (priority: PendingItemPriority) => PENDING_PRIORITY_ORDER.indexOf(priority);
  return [...entries].sort((a, b) =>
    a.state !== b.state
      ? a.state === "open"
        ? -1
        : 1
      : a.state === "open"
        ? rank(a.priority) - rank(b.priority) || a.createdAt.localeCompare(b.createdAt)
        : b.updatedAt.localeCompare(a.updatedAt),
  );
}

export interface PendingCounts {
  readonly open: number;
  readonly high: number;
}

export function countOpenPending(entries: ReadonlyArray<PendingEntry>): PendingCounts {
  let open = 0;
  let high = 0;
  for (const entry of entries) {
    if (entry.state !== "open") continue;
    open += 1;
    if (entry.priority === "high") high += 1;
  }
  return { open, high };
}

/** Open items per owner chat, keyed by `environmentId:threadId` like scoped thread keys. */
export function openPendingByThread(entries: ReadonlyArray<PendingEntry>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    if (entry.state !== "open") continue;
    const key = `${entry.environmentId}:${entry.ownerThreadId}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * An answer the user has started but not sent. `choice` is an option id,
 * `other` for "Something else", `done` for a todo, or null. `version` is the
 * item's version when the user started, so a later change refuses the send.
 */
export interface PendingDraft {
  readonly choice: string | null;
  readonly text: string;
  readonly version: number;
}

export const PENDING_OTHER_CHOICE = "other";
export const PENDING_DONE_CHOICE = "done";

/**
 * A draft that can be sent: a chosen option, or "Something else" with text. A note alone is
 * not an answer, so a todo's note or a question being written never goes out with others.
 */
export function isPendingDraftReady(draft: PendingDraft | undefined): draft is PendingDraft {
  if (draft === undefined || draft.choice === null) return false;
  return draft.choice !== PENDING_OTHER_CHOICE || draft.text.trim().length > 0;
}

export function pendingDraftAnswer(id: string, draft: PendingDraft): PendingAnswerInput {
  const optionId =
    draft.choice === null ||
    draft.choice === PENDING_OTHER_CHOICE ||
    draft.choice === PENDING_DONE_CHOICE
      ? undefined
      : draft.choice;
  const text = draft.text.trim();
  return {
    id,
    version: draft.version,
    ...(optionId === undefined ? {} : { optionId }),
    ...(text.length > 0 ? { text } : {}),
  };
}
