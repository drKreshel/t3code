import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { BoardsCommand, BoardsSnapshot } from "@t3tools/contracts/forkBoards";
import type { OrganizingIconOverride } from "@t3tools/contracts/forkOrganizingIcon";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { ForkDatabaseMemory } from "../ForkDatabase.ts";
import { BoardsService, layerMemory } from "./BoardsService.ts";

const TestLayer = Layer.mergeAll(layerMemory, ForkDatabaseMemory).pipe(
  Layer.provide(NodeServices.layer),
);

const dispatch = (command: BoardsCommand, actor = "user") =>
  Effect.gen(function* () {
    const boards = yield* BoardsService;
    return yield* boards.dispatch(command, actor);
  });
const snapshot = Effect.gen(function* () {
  const boards = yield* BoardsService;
  return yield* boards.snapshot;
});

const createdId = (command: BoardsCommand) =>
  dispatch(command).pipe(Effect.map((result) => result.id!));

const columnNamed = (state: BoardsSnapshot, boardId: string, name: string) =>
  state.boards.find((board) => board.id === boardId)!.columns.find((c) => c.name === name)!.id;

it.layer(TestLayer)("BoardsService", (it) => {
  it.effect("creates boards with plain default columns and unique keys", () =>
    Effect.gen(function* () {
      const boardId = yield* createdId({ type: "board.create", name: "Web", key: "WEB" });
      const board = (yield* snapshot).boards.find((entry) => entry.id === boardId)!;
      assert.deepEqual(
        board.columns.map((column) => column.name),
        ["Backlog", "Todo", "In progress", "Review", "Done"],
      );
      const error = yield* Effect.flip(dispatch({ type: "board.create", name: "Dup", key: "WEB" }));
      assert.equal(error.code, "key-taken");
    }),
  );

  it.effect("stores normalized tags and records what changed", () =>
    Effect.gen(function* () {
      const boardId = yield* createdId({ type: "board.create", name: "Tags", key: "TAG" });
      const ticketId = yield* createdId({
        type: "ticket.create",
        boardId,
        title: "Checkout breaks",
        tags: ["Bug", " payment   feature ", "bug"],
      });
      const tagsOf = (state: BoardsSnapshot) =>
        state.tickets.find((ticket) => ticket.id === ticketId)!.tags;
      assert.deepEqual(tagsOf(yield* snapshot), ["bug", "payment feature"]);

      yield* dispatch({ type: "ticket.update", ticketId, tags: ["payment feature", "UI"] });
      assert.deepEqual(tagsOf(yield* snapshot), ["payment feature", "ui"]);
      const boards = yield* BoardsService;
      const detail = yield* Stream.runHead(boards.ticketDetailStream(ticketId));
      const event = Option.getOrThrow(detail).events.find((entry) => entry.kind === "tags.changed");
      assert.deepEqual(event?.payload, { added: ["ui"], removed: ["bug"] });
    }),
  );

  it.effect("saves, renames, pins, and deletes board views with unique names", () =>
    Effect.gen(function* () {
      const boardId = yield* createdId({ type: "board.create", name: "Views", key: "VIEW" });
      const query = {
        tags: ["Bug"],
        columnIds: [],
        priorities: ["urgent" as const],
        sort: { key: "priority" as const, descending: false },
      };
      const viewId = yield* createdId({ type: "view.create", boardId, name: "Bugs", query });
      const viewOf = (state: BoardsSnapshot) =>
        state.boards.find((board) => board.id === boardId)!.views.find((v) => v.id === viewId);
      assert.deepEqual(viewOf(yield* snapshot)?.query, { ...query, tags: ["bug"] });

      const taken = yield* Effect.flip(
        dispatch({ type: "view.create", boardId, name: "bugs", query }),
      );
      assert.equal(taken.code, "key-taken");

      yield* dispatch({ type: "view.update", viewId, name: "Open bugs", pinned: true });
      const updated = viewOf(yield* snapshot)!;
      assert.equal(updated.name, "Open bugs");
      assert.isNotNull(updated.pinnedAt);
      yield* dispatch({ type: "view.update", viewId, pinned: false });
      assert.isNull(viewOf(yield* snapshot)!.pinnedAt);

      yield* dispatch({ type: "view.delete", viewId });
      assert.isUndefined(viewOf(yield* snapshot));
    }),
  );

  it.effect("deletes only archived boards whose ticket workspaces were removed", () =>
    Effect.gen(function* () {
      const boardId = yield* createdId({ type: "board.create", name: "Temporary", key: "TEMP" });
      const ticketId = yield* createdId({ type: "ticket.create", boardId, title: "Keep safe" });

      const activeError = yield* dispatch({ type: "board.delete", boardId }).pipe(Effect.flip);
      assert.equal(activeError.code, "blocked");

      yield* dispatch({ type: "board.archive", boardId, archived: true });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO fork_ticket_workspaces
          (ticket_id, project_key, path, repos_json, created_at, removed_at)
        VALUES (${ticketId}, 'env:project', '/tmp/ticket', '[]', '2026-10-10T00:00:00Z', NULL)
      `;
      const workspaceError = yield* dispatch({ type: "board.delete", boardId }).pipe(Effect.flip);
      assert.equal(workspaceError.code, "blocked");

      yield* sql`
        UPDATE fork_ticket_workspaces SET removed_at = '2026-10-10T01:00:00Z'
        WHERE ticket_id = ${ticketId}
      `;
      yield* sql`
        INSERT INTO fork_workspace_rules (scope, scope_id, rules_json, updated_at)
        VALUES ('board', ${boardId}, '{}', '2026-10-10T00:00:00Z'),
          ('ticket', ${ticketId}, '{}', '2026-10-10T00:00:00Z')
      `;
      yield* dispatch({ type: "board.delete", boardId });

      const state = yield* snapshot;
      assert.notOk(state.boards.some((board) => board.id === boardId));
      assert.notOk(state.tickets.some((ticket) => ticket.id === ticketId));
      assert.deepEqual(
        yield* sql`SELECT ticket_id FROM fork_ticket_workspaces WHERE ticket_id = ${ticketId}`,
        [],
      );
      assert.deepEqual(
        yield* sql`SELECT scope FROM fork_workspace_rules WHERE scope_id IN (${boardId}, ${ticketId})`,
        [],
      );

      const reused = yield* createdId({ type: "board.create", name: "Replacement", key: "TEMP" });
      assert.notEqual(reused, boardId);
    }),
  );

  it.effect("keeps a board's new chat message through other edits and clears it when blank", () =>
    Effect.gen(function* () {
      const boardId = yield* createdId({ type: "board.create", name: "Docs", key: "DOCS" });
      const read = snapshot.pipe(
        Effect.map((state) => state.boards.find((board) => board.id === boardId)!.newChatMessage),
      );
      assert.equal(yield* read, null);
      yield* dispatch({ type: "board.update", boardId, newChatMessage: " Implement {key} " });
      yield* dispatch({ type: "board.update", boardId, name: "Documentation" });
      assert.equal(yield* read, "Implement {key}");
      yield* dispatch({ type: "board.update", boardId, newChatMessage: "  " });
      assert.equal(yield* read, null);
    }),
  );

  it.effect("persists custom board icons, preserves them on other edits, and resets them", () =>
    Effect.gen(function* () {
      const initial = { kind: "emoji", emoji: "🚀" } as const;
      const boardId = yield* createdId({
        type: "board.create",
        name: "Icons",
        key: "ICON",
        icon: initial,
      });
      const read = snapshot.pipe(
        Effect.map((state) => state.boards.find((board) => board.id === boardId)!),
      );
      assert.deepEqual((yield* read).icon, initial);
      const icons: OrganizingIconOverride[] = [
        { kind: "lucide", name: "rocket", color: "blue" },
        { kind: "monogram", text: "IC", color: "violet" },
        { kind: "emoji", emoji: "👩🏽‍💻" },
        { kind: "image", dataUrl: "data:image/png;base64,aWNvbg==" },
      ];
      for (const icon of icons) {
        yield* dispatch({ type: "board.update", boardId, icon });
        yield* dispatch({ type: "board.update", boardId, name: "Renamed icons", pinned: true });
        const board = yield* read;
        assert.deepEqual(board.icon, icon);
        assert.equal(board.columns.length, 5);
      }
      yield* dispatch({ type: "board.update", boardId, icon: null });
      assert.equal((yield* read).icon, null);
    }),
  );

  it.effect("pins a board once and unpins it", () =>
    Effect.gen(function* () {
      const boardId = yield* createdId({ type: "board.create", name: "Pins", key: "PINS" });
      const read = snapshot.pipe(
        Effect.map((state) => state.boards.find((board) => board.id === boardId)!.pinnedAt),
      );
      assert.equal(yield* read, null);
      yield* dispatch({ type: "board.update", boardId, pinned: true });
      const pinnedAt = yield* read;
      assert.notEqual(pinnedAt, null);
      // Pinning again and other edits keep the original pin.
      yield* dispatch({ type: "board.update", boardId, pinned: true });
      yield* dispatch({ type: "board.update", boardId, name: "Pinned" });
      assert.equal(yield* read, pinnedAt);
      yield* dispatch({ type: "board.update", boardId, pinned: false });
      assert.equal(yield* read, null);
    }),
  );

  it.effect("numbers tickets per board and starts them in the first column", () =>
    Effect.gen(function* () {
      const boardId = yield* createdId({ type: "board.create", name: "Api", key: "API" });
      const first = yield* createdId({ type: "ticket.create", boardId, title: "One" });
      const second = yield* createdId({ type: "ticket.create", boardId, title: "Two" });
      const state = yield* snapshot;
      const byId = new Map(state.tickets.map((ticket) => [ticket.id, ticket]));
      assert.equal(byId.get(first)!.number, 1);
      assert.equal(byId.get(second)!.number, 2);
      assert.equal(byId.get(first)!.columnId, columnNamed(state, boardId, "Backlog"));
    }),
  );

  it.effect("keeps requirements as links and moves tickets freely", () =>
    Effect.gen(function* () {
      const boardId = yield* createdId({ type: "board.create", name: "Ops", key: "OPS" });
      const active = columnNamed(yield* snapshot, boardId, "In progress");
      const base = yield* createdId({ type: "ticket.create", boardId, title: "Base" });
      const dependent = yield* createdId({
        type: "ticket.create",
        boardId,
        title: "Dependent",
        requires: [base],
      });
      yield* dispatch({ type: "ticket.move", ticketId: dependent, columnId: active });
      const moved = (yield* snapshot).tickets.find((ticket) => ticket.id === dependent)!;
      assert.equal(moved.columnId, active);
      assert.deepEqual(moved.requires, [base]);
    }),
  );

  it.effect("rejects requirements that would wait on each other", () =>
    Effect.gen(function* () {
      const boardId = yield* createdId({ type: "board.create", name: "Loop", key: "LOOP" });
      const a = yield* createdId({ type: "ticket.create", boardId, title: "A" });
      const b = yield* createdId({ type: "ticket.create", boardId, title: "B", requires: [a] });
      const c = yield* createdId({ type: "ticket.create", boardId, title: "C", requires: [b] });
      const error = yield* Effect.flip(
        dispatch({ type: "requirement.add", ticketId: a, requiresTicketId: c }),
      );
      assert.equal(error.code, "cycle");
    }),
  );

  it.effect("files sub-tickets under a parent on the same board", () =>
    Effect.gen(function* () {
      const boardId = yield* createdId({ type: "board.create", name: "Epics", key: "EPIC" });
      const otherBoardId = yield* createdId({ type: "board.create", name: "Other", key: "OTH" });
      const parent = yield* createdId({ type: "ticket.create", boardId, title: "Checkout" });
      const child = yield* createdId({
        type: "ticket.create",
        boardId,
        title: "Payment form",
        parentId: parent,
      });
      const loose = yield* createdId({ type: "ticket.create", boardId, title: "Receipts" });
      const elsewhere = yield* createdId({
        type: "ticket.create",
        boardId: otherBoardId,
        title: "Elsewhere",
      });
      const parentOf = (id: string) =>
        Effect.map(snapshot, (next) => next.tickets.find((ticket) => ticket.id === id)!.parentId);
      assert.equal(yield* parentOf(child), parent);

      yield* dispatch({ type: "ticket.setParent", ticketId: loose, parentId: parent });
      assert.equal(yield* parentOf(loose), parent);
      for (const command of [
        { type: "ticket.setParent", ticketId: parent, parentId: parent },
        { type: "ticket.setParent", ticketId: elsewhere, parentId: parent },
        { type: "ticket.setParent", ticketId: parent, parentId: loose },
      ] as const) {
        assert.equal((yield* Effect.flip(dispatch(command))).code, "invalid");
      }

      yield* dispatch({ type: "ticket.setParent", ticketId: loose, parentId: null });
      assert.equal(yield* parentOf(loose), null);
      const boards = yield* BoardsService;
      const events = (id: string) =>
        Stream.runHead(boards.ticketDetailStream(id)).pipe(
          Effect.map((detail) =>
            Option.getOrThrow(detail)
              .events.filter(
                (event) => event.kind.startsWith("parent") || event.kind.startsWith("sub"),
              )
              .map((event) => [event.kind, event.payload.ticket]),
          ),
        );
      assert.deepEqual(yield* events(parent), [
        ["subticket.added", "EPIC-2"],
        ["subticket.added", "EPIC-3"],
        ["subticket.removed", "EPIC-3"],
      ]);
      assert.deepEqual(yield* events(loose), [
        ["parent.set", "EPIC-1"],
        ["parent.removed", "EPIC-1"],
      ]);
    }),
  );

  it.effect("nests sub-tickets at any depth and refuses a cycle", () =>
    Effect.gen(function* () {
      const boardId = yield* createdId({ type: "board.create", name: "Deep", key: "DEEP" });
      const top = yield* createdId({ type: "ticket.create", boardId, title: "Payments" });
      const middle = yield* createdId({
        type: "ticket.create",
        boardId,
        title: "Checkout",
        parentId: top,
      });
      const leaf = yield* createdId({
        type: "ticket.create",
        boardId,
        title: "Card form",
        parentId: middle,
      });
      const loose = yield* createdId({ type: "ticket.create", boardId, title: "Receipts" });
      // A ticket with sub-tickets can itself move under another ticket.
      yield* dispatch({ type: "ticket.setParent", ticketId: top, parentId: loose });
      const parentOf = (id: string) =>
        Effect.map(snapshot, (next) => next.tickets.find((ticket) => ticket.id === id)!.parentId);
      assert.equal(yield* parentOf(leaf), middle);
      assert.equal(yield* parentOf(top), loose);

      for (const [ticketId, parentId] of [
        [loose, leaf],
        [top, middle],
        [middle, leaf],
      ] as const) {
        const error = yield* Effect.flip(
          dispatch({ type: "ticket.setParent", ticketId, parentId }),
        );
        assert.equal(error.code, "invalid");
      }
      assert.equal(yield* parentOf(loose), null);
    }),
  );

  it.effect("keeps a flag through column moves until explicitly resolved", () =>
    Effect.gen(function* () {
      const boardId = yield* createdId({ type: "board.create", name: "Help", key: "HELP" });
      const todo = columnNamed(yield* snapshot, boardId, "Todo");
      const ticket = yield* createdId({ type: "ticket.create", boardId, title: "Stuck" });
      const find = Effect.map(snapshot, (next) => next.tickets.find((t) => t.id === ticket)!);
      yield* dispatch(
        { type: "ticket.flag", ticketId: ticket, level: "warning", reason: "Which API version?" },
        "thread:env:agent",
      );
      assert.deepInclude((yield* find).flag, {
        level: "warning",
        reason: "Which API version?",
        by: "thread:env:agent",
      });
      // Organizing the board does not resolve the decision for either actor.
      yield* dispatch({ type: "ticket.move", ticketId: ticket, columnId: todo }, "automation:a");
      assert.ok((yield* find).flag);
      const backlog = columnNamed(yield* snapshot, boardId, "Backlog");
      yield* dispatch({ type: "ticket.move", ticketId: ticket, columnId: backlog });
      assert.ok((yield* find).flag);

      yield* dispatch({
        type: "ticket.flag",
        ticketId: ticket,
        level: "error",
        reason: "Run failed",
      });
      yield* dispatch({ type: "ticket.resolveFlag", ticketId: ticket });
      assert.equal((yield* find).flag, null);
    }),
  );

  it.effect("links a chat to one ticket at a time", () =>
    Effect.gen(function* () {
      const boardId = yield* createdId({ type: "board.create", name: "Link", key: "LNK" });
      const first = yield* createdId({ type: "ticket.create", boardId, title: "First" });
      const second = yield* createdId({ type: "ticket.create", boardId, title: "Second" });
      const threadKey = "env-1:thread-1";
      yield* dispatch({ type: "thread.link", threadKey, ticketId: first });
      yield* dispatch({ type: "thread.link", threadKey, ticketId: second });
      const tickets = new Map((yield* snapshot).tickets.map((t) => [t.id, t]));
      assert.deepEqual(tickets.get(first)!.threadKeys, []);
      assert.deepEqual(tickets.get(second)!.threadKeys, [threadKey]);
      yield* dispatch({ type: "thread.link", threadKey, ticketId: null });
      const after = (yield* snapshot).tickets.find((t) => t.id === second)!;
      assert.deepEqual(after.threadKeys, []);
    }),
  );

  it.effect("keeps a comment's edit time and records body edits and deletions", () =>
    Effect.gen(function* () {
      const boardId = yield* createdId({ type: "board.create", name: "Notes", key: "NOTE" });
      const ticketId = yield* createdId({ type: "ticket.create", boardId, title: "Write" });
      const commentId = yield* createdId({ type: "comment.add", ticketId, body: "Draft" });
      const boards = yield* BoardsService;
      const detail = Stream.runHead(boards.ticketDetailStream(ticketId)).pipe(
        Effect.map(Option.getOrThrow),
      );

      yield* dispatch({ type: "comment.update", commentId, body: "Final" }, "thread:env-1:t-1");
      const edited = (yield* detail).comments[0]!;
      assert.equal(edited.body, "Final");
      assert.isNotNull(edited.editedAt);
      yield* dispatch({ type: "comment.update", commentId, isHandoff: true });
      assert.equal((yield* detail).comments[0]!.editedAt, edited.editedAt);

      yield* dispatch({ type: "comment.delete", commentId });
      const after = yield* detail;
      assert.deepEqual(after.comments, []);
      assert.deepEqual(
        after.events
          .filter((event) => event.kind.startsWith("comment."))
          .map((event) => [event.kind, event.actor]),
        [
          ["comment.edited", "thread:env-1:t-1"],
          ["comment.deleted", "user"],
        ],
      );
    }),
  );

  it.effect("moves a deleted column's tickets to another column of the board", () =>
    Effect.gen(function* () {
      const boardId = yield* createdId({ type: "board.create", name: "Cols", key: "COLS" });
      const state = yield* snapshot;
      const todo = columnNamed(state, boardId, "Todo");
      const backlog = columnNamed(state, boardId, "Backlog");
      const ticket = yield* createdId({
        type: "ticket.create",
        boardId,
        title: "Keep me",
        columnId: todo,
      });
      yield* dispatch({ type: "column.delete", columnId: todo, moveTicketsTo: backlog });
      const next = yield* snapshot;
      assert.equal(next.tickets.find((t) => t.id === ticket)!.columnId, backlog);
      assert.notOk(
        next.boards.find((b) => b.id === boardId)!.columns.some((column) => column.id === todo),
      );
    }),
  );
});
