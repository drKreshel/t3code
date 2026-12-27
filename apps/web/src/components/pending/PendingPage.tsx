/**
 * Pending (fork): every open item agents left for the user, across connected
 * environments. The list sits left, the selected item right; answers drafted
 * on several items go out together with "Send N answers".
 */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isPendingDraftReady,
  PENDING_PRIORITY_ORDER,
  type PendingEntry,
  pendingDraftAnswer,
  pendingEntryKey,
} from "@t3tools/client-runtime/pending-items";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PendingItemPriority } from "@t3tools/contracts/forkPending";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  CircleCheckIcon,
  CircleDotIcon,
  EllipsisIcon,
  FolderIcon,
  InboxIcon,
  LayersIcon,
  MessageSquareIcon,
  OctagonAlertIcon,
  SendIcon,
  TicketIcon,
} from "lucide-react";
import { useEffect, useEffectEvent } from "react";

import { BoardsPageFrame } from "../boards/BoardsPageFrame";
import { OpenInNewWindowButton } from "../boards/OpenInNewWindowButton";
import { PullRequestCompactFilterMenu } from "../pullRequest/PullRequestCompactFilterMenu";
import type { PullRequestFilterOption } from "../pullRequest/PullRequestListFilters";
import { RelativeTime } from "../RelativeTime";
import { ProjectIcon } from "../scheduledTasks/scheduledTasksShared";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { toastManager } from "../ui/toast";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import {
  usePendingDismiss,
  usePendingDispatch,
  usePendingDraftsStore,
  usePendingEntries,
  usePendingItem,
} from "../../state/pending";
import { cn } from "../../lib/utils";
import { PendingDetail } from "./PendingDetail";
import { filterPendingEntries, type PendingSearch, stepSelection } from "./pending.logic";

const PRIORITY_LABEL: Record<PendingItemPriority, string> = {
  high: "High",
  normal: "Normal",
  low: "Low",
};

const PRIORITY_DOT: Record<PendingItemPriority, string> = {
  high: "bg-warning",
  normal: "bg-muted-foreground/48",
  low: "border border-muted-foreground/48",
};

const STATE_OPTIONS: ReadonlyArray<PullRequestFilterOption<"open" | "done">> = [
  { value: "open", label: "Open", Icon: CircleDotIcon },
  { value: "done", label: "Done", Icon: CircleCheckIcon },
];

/** Entry keys hold a NUL, which CSS selectors cannot match. */
const rowAttribute = (entry: PendingEntry) => `${entry.environmentId}/${entry.id}`;

const isEditable = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

function GroupLabel({ children }: { readonly children: string }) {
  return <h2 className="px-3 pt-3 pb-1 text-xs font-medium text-muted-foreground">{children}</h2>;
}

