import type { BoardRouteLinkTarget } from "@t3tools/shared/forkBoardLinks";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { MarkdownBoardRouteLink } from "./MarkdownBoardRouteLink";

async function createLinkRouter(target: BoardRouteLinkTarget) {
  const rootRoute = createRootRoute({
    component: () => <MarkdownBoardRouteLink target={target} label="Open item" />,
  });
  const boardRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/boards/$boardKey",
  });
  const ticketRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/boards/$boardKey/$ticketNumber",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([boardRoute, ticketRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return router;
}

describe("MarkdownBoardRouteLink", () => {
  it.each([
    [{ kind: "board", boardKey: "SALON" } as const, "/boards/SALON"],
    [{ kind: "ticket", boardKey: "SALON", ticketNumber: 36 } as const, "/boards/SALON/36"],
  ])("navigates %s inside the app", async (target, path) => {
    const router = await createLinkRouter(target);
    // The test brings its own router, because it asserts where the link leads.
    await using screen = await render(<RouterProvider router={router} />, { router: false });
    const anchor = screen.container.querySelector("a")!;
    expect(anchor.getAttribute("href")).toBe(path);

    await act(() => anchor.click());
    expect(router.state.location.pathname).toBe(path);
  });
});
