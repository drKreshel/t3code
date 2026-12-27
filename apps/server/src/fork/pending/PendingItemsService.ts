/**
 * Pending items in `fork.sqlite`. Agents write through the MCP tools; the
 * Pending page reads the streams and sends answers through `dispatch`, which
 * delivers them to each owner chat as a queued user turn.
 */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isPendingDismissal,
  PENDING_DISMISSED_LABEL,
  PENDING_DONE_SHOWN,
  type PendingCommand,
  type PendingCommandResult,
  PendingError,
  type PendingErrorCode,
  PendingItemAnswer,
  type PendingItemDetail,
  type PendingItemKind,
  PendingItemLink,
  PendingItemOption,
  type PendingItemPriority,
  type PendingItemRow,
  type PendingItemsSnapshot,
  type PendingItemState,
} from "@t3tools/contracts/forkPending";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ForkDatabase from "../ForkDatabase.ts";
import {
  type AnsweredItem,
  answersMessage,
  decideMatch,
  dismissMessage,
  type MatchCandidate,
  normalizeOptions,
  normalizeTicketKey,
  type OptionInput,
  questionMessage,
  titleKeyOf,
} from "./pendingLogic.ts";

export interface PendingUpsertInput {
  readonly id?: string | undefined;
  readonly createNew?: boolean | undefined;
  readonly reopen?: boolean | undefined;
  readonly projectId: ProjectId;
  readonly ownerThreadId: ThreadId;
  /** The caller named the owner; an update moves the item to it. */
  readonly ownerExplicit: boolean;
  readonly ticketKey?: string | undefined;
  readonly title: string;
  readonly kind?: PendingItemKind | undefined;
  readonly priority?: PendingItemPriority | undefined;
  readonly question?: string | undefined;
  readonly recommendation?: string | undefined;
  readonly context?: string | undefined;
  readonly options?: ReadonlyArray<OptionInput> | undefined;
  readonly links?: ReadonlyArray<PendingItemLink> | undefined;
  /** The caller's active turn, recorded as where an item started or was last updated. */
  readonly runId: string | null;
  readonly messageId: string | null;
  /** The chat that called; its turn is the item's source only when it is the owner. */
  readonly callerThreadId: ThreadId;
}

export type PendingUpsertResult =
  | { readonly result: "created" | "updated"; readonly item: PendingItemRow }
  | {
      readonly result: "ambiguous";
      readonly candidates: ReadonlyArray<Pick<MatchCandidate, "id" | "title" | "state">>;
    };

export interface PendingListFilter {
  readonly ticketKey?: string | undefined;
  readonly ownerThreadId?: ThreadId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly state: PendingItemState | "all";
  readonly query?: string | undefined;
  readonly limit: number;
}

export class PendingItemsService extends Context.Service<
  PendingItemsService,
  {
    readonly snapshot: Effect.Effect<PendingItemsSnapshot, PendingError>;
    readonly stream: Stream.Stream<PendingItemsSnapshot, PendingError>;
    readonly get: (id: string) => Effect.Effect<PendingItemDetail | null, PendingError>;
    readonly itemStream: (id: string) => Stream.Stream<PendingItemDetail | null, PendingError>;
    readonly list: (
      filter: PendingListFilter,
    ) => Effect.Effect<ReadonlyArray<PendingItemRow>, PendingError>;
    readonly upsert: (
      input: PendingUpsertInput,
    ) => Effect.Effect<PendingUpsertResult, PendingError>;
    /** The agent answers the user's question on an item; it stays open. */
    readonly reply: (input: {
      readonly id: string;
      readonly text: string;
      readonly messageId: string | null;
    }) => Effect.Effect<PendingItemRow, PendingError>;
    /** Sets done and the outcome; on an answered item, writes only the outcome. */
    readonly close: (input: {
      readonly id: string;
      readonly outcome?: string | undefined;
      readonly messageId: string | null;
    }) => Effect.Effect<PendingItemRow, PendingError>;
    /** The user's commands from the Pending page and the composer banner. */
    readonly dispatch: (
      command: PendingCommand,
    ) => Effect.Effect<PendingCommandResult, PendingError>;
  }
>()("t3/fork/pending/PendingItemsService") {}

