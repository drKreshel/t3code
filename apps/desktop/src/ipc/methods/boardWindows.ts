import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopWindow from "../../window/DesktopWindow.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const openBoardWindow = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPEN_BOARD_WINDOW_CHANNEL,
  payload: Schema.String,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.boardWindows.open")(function* (route) {
    const desktopWindow = yield* DesktopWindow.DesktopWindow;
    yield* desktopWindow.openBoardWindow(route);
  }),
});

export const openInMainWindow = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPEN_IN_MAIN_WINDOW_CHANNEL,
  payload: Schema.String,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.boardWindows.openInMain")(function* (route) {
    const desktopWindow = yield* DesktopWindow.DesktopWindow;
    yield* desktopWindow.navigateMain(route);
  }),
});
