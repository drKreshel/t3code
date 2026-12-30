import type { Sort } from "../scheduledTasks/scheduledTasks.logic";
import type { ThreadStatusPill } from "../Sidebar.logic";
import {
  type Board,
  type BoardsSnapshot,
  type BoardViewQuery,
  normalizeTicketTag,
  type Ticket,
  type TicketEvent,
  type TicketPriority,
} from "@t3tools/contracts/forkBoards";
import { mSource } from "gt-react";

export const DEFAULT_NEW_CHAT_MESSAGE = "Work on ticket {key}: {title}";

/** First message of a chat started from a ticket, from its board's template. */
export function ticketChatOpener(
  template: string | null,
  ticket: { readonly key: string; readonly title: string },
): string {
  return (template?.trim() || DEFAULT_NEW_CHAT_MESSAGE).replace(
    /\{(key|title)\}/g,
    (_, name: "key" | "title") => ticket[name],
  );
}

export function ticketKey(board: Pick<Board, "key">, ticket: Pick<Ticket, "number">): string {
  return `${board.key}-${ticket.number}`;
}

/** Indexes for resolving columns, boards, and tickets across the snapshot. */
export interface BoardsIndex {
  readonly boardById: ReadonlyMap<string, Board>;
  readonly boardByKey: ReadonlyMap<string, Board>;
  readonly ticketById: ReadonlyMap<string, Ticket>;
}

export function indexBoards(snapshot: BoardsSnapshot): BoardsIndex {
  return {
    boardById: new Map(snapshot.boards.map((board) => [board.id, board])),
    boardByKey: new Map(snapshot.boards.map((board) => [board.key, board])),
    ticketById: new Map(snapshot.tickets.map((ticket) => [ticket.id, ticket])),
  };
}

/** A required ticket and the column it sits in; T3 judges nothing from it. */
export interface TicketRequirement {
  readonly ticket: Ticket;
  readonly label: string;
  readonly columnName: string;
  readonly columnColor: string | null;
}

/** The tickets this one requires (that still exist), with where each sits. */
export function ticketRequirements(ticket: Ticket, index: BoardsIndex): TicketRequirement[] {
  return ticket.requires.flatMap((id) => {
    const required = index.ticketById.get(id);
    if (!required) return [];
    const board = index.boardById.get(required.boardId);
    const column = board?.columns.find((candidate) => candidate.id === required.columnId);
    return [
      {
        ticket: required,
        label: board ? ticketKey(board, required) : `#${required.number}`,
        columnName: column?.name ?? "",
        columnColor: column?.color ?? null,
      },
    ];
  });
}

export function ticketLabel(ticket: Ticket, index: BoardsIndex): string {
  const board = index.boardById.get(ticket.boardId);
  return board ? ticketKey(board, ticket) : `#${ticket.number}`;
}

/** What a linked chat is waiting on, from its thread shell. */
export interface LinkedThreadAttention {
  readonly threadKey?: string;
  readonly blockingReason?: string | undefined;
  readonly hasPendingApprovals?: boolean;
  readonly hasPendingUserInput?: boolean;
  /** Set when the chat's session stopped with an error (limits, model down, crash). */
  readonly sessionError?: string | null;
}

/**
 * Why a ticket waits on Kreshel, shown wherever it sits. `error` (red) beats
 * `warning` (yellow). Stored flags come from agents and automations; the rest
 * is read live from the ticket's chats and clears when they recover.
 */
export interface TicketAttention {
  readonly level: "warning" | "error";
  readonly kind: "flag" | "blocked" | "approval" | "input" | "session";
  readonly reason: string;
  readonly threadKey?: string;
}

export function threadAttention(thread: LinkedThreadAttention): TicketAttention | null {
  const target = thread.threadKey === undefined ? {} : { threadKey: thread.threadKey };
  if (thread.blockingReason)
    return { ...target, level: "warning", kind: "blocked", reason: thread.blockingReason };
  if (thread.sessionError)
    return { ...target, level: "error", kind: "session", reason: thread.sessionError };
  if (thread.hasPendingApprovals)
    return {
      ...target,
      level: "warning",
      kind: "approval",
      reason: "A chat is waiting for your approval",
    };
  if (thread.hasPendingUserInput)
    return { ...target, level: "warning", kind: "input", reason: "A chat asked you a question" };
  return null;
}

