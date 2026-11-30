import { createMemoryHistory } from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { AppRouter } from "./router";

const loadInWindow = async (isBoardWindow: boolean) => {
  const openInMain = vi.fn(() => Promise.resolve());
  let navigate: ((route: string) => void) | undefined;
  vi.stubGlobal("window", {
    desktopBridge: {
      boardWindows: {
        isBoardWindow,
        open: vi.fn(() => Promise.resolve()),
        openInMain,
        onNavigate: (listener: (route: string) => void) => {
          navigate = listener;
          return () => undefined;
        },
      },
    },
  });
  // TanStack history consults blockers only where a document exists.
  vi.stubGlobal("document", {});
  vi.resetModules();
  const module = await import("./boardWindow");
  const history = createMemoryHistory({ initialEntries: ["/boards/WEB"] });
  const router = { history } as unknown as AppRouter;
  return { module, history, router, openInMain, navigate: (route: string) => navigate?.(route) };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("board windows", () => {
  it("keeps boards routes and sends every other route to the main window", async () => {
    const { module, history, router, openInMain } = await loadInWindow(true);
    expect(module.isBoardWindow).toBe(true);
    module.startBoardWindowRouting(router);

    history.push("/boards/WEB?ticket=3");
    await vi.waitFor(() => expect(history.location.href).toBe("/boards/WEB?ticket=3"));

    history.push("/env-1/thread-1");
    await vi.waitFor(() => expect(openInMain).toHaveBeenCalledWith("/env-1/thread-1"));
    expect(history.location.href).toBe("/boards/WEB?ticket=3");
  });

  it("lets the main window follow routes from board windows", async () => {
    const { module, history, router, navigate } = await loadInWindow(false);
    expect(module.isBoardWindow).toBe(false);
    module.startMainWindowNavigation(router);
    navigate("/env-1/thread-1");
    expect(history.location.href).toBe("/env-1/thread-1");
  });

  it("matches the boards pages only", async () => {
    const { module } = await loadInWindow(false);
    expect(module.isBoardsPathname("/boards")).toBe(true);
    expect(module.isBoardsPathname("/boards/WEB/3")).toBe(true);
    expect(module.isBoardsPathname("/boardsx")).toBe(false);
    expect(module.isBoardsPathname("/pending")).toBe(true);
    expect(module.isBoardsPathname("/settings")).toBe(false);
  });
});
