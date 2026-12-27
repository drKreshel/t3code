import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PendingError, type PendingItemRow } from "@t3tools/contracts/forkPending";
import {
  linkOriginIsFenced,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { PendingItemsService } from "../pending/PendingItemsService.ts";
import { PendingToolkit } from "./pendingTools.ts";

const failure = (code: PendingError["code"], message: string) =>
  new PendingError({ code, message });

const LIST_LIMIT = 50;
/** How far up its parents a sub-agent may hand an item. */
const MAX_OWNER_DEPTH = 8;

const toLine = (item: PendingItemRow) => ({
  id: item.id,
  title: item.title,
  state: item.state,
  priority: item.priority,
  kind: item.kind,
  ticket: item.ticketKey,
  ownerThreadId: item.ownerThreadId,
  updatedAt: item.updatedAt,
});

const make = Effect.gen(function* () {
  // Optional like the WebSocket handlers, so runtimes without fork services still build.
  const service = yield* Effect.serviceOption(PendingItemsService);
  const threads = yield* ThreadManagementService.ThreadManagementService;

  const withService = <A>(
    use: (pending: PendingItemsService["Service"]) => Effect.Effect<A, PendingError>,
  ) =>
    Option.match(service, {
      onNone: () =>
        Effect.fail(failure("storage", "Pending items are not available on this server.")),
      onSome: use,
    });

  const shellOf = (threadId: ThreadId) =>
    threads
      .getThreadShell(threadId)
      .pipe(Effect.mapError(() => failure("storage", "Could not read the chat.")));

  /** The calling chat's shell, and the message that started its current turn. */
  const caller = Effect.gen(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
      Effect.flatMap((context) =>
        McpInvocationContext.requireThreadScope(context, "Pending items"),
      ),
      Effect.mapError(() =>
        failure("invalid", "Pending items require an agent running in a T3 thread."),
      ),
    );
    const shell = yield* shellOf(scope.thread.threadId);
    if (shell === null) return yield* failure("not-found", "This chat was not found.");
    const runId = shell.activeRunId;
    const messageId =
      runId === null
        ? null
        : yield* threads
            .getProjectThreadRecords({ projectId: shell.projectId, threadId: shell.id }, ["runs"], {
              runIds: [runId],
            })
            .pipe(
              Effect.map((records) => records.runs[0]?.userMessageId ?? null),
              Effect.orElseSucceed(() => null),
            );
    return { shell, runId, messageId };
  });

  /** This chat, or one of its parents when a sub-agent names it. */
  const resolveOwner = Effect.fn("pendingHandlers.resolveOwner")(function* (
    shell: OrchestrationV2ThreadShell,
    requested: string | undefined,
  ) {
    if (requested === undefined || requested === shell.id) return shell;
    let current = shell;
    for (let depth = 0; depth < MAX_OWNER_DEPTH; depth += 1) {
      const parentId = current.lineage.parentThreadId;
      if (parentId === null) break;
      const parent = yield* shellOf(parentId);
      if (parent === null) break;
      if (parent.id === requested) return parent;
      current = parent;
    }
    return yield* failure("invalid", "ownerThreadId must be this chat or one of its parent chats.");
  });

  const parentIds = Effect.fn("pendingHandlers.parentIds")(function* (
    shell: OrchestrationV2ThreadShell,
  ) {
    const ids: string[] = [];
    let current = shell;
    for (let depth = 0; depth < MAX_OWNER_DEPTH; depth += 1) {
      const parentId = current.lineage.parentThreadId;
      if (parentId === null) break;
      ids.push(parentId);
      const parent = yield* shellOf(parentId);
      if (parent === null) break;
      current = parent;
    }
    return ids;
  });

  /**
   * An item changes by id only from its owner chat, that chat's parents or sub-agents, or any
   * chat when it belongs to a ticket, since a ticket's chats share its items. A chat a link
   * started below full access changes only items of chats that link started (`assertSameLink`).
   */
  const assertMayChange = Effect.fn("pendingHandlers.assertMayChange")(function* (
    shell: OrchestrationV2ThreadShell,
    id: string,
  ) {
    const item = yield* withService((pending) => pending.get(id));
    if (item === null) return yield* failure("not-found", `Pending item ${id} does not exist.`);
    const owner = yield* shellOf(item.ownerThreadId);
    const fence =
      shell.linkOrigin !== undefined && linkOriginIsFenced(shell.linkOrigin)
        ? shell.linkOrigin
        : undefined;
    if (fence !== undefined && owner?.linkOrigin?.sessionId !== fence.sessionId)
      return yield* failure(
        "invalid",
        `${id} belongs to a chat outside ${fence.label}'s link. This chat may change only items of chats that link started.`,
      );
    if (item.ticketKey !== null || item.ownerThreadId === shell.id) return;
    if ((yield* parentIds(shell)).includes(item.ownerThreadId)) return;
    if (owner !== null && (yield* parentIds(owner)).includes(shell.id)) return;
    return yield* failure(
      "invalid",
      `${id} belongs to another chat. Change only items this chat, its parent, or its sub-agents own.`,
    );
  });

  return {
    upsert_pending_item: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { shell, runId, messageId } = yield* caller;
        if (input.id !== undefined) yield* assertMayChange(shell, input.id);
        const owner = yield* resolveOwner(shell, input.ownerThreadId);
        const result = yield* withService((pending) =>
          pending.upsert({
            id: input.id,
            createNew: input.createNew,
            reopen: input.reopen,
            projectId: ProjectId.make(owner.projectId),
            ownerThreadId: ThreadId.make(owner.id),
            ownerExplicit: input.ownerThreadId !== undefined,
            ticketKey: input.ticket,
            title: input.title,
            kind: input.kind,
            priority: input.priority,
            question: input.question,
            recommendation: input.recommendation,
            context: input.context,
            options: input.options,
            links: input.links,
            runId,
            messageId,
            callerThreadId: shell.id,
          }),
        );
        return result.result === "ambiguous"
          ? { result: result.result, candidates: result.candidates }
          : { result: result.result, item: toLine(result.item) };
      }),
    ),
    list_pending_items: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        const items = yield* withService((pending) =>
          pending.list({
            ticketKey: input.ticket,
            ownerThreadId:
              input.ownerThreadId === undefined ? undefined : ThreadId.make(input.ownerThreadId),
            projectId: input.projectId === undefined ? undefined : ProjectId.make(input.projectId),
            state: input.state ?? "open",
            query: input.query,
            limit: LIST_LIMIT,
          }),
        );
        return { items: items.map(toLine) };
      }),
    ),
    reply_pending_item: McpToolAccess.actsAsCaller(({ id, text }) =>
      Effect.gen(function* () {
        const { shell, messageId } = yield* caller;
        yield* assertMayChange(shell, id);
        return toLine(yield* withService((pending) => pending.reply({ id, text, messageId })));
      }),
    ),
    close_pending_item: McpToolAccess.actsAsCaller(({ id, outcome }) =>
      Effect.gen(function* () {
        const { shell, messageId } = yield* caller;
        yield* assertMayChange(shell, id);
        return toLine(yield* withService((pending) => pending.close({ id, outcome, messageId })));
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof PendingToolkit.tools>;
});

export const PendingToolkitHandlersLive = McpToolAccess.toLayer(PendingToolkit, make);
