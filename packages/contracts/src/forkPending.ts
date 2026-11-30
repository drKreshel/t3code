/**
 * Pending items (fork): what agents leave for the user to answer later without
 * blocking their chat. Items live on the owner chat's environment in `fork.sqlite`.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const FORK_PENDING_WS_METHODS = {
  subscribe: "fork.pending.subscribe",
  subscribeItem: "fork.pending.subscribeItem",
  dispatch: "fork.pending.dispatch",
} as const;

export const PENDING_TITLE_MAX_LENGTH = 200;
export const PENDING_TEXT_MAX_LENGTH = 2000;
export const PENDING_CONTEXT_MAX_LENGTH = 20_000;
export const PENDING_OPTIONS_MAX = 9;
export const PENDING_LINKS_MAX = 20;
/** Done items the list shows, newest first; older ones stay stored and listable by agents. */
export const PENDING_DONE_SHOWN = 100;
/** The answer label of an item the user closed as no longer needed. */
export const PENDING_DISMISSED_LABEL = "No longer needed";

export const PendingItemKind = Schema.Literals(["decision", "todo"]);
export type PendingItemKind = typeof PendingItemKind.Type;

export const PendingItemPriority = Schema.Literals(["high", "normal", "low"]);
export type PendingItemPriority = typeof PendingItemPriority.Type;

export const PendingItemState = Schema.Literals(["open", "done"]);
export type PendingItemState = typeof PendingItemState.Type;

export const PendingItemOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  description: Schema.NullOr(Schema.String),
  recommended: Schema.Boolean,
});
export type PendingItemOption = typeof PendingItemOption.Type;

export const PendingItemLink = Schema.Struct({ label: Schema.String, url: Schema.String });
export type PendingItemLink = typeof PendingItemLink.Type;

/** What the user sent: a chosen option (null for "Something else" or a free answer) and a note. */
export const PendingItemAnswer = Schema.Struct({
  at: IsoDateTime,
  optionId: Schema.NullOr(Schema.String),
  label: Schema.NullOr(Schema.String),
  text: Schema.NullOr(Schema.String),
});
export type PendingItemAnswer = typeof PendingItemAnswer.Type;

/** An agent may offer an option with the same label; a dismissal has no option. */
export const isPendingDismissal = (answer: PendingItemAnswer | null): boolean =>
  answer !== null && answer.optionId === null && answer.label === PENDING_DISMISSED_LABEL;

/** The short row lists and counters read; the detail adds the content. */
export const PendingItemRow = Schema.Struct({
  id: Schema.String,
  projectId: ProjectId,
  ownerThreadId: ThreadId,
  ticketKey: Schema.NullOr(Schema.String),
  title: Schema.String,
  kind: PendingItemKind,
  priority: PendingItemPriority,
  state: PendingItemState,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  /** Rises whenever the agent or a state change alters the item. */
  version: Schema.Int,
  /** The newest message on the item is the agent's, so the user has a reply to read. */
  replied: Schema.Boolean,
});
export type PendingItemRow = typeof PendingItemRow.Type;

export const PendingItemMessage = Schema.Struct({
  id: Schema.String,
  from: Schema.Literals(["user", "agent"]),
  text: Schema.String,
  at: IsoDateTime,
});
export type PendingItemMessage = typeof PendingItemMessage.Type;

export const PendingItemDetail = Schema.Struct({
  ...PendingItemRow.fields,
  question: Schema.NullOr(Schema.String),
  recommendation: Schema.NullOr(Schema.String),
  /** Markdown. */
  context: Schema.NullOr(Schema.String),
  options: Schema.Array(PendingItemOption),
  links: Schema.Array(PendingItemLink),
  answer: Schema.NullOr(PendingItemAnswer),
  /** What the agent did with the answer. */
  outcome: Schema.NullOr(Schema.String),
  sourceRunId: Schema.NullOr(Schema.String),
  sourceMessageId: Schema.NullOr(Schema.String),
  lastMessageId: Schema.NullOr(Schema.String),
  messages: Schema.Array(PendingItemMessage),
});
export type PendingItemDetail = typeof PendingItemDetail.Type;

/** Every open item, plus the most recent done ones. */
export const PendingItemsSnapshot = Schema.Struct({ items: Schema.Array(PendingItemRow) });
export type PendingItemsSnapshot = typeof PendingItemsSnapshot.Type;

export const PendingAnswerInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  /** The version the user answered; a newer item refuses the whole send. */
  version: Schema.Int,
  /** A listed option's id; omitted for "Something else" or an item without options. */
  optionId: Schema.optional(TrimmedNonEmptyString),
  text: Schema.optional(Schema.String.check(Schema.isMaxLength(PENDING_TEXT_MAX_LENGTH))),
});
export type PendingAnswerInput = typeof PendingAnswerInput.Type;

const command = <Type extends string, Fields extends Schema.Struct.Fields>(
  type: Type,
  fields: Fields,
) => Schema.Struct({ type: Schema.Literal(type), ...fields });

export const PendingCommand = Schema.Union([
  /** Checks every answer first, then sends one message per owner chat and marks them done. */
  command("answer", { answers: Schema.Array(PendingAnswerInput).check(Schema.isMinLength(1)) }),
  /** Sends the user's question to the owner chat; the item stays open. */
  command("ask", {
    id: TrimmedNonEmptyString,
    text: TrimmedNonEmptyString.check(Schema.isMaxLength(PENDING_TEXT_MAX_LENGTH)),
  }),
  /** Closes an open item as no longer needed and tells its chat; it closes even when the chat is unreachable. */
  command("dismiss", { id: TrimmedNonEmptyString, version: Schema.Int }),
  command("reopen", { id: TrimmedNonEmptyString }),
  command("priority.set", { id: TrimmedNonEmptyString, priority: PendingItemPriority }),
]);
export type PendingCommand = typeof PendingCommand.Type;

export const PendingCommandResult = Schema.Struct({
  /** Items whose answer or question reached their chat. */
  sent: Schema.Int,
  /** Chats a message could not reach; their items stay open. */
  failed: Schema.Array(Schema.Struct({ ownerThreadId: ThreadId, reason: Schema.String })),
});
export type PendingCommandResult = typeof PendingCommandResult.Type;

export const PendingErrorCode = Schema.Literals(["not-found", "invalid", "changed", "storage"]);
export type PendingErrorCode = typeof PendingErrorCode.Type;

export class PendingError extends Schema.TaggedError<PendingError>()("PendingError", {
  code: PendingErrorCode,
  message: Schema.String,
}) {}

export const ForkPendingSubscribeRpc = Rpc.make(FORK_PENDING_WS_METHODS.subscribe, {
  payload: Schema.Struct({}),
  success: PendingItemsSnapshot,
  error: Schema.Union([PendingError, EnvironmentAuthorizationError]),
  stream: true,
});

export const ForkPendingSubscribeItemRpc = Rpc.make(FORK_PENDING_WS_METHODS.subscribeItem, {
  payload: Schema.Struct({ id: TrimmedNonEmptyString }),
  success: Schema.NullOr(PendingItemDetail),
  error: Schema.Union([PendingError, EnvironmentAuthorizationError]),
  stream: true,
});

export const ForkPendingDispatchRpc = Rpc.make(FORK_PENDING_WS_METHODS.dispatch, {
  payload: PendingCommand,
  success: PendingCommandResult,
  error: Schema.Union([PendingError, EnvironmentAuthorizationError]),
});