interface ItemRow {
  readonly id: string;
  readonly project_id: string;
  readonly owner_thread_id: string;
  readonly ticket_key: string | null;
  readonly title: string;
  readonly title_key: string;
  readonly kind: PendingItemKind;
  readonly priority: PendingItemPriority;
  readonly question: string | null;
  readonly recommendation: string | null;
  readonly context: string | null;
  readonly options: string;
  readonly links: string;
  readonly state: PendingItemState;
  readonly answer: string | null;
  readonly outcome: string | null;
  readonly source_run_id: string | null;
  readonly source_message_id: string | null;
  readonly last_message_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly version: number;
  /** 1 when the newest message is the agent's; null without messages. */
  readonly replied: number | null;
}

const REPLIED_COLUMN = `(SELECT sender = 'agent' FROM fork_pending_item_messages m
  WHERE m.item_id = fork_pending_items.id ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) AS replied`;
const ROW_COLUMNS = `id, project_id, owner_thread_id, ticket_key, title, title_key, kind, priority,
  state, created_at, updated_at, version, ${REPLIED_COLUMN}`;

const toRow = (row: Pick<ItemRow, keyof PendingItemRowSource>): PendingItemRow => ({
  id: row.id,
  projectId: ProjectId.make(row.project_id),
  ownerThreadId: ThreadId.make(row.owner_thread_id),
  ticketKey: row.ticket_key,
  title: row.title,
  kind: row.kind,
  priority: row.priority,
  state: row.state,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  version: row.version,
  replied: row.replied === 1,
});
type PendingItemRowSource = Pick<
  ItemRow,
  | "id"
  | "project_id"
  | "owner_thread_id"
  | "ticket_key"
  | "title"
  | "kind"
  | "priority"
  | "state"
  | "created_at"
  | "updated_at"
  | "version"
  | "replied"
>;

const encodeOptions = Schema.encodeSync(Schema.fromJsonString(Schema.Array(PendingItemOption)));
const encodeLinks = Schema.encodeSync(Schema.fromJsonString(Schema.Array(PendingItemLink)));
const encodeAnswer = Schema.encodeSync(Schema.fromJsonString(PendingItemAnswer));

const parseJson = <A>(text: string | null, fallback: A): A => {
  if (text === null) return fallback;
  try {
    return JSON.parse(text) as A;
  } catch {
    return fallback;
  }
};

const fail = (code: PendingErrorCode, message: string) =>
  Effect.fail(new PendingError({ code, message }));

const toPendingError = (error: unknown): PendingError =>
  typeof error === "object" &&
  error !== null &&
  (error as { readonly _tag?: unknown })._tag === "PendingError"
    ? (error as PendingError)
    : new PendingError({
        code: "storage",
        message: error instanceof Error ? error.message : String(error),
      });

const reasonOf = (error: unknown): string => {
  if (typeof error === "object" && error !== null) {
    const { message, _tag } = error as { readonly message?: unknown; readonly _tag?: unknown };
    if (typeof message === "string" && message.length > 0) return message;
    if (typeof _tag === "string") return _tag;
  }
  return String(error);
};

