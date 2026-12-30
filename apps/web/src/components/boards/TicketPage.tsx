import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { TicketComment, TicketEvent, TicketPriority } from "@t3tools/contracts/forkBoards";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  FolderIcon,
  MessageSquarePlusIcon,
  PlusIcon,
  Trash2Icon,
  UnlinkIcon,
  XIcon,
} from "lucide-react";
import {
  createContext,
  use,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { useBoardsDispatch, useTicketDetail } from "../../state/boards";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { useMessages } from "gt-react";
import ChatMarkdown from "../ChatMarkdown";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { TicketWorkspaceSection } from "./WorkspaceSettings";
import { OpenInNewWindowButton } from "./OpenInNewWindowButton";
import { SubTicketProgressMeter } from "./SubTicketProgressMeter";
import { TicketPins } from "./TicketPins";
import { isBoardWindow, openInMainWindow } from "../../boardWindow";
import {
  boardSearchFrom,
  boardTagCounts,
  describeTicketEvent,
  subTicketProgress,
  ticketDescendantIds,
} from "./boards.logic";
import { TicketTagsEditor } from "./TicketTagsEditor";
import { BoardsPageFrame, BoardsStatusMessage } from "./BoardsPageFrame";
import { columnDotClass, PRIORITIES, PRIORITY_LABEL } from "./boardsPresentation";
import { useBoardsModel, type TicketView } from "./useBoardsModel";
import { usePickProjectKey, useProjectLookup, useStartTicketSession } from "./useTicketActions";

export interface TicketSearch {
  /** Set by a board window: drafts live in the window that makes them, so main starts the chat. */
  readonly startSession?: "now" | "pick" | undefined;
}

/** A ticket's details, criteria, requirements, chats, comments, and timeline. */
export function TicketPage({
  boardKey,
  ticketNumber,
  search = {},
}: {
  readonly boardKey: string;
  readonly ticketNumber: number;
  readonly search?: TicketSearch;
}) {
  const model = useBoardsModel();
  const navigate = useNavigate();
  const startSession = useStartTicketSession();
  const startedRef = useRef<string | null>(null);
  const board = model.status === "ready" ? model.index.boardByKey.get(boardKey) : undefined;
  const view =
    model.status === "ready" && board
      ? [...model.viewById.values()].find(
          (candidate) =>
            candidate.board.id === board.id && candidate.ticket.number === ticketNumber,
        )
      : undefined;
  const label = `${boardKey}-${ticketNumber}`;
  const startRequest =
    view && search.startSession ? `${view.ticket.id}:${search.startSession}` : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- acts once on a start request a board window sent through the router, then clears it from the URL
  useEffect(() => {
    if (!view || !search.startSession || startRequest === startedRef.current) return;
    startedRef.current = startRequest;
    void navigate({
      to: "/boards/$boardKey/$ticketNumber",
      params: { boardKey, ticketNumber: String(ticketNumber) },
      search: {},
      replace: true,
    });
    void startSession(view, { pickProject: search.startSession === "pick" });
  }, [boardKey, navigate, search.startSession, startRequest, startSession, ticketNumber, view]);
  if (model.status !== "ready" || !board || !view) {
    return (
      <BoardsPageFrame
        crumbs={[
          board
            ? { label: board.name, boardIcon: board.icon ?? null, to: { boardKey } }
            : { label: boardKey },
          { label },
        ]}
      >
        <BoardsStatusMessage>
          {model.status === "loading"
            ? "Loading ticket…"
            : model.status === "unavailable"
              ? "Boards are unavailable. They need this computer's own server to be running."
              : `There is no ticket ${label}.`}
        </BoardsStatusMessage>
      </BoardsPageFrame>
    );
  }
  return (
    <BoardsPageFrame
      crumbs={[
        { label: board.name, boardIcon: board.icon ?? null, to: { boardKey } },
        { label: view.label },
      ]}
      actions={
        <OpenInNewWindowButton
          path={`/boards/${board.key}/${view.ticket.number}`}
          label="Open ticket in new window"
        />
      }
    >
      {/* Keyed so drafts never carry over when the page shows another ticket. */}
      <TicketBody key={view.ticket.id} view={view} viewById={model.viewById} />
    </BoardsPageFrame>
  );
}

/**
 * Where ticket links lead. In the board's side panel, a linked ticket opens in
 * its board's panel (another board's table if it lives there); elsewhere links
 * open the full ticket page.
 */
const TicketLinkTargetContext = createContext<"page" | "panel">("page");

/** The ticket's sections, on its page or in the board's side panel. */
export function TicketBody({
  view,
  viewById,
  layout = "page",
}: {
  readonly view: TicketView;
  readonly viewById: ReadonlyMap<string, TicketView>;
  readonly layout?: "page" | "panel";
}) {
  const detail = useTicketDetail(view.ticket.id);
  const comments = detail?.comments ?? [];
  const handoff = comments.toReversed().find((comment) => comment.isHandoff) ?? null;
  const readOnly = view.board.archivedAt !== null || view.ticket.archivedAt !== null;
  const Container = layout === "page" ? PageContainer : PanelContainer;
  return (
    <TicketLinkTargetContext value={layout}>
      <Container>
        {/* Sized by its container, so the narrow side panel stacks the properties. */}
        <div className="@container">
          <div className="grid gap-8 @2xl:grid-cols-[minmax(0,1fr)_14rem] @4xl:grid-cols-[minmax(0,1fr)_16rem]">
            <div className="flex min-w-0 flex-col gap-6">
              <TicketHeading view={view} readOnly={readOnly} />
              {view.attention ? <TicketAttentionBanner view={view} readOnly={readOnly} /> : null}
              {handoff ? (
                <FoldedCard
                  defaultOpen={false}
                  preview={handoff.body}
                  title={
                    <span className="text-xs font-medium text-muted-foreground">
                      Latest handoff
                    </span>
                  }
                >
                  <ChatMarkdown text={handoff.body} cwd={undefined} isStreaming={false} />
                </FoldedCard>
              ) : null}
              <DescriptionSection view={view} readOnly={readOnly} />
              <SubTicketsSection view={view} viewById={viewById} readOnly={readOnly} />
              <CriteriaSection view={view} readOnly={readOnly} />
              <SessionsSection view={view} readOnly={readOnly} />
              <TicketWorkspaceSection
                ticketId={view.ticket.id}
                boardId={view.board.id}
                projectKey={view.ticket.projectKey ?? view.board.defaultProjectKey}
                readOnly={readOnly}
              />
              <CommentsSection
                view={view}
                comments={comments}
                loading={detail === null}
                readOnly={readOnly}
              />
              <TimelineSection events={detail?.events ?? []} />
            </div>
            <TicketProperties view={view} viewById={viewById} readOnly={readOnly} />
          </div>
        </div>
      </Container>
    </TicketLinkTargetContext>
  );
}

function PageContainer({ children }: { readonly children: ReactNode }) {
  return <WorkspacePageContainer width="expanded">{children}</WorkspacePageContainer>;
}

function PanelContainer({ children }: { readonly children: ReactNode }) {
  return <div className="flex flex-col px-5 pt-4 pb-12">{children}</div>;
}

function TicketHeading({
  view,
  readOnly,
}: {
  readonly view: TicketView;
  readonly readOnly: boolean;
}) {
  const dispatch = useBoardsDispatch();
  const [title, setTitle] = useState<string | null>(null);
  if (title === null || readOnly) {
    return (
      <h2
        className={cn("text-xl font-semibold text-foreground", !readOnly && "cursor-text")}
        onClick={() => {
          if (!readOnly) setTitle(view.ticket.title);
        }}
      >
        {view.ticket.title}
      </h2>
    );
  }
  const save = () => {
    const trimmed = title.trim();
    if (trimmed && trimmed !== view.ticket.title) {
      void dispatch({ type: "ticket.update", ticketId: view.ticket.id, title: trimmed });
    }
    setTitle(null);
  };
  return (
    <Input
      autoFocus
      aria-label="Ticket title"
      size="lg"
      value={title}
      onChange={(event) => setTitle(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === "Enter") save();
        else if (event.key === "Escape") setTitle(null);
      }}
    />
  );
}

