import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { layerMemory, PendingItemsService } from "../pending/PendingItemsService.ts";
import { PendingToolkitHandlersLive } from "./pendingHandlers.ts";
import { PendingToolkit } from "./pendingTools.ts";

const scopeFor = (threadId: string): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-1"),
  requestNamespace: `session-${threadId}`,
  client: undefined,
  thread: {
    threadId: ThreadId.make(threadId),
    providerSessionId: `session-${threadId}`,
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const tools = Effect.gen(function* () {
  const toolkit = yield* PendingToolkit;
  return <Name extends keyof typeof PendingToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
    caller = "main-chat",
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((chunk) => chunk.at(-1)!.result),
      Effect.provideService(McpInvocationContext.McpInvocationContext, scopeFor(caller)),
    );
});

const shell = (id: string, parentThreadId: string | null) =>
  ({
    id: ThreadId.make(id),
    projectId: ProjectId.make("project-1"),
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    activeRunId: RunId.make(`run-${id}`),
    runtimeMode: "full-access",
    interactionMode: "default",
    archivedAt: null,
    deletedAt: null,
    lineage: {
      parentThreadId: parentThreadId === null ? null : ThreadId.make(parentThreadId),
      relationshipToParent: parentThreadId === null ? null : "subagent",
      rootThreadId: ThreadId.make(parentThreadId ?? id),
    },
  }) as unknown as OrchestrationV2ThreadShell;

const shells = new Map([
  ["main-chat", shell("main-chat", null)],
  ["run-agent", shell("run-agent", "main-chat")],
  ["stranger", shell("stranger", null)],
  [
    "linked-chat",
    {
      ...shell("linked-chat", null),
      linkOrigin: { sessionId: "link-1", label: "laptop", access: "approval-required" },
    } as unknown as OrchestrationV2ThreadShell,
  ],
]);

const TestLayer = McpToolAccess.HandlersLayer.layer(PendingToolkitHandlersLive).pipe(
  Layer.provideMerge(layerMemory),
  Layer.provideMerge(
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (threadId) => Effect.succeed(shells.get(threadId) ?? null),
      getProjectThreadRecords: (input) =>
        Effect.succeed({
          runs: [
            {
              id: RunId.make(`run-${input.threadId}`),
              userMessageId: MessageId.make(`msg-${input.threadId}`),
            },
          ],
        } as never),
      sendToThread: () => Effect.succeed({} as ThreadManagement.ThreadManagementSendResult),
    }),
  ),
  Layer.provide(NodeServices.layer),
);

describe("pending item tools", () => {
  it.layer(TestLayer)((it) => {
    it.effect("records the caller's turn, matches a repeat, and answers ambiguity", () =>
      Effect.gen(function* () {
        const call = yield* tools;
        const created = yield* call("upsert_pending_item", {
          title: "Pick the hosting plan",
          ticket: "WEB-3",
          options: [{ label: "Hobby" }, { label: "Pro", recommended: true }],
        });
        expect(created).toMatchObject({
          result: "created",
          item: { ticket: "WEB-3", ownerThreadId: "main-chat", priority: "normal" },
        });
        const id = (created as { item: { id: string } }).item.id;
        const detail = yield* Effect.flatMap(PendingItemsService, (service) => service.get(id));
        expect(detail).toMatchObject({
          sourceRunId: "run-main-chat",
          sourceMessageId: "msg-main-chat",
          options: [
            { id: "a", label: "Hobby", recommended: false },
            { id: "b", label: "Pro", recommended: true },
          ],
        });

        expect(
          yield* call("upsert_pending_item", { title: "Pick the hosting plan", ticket: "web-3" }),
        ).toMatchObject({ result: "updated", item: { id } });
        expect(
          yield* call("upsert_pending_item", { title: "Choose a host", ticket: "WEB-3" }),
        ).toMatchObject({ result: "ambiguous", candidates: [{ id, state: "open" }] });
      }),
    );

    it.effect("lets a sub-agent file for its parent chat, never for an unrelated one", () =>
      Effect.gen(function* () {
        const call = yield* tools;
        expect(
          yield* call(
            "upsert_pending_item",
            {
              title: "Approve the nightly report",
              kind: "todo",
              ownerThreadId: "main-chat",
              createNew: true,
            },
            "run-agent",
          ),
        ).toMatchObject({ result: "created", item: { ownerThreadId: "main-chat", kind: "todo" } });
        const refused = yield* call(
          "upsert_pending_item",
          { title: "Something else", ownerThreadId: "stranger" },
          "run-agent",
        ).pipe(Effect.flip);
        expect(refused).toMatchObject({ code: "invalid" });

        const listed = yield* call("list_pending_items", { ownerThreadId: "main-chat" });
        expect(listed).toMatchObject({
          items: expect.arrayContaining([
            expect.objectContaining({ title: "Approve the nightly report" }),
          ]),
        });
      }),
    );

    it.effect("replies keep an item open and close records the outcome", () =>
      Effect.gen(function* () {
        const call = yield* tools;
        const created = (yield* call("upsert_pending_item", {
          title: "Keep the old endpoint",
          createNew: true,
        })) as { item: { id: string } };
        expect(
          yield* call("reply_pending_item", {
            id: created.item.id,
            text: "It serves 3% of calls.",
          }),
        ).toMatchObject({ state: "open" });
        expect(
          yield* call("close_pending_item", { id: created.item.id, outcome: "Removed it." }),
        ).toMatchObject({ state: "done" });
      }),
    );

    it.effect("refuses changes by id from an unrelated chat, except on ticket items", () =>
      Effect.gen(function* () {
        const call = yield* tools;
        const own = (yield* call("upsert_pending_item", {
          title: "Rotate the API key",
          createNew: true,
        })) as { item: { id: string } };
        expect(
          yield* call("close_pending_item", { id: own.item.id }, "stranger").pipe(Effect.flip),
        ).toMatchObject({ code: "invalid" });
        expect(
          yield* call(
            "upsert_pending_item",
            { id: own.item.id, title: "Rotate the API key", ownerThreadId: "stranger" },
            "stranger",
          ).pipe(Effect.flip),
        ).toMatchObject({ code: "invalid" });
        // The parent's sub-agent may act on the parent's item.
        expect(
          yield* call(
            "reply_pending_item",
            { id: own.item.id, text: "Done tonight." },
            "run-agent",
          ),
        ).toMatchObject({ state: "open" });

        const shared = (yield* call("upsert_pending_item", {
          title: "Ship date for WEB-9",
          ticket: "WEB-9",
        })) as { item: { id: string } };
        // A link paired below full access may not touch local chats' items, ticket or not.
        expect(
          yield* call("reply_pending_item", { id: shared.item.id, text: "x" }, "linked-chat").pipe(
            Effect.flip,
          ),
        ).toMatchObject({ code: "invalid" });
        expect(yield* call("close_pending_item", { id: shared.item.id }, "stranger")).toMatchObject(
          { state: "done" },
        );
      }),
    );
  });
});
