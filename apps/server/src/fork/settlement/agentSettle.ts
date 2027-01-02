import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import type * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import type * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";

type StartingMessage = Pick<
  OrchestrationV2ConversationMessage,
  | "role"
  | "createdBy"
  | "scheduledTaskId"
  | "notification"
  | "delegatedCompletion"
  | "idleCompaction"
>;

/**
 * A message a person typed, or a scheduled task's prompt. A task an agent created through
 * `schedule_task` still runs the user's standing instruction, so its creator does not matter.
 */
function carriesUserInstruction(message: StartingMessage): boolean {
  if (message.role !== "user") return false;
  if (message.scheduledTaskId !== undefined) return true;
  return (
    message.createdBy === "user" &&
    message.notification === undefined &&
    message.delegatedCompletion === undefined &&
    message.idleCompaction === undefined
  );
}

const MAX_DELEGATION_DEPTH = 8;

const refusal = () =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message:
      "Only the user settles chats. An agent can settle a chat only in a turn that the user's own message or a scheduled task started, or one woken by a sub-agent such a turn delegated. Leave the chat as it is.",
  });

/**
 * Agents settle a chat only when the user asked in the current turn: a turn the user's own message
 * or one of their scheduled tasks started. A turn woken by a finished sub-agent, from
 * `delegate_task` or the provider's own, counts as the turn that started it. An agent's own
 * judgement or another agent's message never settles a chat.
 */
export const requireUserAskedToSettle = Effect.fn("fork.requireUserAskedToSettle")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  caller: OrchestrationV2ThreadShell | undefined,
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "getProjectThreadRecords">,
) {
  if (caller === undefined) {
    // A linked environment's agent: this server cannot see who started its turn.
    if (scope.client?.senderThread !== undefined) return yield* refusal();
    return;
  }
  let runId = caller.activeRunId;
  for (let depth = 0; runId !== null && depth < MAX_DELEGATION_DEPTH; depth++) {
    const { messages } = yield* threads
      .getProjectThreadRecords({ projectId: caller.projectId, threadId: caller.id }, ["messages"], {
        messageRunIds: [runId],
        messageRoles: ["user"],
      })
      .pipe(Effect.mapError(refusal));
    if (messages.some(carriesUserInstruction)) return;
    const delegated = messages.find((message) => message.delegatedCompletion !== undefined);
    if (delegated?.delegatedCompletion !== undefined) {
      runId = delegated.delegatedCompletion.parentRunId;
      continue;
    }
    // A provider's own sub-agent wakes its parent with a notification that names only the child.
    const childThreadId = messages
      .map((message) => message.notification?.source)
      .find((source) => source?.kind === "subagent")?.childThreadId;
    if (childThreadId === undefined) break;
    const { subagents } = yield* threads
      .getProjectThreadRecords(
        { projectId: caller.projectId, threadId: caller.id },
        ["subagents"],
        { subagentChildThreadIds: [childThreadId] },
      )
      .pipe(Effect.mapError(refusal));
    runId = subagents[0]?.runId ?? null;
  }
  return yield* refusal();
});

/**
 * A subagent settles when the user settles or archives its parent, never once its own work ends.
 * A task delegated from a linked environment has no parent here, so it settles like any chat, and
 * so does one a captain took over, which is still the user's own.
 */
export const followsParentSettlement = (
  thread: Pick<OrchestrationV2ThreadShell, "lineage"> & {
    readonly takenOver?: OrchestrationV2AppThread["takenOver"];
  },
): boolean => thread.lineage.relationshipToParent === "subagent" && thread.takenOver == null;
