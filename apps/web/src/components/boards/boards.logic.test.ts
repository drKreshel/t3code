import type { Board, BoardsSnapshot, Ticket } from "@t3tools/contracts/forkBoards";
import { describe, expect, it } from "vite-plus/test";

import {
  boardTagCounts,
  describeTicketEvent,
  EMPTY_VIEW_QUERY,
  sameViewQuery,
  ticketMatchesQuery,
  viewQueryFromSearch,
  viewQuerySearch,
  indexBoards,
  positionBetween,
  resolveTicketStatusIndicator,
  recentBoardsByActivity,
  suggestBoardKey,
  ticketAttention,
  threadAttention,
  subTicketProgress,
  ticketDescendantIds,
  ticketsByColumn,
  ticketTreeRows,
  ticketRequirements,
  ticketsNewlyFlagged,
  ticketChatOpener,
} from "./boards.logic";

const board: Board = {
  id: "b1",
  key: "WEB",
  name: "Web",
  defaultProjectKey: null,
  newChatMessage: null,
  pinnedAt: null,
  position: 1,
  columns: [
    { id: "todo", name: "Todo", color: null, position: 1, autoMove: null },
    { id: "review", name: "Review", color: "violet", position: 2, autoMove: null },
    { id: "done", name: "Done", color: "green", position: 3, autoMove: null },
  ],
  views: [],
  createdAt: "",
  updatedAt: "",
  archivedAt: null,
};

const ticket = (id: string, overrides: Partial<Ticket> = {}): Ticket => ({
  id,
  boardId: "b1",
  number: 1,
  title: id,
  description: "",
  columnId: "todo",
  priority: "none",
  projectKey: null,
  position: 1,
  flag: null,
  requires: [],
  parentId: null,
  criteria: [],
  tags: [],
  threadKeys: [],
  createdAt: "",
  updatedAt: "",
  archivedAt: null,
  ...overrides,
});

const snapshot = (tickets: Ticket[]): BoardsSnapshot => ({ boards: [board], tickets });

describe("ticketRequirements", () => {
  it("lists every required ticket with the column it sits in", () => {
    const index = indexBoards(
      snapshot([
        ticket("done-one", { columnId: "done", number: 1 }),
        ticket("open-one", { number: 2 }),
        ticket("t", { requires: ["done-one", "open-one", "deleted"] }),
      ]),
    );
    expect(
      ticketRequirements(index.ticketById.get("t")!, index).map((r) => [
        r.label,
        r.columnName,
        r.columnColor,
      ]),
    ).toEqual([
      ["WEB-1", "Done", "green"],
      ["WEB-2", "Todo", null],
    ]);
  });
});

describe("ticketAttention", () => {
  it("targets the specific blocked chat while questions retain their own attention kind", () => {
    expect(
      threadAttention({
        threadKey: "env:blocked",
        hasPendingUserInput: true,
        blockingReason: "Which account?",
      }),
    ).toEqual({
      threadKey: "env:blocked",
      level: "warning",
      kind: "blocked",
      reason: "Which account?",
    });
    expect(
      ticketAttention(ticket("t"), [
        { threadKey: "env:working" },
        { threadKey: "env:question", hasPendingUserInput: true },
      ]),
    ).toMatchObject({ threadKey: "env:question", kind: "input" });
    expect(threadAttention({ threadKey: "env:blocked" })).toBeNull();
  });
  const flag = (level: "warning" | "error", reason: string) => ({
    level,
    reason,
    by: "automation:a",
    at: "2026-09-30T00:00:00.000Z",
  });

  it("shows flags and waiting chats wherever the ticket sits, red before yellow", () => {
    expect(ticketAttention(ticket("t", { columnId: "review" }), [])).toBeNull();
    expect(ticketAttention(ticket("t", { flag: flag("warning", "Which API?") }), [])).toEqual({
      level: "warning",
      kind: "flag",
      reason: "Which API?",
    });
    expect(ticketAttention(ticket("t"), [{ hasPendingUserInput: true }])?.kind).toBe("input");
    expect(
      ticketAttention(ticket("t", { flag: flag("warning", "Stuck") }), [
        { sessionError: "Usage limit reached" },
      ]),
    ).toEqual({ level: "error", kind: "session", reason: "Usage limit reached" });
    expect(
      ticketAttention(ticket("t", { flag: flag("error", "Run failed") }), [
        { hasPendingApprovals: true },
      ])?.reason,
    ).toBe("Run failed");
  });

  it("ignores archived tickets", () => {
    expect(
      ticketAttention(ticket("t", { archivedAt: "x", flag: flag("error", "Run failed") }), []),
    ).toBeNull();
  });
});

