import { describe, expect, it } from "vite-plus/test";

import { isAppRoute, isBoardsRoute } from "./boardWindowRoutes.ts";

describe("isBoardsRoute", () => {
  it("accepts the boards pages only", () => {
    for (const route of [
      "/boards",
      "/boards/",
      "/boards/WEB",
      "/boards/WEB/12",
      "/boards/WEB?ticket=3",
      "/pending",
      "/pending?env=e1&item=P-3",
    ]) {
      expect(isBoardsRoute(route)).toBe(true);
    }
    for (const route of [
      "/boardsx",
      "/pendingx",
      "/pending/x",
      "/settings",
      "//boards",
      "https://evil.test/boards",
      "/boards\\..\\x",
    ]) {
      expect(isBoardsRoute(route)).toBe(false);
    }
  });
});

describe("isAppRoute", () => {
  it("accepts in-app paths and refuses other hosts", () => {
    expect(isAppRoute("/env-1/thread-1")).toBe(true);
    expect(isAppRoute("/")).toBe(true);
    for (const route of [
      "//evil.test",
      "/\\evil.test",
      "https://evil.test",
      "javascript:alert(1)",
      "thread",
      "/a\nb",
    ]) {
      expect(isAppRoute(route)).toBe(false);
    }
  });
});
