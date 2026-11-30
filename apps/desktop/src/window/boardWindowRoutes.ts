/** The routes a board window may load: the boards pages and Pending, nothing else. */
export function isBoardsRoute(route: string): boolean {
  const path = route.split("?")[0] ?? "";
  return (
    /^\/(?:boards(?:[/?]|$)|pending(?:\?|$))/.test(route) &&
    isAppRoute(route) &&
    !path.split("/").some((segment) => segment === "." || segment === "..")
  );
}

/** An in-app route for the main window: one leading slash, never a scheme or another host. */
export function isAppRoute(route: string): boolean {
  return /^\/(?![/\\])/.test(route) && !route.includes("\\") && !/[\r\n]/.test(route);
}
