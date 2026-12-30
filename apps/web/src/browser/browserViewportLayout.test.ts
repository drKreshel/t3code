import { describe, expect, it } from "vite-plus/test";

import {
  resizeBrowserViewportFromRail,
  resolveBrowserLayoutZoomFactor,
  resolveBrowserViewportLayout,
  resolveHiddenBrowserViewportFitScale,
  resolveResponsiveBrowserViewportSize,
} from "./browserViewportLayout";

describe("resolveBrowserViewportLayout", () => {
  it("draws a webview smaller in a zoomed app so its guest keeps the requested viewport", () => {
    // App zoom level 4: each app CSS pixel covers 2.0736 device pixels.
    const appZoomFactor = 1.2 ** 4;
    const zoomFactor = resolveBrowserLayoutZoomFactor(1, appZoomFactor);
    const layout = resolveBrowserViewportLayout(
      { width: 1280, height: 800 },
      { _tag: "freeform", width: 1280, height: 800 },
      zoomFactor,
    );
    expect(layout.viewportScale).toBe(1);
    expect(layout.viewportWidth * appZoomFactor).toBeCloseTo(1280);
    expect(layout.viewportHeight * appZoomFactor).toBeCloseTo(800);
    expect(resolveBrowserLayoutZoomFactor(1.5, 1)).toBe(1.5);
    expect(resolveBrowserLayoutZoomFactor(1, Number.NaN)).toBe(1);
  });
  it("keeps the grabbed rail under the pointer across centered layout boundaries", () => {
    const available = { width: 1120, height: 818 };
    expect(
      resizeBrowserViewportFromRail(
        { width: 1120, height: 818 },
        { x: -100, y: -50 },
        available,
        1,
        "southeast",
      ),
    ).toEqual({ width: 920, height: 718 });
    expect(
      resizeBrowserViewportFromRail(
        { width: 800, height: 600 },
        { x: 300, y: 0 },
        { width: 1200, height: 800 },
        1,
        "east",
      ),
    ).toEqual({ width: 1300, height: 600 });
    expect(
      resizeBrowserViewportFromRail(
        { width: 560, height: 409 },
        { x: -100, y: 0 },
        available,
        2,
        "east",
      ),
    ).toEqual({ width: 460, height: 409 });
  });

  it.each([
    { hidden: { width: 1440, height: 900 }, window: { width: 1840, height: 1016 }, scale: 1 },
    { hidden: { width: 3440, height: 1440 }, window: { width: 1720, height: 1016 }, scale: 0.5 },
  ])(
    "fits a $hidden.width x $hidden.height hidden guest in a $window.width x $window.height window",
    ({ hidden, window, scale }) => {
      expect(resolveHiddenBrowserViewportFitScale(hidden, window)).toBe(scale);
    },
  );

  it.each([
    ["dimension", { width: 1920, height: 1080 }, { width: 3840, height: 2086 }],
    ["area", { width: 1280, height: 800 }, { width: 3727, height: 2225 }],
  ])("keeps the panel's shape at the %s limit when zoomed out", (_limit, container, expected) => {
    expect(resolveResponsiveBrowserViewportSize(container, 0.25)).toEqual(expected);
  });
});
