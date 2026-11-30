import type { AppRouter } from "./router";

const boardWindows = typeof window === "undefined" ? undefined : window.desktopBridge?.boardWindows;

/** Preload sets this before web code runs, so module-load detection is reliable. */
export const isBoardWindow = boardWindows?.isBoardWindow === true;

/** Whether this client can open boards in their own desktop window. */
export const canOpenBoardWindows = boardWindows !== undefined;

/** Board windows also show Pending, the other page of work waiting on the user. */
export function isBoardsPathname(pathname: string): boolean {
  return pathname === "/boards" || pathname.startsWith("/boards/") || pathname === "/pending";
}

export function openBoardWindow(route: string): void {
  void boardWindows?.open(route).catch(() => undefined);
}

/** From a board window, shows a route in the main window. */
export function openInMainWindow(route: string): void {
  void boardWindows?.openInMain(route).catch(() => undefined);
}

/**
 * A board window shows only the boards pages. Any other route, such as a
 * ticket's chat, opens in the main window instead and this window stays put.
 */
export function startBoardWindowRouting(router: AppRouter): void {
  if (!boardWindows) return;
  const bridge = boardWindows;
  router.history.block({
    blockerFn: ({ nextLocation }) => {
      if (isBoardsPathname(nextLocation.pathname)) return false;
      void bridge.openInMain(nextLocation.href).catch(() => undefined);
      return true;
    },
    enableBeforeUnload: false,
  });
}

/** The main window follows the routes board windows send it. */
export function startMainWindowNavigation(router: AppRouter): void {
  boardWindows?.onNavigate((route) => router.history.push(route));
}