describe("ticketsByColumn", () => {
  it("groups a board's live tickets by column in position order", () => {
    const grouped = ticketsByColumn(board, [
      ticket("b", { position: 2 }),
      ticket("a", { position: 1 }),
      ticket("archived", { archivedAt: "x" }),
      ticket("other-board", { boardId: "b2" }),
    ]);
    expect(grouped.get("todo")!.map((t) => t.id)).toEqual(["a", "b"]);
    expect(grouped.get("done")).toEqual([]);
  });

  it("hides sub-tickets of a live parent unless asked to show them", () => {
    const tickets = [
      ticket("parent"),
      ticket("child", { parentId: "parent", position: 2 }),
      ticket("archived-parent", { archivedAt: "x" }),
      ticket("orphan", { parentId: "archived-parent", position: 3 }),
    ];
    const ids = (show: boolean) =>
      ticketsByColumn(board, tickets, show)
        .get("todo")!
        .map((t) => t.id);
    expect(ids(false)).toEqual(["parent", "orphan"]);
    expect(ids(true)).toEqual(["parent", "child", "orphan"]);
  });
});

describe("subTicketProgress", () => {
  it("counts sub-tickets in the board's last column", () => {
    expect(
      subTicketProgress(board, [
        ticket("a", { columnId: "done" }),
        ticket("b", { columnId: "review" }),
      ]),
    ).toEqual({ done: 1, total: 2, percent: 50, columnName: "Done" });
    expect(subTicketProgress(board, [])).toBeNull();
  });

  it("rounds down so only a finished parent shows 100%", () => {
    const children = [
      ...Array.from({ length: 16 }, (_, i) => ticket(`d${i}`, { columnId: "done" })),
      ticket("open"),
    ];
    expect(subTicketProgress(board, children)).toMatchObject({ done: 16, total: 17, percent: 94 });
  });
});

