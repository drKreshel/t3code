import {
  OrchestratorMcpFailure,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import type * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";

/** A message a person typed, not one an agent, a scheduled task or T3 Code sent. */
function isTypedByUser(
  message: Pick<
    OrchestrationV2ConversationMessage,
    | "role"
    | "createdBy"
    | "scheduledTaskId"
    | "notification"
    | "delegatedCompletion"
    | "idleCompaction"
  >,
): boolean {
  return (
    message.role === "user" &&
    message.createdBy === "user" &&
    message.scheduledTaskId === undefined &&
    message.notification === undefined &&
    message.delegatedCompletion === undefined &&
    message.idleCompaction === undefined
  );
}

const refusal = () =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message:
      "Only the user settles chats. An agent can settle a chat only in a turn that the user's own message started. Leave the chat as it is.",
  });

/**
 * Agents settle a chat only when the user asked in the current turn: an agent's own judgement,
 * a scheduled run or another agent's message never settles a chat.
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
  const runId = caller.activeRunId;
  if (runId === null) return yield* refusal();
  const { messages } = yield* threads
    .getProjectThreadRecords({ projectId: caller.projectId, threadId: caller.id }, ["messages"], {
      messageRunIds: [runId],
      messageRoles: ["user"],
    })
    .pipe(Effect.mapError(refusal));
  if (!messages.some(isTypedByUser)) return yield* refusal();
});

/**
 * A subagent settles when the user settles or archives its parent, never once its own work ends.
 * A task delegated from a linked environment has no parent here, so it settles like any chat.
 */
export const followsParentSettlement = (
  thread: Pick<OrchestrationV2ThreadShell, "lineage">,
): boolean => thread.lineage.relationshipToParent === "subagent";
