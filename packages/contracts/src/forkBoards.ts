/**
 * Boards and tickets (fork feature). Boards live on the environment's own
 * server in a separate `fork.sqlite`, so this contract is independent of the
 * orchestration model.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { OrganizingIconOverride } from "./forkOrganizingIcon.ts";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { IsoDateTime, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const FORK_BOARDS_WS_METHODS = {
  subscribe: "fork.boards.subscribe",
  subscribeTicket: "fork.boards.subscribeTicket",
  dispatch: "fork.boards.dispatch",
} as const;

/**
 * A ticket waiting on a person. `warning` (yellow): an agent asked for help.
 * `error` (red): something failed. Resolving a flag does not start any work.
 */
export const TicketFlag = Schema.Struct({
  level: Schema.Literals(["warning", "error"]),
  reason: Schema.String,
  /** `user`, `system`, or `thread:<key>`; older flags may name `automation:<id>`. */
  by: Schema.String,
  at: IsoDateTime,
});
export type TicketFlag = typeof TicketFlag.Type;

export const TicketPriority = Schema.Literals(["none", "low", "medium", "high", "urgent"]);
export type TicketPriority = typeof TicketPriority.Type;

/** Two to five capital letters or digits, starting with a letter: `WEB`, `API2`. */
export const BoardKey = TrimmedNonEmptyString.check(Schema.isPattern(/^[A-Z][A-Z0-9]{1,4}$/));

/** Column colors a board can pick; a column without one gets the neutral dot. */
export const BOARD_COLUMN_COLORS = [
  "gray",
  "slate",
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "teal",
  "cyan",
  "blue",
  "violet",
  "purple",
  "pink",
  "brown",
] as const;
export const BoardColumnColor = Schema.Literals(BOARD_COLUMN_COLORS);
export type BoardColumnColor = typeof BoardColumnColor.Type;

/**
 * Moves tickets left unchanged in a column for `afterDays` into another column
 * of the same board, like Done tickets settling after a week.
 */
export const ColumnAutoMove = Schema.Struct({
  afterDays: PositiveInt,
  toColumnId: TrimmedNonEmptyString,
});
export type ColumnAutoMove = typeof ColumnAutoMove.Type;

/** A column records progress; moving a ticket never starts an agent. */
export const BoardColumn = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  /** A color token for the column's dot, like `blue`; null for the neutral one. */
  color: Schema.NullOr(Schema.String),
  position: Schema.Number,
  autoMove: Schema.NullOr(ColumnAutoMove),
});
export type BoardColumn = typeof BoardColumn.Type;

/** A column to create: a new board's, or a template's. */
export const ColumnSpec = Schema.Struct({
  name: TrimmedNonEmptyString,
  color: Schema.NullOr(Schema.String),
  /** Like a column's `autoMove`, naming the target column instead. */
  autoMove: Schema.optional(
    Schema.NullOr(Schema.Struct({ afterDays: PositiveInt, toColumn: TrimmedNonEmptyString })),
  ),
});
export type ColumnSpec = typeof ColumnSpec.Type;

/** A free-form ticket label like `bug` or `payment-feature`. */
const TICKET_TAG_MAX_LENGTH = 40;
export const TicketTag = TrimmedNonEmptyString.check(Schema.isMaxLength(TICKET_TAG_MAX_LENGTH));

/**
 * The stored form of a tag: lowercase, single spaces, no commas (lists of
 * tags are comma-separated in URLs and inputs). Null when nothing is left.
 */
export function normalizeTicketTag(raw: string): string | null {
  const tag = raw
    .replace(/,/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, TICKET_TAG_MAX_LENGTH)
    .trim();
  return tag === "" ? null : tag;
}

export const BoardViewSortKey = Schema.Literals(["number", "status", "priority", "progress"]);
export type BoardViewSortKey = typeof BoardViewSortKey.Type;

