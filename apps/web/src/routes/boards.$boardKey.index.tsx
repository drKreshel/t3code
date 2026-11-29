import { createFileRoute } from "@tanstack/react-router";

import { BoardPage, type BoardSearch } from "../components/boards/BoardPage";

export const Route = createFileRoute("/boards/$boardKey/")({
  validateSearch: (raw: Record<string, unknown>): BoardSearch => {
    // Only a number or digits: `?ticket=true` parses to a boolean, and Number(true) is 1.
    const ticket =
      typeof raw.ticket === "number" || (typeof raw.ticket === "string" && /^\d+$/.test(raw.ticket))
        ? Number(raw.ticket)
        : Number.NaN;
    // Explicit undefined: the router keeps raw query keys a route leaves out.
    const text = (value: unknown) =>
      typeof value === "string" && value.trim() !== "" ? value : undefined;
    return {
      view: raw.view === "kanban" ? "kanban" : undefined,
      ticket: Number.isInteger(ticket) && ticket > 0 ? ticket : undefined,
      tags: text(raw.tags),
      status: text(raw.status),
      priority: text(raw.priority),
      sort: text(raw.sort),
      saved: text(raw.saved),
    };
  },
  component: BoardRouteView,
});

function BoardRouteView() {
  const { boardKey } = Route.useParams();
  const search = Route.useSearch();
  return <BoardPage boardKey={boardKey} search={search} />;
}