function SectionHeading({
  children,
  actions,
}: {
  readonly children: string;
  readonly actions?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2">
      <h2 className="text-sm font-medium text-foreground">{children}</h2>
      {actions ? <div className="ml-auto flex items-center gap-1">{actions}</div> : null}
    </div>
  );
}

function DescriptionSection({
  view,
  readOnly,
}: {
  readonly view: TicketView;
  readonly readOnly: boolean;
}) {
  const dispatch = useBoardsDispatch();
  const [draft, setDraft] = useState<string | null>(null);
  const description = view.ticket.description;
  return (
    <section className="flex flex-col gap-2">
      <SectionHeading
        actions={
          !readOnly && draft === null ? (
            <Button size="xs" variant="ghost" onClick={() => setDraft(description)}>
              Edit
            </Button>
          ) : null
        }
      >
        Description
      </SectionHeading>
      {draft !== null ? (
        <div className="flex flex-col gap-2">
          <Textarea
            autoFocus
            aria-label="Description"
            rows={8}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button size="xs" variant="outline" onClick={() => setDraft(null)}>
              Cancel
            </Button>
            <Button
              size="xs"
              onClick={() => {
                void dispatch({
                  type: "ticket.update",
                  ticketId: view.ticket.id,
                  description: draft,
                });
                setDraft(null);
              }}
            >
              Save
            </Button>
          </div>
        </div>
      ) : description.trim() ? (
        <ContainedMarkdown text={description} />
      ) : (
        <p className="text-sm text-muted-foreground">No description.</p>
      )}
    </section>
  );
}