/**
 * What a board shows. Each list matches any of its entries; the lists combine,
 * and an empty list does not filter. A null sort is the board's column order.
 */
export const BoardViewQuery = Schema.Struct({
  tags: Schema.Array(TicketTag),
  columnIds: Schema.Array(TrimmedNonEmptyString),
  priorities: Schema.Array(TicketPriority),
  sort: Schema.NullOr(Schema.Struct({ key: BoardViewSortKey, descending: Schema.Boolean })),
});
export type BoardViewQuery = typeof BoardViewQuery.Type;

/** A named filter and sort of one board; pinned ones get a sidebar link. */
export const SavedBoardView = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  query: BoardViewQuery,
  pinnedAt: Schema.NullOr(IsoDateTime),
  position: Schema.Number,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SavedBoardView = typeof SavedBoardView.Type;

export const Board = Schema.Struct({
  id: TrimmedNonEmptyString,
  key: BoardKey,
  name: TrimmedNonEmptyString,
  /** Optional for snapshots from older servers; null restores the board glyph. */
  icon: Schema.optional(Schema.NullOr(OrganizingIconOverride)),
  /** Scoped project key (`environmentId:projectId`) new chats start in. */
  defaultProjectKey: Schema.NullOr(Schema.String),
  /** First message of a chat started from a ticket; `{key}` and `{title}` fill in. Null: the built-in one. */
  newChatMessage: Schema.NullOr(Schema.String),
  /** Pinned boards get a quick link in the sidebar, in board order. */
  pinnedAt: Schema.NullOr(IsoDateTime),
  position: Schema.Number,
  columns: Schema.Array(BoardColumn),
  /** Defaults to none for snapshots from older servers. */
  views: Schema.Array(SavedBoardView).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
});
export type Board = typeof Board.Type;

export const TicketCriterion = Schema.Struct({
  id: TrimmedNonEmptyString,
  text: TrimmedNonEmptyString,
  checked: Schema.Boolean,
  position: Schema.Number,
});
export type TicketCriterion = typeof TicketCriterion.Type;

