/**
 * Pure rules for pending items: how titles match, how options are checked,
 * and the messages an owner chat receives. The service applies them to rows.
 */
import type { PendingItemOption, PendingItemState } from "@t3tools/contracts/forkPending";

/** Lower case, accents and punctuation removed, spaces collapsed: "Choose the Café!" → "choose the cafe". */
export function titleKeyOf(title: string): string {
  return title
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Ticket keys compare in upper case, like boards show them. */
export const normalizeTicketKey = (ticket: string | undefined | null): string | null => {
  const trimmed = ticket?.trim();
  return trimmed ? trimmed.toUpperCase() : null;
};

export interface OptionInput {
  readonly id?: string | undefined;
  readonly label: string;
  readonly description?: string | undefined;
  readonly recommended?: boolean | undefined;
}

const OPTION_IDS = "abcdefghi";
/** Clients use these for "Something else" and a todo's Done, so options cannot. */
const RESERVED_OPTION_IDS = new Set(["other", "done"]);

/** Gives options without an id the next free letter; refuses duplicates and two recommendations. */
export function normalizeOptions(
  given: ReadonlyArray<OptionInput>,
): { readonly ok: true; readonly options: PendingItemOption[] } | { ok: false; message: string } {
  const options = given.map((option) =>
    option.id !== undefined && RESERVED_OPTION_IDS.has(option.id)
      ? { ...option, id: undefined }
      : option,
  );
  const taken = new Set(options.flatMap((option) => (option.id ? [option.id] : [])));
  if (taken.size !== options.filter((option) => option.id).length)
    return { ok: false, message: "Two options share an id." };
  if (options.filter((option) => option.recommended).length > 1)
    return { ok: false, message: "Mark at most one option as recommended." };
  const free = [...OPTION_IDS].filter((id) => !taken.has(id));
  return {
    ok: true,
    options: options.map((option) => ({
      id: option.id ?? free.shift() ?? `o${taken.size}`,
      label: option.label,
      description: option.description?.trim() || null,
      recommended: option.recommended === true,
    })),
  };
}

export interface MatchCandidate {
  readonly id: string;
  readonly title: string;
  readonly titleKey: string;
  readonly state: PendingItemState;
}

export type MatchDecision =
  | { readonly type: "update"; readonly id: string }
  | { readonly type: "create" }
  | { readonly type: "ambiguous"; readonly candidates: ReadonlyArray<MatchCandidate> };

/**
 * Picks what an upsert without an id does, given the items in its scope (the
 * same ticket, or the same owner chat when there is no ticket). An open item
 * with the same title is updated. A done one with the same title, or other
 * open items, make the agent choose, unless it asked to create a new item.
 */
export function decideMatch(
  titleKey: string,
  scope: ReadonlyArray<MatchCandidate>,
  createNew: boolean,
): MatchDecision {
  const open = scope.filter((item) => item.state === "open");
  const exact = open.find((item) => item.titleKey === titleKey);
  if (exact) return { type: "update", id: exact.id };
  if (createNew) return { type: "create" };
  const doneSameTitle = scope.filter((item) => item.state === "done" && item.titleKey === titleKey);
  const candidates = [...open, ...doneSameTitle];
  return candidates.length > 0 ? { type: "ambiguous", candidates } : { type: "create" };
}

export interface AnsweredItem {
  readonly id: string;
  readonly title: string;
  readonly ticketKey: string | null;
  readonly kind: "decision" | "todo";
  readonly option: PendingItemOption | null;
  readonly text: string | null;
}

const headerOf = (item: { id: string; title: string; ticketKey: string | null }) =>
  [item.id, item.ticketKey, item.title].filter(Boolean).join(" · ");

function answerBlock(item: AnsweredItem): string {
  const lines = [headerOf(item)];
  if (item.kind === "todo") lines.push("Done.");
  else if (item.option) lines.push(`Chose: «${item.option.label}».`);
  if (item.text)
    lines.push(
      item.kind === "decision" && !item.option ? `Answer: ${item.text}` : `Note: ${item.text}`,
    );
  return lines.join("\n");
}

/** One message for one owner chat, with every answer it receives. */
export function answersMessage(items: ReadonlyArray<AnsweredItem>): string {
  const intro =
    items.length === 1
      ? "Pending · the user answered an item. Act on it, then record what you did with close_pending_item (id, outcome)."
      : `Pending · the user answered ${items.length} items. Act on each, then record what you did with close_pending_item (id, outcome).`;
  return [intro, "", items.map(answerBlock).join("\n\n---\n\n")].join("\n");
}

export function questionMessage(
  item: { id: string; title: string; ticketKey: string | null },
  text: string,
): string {
  return [
    "Pending · the user asks about an item. Answer with reply_pending_item (id, text); the item stays open.",
    "",
    headerOf(item),
    `Question: ${text}`,
  ].join("\n");
}

export function dismissMessage(item: { id: string; title: string; ticketKey: string | null }) {
  return [
    "Pending · the user marked an item as no longer needed. Do not act on it and do not close it again; it is done. If it still matters later, ask the user again.",
    "",
    headerOf(item),
  ].join("\n");
}