export function ticketAttention(
  ticket: Ticket,
  linkedThreads: ReadonlyArray<LinkedThreadAttention>,
): TicketAttention | null {
  if (ticket.archivedAt !== null) return null;
  if (ticket.flag?.level === "error") {
    const threadKey = ticket.flag.by.startsWith("thread:") ? ticket.flag.by.slice(7) : null;
    return {
      level: "error",
      kind: "flag",
      reason: ticket.flag.reason,
      ...(threadKey ? { threadKey } : {}),
    };
  }
  const attention = linkedThreads
    .flatMap((thread) => {
      const value = threadAttention(thread);
      return value ? [value] : [];
    })
    .toSorted((a, b) => Number(b.level === "error") - Number(a.level === "error"))[0];
  if (attention) return attention;
  if (ticket.flag) return { level: "warning", kind: "flag", reason: ticket.flag.reason };
  return null;
}

/** Tickets of a board by column, in position order, archived ones excluded. */
export function ticketsByColumn(
  board: Board,
  tickets: ReadonlyArray<Ticket>,
  showSubTickets = true,
): Map<string, Ticket[]> {
  const byColumn = new Map<string, Ticket[]>(board.columns.map((column) => [column.id, []]));
  const activeIds = new Set(
    tickets.filter((ticket) => ticket.archivedAt === null).map((ticket) => ticket.id),
  );
  for (const ticket of tickets) {
    if (ticket.boardId !== board.id || ticket.archivedAt !== null) continue;
    // A sub-ticket shows on its parent's card unless the parent is archived.
    if (!showSubTickets && ticket.parentId !== null && activeIds.has(ticket.parentId)) continue;
    byColumn.get(ticket.columnId)?.push(ticket);
  }
  for (const list of byColumn.values()) list.sort((a, b) => a.position - b.position);
  return byColumn;
}

export interface SubTicketProgress {
  readonly done: number;
  readonly total: number;
  /** Whole percent, rounded down so a parent shows 100% only when every child is done. */
  readonly percent: number;
  readonly columnName: string;
}

/**
 * How many of a parent's direct sub-tickets reached the board's last column.
 * Deeper levels count on their own parent's row, not here.
 */
export function subTicketProgress(
  board: Board,
  subTickets: ReadonlyArray<Ticket>,
): SubTicketProgress | null {
  const last = board.columns.toSorted((a, b) => b.position - a.position)[0];
  if (subTickets.length === 0 || !last) return null;
  const done = subTickets.filter((ticket) => ticket.columnId === last.id).length;
  return {
    done,
    total: subTickets.length,
    percent: Math.floor((done / subTickets.length) * 100),
    columnName: last.name,
  };
}

/**
 * A board's live tickets by parent id; `null` holds the roots. A sub-ticket
 * whose parent is archived or gone is a root, so it never disappears.
 */
function ticketChildrenByParent(
  board: Board,
  tickets: ReadonlyArray<Ticket>,
): Map<string | null, Ticket[]> {
  const live = tickets.filter(
    (ticket) => ticket.boardId === board.id && ticket.archivedAt === null,
  );
  const liveIds = new Set(live.map((ticket) => ticket.id));
  const children = new Map<string | null, Ticket[]>();
  for (const ticket of live) {
    const parentId =
      ticket.parentId !== null && liveIds.has(ticket.parentId) ? ticket.parentId : null;
    const list = children.get(parentId);
    if (list) list.push(ticket);
    else children.set(parentId, [ticket]);
  }
  return children;
}

/** Ids of every ticket under `ticketId`, at any depth. */
export function ticketDescendantIds(
  ticketId: string,
  tickets: ReadonlyArray<Pick<Ticket, "id" | "parentId">>,
): Set<string> {
  const childrenOf = new Map<string, string[]>();
  for (const ticket of tickets) {
    if (ticket.parentId === null) continue;
    const list = childrenOf.get(ticket.parentId);
    if (list) list.push(ticket.id);
    else childrenOf.set(ticket.parentId, [ticket.id]);
  }
  const found = new Set<string>();
  const stack = [...(childrenOf.get(ticketId) ?? [])];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (found.has(id) || id === ticketId) continue;
    found.add(id);
    stack.push(...(childrenOf.get(id) ?? []));
  }
  return found;
}