export const Ticket = Schema.Struct({
  id: TrimmedNonEmptyString,
  boardId: TrimmedNonEmptyString,
  number: PositiveInt,
  title: TrimmedNonEmptyString,
  description: Schema.String,
  columnId: TrimmedNonEmptyString,
  priority: TicketPriority,
  /** Overrides the board's default project for new chats. */
  projectKey: Schema.NullOr(Schema.String),
  position: Schema.Number,
  flag: Schema.NullOr(TicketFlag),
  /**
   * Tickets this one depends on. A link only: T3 attaches no rule to it; people,
   * and agents read the required tickets' columns and decide.
   */
  requires: Schema.Array(TrimmedNonEmptyString),
  /** The parent ticket on the same board; sub-tickets nest at any depth, never in a cycle. */
  parentId: Schema.NullOr(TrimmedNonEmptyString),
  criteria: Schema.Array(TicketCriterion),
  /** Normalized tags (see `normalizeTicketTag`), sorted; none for older servers. */
  tags: Schema.Array(TicketTag).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  /** Scoped thread keys (`environmentId:threadId`) linked to this ticket. */
  threadKeys: Schema.Array(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
});
export type Ticket = typeof Ticket.Type;

/** Every board and ticket; streamed whole, since both stay small. */
export const BoardsSnapshot = Schema.Struct({
  boards: Schema.Array(Board),
  tickets: Schema.Array(Ticket),
});
export type BoardsSnapshot = typeof BoardsSnapshot.Type;

export const TicketComment = Schema.Struct({
  id: TrimmedNonEmptyString,
  ticketId: TrimmedNonEmptyString,
  body: Schema.String,
  /** The note for the next chat; the latest one goes into chat briefings. */
  isHandoff: Schema.Boolean,
  /** `user`, or `thread:<scoped thread key>` for an agent. */
  author: Schema.String,
  createdAt: IsoDateTime,
  editedAt: Schema.NullOr(IsoDateTime),
});
export type TicketComment = typeof TicketComment.Type;

export const TicketEvent = Schema.Struct({
  id: TrimmedNonEmptyString,
  ticketId: TrimmedNonEmptyString,
  kind: Schema.String,
  payload: Schema.Record(Schema.String, Schema.Unknown),
  actor: Schema.String,
  createdAt: IsoDateTime,
});
export type TicketEvent = typeof TicketEvent.Type;

export const TicketDetail = Schema.Struct({
  ticketId: TrimmedNonEmptyString,
  comments: Schema.Array(TicketComment),
  events: Schema.Array(TicketEvent),
});
export type TicketDetail = typeof TicketDetail.Type;

const command = <Type extends string, Fields extends Schema.Struct.Fields>(
  type: Type,
  fields: Fields,
) => Schema.Struct({ type: Schema.Literal(type), ...fields });

const Id = TrimmedNonEmptyString;

export const BoardsCommand = Schema.Union([
  command("board.create", {
    name: TrimmedNonEmptyString,
    key: BoardKey,
    icon: Schema.optional(Schema.NullOr(OrganizingIconOverride)),
    defaultProjectKey: Schema.optional(Schema.NullOr(Schema.String)),
    /** Omitted: the default columns. */
    columns: Schema.optional(Schema.Array(ColumnSpec)),
  }),
  command("board.update", {
    boardId: Id,
    name: Schema.optional(TrimmedNonEmptyString),
    key: Schema.optional(BoardKey),
    icon: Schema.optional(Schema.NullOr(OrganizingIconOverride)),
    defaultProjectKey: Schema.optional(Schema.NullOr(Schema.String)),
    newChatMessage: Schema.optional(Schema.NullOr(Schema.String)),
    pinned: Schema.optional(Schema.Boolean),
  }),
  command("board.archive", { boardId: Id, archived: Schema.Boolean }),
  command("board.delete", { boardId: Id }),
  command("board.reorder", { boardId: Id, position: Schema.Number }),
  /** Names are unique per board, ignoring case. */
  command("view.create", {
    boardId: Id,
    name: TrimmedNonEmptyString,
    query: BoardViewQuery,
    pinned: Schema.optional(Schema.Boolean),
  }),
  command("view.update", {
    viewId: Id,
    name: Schema.optional(TrimmedNonEmptyString),
    query: Schema.optional(BoardViewQuery),
    pinned: Schema.optional(Schema.Boolean),
  }),
  command("view.delete", { viewId: Id }),
  command("column.create", {
    boardId: Id,
    name: TrimmedNonEmptyString,
    color: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  command("column.update", {
    columnId: Id,
    name: Schema.optional(TrimmedNonEmptyString),
    color: Schema.optional(Schema.NullOr(Schema.String)),
    autoMove: Schema.optional(Schema.NullOr(ColumnAutoMove)),
  }),
  command("column.delete", { columnId: Id, moveTicketsTo: Id }),
  command("column.reorder", { columnId: Id, position: Schema.Number }),
  command("ticket.create", {
    boardId: Id,
    title: TrimmedNonEmptyString,
    description: Schema.optional(Schema.String),
    columnId: Schema.optional(Id),
    priority: Schema.optional(TicketPriority),
    projectKey: Schema.optional(Schema.NullOr(Schema.String)),
    criteria: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    requires: Schema.optional(Schema.Array(Id)),
    parentId: Schema.optional(Id),
    tags: Schema.optional(Schema.Array(TicketTag)),
  }),
  command("ticket.update", {
    ticketId: Id,
    /** Renumbers the ticket, e.g. to match an issue tracker's key; unique within its board. */
    number: Schema.optional(PositiveInt),
    title: Schema.optional(TrimmedNonEmptyString),
    description: Schema.optional(Schema.String),
    priority: Schema.optional(TicketPriority),
    projectKey: Schema.optional(Schema.NullOr(Schema.String)),
    /** Replaces every tag; the server normalizes and dedupes them. */
    tags: Schema.optional(Schema.Array(TicketTag)),
  }),
  command("ticket.move", {
    ticketId: Id,
    columnId: Id,
    /** Omitted: the end of the column. */
    position: Schema.optional(Schema.Number),
    /** Legacy organizing marker; all moves preserve flags and never start work. */
    quiet: Schema.optional(Schema.Boolean),
  }),
  /** Raises (or replaces) the ticket's flag. */
  command("ticket.flag", {
    ticketId: Id,
    level: TicketFlag.fields.level,
    reason: TrimmedNonEmptyString,
  }),
  command("ticket.resolveFlag", { ticketId: Id }),
  command("ticket.archive", { ticketId: Id, archived: Schema.Boolean }),
  /** Makes the ticket a sub-ticket of a parent on its board; null makes it top-level again. */
  command("ticket.setParent", { ticketId: Id, parentId: Schema.NullOr(Id) }),
  command("criterion.add", { ticketId: Id, text: TrimmedNonEmptyString }),
  command("criterion.update", {
    criterionId: Id,
    text: Schema.optional(TrimmedNonEmptyString),
    checked: Schema.optional(Schema.Boolean),
  }),
  command("criterion.delete", { criterionId: Id }),
  command("criterion.reorder", { criterionId: Id, position: Schema.Number }),
  command("requirement.add", { ticketId: Id, requiresTicketId: Id }),
  command("requirement.remove", { ticketId: Id, requiresTicketId: Id }),
  command("comment.add", {
    ticketId: Id,
    body: TrimmedNonEmptyString,
    isHandoff: Schema.optional(Schema.Boolean),
  }),
  command("comment.update", {
    commentId: Id,
    body: Schema.optional(TrimmedNonEmptyString),
    isHandoff: Schema.optional(Schema.Boolean),
  }),
  command("comment.delete", { commentId: Id }),
  /** Links a chat to a ticket (a chat has at most one); null unlinks. */
  command("thread.link", { threadKey: TrimmedNonEmptyString, ticketId: Schema.NullOr(Id) }),
]);
export type BoardsCommand = typeof BoardsCommand.Type;

/** The id a create command made; null for other commands. */
export const BoardsCommandResult = Schema.Struct({ id: Schema.NullOr(Schema.String) });
export type BoardsCommandResult = typeof BoardsCommandResult.Type;

export const BoardsCommandErrorCode = Schema.Literals([
  "not-found",
  "key-taken",
  "blocked",
  "cycle",
  "invalid",
  "storage",
]);
export type BoardsCommandErrorCode = typeof BoardsCommandErrorCode.Type;

export class BoardsCommandError extends Schema.TaggedError<BoardsCommandError>()(
  "BoardsCommandError",
  {
    code: BoardsCommandErrorCode,
    message: Schema.String,
  },
) {}

export const ForkBoardsSubscribeRpc = Rpc.make(FORK_BOARDS_WS_METHODS.subscribe, {
  payload: Schema.Struct({}),
  success: BoardsSnapshot,
  error: Schema.Union([BoardsCommandError, EnvironmentAuthorizationError]),
  stream: true,
});

export const ForkBoardsSubscribeTicketRpc = Rpc.make(FORK_BOARDS_WS_METHODS.subscribeTicket, {
  payload: Schema.Struct({ ticketId: TrimmedNonEmptyString }),
  success: TicketDetail,
  error: Schema.Union([BoardsCommandError, EnvironmentAuthorizationError]),
  stream: true,
});

export const ForkBoardsDispatchRpc = Rpc.make(FORK_BOARDS_WS_METHODS.dispatch, {
  payload: BoardsCommand,
  success: BoardsCommandResult,
  error: Schema.Union([BoardsCommandError, EnvironmentAuthorizationError]),
});
