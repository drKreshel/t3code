import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isPendingDismissal, type PendingItemDetail } from "@t3tools/contracts/forkPending";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  CheckIcon,
  CircleSlashIcon,
  LightbulbIcon,
  MessageSquareIcon,
  RotateCcwIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent } from "react";

import ChatMarkdown from "../ChatMarkdown";
import { RelativeTime } from "../RelativeTime";
import { useThreadMarkdownContext } from "../threadPins/ThreadPinsContent";
import { ProjectIcon } from "../scheduledTasks/scheduledTasksShared";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useProject, useQuietThreadShell } from "../../state/entities";
import { usePendingDispatch } from "../../state/pending";
import { PendingAnswer } from "./PendingAnswer";
import { ticketRoute } from "./pending.logic";
import { revealMessageHash } from "./revealMessage";
import { usePendingAnswer } from "./usePendingAnswer";

const isEditable = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function TicketKeyLink({ ticketKey }: { readonly ticketKey: string }) {
  const route = ticketRoute(ticketKey);
  const label = <span className="font-mono text-xs">{ticketKey}</span>;
  return route ? (
    <Link
      to="/boards/$boardKey/$ticketNumber"
      params={route}
      className="text-muted-foreground hover:text-foreground"
    >
      {label}
    </Link>
  ) : (
    <span className="text-muted-foreground">{label}</span>
  );
}

/**
 * One item in full: question, recommendation, context, the answer form (or the
 * sent answer and outcome once done), the question thread, and links.
 */
export function PendingDetail({
  environmentId,
  item,
  keyboard,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: PendingItemDetail;
  /** The page's keys (1-9, ⌘↵, e) act on this item. */
  readonly keyboard: boolean;
}) {
  const navigate = useNavigate();
  const dispatch = usePendingDispatch();
  const answer = usePendingAnswer(environmentId, item);
  const ownerRef = scopeThreadRef(environmentId, item.ownerThreadId);
  const owner = useQuietThreadShell(ownerRef);
  // File links and $skill names open in the owner chat's workspace, as in its pinned notes.
  const markdown = useThreadMarkdownContext(ownerRef);
  const markdownProps = {
    cwd: markdown.cwd,
    threadRef: ownerRef,
    skills: markdown.skills,
    isStreaming: false,
  };
  const project = useProject({ environmentId, projectId: item.projectId });
  const open = item.state === "open";

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!open || event.defaultPrevented) return;
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      if (item.kind === "todo") void answer.markDone();
      else void answer.send();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || isEditable(event.target)) return;
    if (item.kind === "todo" && event.key === "e") {
      event.preventDefault();
      void answer.markDone();
      return;
    }
    const index = Number(event.key);
    const option = Number.isInteger(index) && index >= 1 ? item.options[index - 1] : undefined;
    if (option !== undefined) {
      event.preventDefault();
      answer.choose(option.id);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to window keys while this item is the page's selection
  useEffect(() => {
    if (!keyboard) return;
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [keyboard]);

  // Lands on the message whose turn filed the item, when it is known.
  const openChat = () =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: item.ownerThreadId },
      ...(item.sourceMessageId === null
        ? {}
        : { hash: revealMessageHash(item.sourceMessageId), resetScroll: false }),
    });
  const dismissed = isPendingDismissal(item.answer);
  // Angle brackets keep paths with spaces a link.
  const linksMarkdown = item.links.map((link) => `- [${link.label}](<${link.url}>)`).join("\n");

  return (
    <article className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-6">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs text-muted-foreground">{item.id}</span>
          {item.priority === "high" ? <Badge variant="warning">High</Badge> : null}
          {item.priority === "low" ? <Badge variant="outline">Low</Badge> : null}
          {item.kind === "todo" ? <Badge variant="info">To do</Badge> : null}
          {open ? null : <Badge variant="success">Done</Badge>}
        </div>
        <h2 className="text-lg font-semibold text-balance">{item.title}</h2>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <ProjectIcon project={project ?? undefined} fallbackTitle="Project" />
            {project?.title}
          </span>
          {item.ticketKey ? <TicketKeyLink ticketKey={item.ticketKey} /> : null}
          <span>
            Updated <RelativeTime timestamp={item.updatedAt} />
          </span>
          <SharedTooltipTrigger
            label={
              item.sourceMessageId === null
                ? "Open the chat"
                : "Open the chat where the agent filed this item"
            }
            render={<Button size="xs" variant="ghost" onClick={openChat} />}
          >
            <MessageSquareIcon />
            <span className="max-w-56 truncate">{owner?.title ?? "Open chat"}</span>
          </SharedTooltipTrigger>
        </div>
      </header>

      {item.question ? <p className="text-base font-medium">{item.question}</p> : null}
      {item.recommendation ? (
        <Alert variant="success" role="note" controlAlignment="first-line">
          <LightbulbIcon />
          <AlertTitle>Recommendation</AlertTitle>
          <AlertDescription>{item.recommendation}</AlertDescription>
        </Alert>
      ) : null}
      {item.context ? (
        <Section title="Context">
          <div className="text-sm">
            <ChatMarkdown text={item.context} {...markdownProps} />
          </div>
        </Section>
      ) : null}
      {item.links.length > 0 ? (
        <Section title="Links">
          <div className="text-sm">
            <ChatMarkdown text={linksMarkdown} {...markdownProps} />
          </div>
        </Section>
      ) : null}

      {open ? (
        <Section title={item.kind === "todo" ? "Your check" : "Your answer"}>
          <PendingAnswer item={item} answer={answer} showKeys={keyboard} />
        </Section>
      ) : (
        <Section title="Answer">
          <Alert role="note" controlAlignment="first-line">
            {dismissed ? <CircleSlashIcon /> : <CheckIcon />}
            <AlertTitle>
              {item.answer === null
                ? "Closed by the agent without an answer"
                : (item.answer.label ?? "Answered in writing")}
            </AlertTitle>
            <AlertDescription>
              {item.answer ? (
                <span>
                  {dismissed ? "You closed it " : "You answered "}
                  <RelativeTime timestamp={item.answer.at} />.
                </span>
              ) : null}
              {item.answer?.text ? (
                <p className="whitespace-pre-wrap text-foreground">{item.answer.text}</p>
              ) : null}
              {item.outcome ? (
                <p>
                  <span className="font-medium text-foreground">Outcome: </span>
                  {item.outcome}
                </p>
              ) : null}
            </AlertDescription>
            <AlertAction>
              <Button
                size="xs"
                variant="outline"
                onClick={() => void dispatch(environmentId, { type: "reopen", id: item.id })}
              >
                <RotateCcwIcon />
                Reopen
              </Button>
            </AlertAction>
          </Alert>
        </Section>
      )}

      {item.messages.length > 0 ? (
        <Section title="Questions">
          <ol className="flex flex-col gap-2">
            {item.messages.map((message) => (
              <li
                key={message.id}
                className={
                  message.from === "user"
                    ? "ml-8 rounded-lg bg-accent/50 px-3 py-2 text-sm"
                    : "mr-8 rounded-lg border border-border px-3 py-2 text-sm"
                }
              >
                <div className="mb-1 text-xs text-muted-foreground">
                  {message.from === "user" ? "You" : "Agent"} ·{" "}
                  <RelativeTime timestamp={message.at} />
                </div>
                <ChatMarkdown text={message.text} {...markdownProps} />
              </li>
            ))}
          </ol>
        </Section>
      ) : null}
    </article>
  );
}