export type TicketSortKey = "number" | "status" | "priority" | "progress";

/** Board order: by column, then by place in the column. */
export const DEFAULT_TICKET_SORT: Sort<TicketSortKey> = { key: "status", descending: false };
/** Progress starts with the most finished parents. */
export const TICKET_SORT_DESCENDING_FIRST: ReadonlyArray<TicketSortKey> = ["progress"];

const PRIORITY_RANK: Record<Ticket["priority"], number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
  none: 4,
};

export interface TicketTreeRow {
  readonly ticket: Ticket;
  readonly depth: number;
  /** Every live sub-ticket, shown or not, so progress ignores filters. */
  readonly children: ReadonlyArray<Ticket>;
  /** Some sub-ticket shows under this row when it is expanded. */
  readonly expandable: boolean;
  readonly expanded: boolean;
  /** Shown only as the parent of a ticket that matches the filters. */
  readonly context: boolean;
}

/**
 * The table's rows: each parent followed by its sub-tickets when expanded.
 * Sorting orders siblings only, so a sub-ticket always stays under its parent.
 * Ascending status follows the board's column order; ascending priority puts
 * urgent first; tickets without sub-tickets sort after any progress.
 */
export function ticketTreeRows(
  board: Board,
  tickets: ReadonlyArray<Ticket>,
  collapsed: ReadonlySet<string>,
  sort: Sort<TicketSortKey> = DEFAULT_TICKET_SORT,
  /** Ids of the tickets that match the filters; null when nothing filters. */
  matching: ReadonlySet<string> | null = null,
): TicketTreeRow[] {
  const children = ticketChildrenByParent(board, tickets);
  // Matches and their ancestors, so a matching sub-ticket keeps its place.
  const shown = matching === null ? null : new Set<string>();
  if (matching !== null && shown !== null) {
    const parentOf = new Map<string, string>();
    for (const [parentId, list] of children) {
      if (parentId === null) continue;
      for (const child of list) parentOf.set(child.id, parentId);
    }
    for (const id of matching) {
      let current: string | undefined = id;
      while (current !== undefined && !shown.has(current)) {
        shown.add(current);
        current = parentOf.get(current);
      }
    }
  }
  const visible = (list: ReadonlyArray<Ticket>) =>
    shown === null ? list : list.filter((ticket) => shown.has(ticket.id));
  const columnRank = new Map(
    board.columns.toSorted((a, b) => a.position - b.position).map((column, i) => [column.id, i]),
  );
  const progressOf = (ticket: Ticket) => {
    const progress = subTicketProgress(board, children.get(ticket.id) ?? []);
    return progress ? progress.done / progress.total : null;
  };
  const primary = (a: Ticket, b: Ticket): number => {
    switch (sort.key) {
      case "number":
        return a.number - b.number;
      case "status":
        return (
          (columnRank.get(a.columnId) ?? Infinity) - (columnRank.get(b.columnId) ?? Infinity) ||
          a.position - b.position
        );
      case "priority":
        return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      case "progress":
        return (progressOf(a) ?? 0) - (progressOf(b) ?? 0);
    }
  };
  const sign = sort.descending ? -1 : 1;
  // Tickets without sub-tickets have no progress, so they go last either way.
  const missing = (ticket: Ticket) => sort.key === "progress" && progressOf(ticket) === null;
  const compare = (a: Ticket, b: Ticket) =>
    Number(missing(a)) - Number(missing(b)) || sign * primary(a, b) || a.number - b.number;
  const rows: TicketTreeRow[] = [];
  const visit = (parentId: string | null, depth: number) => {
    for (const ticket of visible(children.get(parentId) ?? []).toSorted(compare)) {
      const own = children.get(ticket.id) ?? [];
      const expandable = visible(own).length > 0;
      const expanded = expandable && !collapsed.has(ticket.id);
      const context = matching !== null && !matching.has(ticket.id);
      rows.push({ ticket, depth, children: own, expandable, expanded, context });
      if (expanded) visit(ticket.id, depth + 1);
    }
  };
  visit(null, 0);
  return rows;
}

