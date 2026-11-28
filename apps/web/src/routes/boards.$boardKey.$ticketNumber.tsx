import { createFileRoute } from "@tanstack/react-router";

import { TicketPage, type TicketSearch } from "../components/boards/TicketPage";

export const Route = createFileRoute("/boards/$boardKey/$ticketNumber")({
  // Explicit undefined: the router keeps raw query keys a route leaves out.
  validateSearch: (raw: Record<string, unknown>): TicketSearch => ({
    startSession:
      raw.startSession === "now" || raw.startSession === "pick" ? raw.startSession : undefined,
  }),
  component: TicketRouteView,
});

function TicketRouteView() {
  const { boardKey, ticketNumber } = Route.useParams();
  const search = Route.useSearch();
  return <TicketPage boardKey={boardKey} ticketNumber={Number(ticketNumber)} search={search} />;
}
