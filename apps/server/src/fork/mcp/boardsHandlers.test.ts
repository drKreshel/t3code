import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type * as Tool from "effect/ai/Tool";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { BoardsService, layerMemory } from "../boards/BoardsService.ts";
import { BoardsToolkitHandlersLive } from "./boardsHandlers.ts";
import { BoardsToolkit } from "./boardsTools.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const THREAD_ID = ThreadId.make("thread-1");
const PROJECT_ID = ProjectId.make("project-1");
const THREAD_KEY = `${ENVIRONMENT_ID}:${THREAD_ID}`;

const invocation: McpInvocationContext.McpInvocationScope = {
  environmentId: ENVIRONMENT_ID,
  requestNamespace: "provider-session-1",
  client: undefined,
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const project = { id: PROJECT_ID, title: "Atlas" } as OrchestrationProjectShell;
// A live run in full-access/default mode, so McpToolAccess lets it act.
const liveThread = (id: ThreadId, parent: ThreadId | null) =>
  ({
    id,
    projectId: PROJECT_ID,
    title: "Plan atlas",
    providerInstanceId: ProviderInstanceId.make("codex"),
    activeRunId: RunId.make(`run-${id}`),
    runtimeMode: "full-access",
    interactionMode: "default",
    lineage: {
      parentThreadId: parent,
      relationshipToParent: parent === null ? null : "subagent",
      rootThreadId: THREAD_ID,
    },
    archivedAt: null,
    deletedAt: null,
  }) as unknown as OrchestrationV2ThreadShell;
const thread = liveThread(THREAD_ID, null);
// THREAD_ID delegated CHILD_ID, which delegated GRANDCHILD_ID; OTHER_ID is an unrelated chat.
const CHILD_ID = ThreadId.make("thread-child");
const GRANDCHILD_ID = ThreadId.make("thread-grandchild");
const OTHER_ID = ThreadId.make("thread-other");
const threadShells = new Map(
  [
    thread,
    liveThread(CHILD_ID, THREAD_ID),
    liveThread(GRANDCHILD_ID, CHILD_ID),
    liveThread(OTHER_ID, null),
  ].map((shell) => [shell.id, shell]),
);
const scopeOf = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  ...invocation,
  thread: { ...invocation.thread!, threadId },
});

const snapshotQuery = Layer.mergeAll(
  Layer.mock(OrchestratorV2)({
    dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] }),
    getThreadShell: (threadId) => Effect.succeed(threadShells.get(threadId) ?? null),
  }),
  Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (threadId) => Effect.succeed(threadShells.get(threadId) ?? null),
  }),
  Layer.mock(ProjectStoreV2)({
    getShell: (projectId) =>
      Effect.succeed(projectId === PROJECT_ID ? Option.some(project) : Option.none()),
  }),
);

/** Calls tools as the chat THREAD_ID; the test provides the in-memory boards database. */
const makeHarness = Effect.gen(function* () {
  const toolkit = yield* BoardsToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(BoardsToolkitHandlersLive).pipe(
        Layer.provide(snapshotQuery),
      ),
    ),
  );
  const call = <Name extends keyof typeof BoardsToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
    scope = invocation,
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      // Failure mode is "error", so a delivered result is always the success shape.
      Effect.map(
        (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof BoardsToolkit.tools)[Name]>,
      ),
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      Effect.provide(snapshotQuery),
    );
  return { call };
});

const BoardsTestLayer = layerMemory.pipe(Layer.provide(NodeServices.layer));

