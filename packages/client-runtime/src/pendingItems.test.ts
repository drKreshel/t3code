import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  countOpenPending,
  isPendingDraftReady,
  openPendingByThread,
  type PendingEntry,
  pendingDraftAnswer,
  sortPendingEntries,
} from "./pendingItems.ts";

const entry = (overrides: Partial<PendingEntry>): PendingEntry => ({
  environmentId: EnvironmentId.make("env"),
  id: "P-1",
  projectId: ProjectId.make("project"),
  ownerThreadId: ThreadId.make("chat"),
  ticketKey: null,
  title: "Item",
  kind: "decision",
  priority: "normal",
  state: "open",
  createdAt: "2026-11-29T10:00:00.000Z",
  updatedAt: "2026-11-29T10:00:00.000Z",
  version: 1,
  replied: false,
  ...overrides,
});

describe("pending items", () => {
  it("sorts open items by priority then age, and done items last, newest first", () => {
    const sorted = sortPendingEntries([
      entry({ id: "old-done", state: "done", updatedAt: "2026-11-01T00:00:00.000Z" }),
      entry({ id: "new-normal", createdAt: "2026-11-29T12:00:00.000Z" }),
      entry({ id: "new-done", state: "done", updatedAt: "2026-11-28T00:00:00.000Z" }),
      entry({ id: "old-normal", createdAt: "2026-11-20T12:00:00.000Z" }),
      entry({ id: "high", priority: "high", createdAt: "2026-11-29T13:00:00.000Z" }),
      entry({ id: "low", priority: "low" }),
    ]);
    expect(sorted.map((item) => item.id)).toEqual([
      "high",
      "old-normal",
      "new-normal",
      "low",
      "new-done",
      "old-done",
    ]);
  });

  it("counts open and high items, overall and per owner chat", () => {
    const entries = [
      entry({ id: "a", priority: "high" }),
      entry({ id: "b", ownerThreadId: ThreadId.make("other") }),
      entry({ id: "c", state: "done", priority: "high" }),
    ];
    expect(countOpenPending(entries)).toEqual({ open: 2, high: 1 });
    expect(Object.fromEntries(openPendingByThread(entries))).toEqual({
      "env:chat": 1,
      "env:other": 1,
    });
  });

  it("turns drafts into answers and needs a choice, with text for something else", () => {
    expect(isPendingDraftReady({ choice: "other", text: " ", version: 1 })).toBe(false);
    expect(isPendingDraftReady({ choice: "b", text: "", version: 1 })).toBe(true);
    expect(isPendingDraftReady({ choice: "other", text: "Free answer", version: 2 })).toBe(true);
    // A note or question being written is not an answer.
    expect(isPendingDraftReady({ choice: null, text: "Is it cheaper?", version: 2 })).toBe(false);
    expect(pendingDraftAnswer("P-1", { choice: "b", text: " soon ", version: 3 })).toEqual({
      id: "P-1",
      version: 3,
      optionId: "b",
      text: "soon",
    });
    expect(pendingDraftAnswer("P-2", { choice: "done", text: "", version: 1 })).toEqual({
      id: "P-2",
      version: 1,
    });
  });
});
