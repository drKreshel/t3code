import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PendingItemDetail } from "@t3tools/contracts/forkPending";
import { useNavigate } from "@tanstack/react-router";
import { InboxIcon } from "lucide-react";
import { useState } from "react";

import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { Button } from "../ui/button";
import { usePendingEntries, usePendingItem, useThreadPendingCount } from "../../state/pending";
import { PendingAnswer } from "./PendingAnswer";
import { usePendingAnswer } from "./usePendingAnswer";

function BannerAnswer({
  environmentId,
  item,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: PendingItemDetail;
}) {
  const answer = usePendingAnswer(environmentId, item);
  return (
    <div className="flex flex-col gap-2 pb-1">
      {item.question ? <p className="text-sm font-medium">{item.question}</p> : null}
      {item.recommendation ? (
        <p className="text-xs text-muted-foreground">
          <span className="font-medium text-foreground">Recommendation: </span>
          {item.recommendation}
        </p>
      ) : null}
      <PendingAnswer item={item} answer={answer} />
    </div>
  );
}

/** The chat's own open items: a picker when there are several, and the answer form. */
function BannerBody({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const entries = usePendingEntries().filter(
    (entry) =>
      entry.state === "open" &&
      entry.environmentId === environmentId &&
      entry.ownerThreadId === threadId,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const current = entries.find((entry) => entry.id === selectedId) ?? entries[0] ?? null;
  const detail = usePendingItem(current);
  return (
    <div className="flex max-h-[50vh] flex-col gap-2 overflow-y-auto">
      {entries.length > 1 ? (
        <div className="flex flex-wrap gap-1">
          {entries.map((entry) => (
            <Button
              key={entry.id}
              size="xs"
              variant={entry.id === current?.id ? "secondary" : "ghost"}
              onClick={() => setSelectedId(entry.id)}
            >
              <span className="max-w-48 truncate">{entry.title}</span>
            </Button>
          ))}
        </div>
      ) : null}
      {current && detail ? (
        <BannerAnswer key={current.id} environmentId={environmentId} item={detail} />
      ) : null}
    </div>
  );
}

/**
 * The composer notice for a chat that owns open pending items. It reads only
 * the chat's count, so other items changing do not re-render the chat; the
 * answer form loads when the user expands it.
 */
export function usePendingComposerBanner(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): ComposerBannerStackItem | null {
  const navigate = useNavigate();
  const threadKey =
    environmentId === null || threadId === null
      ? null
      : scopedThreadKey(scopeThreadRef(environmentId, threadId));
  const count = useThreadPendingCount(threadKey);
  const [expanded, setExpanded] = useState(false);
  if (count === 0 || environmentId === null || threadId === null) return null;
  return {
    id: "pending-items",
    variant: "info",
    icon: <InboxIcon />,
    title: count === 1 ? "1 pending item" : `${count} pending items`,
    description: "This chat waits on your answer, without blocking.",
    actions: (
      <>
        <Button size="xs" variant="ghost" onClick={() => setExpanded((open) => !open)}>
          {expanded ? "Hide" : "Answer"}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            void navigate({ to: "/pending", search: threadKey === null ? {} : { chat: threadKey } })
          }
        >
          Open Pending
        </Button>
      </>
    ),
    ...(expanded
      ? { children: <BannerBody environmentId={environmentId} threadId={threadId} /> }
      : {}),
  };
}