export const EMPTY_VIEW_QUERY: BoardViewQuery = {
  tags: [],
  columnIds: [],
  priorities: [],
  sort: null,
};

/** The board URL's filter and sort params: comma-separated lists, `-` for descending. */
export interface BoardQuerySearch {
  readonly tags?: string | undefined;
  readonly status?: string | undefined;
  readonly priority?: string | undefined;
  readonly sort?: string | undefined;
}

const SORT_KEYS: ReadonlyArray<TicketSortKey> = ["number", "status", "priority", "progress"];
const PRIORITY_VALUES: ReadonlyArray<TicketPriority> = ["none", "low", "medium", "high", "urgent"];

const splitList = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

export function viewQueryFromSearch(search: BoardQuerySearch): BoardViewQuery {
  const descending = search.sort?.startsWith("-") ?? false;
  const sortKey = search.sort?.replace(/^-/, "");
  const sort = SORT_KEYS.find((key) => key === sortKey);
  return {
    tags: [...new Set(splitList(search.tags).flatMap((tag) => normalizeTicketTag(tag) ?? []))],
    columnIds: [...new Set(splitList(search.status))],
    priorities: PRIORITY_VALUES.filter((priority) => splitList(search.priority).includes(priority)),
    sort:
      sort === undefined || (sort === DEFAULT_TICKET_SORT.key && !descending)
        ? null
        : { key: sort, descending },
  };
}

/** URL params for a query; empty parts are left out (undefined) so the URL stays short. */
export function viewQuerySearch(query: BoardViewQuery): Required<BoardQuerySearch> {
  const list = (values: ReadonlyArray<string>) =>
    values.length > 0 ? values.join(",") : undefined;
  const sort = query.sort;
  return {
    tags: list(query.tags),
    status: list(query.columnIds),
    priority: list(query.priorities),
    sort:
      sort === null || (sort.key === DEFAULT_TICKET_SORT.key && !sort.descending)
        ? undefined
        : `${sort.descending ? "-" : ""}${sort.key}`,
  };
}

export function viewQueryFilters(query: BoardViewQuery): boolean {
  return query.tags.length > 0 || query.columnIds.length > 0 || query.priorities.length > 0;
}

/** Same filters and sort, ignoring list order and columns the board no longer has. */
export function sameViewQuery(board: Board, a: BoardViewQuery, b: BoardViewQuery): boolean {
  const columns = new Set(board.columns.map((column) => column.id));
  const sameSet = (x: ReadonlyArray<string>, y: ReadonlyArray<string>) => {
    const left = new Set(x);
    const right = new Set(y);
    return left.size === right.size && [...left].every((value) => right.has(value));
  };
  const sortOf = (query: BoardViewQuery) =>
    query.sort === null || (query.sort.key === DEFAULT_TICKET_SORT.key && !query.sort.descending)
      ? ""
      : `${query.sort.descending ? "-" : ""}${query.sort.key}`;
  return (
    sameSet(a.tags, b.tags) &&
    sameSet(
      a.columnIds.filter((id) => columns.has(id)),
      b.columnIds.filter((id) => columns.has(id)),
    ) &&
    sameSet(a.priorities, b.priorities) &&
    sortOf(a) === sortOf(b)
  );
}

/**
 * Whether a ticket passes the query's filters: any of the tags, any of the
 * columns, and any of the priorities. Filters naming only deleted columns do not filter.
 */
export function ticketMatchesQuery(board: Board, ticket: Ticket, query: BoardViewQuery): boolean {
  const columnIds = query.columnIds.filter((id) =>
    board.columns.some((column) => column.id === id),
  );
  return (
    (query.tags.length === 0 || ticket.tags.some((tag) => query.tags.includes(tag))) &&
    (columnIds.length === 0 || columnIds.includes(ticket.columnId)) &&
    (query.priorities.length === 0 || query.priorities.includes(ticket.priority))
  );
}

export interface BoardTagCount {
  readonly tag: string;
  readonly count: number;
}

