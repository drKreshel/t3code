import { useNavigate } from "@tanstack/react-router";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { HandIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { getClientSettings, useClientSettings } from "../../hooks/useSettings";
import { useBoards } from "../../state/boards";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
} from "../../threadNotifications";
import { toastManager } from "../ui/toast";
import { indexBoards, ticketLabel, ticketsNewlyFlagged } from "./boards.logic";

/**
 * Tells Kreshel when a ticket gets flagged: an agent's request_human (yellow)
 * or a failed run (red). Chats waiting on an approval or an answer
 * already notify through the thread notifications. Follows the same
 * notification settings; mount once, beside those.
 */
export function BoardsNotificationCoordinator() {
  const boards = useBoards();
  const mode = useClientSettings((settings) => settings.notificationMode);
  const inAppNotificationsEnabled = useClientSettings(
    (settings) => settings.inAppNotificationsEnabled,
  );
  const navigate = useNavigate();
  const previous = useRef<ReadonlyMap<string, string> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Raises toasts, sounds and system notifications when the server flags a ticket.
  useEffect(() => {
    if (boards.status !== "ready") return;
    const { current, added } = ticketsNewlyFlagged(previous.current, boards.snapshot);
    previous.current = current;
    if (added.length === 0) return;
    const index = indexBoards(boards.snapshot);
    for (const ticket of added) {
      const board = index.boardById.get(ticket.boardId);
      if (!board) continue;
      const label = ticketLabel(ticket, index);
      const failed = ticket.flag?.level === "error";
      const title = failed ? `${label} hit an error` : `${label} needs you`;
      const body = ticket.flag?.reason ?? ticket.title;
      const threadKey = ticket.flag?.by.startsWith("thread:") ? ticket.flag.by.slice(7) : null;
      const ref = threadKey ? parseScopedThreadKey(threadKey) : null;
      const open = () =>
        ref
          ? void navigate({ to: "/$environmentId/$threadId", params: ref })
          : void navigate({
              to: "/boards/$boardKey/$ticketNumber",
              params: { boardKey: board.key, ticketNumber: String(ticket.number) },
            });
      if (hasNotificationSound(mode)) {
        void playNotificationSound("input", () =>
          hasNotificationSound(getClientSettings().notificationMode),
        );
      }
      const focused = document.visibilityState === "visible" && document.hasFocus();
      if (focused) {
        if (!inAppNotificationsEnabled) continue;
        const toastId = toastManager.add({
          type: "warning",
          title,
          description: body,
          data: {
            hideCopyButton: true,
            leadingIcon: <HandIcon aria-hidden className="size-4 text-warning-foreground" />,
          },
          actionProps: {
            children: ref ? "Open chat" : "Open ticket",
            onClick: () => {
              toastManager.close(toastId);
              open();
            },
          },
        });
        continue;
      }
      if (
        !hasDesktopNotifications(mode) ||
        typeof Notification === "undefined" ||
        Notification.permission !== "granted"
      ) {
        continue;
      }
      try {
        const notification = new Notification(title, {
          body,
          tag: `ticket:${ticket.id}`,
          silent: true,
        });
        notification.addEventListener("click", () => {
          notification.close();
          window.focus();
          open();
        });
      } catch {
        // Some browsers expose Notification but reject desktop presentation.
      }
    }
  }, [boards, inAppNotificationsEnabled, mode, navigate]);

  return null;
}
