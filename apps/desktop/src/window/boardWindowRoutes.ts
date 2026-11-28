/** The routes a board window may load: the boards pages and nothing else. */
export function isBoardsRoute(route: string): boolean {
  return /^\/boards(?:[/?]|$)/.test(route) && !route.includes("\\");
}

/** An in-app route for the main window: one leading slash, never a scheme or another host. */
export function isAppRoute(route: string): boolean {
  return /^\/(?![/\\])/.test(route) && !route.includes("\\") && !/[\r\n]/.test(route);
}
