import { createFileRoute } from "@tanstack/react-router";

import { PendingPage } from "../components/pending/PendingPage";
import { readPendingSearch } from "../components/pending/pending.logic";

export const Route = createFileRoute("/pending")({
  validateSearch: readPendingSearch,
  component: PendingPage,
});