describe("boards toolkit handlers", () => {
  it.effect("tags tickets, filters by tag, and saves pinned views through MCP", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness;
      yield* call("create_board", { name: "Salon", key: "SAL" });
      const bug = yield* call("create_ticket", { board: "SAL", title: "Crash", tags: ["Bug"] });
      yield* call("create_ticket", { board: "SAL", title: "Pay", tags: ["payment-feature"] });
      yield* call("update_ticket", { ticket: bug.key, addTags: ["UI"], removeTags: ["bug"] });
      expect((yield* call("get_ticket", { ticket: bug.key })).tags).toEqual(["ui"]);
      const listed = yield* call("list_tickets", { board: "SAL", tags: ["Payment-Feature"] });
      expect(listed.tickets.map((ticket) => ticket.title)).toEqual(["Pay"]);

      const saved = yield* call("update_board", {
        board: "SAL",
        saveViews: [
          { view: "Payments", tags: ["payment-feature"], columns: ["todo"], pinned: true },
        ],
      });
      expect(saved.tags).toEqual([
        { tag: "payment-feature", tickets: 1 },
        { tag: "ui", tickets: 1 },
      ]);
      expect(saved.views).toEqual([
        {
          name: "Payments",
          pinned: true,
          tags: ["payment-feature"],
          columns: ["Todo"],
          priorities: [],
          sort: null,
        },
      ]);

      const renamed = yield* call("update_board", {
        board: "SAL",
        saveViews: [{ view: "payments", rename: "Money", priorities: ["high"] }],
      });
      expect(renamed.views[0]).toMatchObject({
        name: "Money",
        tags: ["payment-feature"],
        priorities: ["high"],
        pinned: true,
      });

      const badColumn = yield* Effect.flip(
        call("update_board", { board: "SAL", saveViews: [{ view: "X", columns: ["Nope"] }] }),
      );
      expect(badColumn.message).toContain("Nope");
      const removed = yield* call("update_board", { board: "SAL", removeViews: ["money"] });
      expect(removed.views).toEqual([]);
    }).pipe(Effect.provide(BoardsTestLayer)),
  );

  it.effect("creates, lists, changes, and clears board icons through MCP", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness;
      const icon = { kind: "emoji", emoji: "🚀" } as const;
      expect((yield* call("create_board", { name: "Icons", key: "ICON", icon })).icon).toEqual(
        icon,
      );
      expect((yield* call("list_boards", {})).boards[0]!.icon).toEqual(icon);
      const next = { kind: "image", dataUrl: "data:image/png;base64,aWNvbg==" } as const;
      expect((yield* call("update_board", { board: "ICON", icon: next })).icon).toEqual(next);
      yield* call("update_board", { board: "ICON", name: "Renamed" });
      expect((yield* call("list_boards", {})).boards[0]!.icon).toEqual(next);
      expect((yield* call("update_board", { board: "ICON", icon: null })).icon).toBeNull();
    }).pipe(Effect.provide(BoardsTestLayer)),
  );
  it.effect("archives and restores tickets through MCP", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness;
      yield* call("create_board", { name: "Tickets", key: "TIX" });
      expect((yield* call("create_ticket", { board: "TIX", title: "Archive me" })).archived).toBe(
        false,
      );

      expect((yield* call("update_ticket", { ticket: "TIX-1", archived: true })).archived).toBe(
        true,
      );
      expect((yield* call("get_ticket", { ticket: "TIX-1" })).archived).toBe(true);
      expect((yield* call("list_tickets", { board: "TIX" })).tickets).toEqual([]);
      expect(
        (yield* call("list_tickets", { board: "TIX", includeArchived: true })).tickets,
      ).toMatchObject([{ key: "TIX-1", archived: true }]);

      expect((yield* call("update_ticket", { ticket: "TIX-1", archived: false })).archived).toBe(
        false,
      );
    }).pipe(Effect.provide(BoardsTestLayer)),
  );
  it.effect("permanently deletes only archived boards through MCP", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness;
      yield* call("create_board", { name: "Temporary", key: "TEMP" });
      yield* call("create_ticket", { board: "TEMP", title: "Remove me", linkThisChat: true });

      const activeError = yield* call("delete_board", { board: "TEMP" }).pipe(Effect.flip);
      expect(activeError).toMatchObject({ code: "blocked" });

      yield* call("update_board", { board: "TEMP", archived: true });
      expect(yield* call("delete_board", { board: "TEMP" })).toEqual({ deleted: "TEMP" });
      expect((yield* call("list_boards", { includeArchived: true })).boards).toEqual([]);
      expect((yield* call("list_tickets", { includeArchived: true })).tickets).toEqual([]);
    }).pipe(Effect.provide(BoardsTestLayer)),
  );
  it.effect("rejects threadless board mutations without creating a board", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness;
      const error = yield* call(
        "create_board",
        { name: "External", key: "EXT" },
        {
          ...invocation,
          thread: undefined,
          client: { sessionId: "external", label: "External", access: "full-access" },
        },
      ).pipe(Effect.flip);
      expect(error).toMatchObject({ code: "invalid" });
      expect((yield* call("list_boards", {})).boards).toEqual([]);
    }).pipe(Effect.provide(BoardsTestLayer)),
  );

  it.effect("renumbers a ticket to match an outside key and keeps new numbers clear of it", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness;
      yield* call("create_board", { name: "Ecoplanet", key: "EI" });
      yield* call("create_ticket", { board: "EI", title: "Import" });
      yield* call("create_ticket", { board: "EI", title: "Export" });
      const renumbered = yield* call("update_ticket", { ticket: "EI-1", number: 2911 });
      expect(renumbered.key).toBe("EI-2911");
      expect((yield* call("get_ticket", { ticket: "EI-2911" })).title).toBe("Import");

      const error = yield* call("update_ticket", { ticket: "EI-2", number: 2911 }).pipe(
        Effect.flip,
      );
      expect(error).toMatchObject({ code: "key-taken" });

      const next = yield* call("create_ticket", { board: "EI", title: "Sync" });
      expect(next.key).toBe("EI-2912");
    }).pipe(Effect.provide(BoardsTestLayer)),
  );
  it.effect("files sub-tickets under a parent and reads both sides", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness;
      yield* call("create_board", { name: "Salon", key: "SALON" });
      yield* call("create_ticket", { board: "SALON", title: "Checkout" });
      yield* call("create_ticket", { board: "SALON", title: "Payment form", parent: "SALON-1" });
      yield* call("create_ticket", { board: "SALON", title: "Receipts" });
      yield* call("update_ticket", { ticket: "SALON-3", parent: "SALON-1" });

      const parent = yield* call("get_ticket", { ticket: "SALON-1" });
      expect(parent.parent).toBeNull();
      expect(parent.subTickets.map((child) => child.key)).toEqual(["SALON-2", "SALON-3"]);
      expect((yield* call("get_ticket", { ticket: "SALON-2" })).parent).toMatchObject({
        key: "SALON-1",
        title: "Checkout",
      });
      const listed = yield* call("list_tickets", { parent: "SALON-1" });
      expect(listed.tickets.map((ticket) => [ticket.key, ticket.parent])).toEqual([
        ["SALON-2", "SALON-1"],
        ["SALON-3", "SALON-1"],
      ]);

      yield* call("update_ticket", { ticket: "SALON-3", parent: null });
      const all = yield* call("list_tickets", { board: "SALON" });
      expect(all.tickets.map((ticket) => [ticket.key, ticket.parent, ticket.subTickets])).toEqual([
        ["SALON-1", null, 1],
        ["SALON-2", "SALON-1", 0],
        ["SALON-3", null, 0],
      ]);

      // A sub-ticket can have its own; reads and filters stay one level down.
      yield* call("create_ticket", { board: "SALON", title: "Card fields", parent: "SALON-2" });
      expect(
        (yield* call("get_ticket", { ticket: "SALON-2" })).subTickets.map((child) => child.key),
      ).toEqual(["SALON-4"]);
      expect(
        (yield* call("list_tickets", { parent: "SALON-1" })).tickets.map((ticket) => ticket.key),
      ).toEqual(["SALON-2"]);
    }).pipe(Effect.provide(BoardsTestLayer)),
  );
  it.effect("creates a board and a linked ticket the chat can then read without a key", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness;
      const board = yield* call("create_board", {
        name: "Atlas",
        key: "ATLAS",
        useThisChatsProject: true,
      });
      expect(board.defaultProject).toBe("Atlas");
      expect(board.columns.map((column) => column.name)).toContain("Review");

      const created = yield* call("create_ticket", {
        board: "atlas",
        title: "Meter notes",
        criteria: ["Notes show in overview", "Notes are editable"],
        linkThisChat: true,
      });
      expect(created).toEqual({
        key: "ATLAS-1",
        column: "Backlog",
        archived: false,
        path: "/boards/ATLAS/1",
      });

      const ticket = yield* call("get_ticket", {});
      expect(ticket.key).toBe("ATLAS-1");
      expect(ticket.thisChatIsLinked).toBe(true);
      expect(ticket.project).toBe("Atlas");
      expect(ticket.criteria.map((criterion) => criterion.number)).toEqual([1, 2]);
    }).pipe(Effect.provide(BoardsTestLayer)),
  );

  it.effect("checks criteria by number or text and records the chat as the actor", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness;
      yield* call("create_board", { name: "Web", key: "WEB" });
      yield* call("create_ticket", {
        board: "WEB",
        title: "Login",
        criteria: ["Repro written", "Stays signed in"],
      });
      yield* call("update_ticket", {
        ticket: "WEB-1",
        checkCriteria: ["1", "stays signed in"],
        addCriteria: ["Tested on mobile"],
      });
      const ticket = yield* call("get_ticket", { ticket: "WEB-1" });
      expect(ticket.criteria).toEqual([
        { number: 1, text: "Repro written", checked: true },
        { number: 2, text: "Stays signed in", checked: true },
        { number: 3, text: "Tested on mobile", checked: false },
      ]);

      const boards = yield* BoardsService;
      const detail = yield* boards
        .ticketDetailStream((yield* boards.snapshot).tickets[0]!.id)
        .pipe(Stream.take(1), Stream.runCollect);
      const checkEvents = [...detail][0]!.events.filter(
        (event) => event.kind === "criterion.checked",
      );
      expect(checkEvents.map((event) => event.actor)).toEqual([
        `thread:${THREAD_KEY}`,
        `thread:${THREAD_KEY}`,
      ]);
    }).pipe(Effect.provide(BoardsTestLayer)),
  );

  it.effect("changes only comments this chat or its delegated sub-agents posted", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness;
      yield* call("create_board", { name: "Salon", key: "SALON" });
      yield* call("create_ticket", { board: "SALON", title: "Quotes" });
      const ticket = "SALON-1";
      const own = (yield* call("add_comment", { ticket, body: "Mine" })).comment;
      const fromGrandchild = (yield* call(
        "add_comment",
        { ticket, body: "Sub-agent note" },
        scopeOf(GRANDCHILD_ID),
      )).comment;
      const fromOther = (yield* call("add_comment", { ticket, body: "Other" }, scopeOf(OTHER_ID)))
        .comment;
      const boards = yield* BoardsService;
      const ticketId = (yield* boards.snapshot).tickets[0]!.id;
      const fromUser = (yield* boards.dispatch(
        { type: "comment.add", ticketId, body: "User" },
        "user",
      )).id!;

      const read = yield* call("get_ticket", { ticket });
      expect(read.comments.map(({ id, author, editedAt }) => [id, author, editedAt])).toEqual([
        [own, `thread:${THREAD_KEY}`, null],
        [fromGrandchild, `thread:${ENVIRONMENT_ID}:${GRANDCHILD_ID}`, null],
        [fromOther, `thread:${ENVIRONMENT_ID}:${OTHER_ID}`, null],
        [fromUser, "user", null],
      ]);

      yield* call("update_comment", { ticket, comment: own, body: "Mine, reworded" });
      yield* call("update_comment", { ticket, comment: fromGrandchild, handoff: true });
      const afterEdits = yield* call("get_ticket", { ticket });
      expect(afterEdits.comments[0]).toMatchObject({ body: "Mine, reworded" });
      expect(afterEdits.comments[0]!.editedAt).not.toBeNull();
      expect(afterEdits.latestHandoff).toBe("Sub-agent note");
      yield* call("delete_comment", { ticket, comment: fromGrandchild });

      for (const [comment, scope] of [
        [fromOther, invocation],
        [fromUser, invocation],
        // A sub-agent cannot change the comments of the chat that delegated it.
        [own, scopeOf(CHILD_ID)],
      ] as const) {
        const error = yield* call("delete_comment", { ticket, comment }, scope).pipe(Effect.flip);
        expect(error).toMatchObject({ code: "blocked" });
      }
      expect((yield* call("get_ticket", { ticket })).comments.map(({ id }) => id)).toEqual([
        own,
        fromOther,
        fromUser,
      ]);
    }).pipe(Effect.provide(BoardsTestLayer)),
  );

  it.effect("requests help in this chat and keeps ticket progress and requirements intact", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness;
      yield* call("create_board", { name: "Api", key: "API" });
      yield* call("create_ticket", { board: "API", title: "Schema" });
      yield* call("create_ticket", { board: "API", title: "Endpoint", requires: ["API-1"] });

      // Columns mean nothing, so a blocked ticket moves freely.
      const moved = yield* call("move_ticket", { ticket: "API-2", column: "in progress" });
      expect(moved.column).toBe("In progress");

      const escalated = yield* call("request_human", {
        reason: "Which auth scheme?",
      });
      expect(escalated).toEqual({ threadId: THREAD_ID, path: `/${ENVIRONMENT_ID}/${THREAD_ID}` });
      const listed = yield* call("list_tickets", { board: "API", column: "In progress" });
      expect(listed.tickets).toMatchObject([
        {
          key: "API-2",
          flag: null,
          requires: ["API-1 (Backlog)"],
        },
      ]);

      yield* call("move_ticket", { ticket: "API-1", column: "Done" });
      const detail = yield* call("get_ticket", { ticket: "API-2" });
      expect(detail.requires).toEqual([{ key: "API-1", title: "Schema", column: "Done" }]);
    }).pipe(Effect.provide(BoardsTestLayer)),
  );

  it.effect("edits columns in one call, moving tickets out of removed ones", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness;
      yield* call("create_board", { name: "Eco", key: "ECO" });
      yield* call("create_ticket", { board: "ECO", title: "Meter", column: "Todo" });

      const board = yield* call("update_board", {
        board: "eco",
        updateColumns: [
          { column: "review", color: "amber" },
          // A move can target a column this call adds.
          { column: "Done", autoMove: { afterDays: 7, to: "testing" } },
        ],
        addColumns: [{ name: "Testing", color: "cyan" }],
        removeColumns: [{ column: "Todo", moveTicketsTo: "Backlog" }],
        columnOrder: ["Backlog", "In progress", "Testing", "Review", "Done"],
      });
      expect(board.columns).toEqual([
        { name: "Backlog", color: null, tickets: 1, autoMove: null },
        { name: "In progress", color: "blue", tickets: 0, autoMove: null },
        { name: "Testing", color: "cyan", tickets: 0, autoMove: null },
        { name: "Review", color: "amber", tickets: 0, autoMove: null },
        {
          name: "Done",
          color: "green",
          tickets: 0,
          autoMove: { afterDays: 7, to: "Testing" },
        },
      ]);
      const stopped = yield* call("update_board", {
        board: "ECO",
        updateColumns: [{ column: "Done", autoMove: null }],
      });
      expect(stopped.columns.at(-1)?.autoMove).toBeNull();
      expect((yield* call("get_ticket", { ticket: "ECO-1" })).column).toBe("Backlog");

      // Renames can swap names; the order uses the new ones.
      const swapped = yield* call("update_board", {
        board: "ECO",
        updateColumns: [
          { column: "Backlog", name: "Done" },
          { column: "Done", name: "Backlog" },
        ],
      });
      expect(swapped.columns.map((column) => column.name)).toEqual([
        "Done",
        "In progress",
        "Testing",
        "Review",
        "Backlog",
      ]);
    }).pipe(Effect.provide(BoardsTestLayer)),
  );

  it.effect("changes nothing when a column edit is refused", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness;
      yield* call("create_board", {
        name: "Eco",
        key: "ECO",
        columns: [{ name: "Todo" }, { name: "Doing", color: "blue" }, { name: "Done" }],
      });
      yield* call("create_ticket", { board: "ECO", title: "Meter" });

      const refusals = [
        { removeColumns: [{ column: "Todo" }] },
        { addColumns: [{ name: "doing" }] },
        { columnOrder: ["Done", "Todo"] },
        { removeColumns: [{ column: "Doing", moveTicketsTo: "Doing" }] },
      ];
      for (const edits of refusals) {
        const error = yield* call("update_board", { board: "ECO", name: "Renamed", ...edits }).pipe(
          Effect.flip,
        );
        expect(error).toMatchObject({ code: "invalid" });
      }
      const [board] = (yield* call("list_boards", {})).boards;
      expect(board!.name).toBe("Eco");
      expect(board!.columns.map((column) => column.name)).toEqual(["Todo", "Doing", "Done"]);
    }).pipe(Effect.provide(BoardsTestLayer)),
  );

  it.effect("explains what exists when a name does not match", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness;
      yield* call("create_board", { name: "Web", key: "WEB" });
      const error = yield* call("list_tickets", { board: "WEB", column: "QA" }).pipe(Effect.flip);
      expect(error).toMatchObject({ code: "not-found" });
      expect(String((error as { message: string }).message)).toContain("Columns: Backlog, Todo");
    }).pipe(Effect.provide(BoardsTestLayer)),
  );
});