/** Taller descriptions fold to this height so the sections below stay in reach. */
const DESCRIPTION_FOLD_REM = 20;

function ContainedMarkdown({ text }: { readonly text: string }) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures rendered markdown height, which images and fonts change after render
  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const measure = () => {
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setOverflows(content.offsetHeight > DESCRIPTION_FOLD_REM * rem);
    };
    measure();
    return observeResize(content, measure);
  }, []);
  const folded = overflows && !expanded;
  return (
    <div className="flex flex-col gap-1">
      <div
        className={cn(
          folded &&
            "max-h-80 overflow-hidden [mask-image:linear-gradient(to_bottom,black_75%,transparent)]",
        )}
      >
        <div ref={contentRef}>
          <ChatMarkdown text={text} cwd={undefined} isStreaming={false} />
        </div>
      </div>
      {overflows ? (
        <Button
          className="self-start"
          size="xs"
          variant="ghost"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? <ChevronUpIcon /> : <ChevronDownIcon />}
          {expanded ? "Show less" : "Show more"}
        </Button>
      ) : null}
    </div>
  );
}

/** Sub-tickets right under the description, with how many reached the last column. */
function SubTicketsSection({
  view,
  viewById,
  readOnly,
}: {
  readonly view: TicketView;
  readonly viewById: ReadonlyMap<string, TicketView>;
  readonly readOnly: boolean;
}) {
  const dispatch = useBoardsDispatch();
  const { ticket } = view;
  const children = view.subTickets.flatMap((child) => {
    const childView = viewById.get(child.id);
    return childView ? [childView] : [];
  });
  // A ticket's own ancestors cannot become its sub-tickets.
  const ancestors = new Set<string>();
  for (
    let current = view.parent;
    current !== null && !ancestors.has(current.id);
    current = viewById.get(current.id)?.parent ?? null
  ) {
    ancestors.add(current.id);
  }
  const candidates = [...viewById.values()]
    .filter(
      (candidate) =>
        candidate.ticket.id !== ticket.id &&
        candidate.ticket.boardId === ticket.boardId &&
        candidate.ticket.archivedAt === null &&
        candidate.ticket.parentId !== ticket.id &&
        !ancestors.has(candidate.ticket.id),
    )
    .toSorted((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  if (children.length === 0 && (readOnly || candidates.length === 0)) return null;
  const progress = subTicketProgress(view.board, view.subTickets);
  return (
    <section className="flex flex-col gap-2">
      <SectionHeading
        actions={progress ? <SubTicketProgressMeter progress={progress} /> : undefined}
      >
        Sub-tickets
      </SectionHeading>
      {children.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {children.map((childView) => (
            <LinkedTicketItem
              key={childView.ticket.id}
              view={childView}
              removeLabel={readOnly ? null : `Remove sub-ticket ${childView.label}`}
              onRemove={() =>
                void dispatch({
                  type: "ticket.setParent",
                  ticketId: childView.ticket.id,
                  parentId: null,
                })
              }
            />
          ))}
        </ul>
      ) : null}
      {!readOnly ? (
        <div className="max-w-80">
          <TicketPicker
            label="Add sub-ticket"
            candidates={candidates}
            onPick={(childId) =>
              void dispatch({ type: "ticket.setParent", ticketId: childId, parentId: ticket.id })
            }
          />
        </div>
      ) : null}
    </section>
  );
}

function CriteriaSection({
  view,
  readOnly,
}: {
  readonly view: TicketView;
  readonly readOnly: boolean;
}) {
  const dispatch = useBoardsDispatch();
  const [text, setText] = useState("");
  const criteria = view.ticket.criteria.toSorted((a, b) => a.position - b.position);
  const checked = criteria.filter((criterion) => criterion.checked).length;
  const add = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setText("");
    void dispatch({ type: "criterion.add", ticketId: view.ticket.id, text: trimmed });
  };
  return (
    <section className="flex flex-col gap-2">
      <SectionHeading
        actions={
          criteria.length > 0 ? (
            <span className="text-xs tabular-nums text-muted-foreground">
              {checked}/{criteria.length}
            </span>
          ) : null
        }
      >
        Acceptance criteria
      </SectionHeading>
      {criteria.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {criteria.map((criterion) => (
            <li key={criterion.id} className="group/criterion flex items-center gap-2 text-sm">
              <Checkbox
                aria-label={criterion.text}
                checked={criterion.checked}
                disabled={readOnly}
                onCheckedChange={(next) =>
                  void dispatch({
                    type: "criterion.update",
                    criterionId: criterion.id,
                    checked: next === true,
                  })
                }
              />
              <span
                className={cn(
                  "min-w-0 flex-1",
                  criterion.checked && "text-muted-foreground line-through",
                )}
              >
                {criterion.text}
              </span>
              {!readOnly ? (
                <span className="opacity-0 group-hover/criterion:opacity-100 focus-within:opacity-100">
                  <Button
                    aria-label="Remove criterion"
                    size="icon-xs"
                    variant="ghost"
                    onClick={() =>
                      void dispatch({ type: "criterion.delete", criterionId: criterion.id })
                    }
                  >
                    <XIcon />
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {!readOnly ? (
        <Input
          size="sm"
          aria-label="New criterion"
          placeholder="Add a criterion, then Enter"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
        />
      ) : null}
    </section>
  );
}

function SessionsSection({
  view,
  readOnly,
}: {
  readonly view: TicketView;
  readonly readOnly: boolean;
}) {
  const messages = useMessages();
  const dispatch = useBoardsDispatch();
  const startSession = useStartTicketSession();
  const knownKeys = new Set(view.threads.map((thread) => threadKeyOf(thread)));
  const unknownCount = view.ticket.threadKeys.filter((key) => !knownKeys.has(key)).length;
  const handleStart = (event: MouseEvent) => {
    const pickProject = event.shiftKey || event.altKey;
    if (isBoardWindow) {
      openInMainWindow(
        `/boards/${view.board.key}/${view.ticket.number}?startSession=${pickProject ? "pick" : "now"}`,
      );
      return;
    }
    void startSession(view, { pickProject });
  };
  return (
    <section className="flex flex-col gap-2">
      <SectionHeading
        actions={
          !readOnly ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button size="xs" variant="outline" onClick={handleStart}>
                    <MessageSquarePlusIcon />
                    Start session
                  </Button>
                }
              />
              <TooltipPopup side="top">Shift-click to pick another project</TooltipPopup>
            </Tooltip>
          ) : null
        }
      >
        Sessions
      </SectionHeading>
      {view.threads.length === 0 && unknownCount === 0 ? (
        <p className="text-sm text-muted-foreground">No chats yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border/60 rounded-lg border border-border/60">
          {view.threads.map((thread) => {
            const status = resolveThreadStatusPill({ thread });
            const threadKey = threadKeyOf(thread);
            return (
              <li
                key={threadKey}
                className="group/session flex items-center gap-2 px-3 py-2 text-sm"
              >
                <span
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    status?.dotClass ?? "bg-muted-foreground/30",
                  )}
                />
                <Link
                  className="min-w-0 truncate hover:underline"
                  to="/$environmentId/$threadId"
                  params={{ environmentId: thread.environmentId, threadId: thread.id }}
                >
                  {thread.title}
                </Link>
                {status ? (
                  <span className={cn("shrink-0 text-xs", status.colorClass)}>
                    {messages(status.label)}
                  </span>
                ) : null}
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                  {formatRelativeTimeLabel(thread.updatedAt, messages)}
                </span>
                {!readOnly ? (
                  <span className="opacity-0 group-hover/session:opacity-100 focus-within:opacity-100">
                    <Button
                      aria-label="Unlink chat"
                      size="icon-xs"
                      variant="ghost"
                      onClick={() =>
                        void dispatch({ type: "thread.link", threadKey, ticketId: null })
                      }
                    >
                      <UnlinkIcon />
                    </Button>
                  </span>
                ) : null}
              </li>
            );
          })}
          {unknownCount > 0 ? (
            <li className="px-3 py-2 text-sm text-muted-foreground">
              {unknownCount} chat{unknownCount === 1 ? "" : "s"} not started yet, archived, or on an
              environment that is not connected
            </li>
          ) : null}
        </ul>
      )}
    </section>
  );
}

function threadKeyOf(thread: EnvironmentThreadShell): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

function commentAuthorLabel(author: string, threadTitleByKey: ReadonlyMap<string, string>): string {
  if (author === "user") return "You";
  const threadKey = author.startsWith("thread:") ? author.slice("thread:".length) : null;
  if (threadKey === null) return author;
  const title = threadTitleByKey.get(threadKey);
  return title ? `Agent in "${title}"` : "Agent";
}

function CommentsSection({
  view,
  comments,
  loading,
  readOnly,
}: {
  readonly view: TicketView;
  readonly comments: ReadonlyArray<TicketComment>;
  readonly loading: boolean;
  readonly readOnly: boolean;
}) {
  const messages = useMessages();
  const dispatch = useBoardsDispatch();
  const [body, setBody] = useState("");
  const [isHandoff, setIsHandoff] = useState(false);
  const threadTitleByKey = new Map(
    view.threads.map((thread) => [threadKeyOf(thread), thread.title]),
  );
  const submit = async () => {
    const trimmed = body.trim();
    if (!trimmed) return;
    const id = await dispatch({
      type: "comment.add",
      ticketId: view.ticket.id,
      body: trimmed,
      ...(isHandoff ? { isHandoff } : {}),
    });
    if (id === undefined) return;
    setBody("");
    setIsHandoff(false);
  };
  return (
    <section className="flex flex-col gap-2">
      <SectionHeading>Comments</SectionHeading>
      {loading ? (
        <p className="text-sm text-muted-foreground">Loading comments…</p>
      ) : comments.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {comments.map((comment) => (
            <FoldedCard
              key={comment.id}
              as="li"
              className="group/comment"
              // Handoffs are long status reports; the latest one is pinned above.
              defaultOpen={!comment.isHandoff}
              preview={comment.body}
              title={
                <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                  <span className="shrink-0 font-medium text-foreground">
                    {commentAuthorLabel(comment.author, threadTitleByKey)}
                  </span>
                  <span className="shrink-0">
                    {formatRelativeTimeLabel(comment.createdAt, messages)}
                  </span>
                  {comment.editedAt !== null ? <span className="shrink-0">edited</span> : null}
                  {comment.isHandoff ? (
                    <Badge variant="info" size="sm">
                      Handoff
                    </Badge>
                  ) : null}
                </span>
              }
              actions={
                !readOnly ? (
                  <div className="flex items-center gap-1 opacity-0 group-hover/comment:opacity-100 focus-within:opacity-100">
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        void dispatch({
                          type: "comment.update",
                          commentId: comment.id,
                          isHandoff: !comment.isHandoff,
                        })
                      }
                    >
                      {comment.isHandoff ? "Not a handoff" : "Mark as handoff"}
                    </Button>
                    <Button
                      aria-label="Delete comment"
                      size="icon-xs"
                      variant="ghost"
                      onClick={() =>
                        void dispatch({ type: "comment.delete", commentId: comment.id })
                      }
                    >
                      <Trash2Icon />
                    </Button>
                  </div>
                ) : null
              }
            >
              <ChatMarkdown text={comment.body} cwd={undefined} isStreaming={false} />
            </FoldedCard>
          ))}
        </ul>
      ) : null}
      {!readOnly ? (
        <div className="flex flex-col gap-2">
          <Textarea
            aria-label="New comment"
            placeholder="Write a comment"
            rows={3}
            value={body}
            onChange={(event) => setBody(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void submit();
              }
            }}
          />
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <Checkbox
                checked={isHandoff}
                onCheckedChange={(next) => setIsHandoff(next === true)}
              />
              Handoff for the next session
            </label>
            <Button
              className="ml-auto"
              size="xs"
              disabled={!body.trim()}
              onClick={() => void submit()}
            >
              Comment
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** First readable line of markdown, for a folded card's one-line summary. */
function previewLine(markdown: string): string {
  const line = markdown.split("\n").find((candidate) => candidate.trim()) ?? "";
  return line.replace(/^\s*(?:#+|[-*>]|\d+\.)\s*/, "").replace(/[*_`]/g, "");
}

/** A bordered card whose header toggles its body; folded, it shows a preview line. */
function FoldedCard({
  title,
  actions,
  preview,
  defaultOpen,
  as: Tag = "section",
  className,
  children,
}: {
  readonly title: ReactNode;
  readonly actions?: ReactNode;
  readonly preview: string;
  readonly defaultOpen: boolean;
  readonly as?: "li" | "section";
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      render={
        <Tag
          className={cn("flex flex-col rounded-lg border border-border/60 px-3 py-2", className)}
        />
      }
    >
      <div className="flex min-w-0 items-center gap-2">
        <CollapsibleTrigger className="flex min-h-6 min-w-0 flex-1 items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
              open && "rotate-90",
            )}
          />
          {title}
          {!open ? (
            <span className="min-w-0 truncate text-xs text-muted-foreground">
              {previewLine(preview)}
            </span>
          ) : null}
        </CollapsibleTrigger>
        {actions ? <div className="ml-auto shrink-0">{actions}</div> : null}
      </div>
      <CollapsiblePanel>
        <div className="pt-1">{children}</div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function TimelineSection({ events }: { readonly events: ReadonlyArray<TicketEvent> }) {
  const messages = useMessages();
  if (events.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <SectionHeading>Timeline</SectionHeading>
      <ol className="flex flex-col gap-1.5 text-sm">
        {events.toReversed().map((event) => (
          <li key={event.id} className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 text-muted-foreground">
              <span className="text-foreground">
                {event.actor === "user" ? "You" : event.actor === "board" ? "The board" : "Agent"}
              </span>{" "}
              {describeTicketEvent(event).replace(/^./, (first) => first.toLowerCase())}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {formatRelativeTimeLabel(event.createdAt, messages)}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function PropertyRow({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

/** Renumbers the ticket, e.g. to match an issue tracker's key; follows it to its new URL. */
function TicketNumberProperty({
  view,
  readOnly,
}: {
  readonly view: TicketView;
  readonly readOnly: boolean;
}) {
  const dispatch = useBoardsDispatch();
  const navigate = useNavigate();
  const inPanel = use(TicketLinkTargetContext) === "panel";
  const { ticket, board } = view;
  const current = String(ticket.number);
  const save = async (input: HTMLInputElement) => {
    const value = input.value.trim();
    if (value === current) return;
    const number = Number(value);
    // A refused number (taken) toasts; show the number that stuck.
    if (
      !/^[1-9]\d*$/.test(value) ||
      !Number.isSafeInteger(number) ||
      (await dispatch({ type: "ticket.update", ticketId: ticket.id, number })) === undefined
    ) {
      input.value = current;
      return;
    }
    // The ticket's URL carries its number.
    if (inPanel) {
      void navigate({
        to: "/boards/$boardKey",
        params: { boardKey: board.key },
        search: (previous) => ({ ...boardSearchFrom(previous), ticket: number }),
        replace: true,
      });
      return;
    }
    void navigate({
      to: "/boards/$boardKey/$ticketNumber",
      params: { boardKey: board.key, ticketNumber: value },
      replace: true,
    });
  };
  return (
    <PropertyRow label="Key">
      <InputGroup>
        <InputGroupAddon>{board.key}-</InputGroupAddon>
        <InputGroupInput
          key={`${ticket.id}:${current}`}
          nativeInput
          size="sm"
          inputMode="numeric"
          aria-label="Ticket number"
          defaultValue={current}
          disabled={readOnly}
          onBlur={(event) => void save(event.currentTarget)}
          onKeyDown={(event) => {
            if (event.key === "Escape") event.currentTarget.value = current;
            if (event.key === "Enter" || event.key === "Escape") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
      </InputGroup>
    </PropertyRow>
  );
}

function LinkedTicketItem({
  view,
  removeLabel,
  onRemove,
}: {
  readonly view: TicketView;
  /** Null hides the remove button. */
  readonly removeLabel: string | null;
  readonly onRemove: () => void;
}) {
  const column = view.board.columns.find((candidate) => candidate.id === view.ticket.columnId);
  const inPanel = use(TicketLinkTargetContext) === "panel";
  const linkContent = (
    <>
      <span className="font-mono text-xs text-muted-foreground">{view.label}</span>{" "}
      {view.ticket.title}
      <span className="text-xs text-muted-foreground">
        {" · "}
        {column?.name ?? ""}
      </span>
    </>
  );
  return (
    <li className="group/linked flex min-w-0 items-center gap-2 text-sm">
      <span className={cn("size-2 shrink-0 rounded-full", columnDotClass(column?.color ?? null))} />
      {inPanel ? (
        <Link
          className="min-w-0 truncate hover:underline"
          to="/boards/$boardKey"
          params={{ boardKey: view.board.key }}
          search={(previous) => ({ ...boardSearchFrom(previous), ticket: view.ticket.number })}
        >
          {linkContent}
        </Link>
      ) : (
        <Link
          className="min-w-0 truncate hover:underline"
          to="/boards/$boardKey/$ticketNumber"
          params={{ boardKey: view.board.key, ticketNumber: String(view.ticket.number) }}
        >
          {linkContent}
        </Link>
      )}
      {removeLabel !== null ? (
        <span className="ml-auto opacity-0 group-hover/linked:opacity-100 focus-within:opacity-100">
          <Button aria-label={removeLabel} size="icon-xs" variant="ghost" onClick={onRemove}>
            <XIcon />
          </Button>
        </span>
      ) : null}
    </li>
  );
}

function TicketPicker({
  label,
  candidates,
  onPick,
}: {
  readonly label: string;
  readonly candidates: ReadonlyArray<TicketView>;
  readonly onPick: (ticketId: string) => void;
}) {
  if (candidates.length === 0) return null;
  return (
    <Select
      value=""
      onValueChange={(value) => {
        if (typeof value === "string" && value) onPick(value);
      }}
    >
      <SelectTrigger size="sm" aria-label={label}>
        <SelectValue>
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <PlusIcon className="size-3.5" />
            {label}
          </span>
        </SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {candidates.map((candidate) => (
          <SelectItem key={candidate.ticket.id} value={candidate.ticket.id}>
            <span className="font-mono text-xs text-muted-foreground">{candidate.label}</span>{" "}
            {candidate.ticket.title}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function TicketProperties({
  view,
  viewById,
  readOnly,
}: {
  readonly view: TicketView;
  readonly viewById: ReadonlyMap<string, TicketView>;
  readonly readOnly: boolean;
}) {
  const messages = useMessages();
  const dispatch = useBoardsDispatch();
  const lookupProject = useProjectLookup();
  const pickProjectKey = usePickProjectKey();
  const { ticket, board } = view;
  const columns = board.columns.toSorted((a, b) => a.position - b.position);
  const column = columns.find((candidate) => candidate.id === ticket.columnId);
  const ownProject = lookupProject(ticket.projectKey);
  const boardProject = lookupProject(board.defaultProjectKey);
  const required = ticket.requires.flatMap((id) => {
    const requiredView = viewById.get(id);
    return requiredView ? [requiredView] : [];
  });
  const candidates = [...viewById.values()]
    .filter(
      (candidate) =>
        candidate.ticket.id !== ticket.id &&
        candidate.ticket.archivedAt === null &&
        candidate.board.archivedAt === null &&
        !ticket.requires.includes(candidate.ticket.id),
    )
    .toSorted((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  const parentView = ticket.parentId === null ? undefined : viewById.get(ticket.parentId);
  const descendants = ticketDescendantIds(
    ticket.id,
    [...viewById.values()].map((candidate) => candidate.ticket),
  );
  const parentCandidates = [...viewById.values()]
    .filter(
      (candidate) =>
        candidate.ticket.id !== ticket.id &&
        candidate.ticket.boardId === ticket.boardId &&
        candidate.ticket.archivedAt === null &&
        !descendants.has(candidate.ticket.id),
    )
    .toSorted((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));

  const moveTo = (columnId: string) => {
    if (columnId === ticket.columnId) return;
    void dispatch({ type: "ticket.move", ticketId: ticket.id, columnId });
  };

  return (
    <aside className="flex flex-col gap-5 @2xl:sticky @2xl:top-6 @2xl:self-start">
      <TicketPins threads={view.threads} />
      <TicketNumberProperty view={view} readOnly={readOnly} />
      <PropertyRow label="Column">
        <Select
          value={ticket.columnId}
          disabled={readOnly}
          onValueChange={(value) => moveTo(String(value))}
        >
          <SelectTrigger size="sm" aria-label="Column">
            <SelectValue>
              {column ? (
                <span className="flex items-center gap-2">
                  <span className={cn("size-2 rounded-full", columnDotClass(column.color))} />
                  {column.name}
                </span>
              ) : null}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {columns.map((candidate) => (
              <SelectItem key={candidate.id} value={candidate.id}>
                <span className="flex items-center gap-2">
                  <span className={cn("size-2 rounded-full", columnDotClass(candidate.color))} />
                  {candidate.name}
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </PropertyRow>
      <PropertyRow label="Priority">
        <Select
          value={ticket.priority}
          disabled={readOnly}
          onValueChange={(value) =>
            void dispatch({
              type: "ticket.update",
              ticketId: ticket.id,
              priority: value as TicketPriority,
            })
          }
        >
          <SelectTrigger size="sm" aria-label="Priority">
            <SelectValue>{PRIORITY_LABEL[ticket.priority]}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {PRIORITIES.map((priority) => (
              <SelectItem key={priority} value={priority}>
                {PRIORITY_LABEL[priority]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </PropertyRow>
      <PropertyRow label="Tags">
        <TicketTagsEditor
          ticket={ticket}
          boardTags={boardTagCounts(
            board,
            [...viewById.values()].map((candidate) => candidate.ticket),
          )}
          readOnly={readOnly}
        />
      </PropertyRow>
      <PropertyRow label="Project">
        <Menu>
          <MenuTrigger
            disabled={readOnly}
            render={<Button className="justify-start" size="sm" variant="outline" />}
          >
            <FolderIcon />
            <span className="min-w-0 truncate">
              {ownProject?.title ??
                (boardProject ? `${boardProject.title} (board default)` : "Pick when starting")}
            </span>
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuItem
              onClick={() =>
                pickProjectKey(
                  (projectKey) =>
                    void dispatch({ type: "ticket.update", ticketId: ticket.id, projectKey }),
                )
              }
            >
              Choose project…
            </MenuItem>
            {ticket.projectKey !== null ? (
              <MenuItem
                onClick={() =>
                  void dispatch({ type: "ticket.update", ticketId: ticket.id, projectKey: null })
                }
              >
                Use the board default
              </MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
      </PropertyRow>
      <PropertyRow label="Requires">
        {required.length > 0 ? (
          <ul className="flex flex-col gap-1">
            {required.map((requiredView) => (
              <LinkedTicketItem
                key={requiredView.ticket.id}
                view={requiredView}
                removeLabel={readOnly ? null : `Remove requirement ${requiredView.label}`}
                onRemove={() =>
                  void dispatch({
                    type: "requirement.remove",
                    ticketId: ticket.id,
                    requiresTicketId: requiredView.ticket.id,
                  })
                }
              />
            ))}
          </ul>
        ) : null}
        {!readOnly ? (
          <TicketPicker
            label="Add required ticket"
            candidates={candidates}
            onPick={(requiresTicketId) =>
              void dispatch({ type: "requirement.add", ticketId: ticket.id, requiresTicketId })
            }
          />
        ) : null}
      </PropertyRow>
      <PropertyRow label="Parent">
        {parentView ? (
          <ul className="flex flex-col gap-1">
            <LinkedTicketItem
              view={parentView}
              removeLabel={readOnly ? null : `Remove from ${parentView.label}`}
              onRemove={() =>
                void dispatch({ type: "ticket.setParent", ticketId: ticket.id, parentId: null })
              }
            />
          </ul>
        ) : !readOnly ? (
          <TicketPicker
            label="Set parent ticket"
            candidates={parentCandidates}
            onPick={(parentId) =>
              void dispatch({ type: "ticket.setParent", ticketId: ticket.id, parentId })
            }
          />
        ) : null}
      </PropertyRow>
      <PropertyRow label="Dates">
        <p className="text-xs text-muted-foreground">
          Created {formatRelativeTimeLabel(ticket.createdAt, messages)}, updated{" "}
          {formatRelativeTimeLabel(ticket.updatedAt, messages)}
        </p>
      </PropertyRow>
      {view.board.archivedAt === null ? (
        <Button
          className="self-start"
          size="xs"
          variant="ghost"
          onClick={() =>
            void dispatch({
              type: "ticket.archive",
              ticketId: ticket.id,
              archived: ticket.archivedAt === null,
            })
          }
        >
          {ticket.archivedAt === null ? <ArchiveIcon /> : <ArchiveRestoreIcon />}
          {ticket.archivedAt === null ? "Archive ticket" : "Restore ticket"}
        </Button>
      ) : null}
    </aside>
  );
}

/** Resolve clears a stored flag; chat waits clear themselves. */
function TicketAttentionBanner({
  view,
  readOnly,
}: {
  readonly view: TicketView;
  readonly readOnly: boolean;
}) {
  const dispatch = useBoardsDispatch();
  const attention = view.attention!;
  const error = attention.level === "error";
  const ref = attention.threadKey ? parseScopedThreadKey(attention.threadKey) : null;
  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-lg px-3 py-2 text-sm",
        error
          ? "bg-destructive/8 text-destructive-foreground dark:bg-destructive/16"
          : "bg-warning/8 text-warning-foreground dark:bg-warning/16",
      )}
    >
      <span className="min-w-0 flex-1">
        {error ? "Error" : ref ? "Chat needs attention" : "Needs attention"}: {attention.reason}
      </span>
      {ref ? (
        <Button
          size="xs"
          variant="outline"
          render={<Link to="/$environmentId/$threadId" params={ref} />}
        >
          Open chat
        </Button>
      ) : null}
      {attention.kind === "flag" && !readOnly ? (
        <Button
          size="xs"
          variant="outline"
          onClick={() => void dispatch({ type: "ticket.resolveFlag", ticketId: view.ticket.id })}
        >
          Resolve
        </Button>
      ) : null}
    </div>
  );
}
