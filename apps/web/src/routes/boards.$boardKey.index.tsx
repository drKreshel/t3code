import { createFileRoute } from "@tanstack/react-router";

import { BoardPage, type BoardSearch } from "../components/boards/BoardPage";

export const Route = createFileRoute("/boards/$boardKey/")({
  validateSearch: (raw: Record<string, unknown>): BoardSearch => {
    const ticket = Number(raw.ticket);
    return {
      ...(raw.view === "kanban" ? { view: "kanban" as const } : {}),
      ...(Number.isInteger(ticket) && ticket > 0 ? { ticket } : {}),
    };
  },
  component: BoardRouteView,
});

function BoardRouteView() {
  const { boardKey } = Route.useParams();
  const search = Route.useSearch();
  return <BoardPage boardKey={boardKey} search={search} />;
}