describe("ticketTreeRows", () => {
  // EPIC > (API > DB, UI), plus a loose ticket. Positions differ from numbers on purpose.
  const tree = [
    ticket("epic", { number: 1, columnId: "review", priority: "low" }),
    ticket("api", { number: 2, parentId: "epic", columnId: "done", position: 1 }),
    ticket("db", { number: 3, parentId: "api", columnId: "done" }),
    ticket("ui", { number: 4, parentId: "epic", columnId: "todo", priority: "urgent" }),
    ticket("loose", { number: 5, columnId: "todo", priority: "high" }),
  ];
  const shape = (rows: ReturnType<typeof ticketTreeRows>) =>
    rows.map((row) => `${"  ".repeat(row.depth)}${row.ticket.id}`);

  it("nests sub-tickets at any depth under their parent", () => {
    expect(shape(ticketTreeRows(board, tree, new Set()))).toEqual([
      "loose",
      "epic",
      "  ui",
      "  api",
      "    db",
    ]);
  });

  it("hides a collapsed parent's whole subtree and keeps its children count", () => {
    const rows = ticketTreeRows(board, tree, new Set(["epic"]));
    expect(shape(rows)).toEqual(["loose", "epic"]);
    expect(rows[1]).toMatchObject({ expanded: false });
    expect(rows[1]!.children.map((child) => child.id)).toEqual(["api", "ui"]);
    expect(shape(ticketTreeRows(board, tree, new Set(["api"])))).toEqual([
      "loose",
      "epic",
      "  ui",
      "  api",
    ]);
  });

  it("sorts siblings only, so children never leave their parent", () => {
    const byStatusDesc = ticketTreeRows(board, tree, new Set(), {
      key: "status",
      descending: true,
    });
    expect(shape(byStatusDesc)).toEqual(["epic", "  api", "    db", "  ui", "loose"]);
    const byPriority = ticketTreeRows(board, tree, new Set(), {
      key: "priority",
      descending: false,
    });
    // The urgent sub-ticket leads among its siblings, not above the high-priority root.
    expect(shape(byPriority)).toEqual(["loose", "epic", "  ui", "  api", "    db"]);
    const byNumber = ticketTreeRows(board, tree, new Set(), { key: "number", descending: true });
    expect(shape(byNumber)).toEqual(["loose", "epic", "  ui", "  api", "    db"]);
  });

  it("sorts by progress with tickets that have no sub-tickets last", () => {
    const rows = ticketTreeRows(board, tree, new Set(), { key: "progress", descending: true });
    // api is 1/1 done, epic 1/2; loose and ui have none.
    expect(shape(rows)).toEqual(["epic", "  api", "    db", "  ui", "loose"]);
    const ascending = ticketTreeRows(board, tree, new Set(), {
      key: "progress",
      descending: false,
    });
    expect(shape(ascending)).toEqual(["epic", "  api", "    db", "  ui", "loose"]);
    const twoParents = [
      ...tree,
      ticket("solo", { number: 6 }),
      ticket("kid", { number: 7, parentId: "solo" }),
    ];
    // solo is 0/1 done, epic 1/2: ascending puts the less finished parent first.
    expect(
      shape(
        ticketTreeRows(board, twoParents, new Set(["epic"]), {
          key: "progress",
          descending: false,
        }),
      ),
    ).toEqual(["solo", "  kid", "epic", "loose"]);
  });

  it("keeps a sub-ticket whose parent is archived or on another board as a root", () => {
    const rows = ticketTreeRows(
      board,
      [
        ticket("gone", { number: 1, archivedAt: "2026-01-01" }),
        ticket("child", { number: 2, parentId: "gone" }),
        ticket("other", { number: 3, boardId: "b2" }),
      ],
      new Set(),
    );
    expect(shape(rows)).toEqual(["child"]);
  });
});

describe("ticketDescendantIds", () => {
  it("finds every level under a ticket, not its ancestors", () => {
    const tickets = [
      { id: "a", parentId: null },
      { id: "b", parentId: "a" },
      { id: "c", parentId: "b" },
      { id: "d", parentId: null },
    ];
    expect([...ticketDescendantIds("a", tickets)].toSorted()).toEqual(["b", "c"]);
    expect([...ticketDescendantIds("b", tickets)]).toEqual(["c"]);
    expect(ticketDescendantIds("d", tickets).size).toBe(0);
  });
});

describe("positionBetween", () => {
  it("sorts between neighbours and at either end", () => {
    expect(positionBetween(1, 2)).toBe(1.5);
    expect(positionBetween(undefined, 1)).toBe(0);
    expect(positionBetween(3, undefined)).toBe(4);
    expect(positionBetween(undefined, undefined)).toBe(1);
  });
});

describe("suggestBoardKey", () => {
  it("derives a valid key and avoids taken ones", () => {
    expect(suggestBoardKey("Web app", new Set())).toBe("WA");
    expect(suggestBoardKey("Payments", new Set())).toBe("PAYME");
    expect(suggestBoardKey("Web app", new Set(["WA"]))).toBe("WA2");
    expect(suggestBoardKey("42 things", new Set())).toMatch(/^[A-Z][A-Z0-9]{1,4}$/);
  });
});

