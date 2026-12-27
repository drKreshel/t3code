import { it } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import type * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import type * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { requireUserAskedToSettle } from "./agentSettle.ts";

type Records = ThreadManagement.ThreadManagementService["Service"]["getProjectThreadRecords"];
type Message = Pick<
  OrchestrationV2ConversationMessage,
  | "role"
  | "createdBy"
  | "creationSource"
  | "scheduledTaskId"
  | "senderThreadId"
  | "delegatedCompletion"
  | "notification"
>;

const runId = RunId.make("run:caller:1");
const caller = {
  id: ThreadId.make("caller"),
  projectId: ProjectId.make("project"),
  activeRunId: runId,
} as OrchestrationV2ThreadShell;
const threadScope = {} as McpInvocationContext.McpInvocationScope;

const threadsWith = (
  messagesByRun: ReadonlyMap<RunId, ReadonlyArray<Message>>,
  spawningRunByChild: ReadonlyMap<ThreadId, RunId> = new Map(),
) => {
  const getProjectThreadRecords = ((_input, _fields, filter) => {
    const [requested] = filter?.messageRunIds ?? [];
    const [child] = filter?.subagentChildThreadIds ?? [];
    const spawningRun = child === undefined ? undefined : spawningRunByChild.get(child);
    return Effect.succeed({
      messages: requested === undefined ? [] : (messagesByRun.get(requested) ?? []),
      subagents: spawningRun === undefined ? [] : [{ childThreadId: child, runId: spawningRun }],
    });
  }) as Records;
  return { getProjectThreadRecords };
};

const settleRuns = (
  messagesByRun: ReadonlyMap<RunId, ReadonlyArray<Message>>,
  spawningRunByChild?: ReadonlyMap<ThreadId, RunId>,
) =>
  Effect.exit(
    requireUserAskedToSettle(threadScope, caller, threadsWith(messagesByRun, spawningRunByChild)),
  );

const settle = (
  messages: ReadonlyArray<Message>,
  shell: OrchestrationV2ThreadShell | null = caller,
  scope = threadScope,
) =>
  Effect.exit(
    requireUserAskedToSettle(scope, shell ?? undefined, threadsWith(new Map([[runId, messages]]))),
  );

const delegatingRunId = RunId.make("run:caller:0");
const wokenBy = (parentRunId: RunId): Message => ({
  role: "user",
  createdBy: "system",
  creationSource: "server",
  delegatedCompletion: { parentRunId, generation: 1, taskIds: [] },
});

const typed: Message = { role: "user", createdBy: "user", creationSource: "web" };

describe("requireUserAskedToSettle", () => {
  it.effect("allows a settle in a turn the user's own message started", () =>
    Effect.gen(function* () {
      expect(Exit.isSuccess(yield* settle([typed]))).toBe(true);
    }),
  );

  it.effect("refuses a settle in a turn another agent's message started", () =>
    Effect.gen(function* () {
      const sent: Message = {
        role: "user",
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: ThreadId.make("subagent"),
      };
      expect(Exit.isFailure(yield* settle([sent]))).toBe(true);
    }),
  );

  it.effect("allows a settle in a turn a scheduled task started, whoever created the task", () =>
    Effect.gen(function* () {
      const task = ScheduledTaskId.make("task");
      const byUser: Message = { ...typed, scheduledTaskId: task };
      const byAgent: Message = {
        role: "user",
        createdBy: "agent",
        creationSource: "mcp",
        scheduledTaskId: task,
      };
      expect(Exit.isSuccess(yield* settle([byUser]))).toBe(true);
      expect(Exit.isSuccess(yield* settle([byAgent]))).toBe(true);
    }),
  );

  it.effect("allows a settle in a turn woken by a sub-agent that a scheduled turn delegated", () =>
    Effect.gen(function* () {
      const scheduled: Message = {
        role: "user",
        createdBy: "agent",
        creationSource: "mcp",
        scheduledTaskId: ScheduledTaskId.make("task"),
      };
      const exit = yield* settleRuns(
        new Map([
          [runId, [wokenBy(delegatingRunId)]],
          [delegatingRunId, [scheduled]],
        ]),
      );
      expect(Exit.isSuccess(exit)).toBe(true);
    }),
  );

  it.effect(
    "refuses a settle in a turn woken by a sub-agent that another agent's turn delegated",
    () =>
      Effect.gen(function* () {
        const sent: Message = {
          role: "user",
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: ThreadId.make("other"),
        };
        const exit = yield* settleRuns(
          new Map([
            [runId, [wokenBy(delegatingRunId)]],
            [delegatingRunId, [sent]],
          ]),
        );
        expect(Exit.isFailure(exit)).toBe(true);
      }),
  );

  it.effect("follows a provider's own sub-agent wake back to the turn that spawned the child", () =>
    Effect.gen(function* () {
      const child = ThreadId.make("thread:subagent:native");
      const nativeWake: Message = {
        role: "user",
        createdBy: "agent",
        creationSource: "server",
        notification: {
          source: { kind: "subagent", childThreadId: child },
          outcome: "completed",
          summary: "Subagent finished",
        },
      };
      const scheduled: Message = {
        role: "user",
        createdBy: "user",
        creationSource: "web",
        scheduledTaskId: ScheduledTaskId.make("task"),
      };
      const sent: Message = {
        role: "user",
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: ThreadId.make("other"),
      };
      const spawnedBy = new Map([[child, delegatingRunId]]);
      const afterScheduled = yield* settleRuns(
        new Map([
          [runId, [nativeWake]],
          [delegatingRunId, [scheduled]],
        ]),
        spawnedBy,
      );
      const afterAgentMessage = yield* settleRuns(
        new Map([
          [runId, [nativeWake]],
          [delegatingRunId, [sent]],
        ]),
        spawnedBy,
      );
      expect(Exit.isSuccess(afterScheduled)).toBe(true);
      expect(Exit.isFailure(afterAgentMessage)).toBe(true);
    }),
  );

  it.effect("refuses a settle when delegated completions point back at each other", () =>
    Effect.gen(function* () {
      const exit = yield* settleRuns(
        new Map([
          [runId, [wokenBy(delegatingRunId)]],
          [delegatingRunId, [wokenBy(runId)]],
        ]),
      );
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );

  it.effect("refuses a settle from an agent with no turn running", () =>
    Effect.gen(function* () {
      const idle = { ...caller, activeRunId: null } as OrchestrationV2ThreadShell;
      expect(Exit.isFailure(yield* settle([typed], idle))).toBe(true);
    }),
  );

  it.effect("refuses a linked environment's agent and allows a plain client", () =>
    Effect.gen(function* () {
      const linked = {
        client: {
          senderThread: {
            environmentId: EnvironmentId.make("elsewhere"),
            threadId: ThreadId.make("remote"),
            title: "Remote",
          },
        },
      } as McpInvocationContext.McpInvocationScope;
      const plain = { client: {} } as McpInvocationContext.McpInvocationScope;
      expect(Exit.isFailure(yield* settle([], null, linked))).toBe(true);
      expect(Exit.isSuccess(yield* settle([], null, plain))).toBe(true);
    }),
  );
});
