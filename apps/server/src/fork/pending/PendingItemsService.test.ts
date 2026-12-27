import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import {
  layerMemory,
  PendingItemsService,
  type PendingUpsertInput,
} from "./PendingItemsService.ts";

const sent: Array<{ threadId: string; text: string }> = [];
const archived = new Set<string>(["archived-chat"]);
// Set by a test: delivery to "slow-chat" reports its start, then waits for the release.
let slowDelivery: { started: Deferred.Deferred<void>; release: Deferred.Deferred<void> } | null =
  null;

const TestLayer = layerMemory.pipe(
  Layer.provide(
    Layer.mock(ThreadManagement.ThreadManagementService)({
      sendToThread: (input) => {
        if (archived.has(input.threadId))
          return Effect.fail(
            new ThreadManagement.ThreadManagementThreadArchivedError({ threadId: input.threadId }),
          );
        const slow = input.threadId === "slow-chat" ? slowDelivery : null;
        const wait =
          slow === null
            ? Effect.void
            : Deferred.succeed(slow.started, undefined).pipe(
                Effect.andThen(Deferred.await(slow.release)),
              );
        // Yields like a real dispatch, so concurrent sends can interleave.
        return Effect.andThen(wait, Effect.yieldNow).pipe(
          Effect.map(() => {
            sent.push({ threadId: input.threadId, text: input.text });
            return {} as ThreadManagement.ThreadManagementSendResult;
          }),
        );
      },
    }),
  ),
  Layer.provide(NodeServices.layer),
);

const projectId = ProjectId.make("project-1");
const base = (overrides: Partial<PendingUpsertInput>): PendingUpsertInput => ({
  projectId,
  ownerThreadId: ThreadId.make("chat-a"),
  ownerExplicit: false,
  title: "Pick the photo vendor",
  runId: "run-1",
  messageId: "message-1",
  ...overrides,
  callerThreadId: overrides.callerThreadId ?? overrides.ownerThreadId ?? ThreadId.make("chat-a"),
});

const upsert = (overrides: Partial<PendingUpsertInput>) =>
  Effect.flatMap(PendingItemsService, (service) => service.upsert(base(overrides)));