describe("describeTicketEvent", () => {
  it("reads payloads and falls back to the kind", () => {
    expect(
      describeTicketEvent({
        kind: "moved",
        payload: { from: "Todo", to: "Needs you", reason: "Which API?" },
      }),
    ).toBe("Moved from Todo to Needs you: Which API?");
    expect(
      describeTicketEvent({ kind: "updated", payload: { fields: ["priority"], priority: "high" } }),
    ).toBe("Set priority to high");
    expect(
      describeTicketEvent({ kind: "updated", payload: { fields: ["title", "description"] } }),
    ).toBe("Changed title, description");
    const folderEvent = (folderFrom: string | null, folderTo: string | null) =>
      describeTicketEvent({
        kind: "updated",
        payload: { fields: ["folder"], folderFrom, folderTo },
      });
    expect(folderEvent("eco/EI-5962", "eco/tickets/EI-5962")).toBe(
      "Moved folder from eco/EI-5962 to eco/tickets/EI-5962",
    );
    expect(folderEvent(null, "eco/ECO-2")).toBe("Set folder to eco/ECO-2");
    expect(folderEvent("eco/ECO-2", null)).toBe("Cleared folder eco/ECO-2");
    expect(describeTicketEvent({ kind: "something.new", payload: {} })).toBe("something.new");
  });
});

describe("ticketsNewlyFlagged", () => {
  const flagged = (id: string, at: string) =>
    ticket(id, { flag: { level: "warning", reason: "Help", by: "thread:x", at } });

  it("sets a baseline first, then reports new and re-raised flags", () => {
    const first = ticketsNewlyFlagged(null, snapshot([flagged("old", "t1"), ticket("calm")]));
    expect(first.added).toEqual([]);
    const next = ticketsNewlyFlagged(
      first.current,
      snapshot(
        [flagged("old", "t1"), flagged("calm", "t2"), flagged("archived", "t3")].map((entry) =>
          entry.id === "archived" ? { ...entry, archivedAt: "x" } : entry,
        ),
      ),
    );
    expect(next.added.map((t) => t.id)).toEqual(["calm"]);
    const raisedAgain = ticketsNewlyFlagged(next.current, snapshot([flagged("old", "t9")]));
    expect(raisedAgain.added.map((t) => t.id)).toEqual(["old"]);
  });
});

describe("recentBoardsByActivity", () => {
  it("orders live boards by their newest ticket change", () => {
    const other: Board = { ...board, id: "b2", key: "API", updatedAt: "2026-09-02" };
    const archived: Board = { ...board, id: "b3", key: "OLD", archivedAt: "x" };
    const state: BoardsSnapshot = {
      boards: [{ ...board, updatedAt: "2026-09-01" }, other, archived],
      tickets: [ticket("t", { boardId: "b1", updatedAt: "2026-09-05" })],
    };
    expect(recentBoardsByActivity(state, 5).map((entry) => entry.key)).toEqual(["WEB", "API"]);
    expect(recentBoardsByActivity(state, 1).map((entry) => entry.key)).toEqual(["WEB"]);
  });
});

describe("ticketChatOpener", () => {
  const ticket = { key: "WEB-12", title: "Fix $& login" };

  it("uses the built-in message without a template", () => {
    expect(ticketChatOpener(null, ticket)).toBe("Work on ticket WEB-12: Fix $& login");
    expect(ticketChatOpener("  ", ticket)).toBe("Work on ticket WEB-12: Fix $& login");
  });

  it("fills every placeholder and leaves unknown ones", () => {
    expect(ticketChatOpener("Implement {key} ({title}), then review {key}. {other}", ticket)).toBe(
      "Implement WEB-12 (Fix $& login), then review WEB-12. {other}",
    );
  });
});

describe("resolveTicketStatusIndicator", () => {
  const pill = (label: "Needs you" | "Working" | "Failed") => ({
    label,
    colorClass: "",
    dotClass: "",
    pulse: false,
  });

  it("shows the most urgent of a ticket's chat statuses", () => {
    expect(resolveTicketStatusIndicator([pill("Working"), null, pill("Needs you")])?.label).toBe(
      "Needs you",
    );
    expect(resolveTicketStatusIndicator([pill("Working"), pill("Failed")])?.label).toBe("Failed");
    expect(resolveTicketStatusIndicator([null])).toBeNull();
  });
});

