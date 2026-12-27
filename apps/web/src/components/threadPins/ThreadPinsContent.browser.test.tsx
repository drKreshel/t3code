import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadPins } from "@t3tools/contracts/forkThreadPins";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";

vi.mock("../../state/entities", () => ({
  useProject: () => null,
  useServerConfigs: () => new Map(),
  useThreadShell: () => null,
}));
vi.mock("../../state/threadPins", () => ({
  isUrlPinTarget: () => false,
  useThreadPinsDispatch: () => vi.fn(),
}));
vi.mock("../ChatMarkdown", () => ({
  default: ({ text }: { readonly text: string }) => <span data-note-markdown={text} />,
}));

import { ThreadPinsContent } from "./ThreadPinsContent";
import { useUiStateStore } from "../../uiStateStore";

const threadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};
const pins: ThreadPins = {
  threadId: threadRef.threadId,
  pins: [
    {
      id: "note-1",
      title: "Delivery map",
      target: null,
      text: "Agent one is running",
      createdAt: "2026-10-11T00:00:00.000Z",
      updatedAt: "2026-10-11T00:00:00.000Z",
    },
  ],
};

const resetCollapsedNotes = (): Disposable => ({
  [Symbol.dispose]: () => useUiStateStore.setState({ collapsedThreadPinNoteKeys: [] }),
});

const renderPins = () =>
  render(
    <ThreadPinsContent
      threadRef={threadRef}
      pins={pins}
      onOpenFile={vi.fn()}
      onOpenUrl={vi.fn()}
    />,
  );

const noteBodies = (container: HTMLElement) =>
  container.querySelectorAll("[data-thread-pin-note-body]");
const toggle = (container: HTMLElement, label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

it("remembers a collapsed pinned note when the chat view remounts", async () => {
  using _collapsedNotes = resetCollapsedNotes();
  {
    await using screen = await renderPins();
    const { container } = screen;
    expect(noteBodies(container)).toHaveLength(1);
    expect(container.querySelectorAll('[data-note-markdown="Agent one is running"]')).toHaveLength(
      1,
    );

    await act(() => toggle(container, "Collapse Delivery map").click());
    expect(noteBodies(container)).toHaveLength(0);
    expect(toggle(container, "Expand Delivery map").getAttribute("aria-expanded")).toBe("false");
  }

  await using screen = await renderPins();
  const { container } = screen;
  expect(noteBodies(container)).toHaveLength(0);
  expect(toggle(container, "Expand Delivery map").getAttribute("aria-expanded")).toBe("false");

  await act(() => toggle(container, "Expand Delivery map").click());
  expect(noteBodies(container)).toHaveLength(1);
});
