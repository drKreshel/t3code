/**
 * "Open chat" from a pending item lands on the message whose turn filed it.
 * The message travels in the location hash; the chat's timeline loads earlier
 * history toward it and scrolls to it once per navigation.
 */
import type { LegendListRef } from "@legendapp/list/react";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";
import { type RefObject, useEffect, useEffectEvent, useRef } from "react";

import type { MessagesTimelineHistoryControls } from "../chat/MessagesTimeline";
import {
  type MessagesTimelineRow,
  TIMELINE_MINIMAP_TARGET_OFFSET,
} from "../chat/MessagesTimeline.logic";

const HASH_PREFIX = "reveal-message=";
const MAX_REVEAL_PAGES = 20;
const NO_ROWS: ReadonlyArray<MessagesTimelineRow> = [];

export interface RevealMessageRequest {
  readonly messageId: string;
  /** One navigation; the same link clicked again reveals again. */
  readonly key: string;
}

const hasRevealHash = (href: string) => href.includes(`#${HASH_PREFIX}`);

/** Location selectors that change only on a reveal link, so other navigation does not re-render the chat. */
export const selectRevealMessageHref = (location: { readonly href: string }) =>
  hasRevealHash(location.href) ? location.href : null;
export const selectRevealMessageKey = (location: {
  readonly href: string;
  readonly state: { readonly __TSR_key?: string | undefined };
}) => (hasRevealHash(location.href) ? (location.state.__TSR_key ?? null) : null);

/** Base64url keeps router hash normalization away from the id's characters. */
export const revealMessageHash = (messageId: string) =>
  `${HASH_PREFIX}${Base64Url.encode(messageId)}`;

export function revealMessageRequestFromLocation(
  href: string,
  key: string,
): RevealMessageRequest | null {
  const hashIndex = href.indexOf("#");
  if (hashIndex === -1 || !href.startsWith(HASH_PREFIX, hashIndex + 1)) return null;
  const decoded = Base64Url.decodeString(href.slice(hashIndex + 1 + HASH_PREFIX.length));
  return Result.isSuccess(decoded) && decoded.success.length > 0
    ? { messageId: decoded.success, key }
    : null;
}

const rowIndexOf = (rows: ReadonlyArray<MessagesTimelineRow>, messageId: string) =>
  rows.findIndex(
    (row) =>
      (row.kind === "message" && row.message.id === messageId) ||
      (row.kind === "sent-message" && row.id === messageId),
  );

/**
 * Pages history toward the requested message and scrolls to it. When the chat
 * has no more history and the message is not there, the chat stays where it opened.
 */
export function useRevealTimelineMessage({
  request,
  rows,
  listRef,
  listReady,
  historyCursor,
  historyControls,
  onNavigate,
}: {
  readonly request: RevealMessageRequest | null;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly listReady: boolean;
  /** The oldest loaded timeline entry; it moves with every page, even one of tool activity. */
  readonly historyCursor: string | null;
  readonly historyControls: MessagesTimelineHistoryControls | undefined;
  /** Releases the timeline's follow before the scroll. */
  readonly onNavigate: () => void;
}) {
  const settledRef = useRef<string | null>(null);
  const pagesRef = useRef<{ key: string | null; cursors: Set<string> }>({
    key: null,
    cursors: new Set(),
  });
  const step = useEffectEvent(
    (
      key: string | null,
      messageId: string | null,
      rows: ReadonlyArray<MessagesTimelineRow>,
      loaded: boolean,
      loading: boolean,
      cursor: string | null,
    ) => {
      if (key === null || messageId === null || settledRef.current === key || !loaded) return;
      if (rows.length === 0) return;
      const index = rowIndexOf(rows, messageId);
      if (index >= 0) {
        settledRef.current = key;
        onNavigate();
        void listRef.current?.scrollToIndex({
          index,
          animated: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
          viewOffset: TIMELINE_MINIMAP_TARGET_OFFSET,
        });
        return;
      }
      if (!historyControls?.hasMoreHistory || historyControls.error !== null) {
        settledRef.current = key;
        return;
      }
      if (loading) return;
      if (pagesRef.current.key !== key) pagesRef.current = { key, cursors: new Set() };
      // The same cap as citations: a removed message must not load a whole long chat.
      if (pagesRef.current.cursors.size >= MAX_REVEAL_PAGES) {
        settledRef.current = key;
        return;
      }
      // One request per loaded page: a page that did not reach the message asks for the next.
      const page = cursor ?? "first";
      if (pagesRef.current.cursors.has(page)) return;
      pagesRef.current.cursors.add(page);
      historyControls.onLoadEarlier(messageId);
    },
  );
  const key = request?.key ?? null;
  const messageId = request?.messageId ?? null;
  const loading = historyControls?.loading ?? false;
  // Without a request, streamed rows must not schedule the effect.
  const watchedRows = key === null ? NO_ROWS : rows;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pages history and scrolls the virtual list once the requested message's row exists
  useEffect(
    () => step(key, messageId, watchedRows, listReady, loading, historyCursor),
    [key, messageId, watchedRows, listReady, loading, historyCursor],
  );
}
