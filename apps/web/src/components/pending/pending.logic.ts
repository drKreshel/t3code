import type { PendingEntry } from "@t3tools/client-runtime/pending-items";

/** The Pending page's URL state: the selected item and the list filters. */
export interface PendingSearch {
  readonly env?: string | undefined;
  readonly item?: string | undefined;
  readonly project?: string | undefined;
  readonly ticketKey?: string | undefined;
  readonly chat?: string | undefined;
  /** `done` lists done items instead of open ones. */
  readonly show?: "done" | undefined;
}

export function readPendingSearch(raw: Record<string, unknown>): PendingSearch {
  const text = (key: string) =>
    typeof raw[key] === "string" && raw[key] !== "" ? { [key]: raw[key] as string } : {};
  return {
    ...text("env"),
    ...text("item"),
    ...text("project"),
    ...text("ticketKey"),
    ...text("chat"),
    ...(raw.show === "done" ? { show: "done" as const } : {}),
  };
}

/** Open items (or done ones with the Done filter) matching the project, ticket, and chat filters. */
export function filterPendingEntries(
  entries: ReadonlyArray<PendingEntry>,
  search: PendingSearch,
): PendingEntry[] {
  const state = search.show ?? "open";
  return entries.filter(
    (entry) =>
      entry.state === state &&
      (search.project === undefined ||
        `${entry.environmentId}:${entry.projectId}` === search.project) &&
      (search.ticketKey === undefined || entry.ticketKey === search.ticketKey) &&
      (search.chat === undefined ||
        `${entry.environmentId}:${entry.ownerThreadId}` === search.chat),
  );
}

/** `WEB-12` → the ticket's page, when the key has a board's shape. */
export function ticketRoute(
  ticketKey: string,
): { readonly boardKey: string; readonly ticketNumber: string } | null {
  const match = /^([A-Z][A-Z0-9]*)-(\d+)$/.exec(ticketKey);
  return match ? { boardKey: match[1]!, ticketNumber: match[2]! } : null;
}

/** The item `delta` rows away from the selected one, clamped to the list. */
export function stepSelection(
  entries: ReadonlyArray<PendingEntry>,
  selectedKey: string | null,
  delta: number,
  keyOf: (entry: PendingEntry) => string,
): PendingEntry | undefined {
  if (entries.length === 0) return undefined;
  const index =
    selectedKey === null ? -1 : entries.findIndex((entry) => keyOf(entry) === selectedKey);
  if (index === -1) return entries[0];
  return entries[Math.min(entries.length - 1, Math.max(0, index + delta))];
}
