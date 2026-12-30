import type { Board, BoardViewQuery } from "@t3tools/contracts/forkBoards";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, ExternalLinkIcon, MessageSquareIcon, XIcon } from "lucide-react";
import { useMessages } from "gt-react";
import { useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { cn } from "../../lib/utils";
import { useBoardsDispatch } from "../../state/boards";
import { SortableHead } from "../scheduledTasks/scheduledTasksShared";
import { toggleSort, type Sort } from "../scheduledTasks/scheduledTasks.logic";
import { TicketTagChip } from "./TicketTagChip";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import {
  boardSearchFrom,
  DEFAULT_TICKET_SORT,
  resolveTicketStatusIndicator,
  subTicketProgress,
  TICKET_SORT_DESCENDING_FIRST,
  ticketTreeRows,
  type TicketSortKey,
  type TicketTreeRow,
} from "./boards.logic";
import { columnDotClass, PRIORITY_LABEL } from "./boardsPresentation";
import { OpenInNewWindowButton } from "./OpenInNewWindowButton";
import { SubTicketProgressMeter } from "./SubTicketProgressMeter";
import { TicketBody } from "./TicketPage";
import type { TicketView } from "./useBoardsModel";

/**
 * The board as a table of tickets with their sub-tickets nested below, and the
 * selected ticket (`?ticket=`) in a panel beside it. Each side scrolls alone,
 * and the table stays mounted so its scroll and expanded rows survive switching.
 */
export function BoardTable({
  board,
  viewById,
  query,
  matching,
  onSortChange,
  selectedNumber,
  adding,
  onAddingChange,
}: {
  readonly board: Board;
  readonly viewById: ReadonlyMap<string, TicketView>;
  readonly query: BoardViewQuery;
  /** Ids of tickets that pass the filters; null when nothing filters. */
  readonly matching: ReadonlySet<string> | null;
  readonly onSortChange: (sort: Sort<TicketSortKey>) => void;
  readonly selectedNumber: number | undefined;
  readonly adding: boolean;
  readonly onAddingChange: (adding: boolean) => void;
}) {
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const sort = query.sort ?? DEFAULT_TICKET_SORT;
  const views = [...viewById.values()];
  const rows = ticketTreeRows(
    board,
    views.map((view) => view.ticket),
    collapsed,
    sort,
    matching,
  );
  const selected =
    selectedNumber === undefined
      ? undefined
      : views.find((view) => view.board.id === board.id && view.ticket.number === selectedNumber);
  const panelOpen = selectedNumber !== undefined;
  const select = (ticketNumber: number | undefined) =>
    void navigate({
      to: "/boards/$boardKey",
      params: { boardKey: board.key },
      search: (previous) => {
        const { ticket: _ticket, ...rest } = boardSearchFrom(previous);
        return ticketNumber === undefined ? rest : { ...rest, ticket: ticketNumber };
      },
    });
  const toggle = (ticketId: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(ticketId)) next.add(ticketId);
      return next;
    });
  const onSort = (key: TicketSortKey) =>
    onSortChange(toggleSort(sort, key, TICKET_SORT_DESCENDING_FIRST));

  return (
    <div className="flex min-h-0 flex-1">
      <ScrollArea className="min-h-0 min-w-0 flex-1">
        <div className="flex flex-col gap-2 px-(--workspace-gutter-start) pt-2 pb-6">
          {adding ? <NewTicketRow board={board} onDone={() => onAddingChange(false)} /> : null}
          {rows.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">
              {matching !== null
                ? "No tickets match these filters."
                : "No tickets yet. Create one with New ticket."}
            </p>
          ) : (
            <Table aria-label={`${board.name} tickets`}>
              <TableHeader>
                <TableRow>
                  <SortableHead sortKey="number" sort={sort} onSort={onSort}>
                    Ticket
                  </SortableHead>
                  <SortableHead sortKey="status" sort={sort} onSort={onSort}>
                    Status
                  </SortableHead>
                  {panelOpen ? null : (
                    <SortableHead sortKey="priority" sort={sort} onSort={onSort}>
                      Priority
                    </SortableHead>
                  )}
                  <SortableHead sortKey="progress" sort={sort} onSort={onSort}>
                    Sub-tickets
                  </SortableHead>
                  {panelOpen ? null : (
                    <>
                      <TableHead>Pull requests</TableHead>
                      <TableHead>Chats</TableHead>
                      <TableHead>Criteria</TableHead>
                    </>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => {
                  const view = viewById.get(row.ticket.id);
                  return view ? (
                    <TicketRow
                      key={row.ticket.id}
                      row={row}
                      view={view}
                      compact={panelOpen}
                      selected={row.ticket.number === selectedNumber}
                      onSelect={() => select(row.ticket.number)}
                      onToggle={() => toggle(row.ticket.id)}
                    />
                  ) : null;
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </ScrollArea>
      {panelOpen ? (
        <aside
          aria-label="Ticket"
          className="flex min-h-0 w-[min(48rem,55%)] shrink-0 flex-col border-l border-border/60"
        >
          <div className="flex items-center gap-1 border-b border-border/60 py-1.5 pr-2 pl-5">
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
              {selected?.label ?? `${board.key}-${selectedNumber}`}
            </span>
            <OpenInNewWindowButton
              path={`/boards/${board.key}/${selectedNumber}`}
              label="Open ticket in new window"
            />
            <Button
              aria-label="Open full page"
              title="Open full page"
              size="icon-xs"
              variant="ghost"
              render={
                <Link
                  to="/boards/$boardKey/$ticketNumber"
                  params={{ boardKey: board.key, ticketNumber: String(selectedNumber) }}
                />
              }
            >
              <ExternalLinkIcon />
            </Button>
            <Button
              aria-label="Close ticket panel"
              title="Close"
              size="icon-xs"
              variant="ghost"
              onClick={() => select(undefined)}
            >
              <XIcon />
            </Button>
          </div>
          <ScrollArea className="min-h-0 flex-1">
            {selected ? (
              <TicketBody
                key={selected.ticket.id}
                view={selected}
                viewById={viewById}
                layout="panel"
              />
            ) : (
              <p className="px-5 pt-4 text-sm text-muted-foreground">
                There is no ticket {board.key}-{selectedNumber} on this board.
              </p>
            )}
          </ScrollArea>
        </aside>
      ) : null}
    </div>
  );
}

function TicketRow({
  row,
  view,
  compact,
  selected,
  onSelect,
  onToggle,
}: {
  readonly row: TicketTreeRow;
  readonly view: TicketView;
  /** The panel is open: only the columns that fit beside it. */
  readonly compact: boolean;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onToggle: () => void;
}) {
  const messages = useMessages();
  const { ticket, board } = view;
  const column = board.columns.find((candidate) => candidate.id === ticket.columnId);
  const progress = subTicketProgress(board, row.children);
  const chatStatus = resolveTicketStatusIndicator(
    view.threads.map((thread) => resolveThreadStatusPill({ thread })),
  );
  const pullRequests = [
    ...new Map(
      view.threads.flatMap((thread) => thread.pullRequests).map((pr) => [pr.url, pr]),
    ).values(),
  ];
  const checked = ticket.criteria.filter((criterion) => criterion.checked).length;
  return (
    <TableRow
      data-state={selected ? "selected" : undefined}
      aria-selected={selected}
      className="cursor-pointer"
      onClick={(event) => {
        // Links and buttons in the row act on their own.
        if (!(event.target as HTMLElement).closest("a, button")) onSelect();
      }}
    >
      <TableCell className="relative w-full max-w-0">
        {selected ? (
          <span aria-hidden className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-primary" />
        ) : null}
        <div
          className="flex min-w-0 items-center gap-1.5"
          style={{ paddingLeft: `${row.depth * 1.25}rem` }}
        >
          {row.expandable ? (
            <button
              type="button"
              aria-label={`${row.expanded ? "Collapse" : "Expand"} ${view.label}`}
              className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={onToggle}
            >
              <ChevronRightIcon className={cn("size-3.5", row.expanded && "rotate-90")} />
            </button>
          ) : (
            <span className="size-5 shrink-0" />
          )}
          <Link
            to="/boards/$boardKey"
            params={{ boardKey: board.key }}
            search={(previous) => ({ ...boardSearchFrom(previous), ticket: ticket.number })}
            className="flex min-w-0 items-center gap-2 rounded-sm outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <span className="shrink-0 font-mono text-muted-foreground">{view.label}</span>
            <span
              className={cn(
                "truncate text-sm",
                row.context ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {ticket.title}
            </span>
          </Link>
          {ticket.tags.length > 0 ? (
            <span className="flex shrink-0 items-center gap-1">
              {ticket.tags.slice(0, 3).map((tag) => (
                <TicketTagChip key={tag} tag={tag} />
              ))}
              {ticket.tags.length > 3 ? (
                <Tooltip>
                  <TooltipTrigger
                    render={<span className="shrink-0 text-xs text-muted-foreground" />}
                  >
                    +{ticket.tags.length - 3}
                  </TooltipTrigger>
                  <TooltipPopup side="top">{ticket.tags.slice(3).join(", ")}</TooltipPopup>
                </Tooltip>
              ) : null}
            </span>
          ) : null}
          {view.attention ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      view.attention.level === "error" ? "bg-destructive" : "bg-warning",
                    )}
                  />
                }
              >
                <span className="sr-only">{view.attention.reason}</span>
              </TooltipTrigger>
              <TooltipPopup side="top">{view.attention.reason}</TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
      </TableCell>
      <TableCell>
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <span
            className={cn("size-2 shrink-0 rounded-full", columnDotClass(column?.color ?? null))}
          />
          {column?.name ?? ""}
        </span>
      </TableCell>
      {compact ? null : (
        <TableCell>
          {ticket.priority === "none" ? (
            <span className="sr-only">No priority</span>
          ) : (
            <span className={cn(ticket.priority === "urgent" && "text-destructive-foreground")}>
              {PRIORITY_LABEL[ticket.priority]}
            </span>
          )}
        </TableCell>
      )}
      <TableCell>{progress ? <SubTicketProgressMeter progress={progress} /> : null}</TableCell>
      {compact ? null : (
        <>
          <TableCell>
            <span className="flex gap-1.5">
              {pullRequests.map((pr) => (
                <a
                  key={pr.url}
                  href={pr.url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Pull request #${pr.number}${pr.snapshot ? `, ${pr.snapshot.state}: ${pr.snapshot.title}` : ""}`}
                  className={cn(
                    "tabular-nums hover:underline",
                    pr.snapshot?.state === "open" ? "text-foreground" : "text-muted-foreground",
                    pr.snapshot?.state === "closed" && "line-through",
                  )}
                >
                  #{pr.number}
                </a>
              ))}
            </span>
          </TableCell>
          <TableCell>
            {view.threads.length > 0 ? (
              <span className="flex items-center gap-1.5 text-muted-foreground tabular-nums">
                <MessageSquareIcon className="size-3" />
                {view.threads.length}
                <span className="sr-only">linked chats</span>
                {chatStatus ? (
                  <span className={cn("size-1.5 rounded-full", chatStatus.dotClass)}>
                    <span className="sr-only">{messages(chatStatus.label)}</span>
                  </span>
                ) : null}
              </span>
            ) : null}
          </TableCell>
          <TableCell>
            {ticket.criteria.length > 0 ? (
              <span className="text-muted-foreground tabular-nums">
                {checked}/{ticket.criteria.length}
              </span>
            ) : null}
          </TableCell>
        </>
      )}
    </TableRow>
  );
}

/** New tickets land in the board's first column. */
function NewTicketRow({ board, onDone }: { readonly board: Board; readonly onDone: () => void }) {
  const dispatch = useBoardsDispatch();
  const [title, setTitle] = useState("");
  const columnId = board.columns.toSorted((a, b) => a.position - b.position)[0]?.id;
  const create = async () => {
    const trimmed = title.trim();
    if (!trimmed || !columnId) return;
    setTitle("");
    await dispatch({ type: "ticket.create", boardId: board.id, columnId, title: trimmed });
  };
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void create();
    } else if (event.key === "Escape") {
      onDone();
    }
  };
  return (
    <Input
      autoFocus
      size="sm"
      className="max-w-md"
      aria-label="Ticket title"
      placeholder="Ticket title, then Enter"
      value={title}
      onChange={(event) => setTitle(event.target.value)}
      onKeyDown={handleKeyDown}
      onBlur={() => {
        if (!title.trim()) onDone();
      }}
    />
  );
}
