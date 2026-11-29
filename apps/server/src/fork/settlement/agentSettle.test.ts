import { it } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import type * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import type * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { requireUserAskedToSettle } from "./agentSettle.ts";

type Records = ThreadManagement.ThreadManagementService["Service"]["getProjectThreadRecords"];
type Message = Pick<
  OrchestrationV2ConversationMessage,
  "role" | "createdBy" | "creationSource" | "scheduledTaskId" | "senderThreadId"
>;

const runId = RunId.make("run:caller:1");
const caller = {
  id: ThreadId.make("caller"),
  projectId: ProjectId.make("project"),
  activeRunId: runId,
} as OrchestrationV2ThreadShell;
const threadScope = {} as McpInvocationContext.McpInvocationScope;

const threadsWith = (messages: ReadonlyArray<Message>) => {
  const getProjectThreadRecords = ((_input, _fields, filter) => {
    expect(filter?.messageRunIds).toEqual([runId]);
    return Effect.succeed({ messages });
  }) as Records;
  return { getProjectThreadRecords };
};

const settle = (
  messages: ReadonlyArray<Message>,
  shell: OrchestrationV2ThreadShell | null = caller,
  scope = threadScope,
) => Effect.exit(requireUserAskedToSettle(scope, shell ?? undefined, threadsWith(messages)));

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

  it.effect("refuses a settle in a turn a scheduled task started", () =>
    Effect.gen(function* () {
      const scheduled: Message = { ...typed, scheduledTaskId: ScheduledTaskId.make("task") };
      expect(Exit.isFailure(yield* settle([scheduled]))).toBe(true);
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
