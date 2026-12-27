import type { Board, BoardViewQuery, SavedBoardView, Ticket } from "@t3tools/contracts/forkBoards";
import {
  CheckIcon,
  EllipsisIcon,
  ListFilterIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { cn } from "../../lib/utils";
import { useBoardsDispatch } from "../../state/boards";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import {
  boardTagCounts,
  EMPTY_VIEW_QUERY,
  sameViewQuery,
  toggleListEntry,
  viewQueryFilters,
} from "./boards.logic";
import { columnDotClass, PRIORITIES, PRIORITY_LABEL } from "./boardsPresentation";
import { TagFilterChip } from "./TicketTagChip";

/**
 * Saved views, then the filters: status and priority menus and one chip per
 * tag in use. Every change goes through `onApply`, which writes the URL.
 */
export function BoardFilterBar({
  board,
  tickets,
  query,
  savedViewId,
  shown,
  total,
  onApply,
}: {
  readonly board: Board;
  readonly tickets: ReadonlyArray<Ticket>;
  readonly query: BoardViewQuery;
  readonly savedViewId: string | undefined;
  /** Tickets that pass the filters, and all live tickets of the board. */
  readonly shown: number;
  readonly total: number;
  readonly onApply: (query: BoardViewQuery, savedViewId: string | undefined) => void;
}) {
  const dispatch = useBoardsDispatch();
  const [naming, setNaming] = useState<"new" | "rename" | null>(null);
  const readOnly = board.archivedAt !== null;
  const views = board.views.toSorted((a, b) => a.position - b.position);
  const current =
    views.find((view) => view.id === savedViewId) ??
    (savedViewId === undefined
      ? views.find((view) => sameViewQuery(board, view.query, query))
      : undefined);
  const modified = current !== undefined && !sameViewQuery(board, current.query, query);
  const filtering = viewQueryFilters(query);
  const unsaved = current === undefined && (filtering || query.sort !== null);
  const tags = boardTagCounts(board, tickets);
  const columns = board.columns.toSorted((a, b) => a.position - b.position);
  const liveColumnIds = query.columnIds.filter((id) => columns.some((column) => column.id === id));

  const apply = (next: Partial<BoardViewQuery>) =>
    onApply({ ...query, ...next }, current?.id ?? savedViewId);

  const saveNew = async (name: string) => {
    const id = await dispatch({ type: "view.create", boardId: board.id, name, query });
    if (id) onApply(query, id);
  };

  return (
    <div className="flex flex-col gap-2 border-b border-border/60 px-(--workspace-gutter-start) pt-1 pb-2.5">
      {views.length > 0 || unsaved || naming !== null ? (
        <div role="toolbar" aria-label="Saved views" className="flex flex-wrap items-center gap-1">
          <Button
            size="xs"
            variant="ghost-muted"
            aria-pressed={current === undefined && !filtering && query.sort === null}
            data-pressed={
              current === undefined && !filtering && query.sort === null ? "" : undefined
            }
            onClick={() => onApply(EMPTY_VIEW_QUERY, undefined)}
          >
            All tickets
          </Button>
          {views.map((view) =>
            naming === "rename" && view.id === current?.id ? (
              <ViewNameInput
                key={view.id}
                initial={view.name}
                onSubmit={(name) => {
                  setNaming(null);
                  if (name !== view.name) {
                    void dispatch({ type: "view.update", viewId: view.id, name });
                  }
                }}
                onCancel={() => setNaming(null)}
              />
            ) : (
              <SavedViewTab
                key={view.id}
                view={view}
                active={view.id === current?.id}
                modified={view.id === current?.id && modified}
                readOnly={readOnly}
                onOpen={() => onApply(view.query, view.id)}
                onRename={() => setNaming("rename")}
                onTogglePin={() =>
                  void dispatch({
                    type: "view.update",
                    viewId: view.id,
                    pinned: view.pinnedAt === null,
                  })
                }
                onDelete={() => {
                  void dispatch({ type: "view.delete", viewId: view.id });
                  onApply(query, undefined);
                }}
              />
            ),
          )}
          {naming === "new" ? (
            <ViewNameInput
              initial=""
              onSubmit={(name) => {
                setNaming(null);
                void saveNew(name);
              }}
              onCancel={() => setNaming(null)}
            />
          ) : null}
          {!readOnly && naming === null && current && modified ? (
            <>
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  void dispatch({ type: "view.update", viewId: current.id, query }).then(
                    (result) => {
                      if (result !== undefined) onApply(query, current.id);
                    },
                  )
                }
              >
                <CheckIcon />
                Save to {current.name}
              </Button>
              <Button size="xs" variant="ghost-muted" onClick={() => setNaming("new")}>
                Save as new view
              </Button>
              <Button
                size="xs"
                variant="ghost-muted"
                aria-label={`Reset to ${current.name}`}
                title={`Reset to ${current.name}`}
                onClick={() => onApply(current.query, current.id)}
              >
                <RotateCcwIcon />
              </Button>
            </>
          ) : null}
          {!readOnly && naming === null && unsaved ? (
            <Button size="xs" variant="ghost-muted" onClick={() => setNaming("new")}>
              <PlusIcon />
              Save view
            </Button>
          ) : null}
        </div>
      ) : null}
      <div role="toolbar" aria-label="Filters" className="flex flex-wrap items-center gap-1.5">
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="xs"
                variant={liveColumnIds.length > 0 ? "secondary" : "outline"}
                aria-label="Filter by status"
              />
            }
          >
            <ListFilterIcon />
            {statusLabel(board, liveColumnIds)}
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuGroup>
              <MenuGroupLabel>Status</MenuGroupLabel>
              {columns.map((column) => (
                <MenuCheckboxItem
                  key={column.id}
                  checked={liveColumnIds.includes(column.id)}
                  onCheckedChange={() =>
                    apply({ columnIds: toggleListEntry(liveColumnIds, column.id) })
                  }
                >
                  <span className="flex items-center gap-2">
                    <span className={cn("size-2 rounded-full", columnDotClass(column.color))} />
                    {column.name}
                  </span>
                </MenuCheckboxItem>
              ))}
            </MenuGroup>
            {liveColumnIds.length > 0 ? (
              <>
                <MenuSeparator />
                <MenuItem onClick={() => apply({ columnIds: [] })}>Any status</MenuItem>
              </>
            ) : null}
          </MenuPopup>
        </Menu>
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="xs"
                variant={query.priorities.length > 0 ? "secondary" : "outline"}
                aria-label="Filter by priority"
              />
            }
          >
            {query.priorities.length === 0
              ? "Priority"
              : query.priorities.length === 1
                ? PRIORITY_LABEL[query.priorities[0]!]
                : `${query.priorities.length} priorities`}
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuGroup>
              <MenuGroupLabel>Priority</MenuGroupLabel>
              {PRIORITIES.toReversed().map((priority) => (
                <MenuCheckboxItem
                  key={priority}
                  checked={query.priorities.includes(priority)}
                  onCheckedChange={() =>
                    apply({ priorities: toggleListEntry(query.priorities, priority) })
                  }
                >
                  {PRIORITY_LABEL[priority]}
                </MenuCheckboxItem>
              ))}
            </MenuGroup>
            {query.priorities.length > 0 ? (
              <>
                <MenuSeparator />
                <MenuItem onClick={() => apply({ priorities: [] })}>Any priority</MenuItem>
              </>
            ) : null}
          </MenuPopup>
        </Menu>
        {tags.length > 0 ? <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" /> : null}
        {tags.map(({ tag, count }) => (
          <TagFilterChip
            key={tag}
            tag={tag}
            count={count}
            active={query.tags.includes(tag)}
            onToggle={() => apply({ tags: toggleListEntry(query.tags, tag) })}
          />
        ))}
        {/* A tag filter whose last ticket lost the tag still shows, so it can be turned off. */}
        {query.tags
          .filter((tag) => !tags.some((entry) => entry.tag === tag))
          .map((tag) => (
            <TagFilterChip
              key={tag}
              tag={tag}
              count={0}
              active
              onToggle={() => apply({ tags: toggleListEntry(query.tags, tag) })}
            />
          ))}
        {filtering ? (
          <>
            <span className="ml-1 text-xs text-muted-foreground tabular-nums">
              {shown} of {total}
            </span>
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => apply({ tags: [], columnIds: [], priorities: [] })}
            >
              <XIcon />
              Clear filters
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

function statusLabel(board: Board, columnIds: ReadonlyArray<string>): string {
  if (columnIds.length === 0) return "Status";
  if (columnIds.length > 1) return `${columnIds.length} statuses`;
  return board.columns.find((column) => column.id === columnIds[0])?.name ?? "Status";
}

function SavedViewTab({
  view,
  active,
  modified,
  readOnly,
  onOpen,
  onRename,
  onTogglePin,
  onDelete,
}: {
  readonly view: SavedBoardView;
  readonly active: boolean;
  readonly modified: boolean;
  readonly readOnly: boolean;
  readonly onOpen: () => void;
  readonly onRename: () => void;
  readonly onTogglePin: () => void;
  readonly onDelete: () => void;
}) {
  return (
    <span className="flex items-center">
      <Button
        size="xs"
        variant="ghost-muted"
        aria-pressed={active}
        data-pressed={active ? "" : undefined}
        onClick={onOpen}
      >
        {view.pinnedAt !== null ? <PinIcon /> : null}
        {view.name}
        {modified ? <span className="text-muted-foreground">(edited)</span> : null}
      </Button>
      {active && !readOnly ? (
        <Menu>
          <MenuTrigger
            render={
              <Button
                aria-label={`${view.name} view actions`}
                size="icon-xs"
                variant="ghost-muted"
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuItem onClick={onTogglePin}>
              {view.pinnedAt === null ? <PinIcon /> : <PinOffIcon />}
              {view.pinnedAt === null ? "Pin to sidebar" : "Unpin from sidebar"}
            </MenuItem>
            <MenuItem onClick={onRename}>
              <PencilIcon />
              Rename
            </MenuItem>
            <MenuSeparator />
            <MenuItem variant="destructive" onClick={onDelete}>
              <Trash2Icon />
              Delete view
            </MenuItem>
          </MenuPopup>
        </Menu>
      ) : null}
    </span>
  );
}

function ViewNameInput({
  initial,
  onSubmit,
  onCancel,
}: {
  readonly initial: string;
  readonly onSubmit: (name: string) => void;
  readonly onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      const trimmed = name.trim();
      if (trimmed) onSubmit(trimmed);
    } else if (event.key === "Escape") {
      onCancel();
    }
  };
  return (
    <Input
      autoFocus
      size="sm"
      className="w-48"
      aria-label="View name"
      placeholder="View name, then Enter"
      value={name}
      onChange={(event) => setName(event.target.value)}
      onKeyDown={handleKeyDown}
      onBlur={onCancel}
    />
  );
}
