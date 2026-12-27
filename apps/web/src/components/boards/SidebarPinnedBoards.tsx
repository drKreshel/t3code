import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { Link, useLocation } from "@tanstack/react-router";
import type { Board, SavedBoardView } from "@t3tools/contracts/forkBoards";
import { ListFilterIcon } from "lucide-react";
import { lazy, memo, Suspense, useState } from "react";

import { OrganizingIcon } from "../OrganizingIcon";
import { readLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import { useBoardsDispatch } from "../../state/boards";
import { useSidebar } from "../ui/sidebar";
import { viewQuerySearch } from "./boards.logic";
import { useBoardsModel } from "./useBoardsModel";

const BoardIconPicker = lazy(() =>
  import("../settings/ProjectIconPickerDialog").then((module) => ({
    default: module.ProjectIconPickerDialog,
  })),
);

/** Quick links to pinned boards and saved views, above the sidebar's Folders. */
export const SidebarPinnedBoards = memo(function SidebarPinnedBoards() {
  const model = useBoardsModel();
  const { pinned, pinnedViews, needsYouByBoardId } = (() => {
    if (model.status !== "ready") {
      return { pinned: [], pinnedViews: [], needsYouByBoardId: new Map() };
    }
    const counts = new Map<string, number>();
    for (const view of model.needsYou) {
      counts.set(view.board.id, (counts.get(view.board.id) ?? 0) + 1);
    }
    return {
      pinned: model.boards.filter((board) => board.pinnedAt !== null),
      pinnedViews: model.boards.flatMap((board) =>
        board.views
          .filter((view) => view.pinnedAt !== null)
          .toSorted((a, b) => a.position - b.position)
          .map((view) => ({ board, view })),
      ),
      needsYouByBoardId: counts,
    };
  })();
  if (pinned.length === 0 && pinnedViews.length === 0) return null;
  return (
    <li className="mb-1 list-none" data-thread-selection-safe>
      <div className="flex h-7 items-center gap-2 rounded-md px-2 text-xs font-medium text-sidebar-muted-foreground/60">
        <span className="shrink-0">Boards</span>
        <span aria-hidden className="h-px min-w-2 flex-1 bg-sidebar-border/60" />
      </div>
      <ul role="presentation" className="flex flex-col gap-px">
        {pinned.map((board) => (
          <PinnedBoardRow
            key={board.id}
            board={board}
            needsYou={needsYouByBoardId.get(board.id) ?? 0}
          />
        ))}
        {pinnedViews.map(({ board, view }) => (
          <PinnedViewRow key={view.id} board={board} view={view} />
        ))}
      </ul>
    </li>
  );
});

function PinnedBoardRow({ board, needsYou }: { readonly board: Board; readonly needsYou: number }) {
  const dispatch = useBoardsDispatch();
  const [choosingIcon, setChoosingIcon] = useState(false);
  const { isMobile, setOpenMobile } = useSidebar();
  // Only the board segment, so switching threads does not re-render the row.
  const active = useLocation({
    select: (location) => {
      const [, page, key] = location.pathname.split("/");
      return page === "boards" && key === board.key;
    },
  });
  const showMenu = async (position: { x: number; y: number }) => {
    const api = readLocalApi();
    if (!api) return;
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        [
          { id: "choose-icon", label: "Choose icon…", icon: "palette" },
          ...(board.icon ? [{ id: "reset-icon", label: "Reset icon", icon: "rotate-ccw" }] : []),
          { id: "unpin", label: "Unpin from sidebar", icon: "pin-off", separatorBefore: true },
        ],
        position,
      ),
    );
    if (clicked._tag !== "Success") return;
    if (clicked.value === "choose-icon") setChoosingIcon(true);
    if (clicked.value === "reset-icon")
      void dispatch({ type: "board.update", boardId: board.id, icon: null });
    if (clicked.value === "unpin")
      void dispatch({ type: "board.update", boardId: board.id, pinned: false });
  };
  return (
    <li className="list-none">
      {choosingIcon ? (
        <Suspense fallback={null}>
          <BoardIconPicker
            current={board.icon ?? null}
            projectName={board.name}
            entityType="board"
            defaultIcon="square-kanban"
            open
            onOpenChange={setChoosingIcon}
            onSelect={(icon) => void dispatch({ type: "board.update", boardId: board.id, icon })}
          />
        </Suspense>
      ) : null}
      <Link
        to="/boards/$boardKey"
        params={{ boardKey: board.key }}
        onClick={() => {
          if (isMobile) setOpenMobile(false);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          void showMenu({ x: event.clientX, y: event.clientY });
        }}
        className={cn(
          "flex h-8 items-center gap-1.5 rounded-md px-1.5 text-sm text-sidebar-foreground/85 select-none hover:bg-sidebar-row-hover",
          active && "bg-sidebar-row-active text-sidebar-foreground",
        )}
      >
        <OrganizingIcon icon={board.icon} />
        <span className="min-w-0 flex-1 truncate">{board.name}</span>
        {needsYou > 0 ? (
          <span
            aria-label={`${needsYou} need${needsYou === 1 ? "s" : ""} you`}
            className="shrink-0 text-2xs font-medium text-warning tabular-nums"
          >
            {needsYou}
          </span>
        ) : (
          <span className="shrink-0 text-2xs text-sidebar-muted-foreground/70">{board.key}</span>
        )}
      </Link>
    </li>
  );
}

function PinnedViewRow({ board, view }: { readonly board: Board; readonly view: SavedBoardView }) {
  const dispatch = useBoardsDispatch();
  const { isMobile, setOpenMobile } = useSidebar();
  const active = useLocation({
    select: (location) => {
      const [, page, key] = location.pathname.split("/");
      const saved = (location.search as { readonly saved?: unknown }).saved;
      return page === "boards" && key === board.key && saved === view.id;
    },
  });
  const showMenu = async (position: { x: number; y: number }) => {
    const api = readLocalApi();
    if (!api) return;
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        [{ id: "unpin", label: "Unpin from sidebar", icon: "pin-off" }],
        position,
      ),
    );
    if (clicked._tag === "Success" && clicked.value === "unpin") {
      void dispatch({ type: "view.update", viewId: view.id, pinned: false });
    }
  };
  return (
    <li className="list-none">
      <Link
        to="/boards/$boardKey"
        params={{ boardKey: board.key }}
        search={{ ...viewQuerySearch(view.query), saved: view.id }}
        onClick={() => {
          if (isMobile) setOpenMobile(false);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          void showMenu({ x: event.clientX, y: event.clientY });
        }}
        className={cn(
          "flex h-8 items-center gap-1.5 rounded-md px-1.5 text-sm text-sidebar-foreground/85 select-none hover:bg-sidebar-row-hover",
          active && "bg-sidebar-row-active text-sidebar-foreground",
        )}
      >
        <ListFilterIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />
        <span className="min-w-0 flex-1 truncate">{view.name}</span>
        <span className="shrink-0 text-2xs text-sidebar-muted-foreground/70">{board.key}</span>
      </Link>
    </li>
  );
}