const textOrNull = (text: string | undefined) => {
  const trimmed = text?.trim();
  return trimmed ? trimmed : null;
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const changes = yield* PubSub.unbounded<ReadonlyArray<string>>();
  const writeLock = yield* Semaphore.make(1);
  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const loadSnapshot = Effect.gen(function* () {
    const open = yield* sql<PendingItemRowSource>`
        SELECT ${sql.literal(ROW_COLUMNS)} FROM fork_pending_items WHERE state = 'open'
        ORDER BY created_at`;
    const done = yield* sql<PendingItemRowSource>`
        SELECT ${sql.literal(ROW_COLUMNS)} FROM fork_pending_items WHERE state = 'done'
        ORDER BY updated_at DESC LIMIT ${PENDING_DONE_SHOWN}`;
    return { items: [...open, ...done].map(toRow) } satisfies PendingItemsSnapshot;
  }).pipe(Effect.mapError(toPendingError), Effect.withSpan("PendingItemsService.snapshot"));

  const findRow = (id: string) =>
    sql<ItemRow>`SELECT *, ${sql.literal(REPLIED_COLUMN)} FROM fork_pending_items WHERE id = ${id}`.pipe(
      Effect.map((rows) => rows[0] ?? null),
    );

  const requireRow = Effect.fn("PendingItemsService.requireRow")(function* (id: string) {
    const row = yield* findRow(id);
    if (row === null) return yield* fail("not-found", `Pending item ${id} does not exist.`);
    return row;
  });

  const get = Effect.fn("PendingItemsService.get")(function* (id: string) {
    const row = yield* findRow(id);
    if (row === null) return null;
    const messages = yield* sql<{
      readonly id: string;
      readonly sender: "user" | "agent";
      readonly text: string;
      readonly created_at: string;
    }>`SELECT id, sender, text, created_at FROM fork_pending_item_messages
        WHERE item_id = ${id} ORDER BY created_at, rowid`;
    return {
      ...toRow(row),
      question: row.question,
      recommendation: row.recommendation,
      context: row.context,
      options: parseJson<PendingItemOption[]>(row.options, []),
      links: parseJson<PendingItemLink[]>(row.links, []),
      answer: parseJson<PendingItemAnswer | null>(row.answer, null),
      outcome: row.outcome,
      sourceRunId: row.source_run_id,
      sourceMessageId: row.source_message_id,
      lastMessageId: row.last_message_id,
      messages: messages.map((message) => ({
        id: message.id,
        from: message.sender,
        text: message.text,
        at: message.created_at,
      })),
    } satisfies PendingItemDetail;
  }, Effect.mapError(toPendingError));

  const list = Effect.fn("PendingItemsService.list")(function* (filter: PendingListFilter) {
    const ticketKey = normalizeTicketKey(filter.ticketKey);
    const conditions = [
      filter.state === "all" ? null : sql`state = ${filter.state}`,
      ticketKey === null ? null : sql`ticket_key = ${ticketKey}`,
      filter.ownerThreadId === undefined ? null : sql`owner_thread_id = ${filter.ownerThreadId}`,
      filter.projectId === undefined ? null : sql`project_id = ${filter.projectId}`,
      filter.query?.trim() ? sql`title_key LIKE ${`%${titleKeyOf(filter.query)}%`}` : null,
    ].filter((condition) => condition !== null);
    const rows = yield* sql<PendingItemRowSource>`
        SELECT ${sql.literal(ROW_COLUMNS)} FROM fork_pending_items
        ${conditions.length === 0 ? sql`` : sql`WHERE ${sql.and(conditions)}`}
        ORDER BY state DESC, updated_at DESC LIMIT ${filter.limit}`;
    return rows.map(toRow);
  }, Effect.mapError(toPendingError));

  const publish = (ids: ReadonlyArray<string>) => PubSub.publish(changes, ids);

  /** Runs a write in one transaction, then tells subscribers which items changed. */
  const transact = <A, E>(
    effect: Effect.Effect<{ readonly value: A; readonly changed: ReadonlyArray<string> }, E>,
  ) =>
    sql.withTransaction(effect).pipe(
      Effect.mapError(toPendingError),
      Effect.tap(({ changed }) => (changed.length > 0 ? publish(changed) : Effect.void)),
      Effect.map(({ value }) => value),
    );

  const write = <A, E>(
    effect: Effect.Effect<{ readonly value: A; readonly changed: ReadonlyArray<string> }, E>,
  ) => writeLock.withPermits(1)(transact(effect));

  const nextId = sql<{ readonly n: number }>`
      SELECT COALESCE(MAX(CAST(SUBSTR(id, 3) AS INTEGER)), 0) + 1 AS n FROM fork_pending_items`.pipe(
    Effect.map((rows) => `P-${rows[0]?.n ?? 1}`),
  );

  const scopeOf = Effect.fn("PendingItemsService.scopeOf")(function* (
    ticketKey: string | null,
    ownerThreadId: ThreadId,
  ) {
    const rows =
      ticketKey === null
        ? yield* sql<{ id: string; title: string; title_key: string; state: PendingItemState }>`
            SELECT id, title, title_key, state FROM fork_pending_items
            WHERE owner_thread_id = ${ownerThreadId} ORDER BY created_at`
        : yield* sql<{ id: string; title: string; title_key: string; state: PendingItemState }>`
            SELECT id, title, title_key, state FROM fork_pending_items
            WHERE ticket_key = ${ticketKey} ORDER BY created_at`;
    return rows.map((row): MatchCandidate => ({
      id: row.id,
      title: row.title,
      titleKey: row.title_key,
      state: row.state,
    }));
  });

  const checkedOptions = (options: ReadonlyArray<OptionInput> | undefined) => {
    if (options === undefined) return Effect.succeed<string | undefined>(undefined);
    const normalized = normalizeOptions(options);
    return normalized.ok
      ? Effect.succeed(encodeOptions(normalized.options))
      : fail("invalid", normalized.message);
  };

  const isUniqueViolation = (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    (error as { readonly reason?: { readonly _tag?: unknown } }).reason?._tag === "UniqueViolation";

  const openConflict = (error: unknown) =>
    isUniqueViolation(error)
      ? new PendingError({
          code: "invalid",
          message:
            "Another open item in the same ticket (or chat) has this title. Update that item instead.",
        })
      : toPendingError(error);

  const upsert = (input: PendingUpsertInput) =>
    write<PendingUpsertResult, unknown>(
      Effect.gen(function* () {
        const now = yield* nowIso;
        const ticketKey = normalizeTicketKey(input.ticketKey);
        const titleKey = titleKeyOf(input.title);
        if (titleKey === "") return yield* fail("invalid", "Give the item a title with words.");
        const options = yield* checkedOptions(input.options);
        const links = input.links === undefined ? undefined : encodeLinks(input.links);
        // "Open chat" searches the owner's history, so a sub-agent's turn is no source.
        const ownTurn = input.callerThreadId === input.ownerThreadId;
        const sourceRunId = ownTurn ? input.runId : null;
        const sourceMessageId = ownTurn ? input.messageId : null;

        let targetId: string | null = null;
        if (input.id !== undefined) {
          const existing = yield* requireRow(input.id);
          if (existing.state === "done" && input.reopen !== true) {
            const answered = parseJson<PendingItemAnswer | null>(existing.answer, null);
            const how =
              answered === null
                ? ""
                : isPendingDismissal(answered)
                  ? " and the user marked it no longer needed"
                  : " and the user answered it";
            return yield* fail(
              "invalid",
              `${existing.id} is done${how}. Pass reopen: true only when the user's answer no longer applies; to record what you did, use close_pending_item.`,
            );
          }
          targetId = existing.id;
        } else {
          const decision = decideMatch(
            titleKey,
            yield* scopeOf(ticketKey, input.ownerThreadId),
            input.createNew === true,
          );
          if (decision.type === "ambiguous")
            return {
              value: {
                result: "ambiguous",
                candidates: decision.candidates.map(({ id, title, state }) => ({
                  id,
                  title,
                  state,
                })),
              } satisfies PendingUpsertResult,
              changed: [],
            };
          if (decision.type === "update") targetId = decision.id;
        }

        if (targetId === null) {
          const id = yield* nextId;
          yield* sql`
              INSERT INTO fork_pending_items (id, project_id, owner_thread_id, ticket_key, title,
                title_key, kind, priority, question, recommendation, context, options, links, state,
                source_run_id, source_message_id, last_message_id, created_at, updated_at, version)
              VALUES (${id}, ${input.projectId}, ${input.ownerThreadId}, ${ticketKey}, ${input.title},
                ${titleKey}, ${input.kind ?? "decision"}, ${input.priority ?? "normal"},
                ${textOrNull(input.question)}, ${textOrNull(input.recommendation)},
                ${textOrNull(input.context)}, ${options ?? "[]"}, ${links ?? "[]"}, 'open',
                ${sourceRunId}, ${sourceMessageId}, ${input.messageId}, ${now}, ${now}, 1)`.pipe(
            Effect.mapError(openConflict),
          );
          const created = yield* requireRow(id);
          return {
            value: { result: "created", item: toRow(created) } satisfies PendingUpsertResult,
            changed: [id],
          };
        }

        const sets = [
          sql`title = ${input.title}`,
          sql`title_key = ${titleKey}`,
          sql`updated_at = ${now}`,
          sql`version = version + 1`,
          input.ownerExplicit ? sql`owner_thread_id = ${input.ownerThreadId}` : null,
          input.ownerExplicit ? sql`project_id = ${input.projectId}` : null,
          // A move to another chat leaves the old source behind; SET reads the old owner.
          input.ownerExplicit
            ? sql`source_run_id = CASE WHEN owner_thread_id = ${input.ownerThreadId}
                THEN source_run_id ELSE ${sourceRunId} END`
            : null,
          input.ownerExplicit
            ? sql`source_message_id = CASE WHEN owner_thread_id = ${input.ownerThreadId}
                THEN source_message_id ELSE ${sourceMessageId} END`
            : null,
          input.ticketKey === undefined ? null : sql`ticket_key = ${ticketKey}`,
          input.kind === undefined ? null : sql`kind = ${input.kind}`,
          input.priority === undefined ? null : sql`priority = ${input.priority}`,
          input.question === undefined ? null : sql`question = ${textOrNull(input.question)}`,
          input.recommendation === undefined
            ? null
            : sql`recommendation = ${textOrNull(input.recommendation)}`,
          input.context === undefined ? null : sql`context = ${textOrNull(input.context)}`,
          options === undefined ? null : sql`options = ${options}`,
          links === undefined ? null : sql`links = ${links}`,
          // A reopened item waits for a new answer; the old one and its outcome no longer apply.
          input.reopen === true ? sql`state = 'open', answer = NULL, outcome = NULL` : null,
          input.messageId === null ? null : sql`last_message_id = ${input.messageId}`,
        ].filter((set) => set !== null);
        yield* sql`UPDATE fork_pending_items SET ${sql.csv(sets)} WHERE id = ${targetId}`.pipe(
          Effect.mapError(openConflict),
        );
        const updated = yield* requireRow(targetId);
        return {
          value: { result: "updated", item: toRow(updated) } satisfies PendingUpsertResult,
          changed: [targetId],
        };
      }),
    );

  const addMessage = (itemId: string, sender: "user" | "agent", text: string, at: string) =>
    Effect.flatMap(
      random.uuidV4(),
      (id) =>
        sql`INSERT INTO fork_pending_item_messages (id, item_id, sender, text, created_at)
            VALUES (${id}, ${itemId}, ${sender}, ${text}, ${at})`,
    );

  const reply: PendingItemsService["Service"]["reply"] = (input) =>
    write(
      Effect.gen(function* () {
        const row = yield* requireRow(input.id);
        const now = yield* nowIso;
        yield* addMessage(row.id, "agent", input.text, now);
        yield* sql`UPDATE fork_pending_items SET updated_at = ${now}, version = version + 1,
            last_message_id = COALESCE(${input.messageId}, last_message_id) WHERE id = ${row.id}`;
        return { value: toRow(yield* requireRow(row.id)), changed: [row.id] };
      }),
    );

  const close: PendingItemsService["Service"]["close"] = (input) =>
    write(
      Effect.gen(function* () {
        const row = yield* requireRow(input.id);
        const now = yield* nowIso;
        yield* sql`UPDATE fork_pending_items SET state = 'done', updated_at = ${now},
            version = version + 1,
            outcome = COALESCE(${textOrNull(input.outcome)}, outcome),
            last_message_id = COALESCE(${input.messageId}, last_message_id) WHERE id = ${row.id}`;
        return { value: toRow(yield* requireRow(row.id)), changed: [row.id] };
      }),
    );

  /** Sends one message to an owner chat as the user's next turn. */
  const send = Effect.fn("PendingItemsService.send")(function* (
    row: Pick<ItemRow, "project_id" | "owner_thread_id">,
    text: string,
  ) {
    const key = yield* random.uuidV4();
    yield* threads.sendToThread({
      projectId: ProjectId.make(row.project_id),
      commandId: CommandId.make(`pending:${key}`),
      threadId: ThreadId.make(row.owner_thread_id),
      messageId: MessageId.make(`pending:${key}`),
      text,
      attachments: [],
      // A busy chat gets it as its next turn; an idle one starts now.
      mode: "queue",
      createdBy: "user",
      creationSource: "server",
    });
  });

  // Holds the write lock from the check to the save, so a second send or an agent's
  // update cannot slip between them.
  const answerLocked = Effect.fn("PendingItemsService.answer")(function* (
    answers: Extract<PendingCommand, { type: "answer" }>["answers"],
  ) {
    if (new Set(answers.map((entry) => entry.id)).size !== answers.length)
      return yield* fail("invalid", "The same item appears twice.");
    // Every answer is checked before anything is sent, so one stale item stops the batch.
    const checked: Array<{ row: ItemRow; item: AnsweredItem }> = [];
    for (const entry of answers) {
      const row = yield* requireRow(entry.id).pipe(Effect.mapError(toPendingError));
      if (row.state !== "open") return yield* fail("invalid", `${row.id} is already done.`);
      if (row.version !== entry.version)
        return yield* fail(
          "changed",
          `${row.id} changed since you opened it. Read it again and answer again.`,
        );
      const options = parseJson<PendingItemOption[]>(row.options, []);
      const text = textOrNull(entry.text);
      const option =
        entry.optionId === undefined
          ? null
          : (options.find((candidate) => candidate.id === entry.optionId) ?? null);
      if (entry.optionId !== undefined && option === null)
        return yield* fail("invalid", `${row.id}: that option no longer exists.`);
      if (row.kind === "decision" && option === null && text === null)
        return yield* fail(
          "invalid",
          options.length > 0 ? `${row.id}: pick an option.` : `${row.id}: write your answer.`,
        );
      checked.push({
        row,
        item: {
          id: row.id,
          title: row.title,
          ticketKey: row.ticket_key,
          kind: row.kind,
          option,
          text,
        },
      });
    }
    const byOwner = Map.groupBy(checked, (entry) => entry.row.owner_thread_id);
    let sent = 0;
    const failed: Array<PendingCommandResult["failed"][number]> = [];
    for (const [ownerThreadId, group] of byOwner) {
      const delivered = yield* send(
        group[0]!.row,
        answersMessage(group.map((entry) => entry.item)),
      ).pipe(
        Effect.as(true),
        Effect.catch((error) =>
          Effect.sync(() => {
            failed.push({ ownerThreadId: ThreadId.make(ownerThreadId), reason: reasonOf(error) });
            return false;
          }),
        ),
      );
      if (!delivered) continue;
      yield* transact(
        Effect.gen(function* () {
          const now = yield* nowIso;
          for (const { row, item } of group) {
            const saved: PendingItemAnswer = {
              at: now,
              optionId: item.option?.id ?? null,
              label: item.kind === "todo" ? "Done" : (item.option?.label ?? null),
              text: item.text,
            };
            yield* sql`UPDATE fork_pending_items SET state = 'done', answer = ${encodeAnswer(saved)}, outcome = NULL,
                updated_at = ${now}, version = version + 1 WHERE id = ${row.id}`;
          }
          return { value: undefined, changed: group.map(({ row }) => row.id) };
        }),
      );
      sent += group.length;
    }
    return { sent, failed } satisfies PendingCommandResult;
  });
  const answer = (answers: Extract<PendingCommand, { type: "answer" }>["answers"]) =>
    writeLock.withPermits(1)(answerLocked(answers));

  const ask = Effect.fn("PendingItemsService.ask")(function* (id: string, text: string) {
    const row = yield* requireRow(id).pipe(Effect.mapError(toPendingError));
    const reached = yield* send(
      row,
      questionMessage({ ...row, ticketKey: row.ticket_key }, text),
    ).pipe(
      Effect.as(null),
      Effect.catch((error) => Effect.succeed(reasonOf(error))),
    );
    if (reached !== null)
      return {
        sent: 0,
        failed: [{ ownerThreadId: ThreadId.make(row.owner_thread_id), reason: reached }],
      } satisfies PendingCommandResult;
    yield* write(
      Effect.gen(function* () {
        const now = yield* nowIso;
        yield* addMessage(row.id, "user", text, now);
        yield* sql`UPDATE fork_pending_items SET updated_at = ${now} WHERE id = ${row.id}`;
        return { value: undefined, changed: [row.id] };
      }),
    );
    return { sent: 1, failed: [] } satisfies PendingCommandResult;
  });

  // Closes first, so an archived or unreachable chat cannot keep the item open. Only the
  // check and the save hold the write lock; the notice can wait on a worktree restore.
  const dismiss = Effect.fn("PendingItemsService.dismiss")(function* (id: string, version: number) {
    const row = yield* writeLock.withPermits(1)(closeAsDismissed(id, version));
    if (row === null) return { sent: 0, failed: [] } satisfies PendingCommandResult;
    const unreachable = yield* send(
      row,
      dismissMessage({ ...row, ticketKey: row.ticket_key }),
    ).pipe(
      Effect.as(null),
      Effect.catch((error) => Effect.succeed(reasonOf(error))),
    );
    return (
      unreachable === null
        ? { sent: 1, failed: [] }
        : {
            sent: 0,
            failed: [{ ownerThreadId: ThreadId.make(row.owner_thread_id), reason: unreachable }],
          }
    ) satisfies PendingCommandResult;
  });

  /** The row it closed, or null when it was already done. */
  const closeAsDismissed = Effect.fn("PendingItemsService.closeAsDismissed")(function* (
    id: string,
    version: number,
  ) {
    const row = yield* requireRow(id).pipe(Effect.mapError(toPendingError));
    if (row.state !== "open") return null;
    if (row.version !== version)
      return yield* fail(
        "changed",
        `${row.id} changed since you opened it. Read it again before you close it.`,
      );
    yield* transact(
      Effect.gen(function* () {
        const now = yield* nowIso;
        const saved: PendingItemAnswer = {
          at: now,
          optionId: null,
          label: PENDING_DISMISSED_LABEL,
          text: null,
        };
        yield* sql`UPDATE fork_pending_items SET state = 'done', answer = ${encodeAnswer(saved)},
            outcome = NULL, updated_at = ${now}, version = version + 1 WHERE id = ${row.id}`;
        return { value: undefined, changed: [row.id] };
      }),
    );
    return row;
  });

  // A command the server received runs to the end even if the socket drops: a send
  // without its save (or a save without its notice) would leave the chat and the item apart.
  const dispatch: PendingItemsService["Service"]["dispatch"] = (command) =>
    Effect.uninterruptible(dispatchCommand(command));

  const dispatchCommand: PendingItemsService["Service"]["dispatch"] = (command) => {
    switch (command.type) {
      case "answer":
        return answer(command.answers);
      case "ask":
        return ask(command.id, command.text);
      case "dismiss":
        return dismiss(command.id, command.version);
      case "reopen":
        return write(
          Effect.gen(function* () {
            const row = yield* requireRow(command.id);
            if (row.state === "open") return { value: { sent: 0, failed: [] }, changed: [] };
            const now = yield* nowIso;
            yield* sql`UPDATE fork_pending_items SET state = 'open', answer = NULL, outcome = NULL,
                updated_at = ${now},
                version = version + 1 WHERE id = ${row.id}`.pipe(Effect.mapError(openConflict));
            return { value: { sent: 0, failed: [] }, changed: [row.id] };
          }),
        );
      case "priority.set":
        return write(
          Effect.gen(function* () {
            const row = yield* requireRow(command.id);
            const now = yield* nowIso;
            // The user's own change: the version stays, so a draft answer still sends.
            yield* sql`UPDATE fork_pending_items SET priority = ${command.priority},
                updated_at = ${now} WHERE id = ${row.id}`;
            return { value: { sent: 0, failed: [] }, changed: [row.id] };
          }),
        );
    }
  };

  // One-slot sliding mailboxes: each emission is the whole state, so a slow
  // socket skipping intermediate ones is safe.
  const stream = Stream.callback<PendingItemsSnapshot, PendingError>(
    (mailbox) =>
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        Queue.offerUnsafe(mailbox, yield* loadSnapshot);
        yield* Stream.fromSubscription(subscription).pipe(
          Stream.runForEach(() =>
            loadSnapshot.pipe(
              Effect.matchEffect({
                onFailure: (error) => Queue.fail(mailbox, error),
                onSuccess: (snapshot) => Effect.sync(() => Queue.offerUnsafe(mailbox, snapshot)),
              }),
            ),
          ),
          Effect.forkScoped,
        );
      }),
    { bufferSize: 1, strategy: "sliding" },
  );

  const itemStream = (id: string) =>
    Stream.callback<PendingItemDetail | null, PendingError>(
      (mailbox) =>
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          Queue.offerUnsafe(mailbox, yield* get(id));
          yield* Stream.fromSubscription(subscription).pipe(
            Stream.filter((changed) => changed.includes(id)),
            Stream.runForEach(() =>
              get(id).pipe(
                Effect.matchEffect({
                  onFailure: (error) => Queue.fail(mailbox, error),
                  onSuccess: (detail) => Effect.sync(() => Queue.offerUnsafe(mailbox, detail)),
                }),
              ),
            ),
            Effect.forkScoped,
          );
        }),
      { bufferSize: 1, strategy: "sliding" },
    );

  return PendingItemsService.of({
    snapshot: loadSnapshot,
    stream,
    get,
    itemStream,
    list,
    upsert,
    reply,
    close,
    dispatch,
  });
});

/** Uses its own `fork.sqlite` client; the runtime's main database is not visible here. */
export const layer = Layer.effect(PendingItemsService, make).pipe(
  Layer.provide(ForkDatabase.layer),
);

/** In-memory variant for tests; the caller provides ThreadManagementService. */
export const layerMemory = Layer.effect(PendingItemsService, make).pipe(
  Layer.provide(ForkDatabase.ForkDatabaseMemory),
  Layer.provide(NodeCrypto.layer),
);