describe("board filters", () => {
  const tree = [
    ticket("epic", { number: 1, columnId: "review", tags: ["payments"] }),
    ticket("api", { number: 2, parentId: "epic", columnId: "done", tags: ["bug"] }),
    ticket("ui", { number: 3, parentId: "epic", columnId: "todo", priority: "urgent" }),
    ticket("loose", { number: 4, columnId: "todo", tags: ["bug", "ui polish"] }),
    ticket("old", { number: 5, tags: ["bug"], archivedAt: "2026-01-01T00:00:00.000Z" }),
  ];
  const matching = (query: typeof EMPTY_VIEW_QUERY) =>
    new Set(
      tree
        .filter((entry) => entry.archivedAt === null && ticketMatchesQuery(board, entry, query))
        .map((entry) => entry.id),
    );

  it("matches any tag, any column, and any priority, and combines the three", () => {
    expect(matching({ ...EMPTY_VIEW_QUERY, tags: ["bug", "payments"] })).toEqual(
      new Set(["epic", "api", "loose"]),
    );
    expect(matching({ ...EMPTY_VIEW_QUERY, tags: ["bug"], columnIds: ["todo"] })).toEqual(
      new Set(["loose"]),
    );
    expect(matching({ ...EMPTY_VIEW_QUERY, priorities: ["urgent", "high"] })).toEqual(
      new Set(["ui"]),
    );
    // A filter naming only a deleted column does not hide every ticket.
    expect(matching({ ...EMPTY_VIEW_QUERY, columnIds: ["gone"] }).size).toBe(4);
  });

  it("keeps a matching sub-ticket under its parent, shown as context", () => {
    const rows = ticketTreeRows(
      board,
      tree,
      new Set(),
      undefined,
      matching({ ...EMPTY_VIEW_QUERY, tags: ["bug"] }),
    );
    expect(rows.map((row) => [row.ticket.id, row.depth, row.context])).toEqual([
      ["loose", 0, false],
      ["epic", 0, true],
      ["api", 1, false],
    ]);
    // Progress still counts every sub-ticket, shown or not.
    expect(rows[1]!.children.map((child) => child.id)).toEqual(["api", "ui"]);
  });

  it("counts tags on the board's live tickets, most used first", () => {
    expect(boardTagCounts(board, tree)).toEqual([
      { tag: "bug", count: 2 },
      { tag: "payments", count: 1 },
      { tag: "ui polish", count: 1 },
    ]);
  });

  it("round-trips the URL and treats board order as no sort", () => {
    const query = viewQueryFromSearch({
      tags: "Bug, UI  Polish",
      status: "todo,review",
      priority: "urgent,bogus",
      sort: "-priority",
    });
    expect(query).toEqual({
      tags: ["bug", "ui polish"],
      columnIds: ["todo", "review"],
      priorities: ["urgent"],
      sort: { key: "priority", descending: true },
    });
    expect(viewQueryFromSearch(viewQuerySearch(query))).toEqual(query);
    expect(viewQueryFromSearch({ sort: "status" }).sort).toBeNull();
    expect(viewQuerySearch(EMPTY_VIEW_QUERY)).toEqual({
      tags: undefined,
      status: undefined,
      priority: undefined,
      sort: undefined,
    });
  });

  it("compares views ignoring order and deleted columns", () => {
    const saved = { ...EMPTY_VIEW_QUERY, tags: ["bug", "ui"], columnIds: ["todo", "gone"] };
    expect(
      sameViewQuery(board, saved, {
        ...EMPTY_VIEW_QUERY,
        tags: ["ui", "bug"],
        columnIds: ["todo"],
      }),
    ).toBe(true);
    expect(
      sameViewQuery(board, saved, { ...saved, sort: { key: "number", descending: false } }),
    ).toBe(false);
  });

  it("describes tag changes in the timeline", () => {
    expect(
      describeTicketEvent({ kind: "tags.changed", payload: { added: ["bug"], removed: ["ui"] } }),
    ).toBe("Tagged bug; Removed tag ui");
  });
});