/** Tags on a board's live tickets, most used first. */
export function boardTagCounts(board: Board, tickets: ReadonlyArray<Ticket>): BoardTagCount[] {
  const counts = new Map<string, number>();
  for (const ticket of tickets) {
    if (ticket.boardId !== board.id || ticket.archivedAt !== null) continue;
    for (const tag of ticket.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .toSorted((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** Adds or removes one entry of a filter list. */
export function toggleListEntry<Value extends string>(
  values: ReadonlyArray<Value>,
  value: Value,
): Value[] {
  return values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value];
}

/**
 * A position that sorts between two neighbours. Positions are floats, so a
 * move writes one row instead of renumbering the column.
 */
export function positionBetween(before: number | undefined, after: number | undefined): number {
  if (before === undefined && after === undefined) return 1;
  if (before === undefined) return after! - 1;
  if (after === undefined) return before + 1;
  return (before + after) / 2;
}

/** A board key suggestion from its name: "Web app" → "WA", "Payments" → "PAY". */
export function suggestBoardKey(name: string, taken: ReadonlySet<string>): string {
  const words = name
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const initials = words.map((word) => word[0]).join("");
  const base =
    (words.length > 1 ? initials : (words[0] ?? "")).replace(/^[0-9]+/, "").slice(0, 5) || "B";
  const padded = base.length >= 2 ? base : `${base}${(words[0] ?? "X").slice(1, 3) || "X"}`;
  const candidate = padded.slice(0, 5).padEnd(2, "X");
  if (!taken.has(candidate)) return candidate;
  for (let suffix = 2; suffix < 100; suffix += 1) {
    const next = `${candidate.slice(0, 5 - String(suffix).length)}${suffix}`;
    if (!taken.has(next)) return next;
  }
  return candidate;
}

export const BOARD_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,4}$/;

/** One line for a timeline event, from its kind and payload. */
export function describeTicketEvent(event: Pick<TicketEvent, "kind" | "payload">): string {
  const text = (key: string) => {
    const value = event.payload[key];
    return typeof value === "string" ? value : "";
  };
  switch (event.kind) {
    case "created":
      return `Created in ${text("column")}`;
    case "moved":
      return `Moved from ${text("from")} to ${text("to")}${text("reason") ? `: ${text("reason")}` : ""}`;
    case "updated": {
      const fields = event.payload.fields;
      const list = Array.isArray(fields) ? fields.filter((field) => typeof field === "string") : [];
      if (list.length === 1 && list[0] === "priority" && text("priority")) {
        return `Set priority to ${text("priority")}`;
      }
      if (list.length === 1 && list[0] === "number" && text("from")) {
        return `Renumbered from ${text("from")}`;
      }
      if (list.length === 1 && list[0] === "folder" && "folderTo" in event.payload) {
        if (!text("folderTo")) return `Cleared folder ${text("folderFrom")}`.trimEnd();
        return text("folderFrom")
          ? `Moved folder from ${text("folderFrom")} to ${text("folderTo")}`
          : `Set folder to ${text("folderTo")}`;
      }
      return `Changed ${list.join(", ") || "details"}`;
    }
    case "tags.changed": {
      const list = (key: string) => {
        const value = event.payload[key];
        return Array.isArray(value) ? value.filter((tag) => typeof tag === "string") : [];
      };
      const added = list("added");
      const removed = list("removed");
      return [
        added.length > 0 ? `Tagged ${added.join(", ")}` : null,
        removed.length > 0 ? `Removed tag ${removed.join(", ")}` : null,
      ]
        .filter((part) => part !== null)
        .join("; ");
    }
    case "criterion.checked":
      return `Checked "${text("text")}"`;
    case "criterion.unchecked":
      return `Unchecked "${text("text")}"`;
    case "requirement.added":
      return `Now requires ${text("ticket")}`;
    case "requirement.removed":
      return `No longer requires ${text("ticket")}`;
    case "parent.set":
      return `Filed under ${text("ticket")}`;
    case "parent.removed":
      return `No longer under ${text("ticket")}`;
    case "subticket.added":
      return `Added sub-ticket ${text("ticket")}`;
    case "subticket.removed":
      return `Removed sub-ticket ${text("ticket")}`;
    case "blocked":
      return `Blocked again: ${text("by")} was reopened`;
    case "unblocked":
      return `Unblocked: ${text("by")} is done`;
    case "status":
      return text("to") === "open" ? "Reopened" : `Closed as ${text("to")}`;
    case "flagged":
      return `Flagged: ${text("reason")}`;
    case "flag.resolved":
      return "Resolved the flag";
    case "comment.edited":
      return "Edited a comment";
    case "comment.deleted":
      return "Deleted a comment";
    case "thread.linked":
      return "Linked a chat";
    case "thread.unlinked":
      return "Unlinked a chat";
    case "archived":
      return "Archived";
    case "unarchived":
      return "Restored";
    default:
      return event.kind;
  }
}

/**
 * Tickets whose stored flag was raised since `previous` (ticket id → flag
 * time). The first snapshot (previous null) only sets the baseline, so opening
 * the app does not replay every ticket already flagged.
 */
export function ticketsNewlyFlagged(
  previous: ReadonlyMap<string, string> | null,
  snapshot: BoardsSnapshot,
): { readonly current: ReadonlyMap<string, string>; readonly added: ReadonlyArray<Ticket> } {
  const index = indexBoards(snapshot);
  const flagged = snapshot.tickets.filter(
    (ticket) =>
      ticket.flag !== null &&
      ticket.archivedAt === null &&
      index.boardById.get(ticket.boardId)?.archivedAt === null,
  );
  const current = new Map(flagged.map((ticket) => [ticket.id, ticket.flag!.at]));
  if (previous === null) return { current, added: [] };
  return {
    current,
    added: flagged.filter((ticket) => previous.get(ticket.id) !== ticket.flag!.at),
  };
}

/**
 * Live boards by latest activity (the newest ticket change, else the board's
 * own), most recent first. Stands in for "recently used" without tracking it.
 */
export function recentBoardsByActivity(snapshot: BoardsSnapshot, limit: number): Board[] {
  const lastActivity = new Map<string, string>();
  for (const board of snapshot.boards) lastActivity.set(board.id, board.updatedAt);
  for (const ticket of snapshot.tickets) {
    const current = lastActivity.get(ticket.boardId);
    if (current !== undefined && ticket.updatedAt > current) {
      lastActivity.set(ticket.boardId, ticket.updatedAt);
    }
  }
  return snapshot.boards
    .filter((board) => board.archivedAt === null)
    .toSorted((a, b) => (lastActivity.get(b.id) ?? "").localeCompare(lastActivity.get(a.id) ?? ""))
    .slice(0, limit);
}

/** By the English label, which `msg()` holds whatever language is shown. */
const THREAD_STATUS_PRIORITY: Readonly<Record<string, number>> = {
  "Needs you": 6,
  "Pending Approval": 5,
  "Awaiting Input": 4,
  "Guest Request": 3.75,
  Limited: 3.6,
  Failed: 3.5,
  Working: 3,
  Goal: 3,
  "Setting up": 3,
  Connecting: 3,
  Reconnecting: 3,
  Offline: 2.75,
  Waiting: 2.5,
  "Plan Ready": 2,
  Completed: 1,
};

const threadStatusPriority = (status: ThreadStatusPill) =>
  THREAD_STATUS_PRIORITY[mSource(status.label)] ?? 0;

/** The most urgent status among a ticket's chats, shown on its card. */
export function resolveTicketStatusIndicator(
  statuses: ReadonlyArray<ThreadStatusPill | null>,
): ThreadStatusPill | null {
  let highest: ThreadStatusPill | null = null;
  for (const status of statuses) {
    if (status === null) continue;
    if (highest === null || threadStatusPriority(status) > threadStatusPriority(highest))
      highest = status;
  }
  return highest;
}

/** `previous` in a board navigation can be another page's search; keep only a board's own view. */
export function boardSearchFrom<T extends { readonly view?: unknown }>(
  previous: T,
): Omit<T, "view"> & { view: "kanban" | undefined } {
  return { ...previous, view: previous.view === "kanban" ? "kanban" : undefined };
}