it.layer(TestLayer)("PendingItemsService", (it) => {
  it.effect("matches by ticket and title, and returns candidates for a reworded title", () =>
    Effect.gen(function* () {
      const created = yield* upsert({ ticketKey: "salon-205", priority: "high" });
      assert.strictEqual(created.result, "created");
      if (created.result === "ambiguous") return;
      assert.strictEqual(created.item.ticketKey, "SALON-205");

      // Another chat on the same ticket, same title in other case and accents: updates it.
      const updated = yield* upsert({
        ticketKey: "SALON-205",
        title: "Pick the PHOTO vendor!",
        ownerThreadId: ThreadId.make("chat-b"),
        question: "Which vendor?",
      });
      assert.strictEqual(updated.result, "updated");
      if (updated.result === "ambiguous") return;
      assert.strictEqual(updated.item.id, created.item.id);
      // The owner stays when the caller did not name one.
      assert.strictEqual(updated.item.ownerThreadId, "chat-a");
      assert.strictEqual(updated.item.version, 2);

      const reworded = yield* upsert({ ticketKey: "SALON-205", title: "Choose a photographer" });
      assert.deepStrictEqual(reworded, {
        result: "ambiguous",
        candidates: [{ id: created.item.id, title: "Pick the PHOTO vendor!", state: "open" }],
      });

      const second = yield* upsert({
        ticketKey: "SALON-205",
        title: "Choose a photographer",
        createNew: true,
      });
      assert.strictEqual(second.result, "created");
    }),
  );

  it.effect("matches by owner chat and title when there is no ticket", () =>
    Effect.gen(function* () {
      const owner = ThreadId.make("chat-no-ticket");
      const first = yield* upsert({ ownerThreadId: owner, title: "Approve the copy" });
      const again = yield* upsert({
        ownerThreadId: owner,
        title: "approve the copy",
        priority: "low",
      });
      assert.strictEqual(again.result, "updated");
      if (first.result === "ambiguous" || again.result === "ambiguous") return;
      assert.strictEqual(again.item.id, first.item.id);
      assert.strictEqual(again.item.priority, "low");
      // Another chat with the same title is a separate scope.
      const other = yield* upsert({
        ownerThreadId: ThreadId.make("chat-other"),
        title: "Approve the copy",
      });
      assert.strictEqual(other.result, "created");
    }),
  );

  it.effect("delivers answers once per owner chat and refuses a changed item", () =>
    Effect.gen(function* () {
      const service = yield* PendingItemsService;
      sent.length = 0;
      const ownerA = ThreadId.make("deliver-a");
      const ownerB = ThreadId.make("deliver-b");
      const one = yield* upsert({
        ownerThreadId: ownerA,
        title: "Deploy window",
        options: [{ label: "Tonight", recommended: true }, { label: "Tomorrow" }],
      });
      const two = yield* upsert({
        ownerThreadId: ownerA,
        title: "Check the invoice",
        kind: "todo",
        createNew: true,
      });
      const three = yield* upsert({ ownerThreadId: ownerB, title: "Name the feature" });
      if (one.result === "ambiguous" || two.result === "ambiguous" || three.result === "ambiguous")
        return assert.fail("unexpected ambiguity");

      // A stale version stops the whole batch before anything is sent.
      const stale = yield* service
        .dispatch({
          type: "answer",
          answers: [
            { id: one.item.id, version: one.item.version, optionId: "a" },
            { id: three.item.id, version: three.item.version + 1, text: "Pending" },
          ],
        })
        .pipe(Effect.flip);
      assert.strictEqual(stale.code, "changed");
      assert.strictEqual(sent.length, 0);

      const result = yield* service.dispatch({
        type: "answer",
        answers: [
          { id: one.item.id, version: one.item.version, optionId: "a", text: "after 22h" },
          { id: two.item.id, version: two.item.version },
          { id: three.item.id, version: three.item.version, text: "Pending" },
        ],
      });
      assert.deepStrictEqual(result, { sent: 3, failed: [] });
      assert.deepStrictEqual(
        sent.map((message) => message.threadId),
        ["deliver-a", "deliver-b"],
      );
      assert.include(sent[0]!.text, "answered 2 items");
      assert.include(sent[0]!.text, "Chose: «Tonight».");
      assert.include(sent[0]!.text, "Note: after 22h");
      assert.include(sent[0]!.text, "Done.");
      assert.include(sent[1]!.text, "Answer: Pending");

      const detail = yield* service.get(one.item.id);
      assert.strictEqual(detail?.state, "done");
      assert.deepStrictEqual(detail?.answer?.label, "Tonight");
    }),
  );

  it.effect(
    "keeps a done item until the agent passes id and reopen, and closes with an outcome",
    () =>
      Effect.gen(function* () {
        const service = yield* PendingItemsService;
        const owner = ThreadId.make("done-chat");
        const created = yield* upsert({ ownerThreadId: owner, title: "Rename the table" });
        if (created.result === "ambiguous") return assert.fail("unexpected ambiguity");
        yield* service.dispatch({
          type: "answer",
          answers: [{ id: created.item.id, version: created.item.version, text: "Use orders" }],
        });

        const late = yield* upsert({
          ownerThreadId: owner,
          title: "Rename the table",
          priority: "high",
        });
        assert.deepStrictEqual(late, {
          result: "ambiguous",
          candidates: [{ id: created.item.id, title: "Rename the table", state: "done" }],
        });
        const refused = yield* upsert({
          ownerThreadId: owner,
          id: created.item.id,
          priority: "high",
        }).pipe(Effect.flip);
        assert.strictEqual(refused.code, "invalid");

        const closed = yield* service.close({
          id: created.item.id,
          outcome: "Renamed",
          messageId: null,
        });
        assert.strictEqual(closed.state, "done");
        const detail = yield* service.get(created.item.id);
        assert.strictEqual(detail?.outcome, "Renamed");
        assert.strictEqual(detail?.answer?.text, "Use orders");

        const reopened = yield* upsert({ ownerThreadId: owner, id: created.item.id, reopen: true });
        if (reopened.result === "ambiguous") return assert.fail("unexpected ambiguity");
        assert.strictEqual(reopened.item.state, "open");
      }),
  );

  it.effect("records questions and replies, and reports a chat it cannot reach", () =>
    Effect.gen(function* () {
      const service = yield* PendingItemsService;
      sent.length = 0;
      const created = yield* upsert({
        ownerThreadId: ThreadId.make("ask-chat"),
        title: "Pick a font",
      });
      if (created.result === "ambiguous") return assert.fail("unexpected ambiguity");
      assert.deepStrictEqual(
        yield* service.dispatch({ type: "ask", id: created.item.id, text: "Which is cheaper?" }),
        { sent: 1, failed: [] },
      );
      assert.include(sent[0]!.text, "Question: Which is cheaper?");
      const repliedOf = Effect.map(service.snapshot, (snapshot) =>
        snapshot.items.find((item) => item.id === created.item.id),
      );
      assert.strictEqual((yield* repliedOf)?.replied, false);
      yield* service.reply({ id: created.item.id, text: "Inter is free.", messageId: "m-2" });
      assert.strictEqual((yield* repliedOf)?.replied, true);
      const detail = yield* service.get(created.item.id);
      assert.strictEqual(detail?.replied, true);
      assert.deepStrictEqual(
        detail?.messages.map((message) => [message.from, message.text]),
        [
          ["user", "Which is cheaper?"],
          ["agent", "Inter is free."],
        ],
      );
      assert.strictEqual(detail?.state, "open");
      assert.strictEqual(detail?.lastMessageId, "m-2");

      const lost = yield* upsert({ ownerThreadId: ThreadId.make("archived-chat"), title: "Lost" });
      if (lost.result === "ambiguous") return assert.fail("unexpected ambiguity");
      const result = yield* service.dispatch({
        type: "answer",
        answers: [{ id: lost.item.id, version: lost.item.version, text: "ok" }],
      });
      assert.strictEqual(result.sent, 0);
      assert.strictEqual(result.failed[0]?.ownerThreadId, "archived-chat");
      assert.strictEqual((yield* service.get(lost.item.id))?.state, "open");
    }),
  );

  it.effect("lists short rows by filter and keeps the user's priority change off the version", () =>
    Effect.gen(function* () {
      const service = yield* PendingItemsService;
      const created = yield* upsert({
        ownerThreadId: ThreadId.make("list-chat"),
        ticketKey: "WEB-9",
        title: "Choose the release date",
      });
      if (created.result === "ambiguous") return assert.fail("unexpected ambiguity");
      yield* service.dispatch({ type: "priority.set", id: created.item.id, priority: "high" });
      const rows = yield* service.list({ ticketKey: "web-9", state: "open", limit: 10 });
      assert.deepStrictEqual(
        rows.map((row) => [row.id, row.priority, row.version]),
        [[created.item.id, "high", 1]],
      );
      const byQuery = yield* service.list({ query: "release", state: "all", limit: 10 });
      assert.strictEqual(byQuery[0]?.id, created.item.id);
    }),
  );

  it.effect("matches a ticket's items across projects and moves the project with the owner", () =>
    Effect.gen(function* () {
      const first = yield* upsert({ ticketKey: "OPS-4", title: "Pick the region" });
      const other = yield* upsert({
        ticketKey: "OPS-4",
        title: "Pick the region",
        projectId: ProjectId.make("project-2"),
        ownerThreadId: ThreadId.make("chat-in-project-2"),
        ownerExplicit: true,
      });
      if (first.result === "ambiguous" || other.result === "ambiguous")
        return assert.fail("unexpected ambiguity");
      assert.strictEqual(other.item.id, first.item.id);
      assert.strictEqual(other.item.projectId, "project-2");
      assert.strictEqual(other.item.ownerThreadId, "chat-in-project-2");
    }),
  );

  it.effect("gives options a letter when an agent uses an id clients reserve", () =>
    Effect.gen(function* () {
      const service = yield* PendingItemsService;
      const created = yield* upsert({
        ownerThreadId: ThreadId.make("reserved-chat"),
        title: "Reserved ids",
        options: [
          { id: "done", label: "Ship it" },
          { id: "other", label: "Wait" },
        ],
      });
      if (created.result === "ambiguous") return assert.fail("unexpected ambiguity");
      const detail = yield* service.get(created.item.id);
      assert.deepStrictEqual(
        detail?.options.map((option) => option.id),
        ["a", "b"],
      );
    }),
  );

  it.effect("reopens without the old answer and explains a title clash", () =>
    Effect.gen(function* () {
      const service = yield* PendingItemsService;
      const owner = ThreadId.make("reopen-chat");
      const first = yield* upsert({ ownerThreadId: owner, title: "Pick a logo" });
      if (first.result === "ambiguous") return assert.fail("unexpected ambiguity");
      yield* service.dispatch({
        type: "answer",
        answers: [{ id: first.item.id, version: first.item.version, text: "The blue one" }],
      });
      yield* service.close({ id: first.item.id, outcome: "Shipped blue", messageId: null });
      yield* service.dispatch({ type: "reopen", id: first.item.id });
      const reopened = yield* service.get(first.item.id);
      assert.strictEqual(reopened?.state, "open");
      assert.strictEqual(reopened?.answer, null);
      assert.strictEqual(reopened?.outcome, null);

      // A second open item with the same title blocks reopening the first.
      yield* service.close({ id: first.item.id, messageId: null });
      yield* upsert({ ownerThreadId: owner, title: "Pick a logo", createNew: true });
      const clash = yield* service
        .dispatch({ type: "reopen", id: first.item.id })
        .pipe(Effect.flip);
      assert.strictEqual(clash.code, "invalid");
    }),
  );

  it.effect("sends one answer when the same item is answered twice at once", () =>
    Effect.gen(function* () {
      const service = yield* PendingItemsService;
      sent.length = 0;
      const created = yield* upsert({ ownerThreadId: ThreadId.make("race-chat"), title: "Race" });
      if (created.result === "ambiguous") return assert.fail("unexpected ambiguity");
      const answer = service
        .dispatch({
          type: "answer",
          answers: [{ id: created.item.id, version: created.item.version, text: "Yes" }],
        })
        .pipe(Effect.result);
      const results = yield* Effect.all([answer, answer], { concurrency: "unbounded" });
      assert.strictEqual(results.filter((result) => result._tag === "Success").length, 1);
      assert.strictEqual(sent.length, 1);
    }),
  );

  it.effect("closes a dismissed item even when its chat cannot be told", () =>
    Effect.gen(function* () {
      const service = yield* PendingItemsService;
      sent.length = 0;
      const stale = yield* upsert({ ownerThreadId: ThreadId.make("dismiss-chat"), title: "Old" });
      if (stale.result === "ambiguous") return assert.fail("unexpected ambiguity");
      assert.deepStrictEqual(
        yield* service.dispatch({ type: "dismiss", id: stale.item.id, version: 1 }),
        {
          sent: 1,
          failed: [],
        },
      );
      assert.include(sent[0]!.text, "no longer needed");
      const detail = yield* service.get(stale.item.id);
      assert.strictEqual(detail?.state, "done");
      assert.strictEqual(detail?.answer?.label, "No longer needed");
      // A second dismiss of a done item sends nothing.
      assert.deepStrictEqual(
        yield* service.dispatch({ type: "dismiss", id: stale.item.id, version: 1 }),
        {
          sent: 0,
          failed: [],
        },
      );
      assert.strictEqual(sent.length, 1);
      const refused = yield* upsert({ id: stale.item.id, title: "Old" }).pipe(Effect.flip);
      assert.include(refused.message, "no longer needed");

      const lost = yield* upsert({
        ownerThreadId: ThreadId.make("archived-chat"),
        title: "Gone",
        createNew: true,
      });
      if (lost.result === "ambiguous") return assert.fail("unexpected ambiguity");
      const result = yield* service.dispatch({
        type: "dismiss",
        id: lost.item.id,
        version: lost.item.version,
      });
      assert.strictEqual(result.failed[0]?.ownerThreadId, "archived-chat");
      assert.strictEqual((yield* service.get(lost.item.id))?.state, "done");
    }),
  );

  it.effect("refuses a dismiss of a changed item and keeps the source in the owner chat", () =>
    Effect.gen(function* () {
      const service = yield* PendingItemsService;
      const owner = ThreadId.make("source-owner");
      const created = yield* upsert({ ownerThreadId: owner, title: "Pick a logo" });
      if (created.result === "ambiguous") return assert.fail("unexpected ambiguity");
      yield* upsert({
        ownerThreadId: owner,
        id: created.item.id,
        title: "Pick a logo",
        question: "Which?",
      });
      const refused = yield* service
        .dispatch({ type: "dismiss", id: created.item.id, version: created.item.version })
        .pipe(Effect.flip);
      assert.strictEqual(refused.code, "changed");
      assert.strictEqual((yield* service.get(created.item.id))?.state, "open");
      assert.strictEqual((yield* service.get(created.item.id))?.sourceMessageId, "message-1");

      // A sub-agent files for its parent: its own turn is not in the parent's history.
      const forParent = yield* upsert({
        ownerThreadId: owner,
        ownerExplicit: true,
        callerThreadId: ThreadId.make("source-sub-agent"),
        title: "Approve the palette",
        messageId: "sub-message",
        createNew: true,
      });
      if (forParent.result === "ambiguous") return assert.fail("unexpected ambiguity");
      assert.strictEqual((yield* service.get(forParent.item.id))?.sourceMessageId, null);

      // Moving an item to another chat drops the old chat's source.
      yield* upsert({
        id: created.item.id,
        title: "Pick a logo",
        ownerThreadId: ThreadId.make("source-other"),
        ownerExplicit: true,
        callerThreadId: owner,
      });
      assert.strictEqual((yield* service.get(created.item.id))?.sourceMessageId, null);
    }),
  );

  it.effect("still tells the chat when the request is dropped during the send", () =>
    Effect.gen(function* () {
      const service = yield* PendingItemsService;
      sent.length = 0;
      const slow = { started: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() };
      slowDelivery = slow;
      const created = yield* upsert({ ownerThreadId: ThreadId.make("slow-chat"), title: "Slow" });
      if (created.result === "ambiguous") return assert.fail("unexpected ambiguity");
      const request = yield* Effect.forkChild(
        service.dispatch({ type: "dismiss", id: created.item.id, version: created.item.version }),
      );
      // The item is saved as done before the notice starts; the socket drops during the notice.
      yield* Deferred.await(slow.started);
      assert.strictEqual((yield* service.get(created.item.id))?.state, "done");
      const drop = yield* Effect.forkChild(Fiber.interrupt(request));
      yield* Deferred.succeed(slow.release, undefined);
      yield* Fiber.join(drop);
      assert.isTrue(sent.some((message) => message.threadId === "slow-chat"));
    }),
  );
});