function PendingRow({
  entry,
  selected,
  chatTitle,
  projectTitle,
  project,
  draft,
  onSelect,
}: {
  readonly entry: PendingEntry;
  readonly selected: boolean;
  readonly chatTitle: string | null;
  readonly projectTitle: string;
  readonly project: Parameters<typeof ProjectIcon>[0]["project"];
  readonly draft: "ready" | "changed" | null;
  readonly onSelect: () => void;
}) {
  const dispatch = usePendingDispatch();
  const dismiss = usePendingDismiss();
  return (
    <li className="group relative">
      <button
        type="button"
        data-pending-row={rowAttribute(entry)}
        aria-current={selected ? "true" : undefined}
        onClick={onSelect}
        className={cn(
          "flex w-full flex-col gap-1 rounded-md px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          selected ? "bg-accent" : "hover:bg-accent/50",
        )}
      >
        <span className="flex min-w-0 items-center gap-2 pr-6">
          <span
            aria-label={`${PRIORITY_LABEL[entry.priority]} priority`}
            className={cn("size-2 shrink-0 rounded-full", PRIORITY_DOT[entry.priority])}
          />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{entry.title}</span>
          {entry.state === "open" && entry.replied ? (
            <Badge variant="success" size="sm" title="The agent replied to your question">
              Reply
            </Badge>
          ) : null}
          {draft === "ready" ? (
            <Badge variant="info" size="sm">
              Draft
            </Badge>
          ) : draft === "changed" ? (
            <Badge variant="warning" size="sm">
              Changed
            </Badge>
          ) : null}
        </span>
        <span className="flex min-w-0 items-center gap-2 pl-4 text-xs text-muted-foreground">
          <ProjectIcon project={project} fallbackTitle={projectTitle} />
          {entry.ticketKey ? <span className="font-mono">{entry.ticketKey}</span> : null}
          <span className="min-w-0 flex-1 truncate">{chatTitle ?? ""}</span>
          <span className="shrink-0 tabular-nums">
            <RelativeTime timestamp={entry.state === "done" ? entry.updatedAt : entry.createdAt} />
          </span>
        </span>
      </button>
      <div className="absolute top-1.5 right-1.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 has-data-popup-open:opacity-100">
        <Menu>
          <MenuTrigger
            render={
              <Button
                aria-label={`Actions for ${entry.title}`}
                size="icon-xs"
                variant="ghost-muted"
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuGroup>
              <MenuGroupLabel>Priority</MenuGroupLabel>
              {PENDING_PRIORITY_ORDER.map((priority) => (
                <MenuItem
                  key={priority}
                  disabled={priority === entry.priority}
                  onClick={() =>
                    void dispatch(entry.environmentId, {
                      type: "priority.set",
                      id: entry.id,
                      priority,
                    })
                  }
                >
                  {PRIORITY_LABEL[priority]}
                </MenuItem>
              ))}
            </MenuGroup>
            <MenuSeparator />
            {entry.state === "done" ? (
              <MenuItem
                onClick={() => void dispatch(entry.environmentId, { type: "reopen", id: entry.id })}
              >
                Reopen
              </MenuItem>
            ) : (
              <MenuItem onClick={() => void dismiss(entry.environmentId, entry)}>
                No longer needed
              </MenuItem>
            )}
          </MenuPopup>
        </Menu>
      </div>
    </li>
  );
}

export function PendingPage() {
  const navigate = useNavigate();
  const search = useSearch({ from: "/pending" });
  const entries = usePendingEntries();
  // Quiet: titles and Needs-you flags only, so streaming chats do not re-render the list.
  const shells = useQuietThreadShells();
  const projects = useProjects();
  const drafts = usePendingDraftsStore((state) => state.drafts);
  const clearDrafts = usePendingDraftsStore((state) => state.clearDrafts);
  const dispatch = usePendingDispatch();

  const shown = filterPendingEntries(entries, search);
  const selected =
    search.env !== undefined && search.item !== undefined
      ? (entries.find((entry) => entry.environmentId === search.env && entry.id === search.item) ??
        null)
      : (shown[0] ?? null);
  const selectedKey = selected ? pendingEntryKey(selected) : null;
  const detail = usePendingItem(selected);

  const shellByKey = new Map(
    shells.map((shell) => [scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id)), shell]),
  );
  const projectOf = (entry: PendingEntry) =>
    projects.find(
      (project) => project.environmentId === entry.environmentId && project.id === entry.projectId,
    );
  // Chats waiting on the user right now (request_human), shown read-only above the items.
  const blocking =
    search.show === "done" || search.ticketKey !== undefined
      ? []
      : shells.filter(
          (shell) =>
            shell.blockingReason !== undefined &&
            shell.archivedAt === null &&
            (search.project === undefined ||
              `${shell.environmentId}:${shell.projectId}` === search.project) &&
            (search.chat === undefined || `${shell.environmentId}:${shell.id}` === search.chat),
        );

  const draftState = (entry: PendingEntry): "ready" | "changed" | null => {
    const draft = drafts[pendingEntryKey(entry)];
    if (entry.state !== "open" || !isPendingDraftReady(draft)) return null;
    return draft.version === entry.version ? "ready" : "changed";
  };
  // A draft started on an older version waits until the user reads the item again.
  const ready = entries.filter((entry) => draftState(entry) === "ready");

  const setSearch = (next: Partial<PendingSearch>) => {
    const merged: PendingSearch = { ...search, ...next };
    void navigate({
      to: "/pending",
      search: Object.fromEntries(
        Object.entries(merged).filter(([, value]) => value !== undefined && value !== ""),
      ),
      replace: true,
    });
  };
  const select = (entry: PendingEntry) => setSearch({ env: entry.environmentId, item: entry.id });

  const sendAll = async () => {
    // One send per environment; each server checks all of its answers before it sends any.
    const byEnvironment = new Map<EnvironmentId, PendingEntry[]>();
    for (const entry of ready) {
      byEnvironment.set(entry.environmentId, [
        ...(byEnvironment.get(entry.environmentId) ?? []),
        entry,
      ]);
    }
    let sent = 0;
    for (const [environmentId, group] of byEnvironment) {
      const result = await dispatch(environmentId, {
        type: "answer",
        answers: group.map((entry) =>
          pendingDraftAnswer(entry.id, drafts[pendingEntryKey(entry)]!),
        ),
      });
      if (result === null) continue;
      sent += result.sent;
      const failedOwners = new Set(result.failed.map((failure) => failure.ownerThreadId));
      clearDrafts(
        group.filter((entry) => !failedOwners.has(entry.ownerThreadId)).map(pendingEntryKey),
      );
      if (result.failed.length > 0)
        toastManager.add({
          type: "error",
          title: "Some chats could not receive their answers",
          description: result.failed.map((failure) => failure.reason).join("\n"),
        });
    }
    if (sent > 0)
      toastManager.add({
        type: "success",
        title: sent === 1 ? "Sent 1 answer" : `Sent ${sent} answers`,
      });
  };

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isEditable(event.target)) return;
    if (event.key !== "j" && event.key !== "k") return;
    const next = stepSelection(shown, selectedKey, event.key === "j" ? 1 : -1, pendingEntryKey);
    if (!next) return;
    event.preventDefault();
    select(next);
    document
      .querySelector(`[data-pending-row="${CSS.escape(rowAttribute(next))}"]`)
      ?.scrollIntoView({ block: "nearest" });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to window keys for j/k while the page is open
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const ALL: PullRequestFilterOption<string> = { value: "", label: "", Icon: LayersIcon };
  const scopeOptions = (kind: "project" | "ticket" | "chat") => {
    const values = new Map<string, PullRequestFilterOption<string>>();
    for (const entry of entries) {
      if (kind === "project") {
        const project = projectOf(entry);
        values.set(`${entry.environmentId}:${entry.projectId}`, {
          value: `${entry.environmentId}:${entry.projectId}`,
          label: project?.title ?? entry.projectId,
          Icon: FolderIcon,
          ...(project ? { project } : {}),
        });
      } else if (kind === "ticket") {
        if (entry.ticketKey)
          values.set(entry.ticketKey, {
            value: entry.ticketKey,
            label: entry.ticketKey,
            Icon: TicketIcon,
          });
      } else {
        const key = `${entry.environmentId}:${entry.ownerThreadId}`;
        values.set(key, {
          value: key,
          label: shellByKey.get(key)?.title ?? entry.ownerThreadId,
          Icon: MessageSquareIcon,
        });
      }
    }
    const allLabel = { project: "All projects", ticket: "All tickets", chat: "All chats" }[kind];
    return [
      { ...ALL, label: allLabel },
      ...[...values.values()].toSorted((a, b) => a.label.localeCompare(b.label)),
    ];
  };
  // A menu with one choice only adds noise; it stays while it filters, so it can be cleared.
  const scopeMenus = (
    [
      ["project", "Filter by project", search.project],
      ["ticket", "Filter by ticket", search.ticketKey],
      ["chat", "Filter by chat", search.chat],
    ] as const
  )
    .map(([kind, label, value]) => ({ kind, label, value, options: scopeOptions(kind) }))
    .filter((menu) => menu.options.length > 2 || menu.value !== undefined);
  const setScope = (kind: "project" | "ticket" | "chat", value: string) => {
    const next = value === "" ? undefined : value;
    setSearch({
      ...(kind === "project"
        ? { project: next }
        : kind === "ticket"
          ? { ticketKey: next }
          : { chat: next }),
      item: undefined,
    });
  };
  const windowSearch = new URLSearchParams(
    Object.entries(search).filter((pair): pair is [string, string] => typeof pair[1] === "string"),
  ).toString();

  const groups =
    search.show === "done"
      ? [{ label: "Done", items: shown }]
      : PENDING_PRIORITY_ORDER.map((priority) => ({
          label: PRIORITY_LABEL[priority],
          items: shown.filter((entry) => entry.priority === priority),
        })).filter((group) => group.items.length > 0);

  return (
    <BoardsPageFrame
      root="Pending"
      crumbs={[]}
      scroll={false}
      actions={
        <>
          <OpenInNewWindowButton
            path={`/pending${windowSearch ? `?${windowSearch}` : ""}`}
            label="Open Pending in new window"
          />
          <Button size="xs" disabled={ready.length === 0} onClick={() => void sendAll()}>
            <SendIcon />
            {ready.length === 0
              ? "Send answers"
              : ready.length === 1
                ? "Send 1 answer"
                : `Send ${ready.length} answers`}
          </Button>
        </>
      }
    >
      <div className="flex min-h-0 flex-1">
        <div className="flex w-[26.5rem] max-w-[45%] min-w-72 shrink-0 flex-col border-r border-border">
          <div className="flex min-w-0 items-center gap-0.5 border-b border-border px-1.5 py-1">
            <PullRequestCompactFilterMenu
              label="Filter by state"
              value={search.show === "done" ? "done" : "open"}
              options={STATE_OPTIONS}
              onChange={(state) =>
                setSearch({ show: state === "done" ? "done" : undefined, item: undefined })
              }
              className="shrink-0"
            />
            {scopeMenus.map((menu) => (
              <PullRequestCompactFilterMenu
                key={menu.kind}
                label={menu.label}
                value={menu.value ?? ""}
                options={menu.options}
                onChange={(value) => setScope(menu.kind, value)}
              />
            ))}
          </div>
          <ScrollArea className="min-h-0 flex-1">
            {blocking.length > 0 ? (
              <section aria-label="Blocking">
                <GroupLabel>Blocking</GroupLabel>
                <ul className="px-1">
                  {blocking.map((shell) => (
                    <li key={`${shell.environmentId}:${shell.id}`}>
                      <Link
                        to="/$environmentId/$threadId"
                        params={{ environmentId: shell.environmentId, threadId: shell.id }}
                        className="flex min-w-0 items-center gap-2 rounded-md px-3 py-1.5 text-sm hover:bg-accent/50"
                      >
                        <OctagonAlertIcon className="size-3.5 shrink-0 text-warning" />
                        <span className="min-w-0 flex-1 truncate">{shell.title}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">Needs you</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {groups.map((group) => (
              <section key={group.label} aria-label={group.label}>
                <GroupLabel>{group.label}</GroupLabel>
                <ul className="px-1 pb-1">
                  {group.items.map((entry) => {
                    const key = pendingEntryKey(entry);
                    const project = projectOf(entry);
                    return (
                      <PendingRow
                        key={key}
                        entry={entry}
                        selected={key === selectedKey}
                        chatTitle={
                          shellByKey.get(`${entry.environmentId}:${entry.ownerThreadId}`)?.title ??
                          null
                        }
                        project={project}
                        projectTitle={project?.title ?? entry.projectId}
                        draft={draftState(entry)}
                        onSelect={() => select(entry)}
                      />
                    );
                  })}
                </ul>
              </section>
            ))}
            {shown.length === 0 ? (
              <p className="px-3 py-4 text-sm text-muted-foreground">
                {search.show === "done" ? "No done items here." : "Nothing pending here."}
              </p>
            ) : null}
          </ScrollArea>
        </div>
        <ScrollArea className="min-h-0 flex-1">
          {selected && detail ? (
            <PendingDetail
              key={selectedKey}
              environmentId={selected.environmentId}
              item={detail}
              keyboard
            />
          ) : selected && detail === undefined ? null : (
            <Empty className="h-full">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <InboxIcon />
                </EmptyMedia>
                <EmptyTitle>{entries.length === 0 ? "Nothing pending" : "Pick an item"}</EmptyTitle>
                <EmptyDescription>
                  {entries.length === 0
                    ? "Agents leave decisions, approvals, and checks here when they do not need to block a chat."
                    : "Select an item to read it and answer."}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </ScrollArea>
      </div>
    </BoardsPageFrame>
  );
}
