/**
 * Fork: `t3-code` MCP tools for pending items. The server matches items by
 * ticket or owner chat and title, so an agent never lists items to avoid a duplicate.
 */
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  PENDING_CONTEXT_MAX_LENGTH,
  PENDING_LINKS_MAX,
  PENDING_OPTIONS_MAX,
  PENDING_TEXT_MAX_LENGTH,
  PENDING_TITLE_MAX_LENGTH,
  PendingError,
  PendingItemKind,
  PendingItemPriority,
  PendingItemState,
} from "@t3tools/contracts/forkPending";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";

// The tools act as the calling thread, so McpToolAccess may refuse the caller first.
const shared = {
  failure: Schema.Union([PendingError, OrchestratorMcpFailure]),
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
};

const ItemId = TrimmedNonEmptyString.annotate({ description: "The item's id, such as P-12." });

const ItemLine = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  state: PendingItemState,
  priority: PendingItemPriority,
  kind: PendingItemKind,
  ticket: Schema.NullOr(Schema.String),
  ownerThreadId: Schema.String,
  updatedAt: Schema.String,
});

const UpsertPendingItemTool = Tool.make("upsert_pending_item", {
  ...shared,
  description:
    "Leave the user an item to handle later without blocking this chat: a decision between options, an approval, or a manual check. The user answers it on the Pending page, and the answer comes back to this chat as a new message. Call it again whenever the item changes: the server finds the item by ticket (or, without a ticket, by this chat) and title, so never list items first to avoid a duplicate. It returns `ambiguous` with candidates when the title matches no open item but others exist there: if a candidate is the same subject under different words, call again with its `id`; only when none is, call again with `createNew: true`. A done item changes only with its `id` and `reopen: true`, and only when the user's answer no longer applies. Write `question` and `context` to stand alone: the user reads only the item, not this chat. When you cannot continue at all without the user, use request_human instead.",
  parameters: Schema.Struct({
    id: Schema.optional(ItemId).annotate({
      description: "Update this item. Omit to let the server match by ticket and title.",
    }),
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(PENDING_TITLE_MAX_LENGTH)).annotate({
      description: "Short subject, 3-8 words, such as 'Pick the photo vendor'.",
    }),
    ticket: Schema.optional(TrimmedNonEmptyString).annotate({
      description: "Ticket key like WEB-12 when the item belongs to a ticket.",
    }),
    kind: Schema.optional(PendingItemKind).annotate({
      description:
        "`decision` (default): the user chooses or writes an answer. `todo`: a manual check or approval the user marks Done, with an optional note.",
    }),
    priority: Schema.optional(PendingItemPriority).annotate({
      description:
        "`normal` by default. `high` only when something gets worse while the item waits: money is lost, production is broken, or a person outside is waiting on it. An item you would like answered soon, or one about an important topic, stays `normal`. `low` for nice-to-have.",
    }),
    question: Schema.optional(
      Schema.String.check(Schema.isMaxLength(PENDING_TEXT_MAX_LENGTH)),
    ).annotate({ description: "The one question the user answers, in a sentence." }),
    recommendation: Schema.optional(
      Schema.String.check(Schema.isMaxLength(PENDING_TEXT_MAX_LENGTH)),
    ).annotate({ description: "What you would do and why, in a sentence or two." }),
    context: Schema.optional(
      Schema.String.check(Schema.isMaxLength(PENDING_CONTEXT_MAX_LENGTH)),
    ).annotate({
      description:
        "Markdown background: what you found, what each option costs. Link files by absolute path, boards as [WEB](/boards/WEB), tickets as [WEB-12](/boards/WEB/12).",
    }),
    options: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: Schema.optional(TrimmedNonEmptyString).annotate({
            description: "Stable id; letters a, b, c… by default.",
          }),
          label: TrimmedNonEmptyString.annotate({ description: "Short choice, 1-6 words." }),
          description: Schema.optional(Schema.String).annotate({
            description: "What you will do if the user picks it.",
          }),
          recommended: Schema.optional(Schema.Boolean),
        }),
      )
        .check(Schema.isMaxLength(PENDING_OPTIONS_MAX))
        .annotate({
          description:
            "Complete choices for a decision; mark at most one recommended. The user can always write something else. Omit for a free-text answer.",
        }),
    ),
    links: Schema.optional(
      Schema.Array(Schema.Struct({ label: TrimmedNonEmptyString, url: TrimmedNonEmptyString }))
        .check(Schema.isMaxLength(PENDING_LINKS_MAX))
        .annotate({ description: "Evidence: absolute file paths or URLs." }),
    ),
    ownerThreadId: Schema.optional(TrimmedNonEmptyString).annotate({
      description:
        "The chat that receives the answer: this chat by default. A sub-agent (such as a scheduled run's) passes its parent chat so the answer reaches the chat that keeps the work.",
    }),
    createNew: Schema.optional(Schema.Boolean).annotate({
      description: "Create a new item after `ambiguous` showed no candidate is the same subject.",
    }),
    reopen: Schema.optional(Schema.Boolean).annotate({
      description: "With `id`: change a done item and open it again.",
    }),
  }),
  success: Schema.Struct({
    result: Schema.Literals(["created", "updated", "ambiguous"]),
    item: Schema.optional(ItemLine),
    candidates: Schema.optional(
      Schema.Array(
        Schema.Struct({ id: Schema.String, title: Schema.String, state: PendingItemState }),
      ),
    ),
  }),
})
  .annotate(Tool.Title, "Create or update a pending item")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ListPendingItemsTool = Tool.make("list_pending_items", {
  ...shared,
  description:
    "List pending items, one short line each, never their context. Defaults to open items in every project. upsert_pending_item matches by itself, so do not call this before it.",
  parameters: Schema.Struct({
    ticket: Schema.optional(TrimmedNonEmptyString).annotate({
      description: "Ticket key like WEB-12.",
    }),
    ownerThreadId: Schema.optional(TrimmedNonEmptyString).annotate({
      description: "Only items this chat owns; pass your own thread id for yours.",
    }),
    projectId: Schema.optional(TrimmedNonEmptyString),
    state: Schema.optional(Schema.Literals(["open", "done", "all"])).annotate({
      description: "`open` by default.",
    }),
    query: Schema.optional(TrimmedNonEmptyString).annotate({ description: "Words in the title." }),
  }),
  success: Schema.Struct({ items: Schema.Array(ItemLine) }),
})
  .annotate(Tool.Title, "List pending items")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ReplyPendingItemTool = Tool.make("reply_pending_item", {
  ...shared,
  description:
    "Answer the user's question about a pending item (a message that starts 'Pending · the user asks about an item'). The answer shows in the item's thread on the Pending page, and the item stays open. If the answer changes the question, options, or recommendation, also update the item with upsert_pending_item and its id.",
  parameters: Schema.Struct({
    id: ItemId,
    text: TrimmedNonEmptyString.check(Schema.isMaxLength(PENDING_TEXT_MAX_LENGTH)).annotate({
      description: "Your answer, short markdown.",
    }),
  }),
  success: ItemLine,
})
  .annotate(Tool.Title, "Reply on a pending item")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ClosePendingItemTool = Tool.make("close_pending_item", {
  ...shared,
  description:
    "Mark a pending item done and record what you did. After a message that starts 'Pending · the user answered', act on the answer, then call this with the outcome; on an answered item it writes only the outcome. Also close an item that no longer needs the user.",
  parameters: Schema.Struct({
    id: ItemId,
    outcome: Schema.optional(
      TrimmedNonEmptyString.check(Schema.isMaxLength(PENDING_TEXT_MAX_LENGTH)),
    ).annotate({ description: "What you did with the answer, in one or two sentences." }),
  }),
  success: ItemLine,
})
  .annotate(Tool.Title, "Close a pending item")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const PendingToolkit = Toolkit.make(
  UpsertPendingItemTool,
  ListPendingItemsTool,
  ReplyPendingItemTool,
  ClosePendingItemTool,
);
