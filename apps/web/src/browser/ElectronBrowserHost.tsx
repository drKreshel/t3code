import { parseScopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopPreviewAgentInput,
  DesktopPreviewBridge,
  DesktopPreviewOpenLinkEvent,
} from "@t3tools/contracts/ipc";
import { FILL_PREVIEW_VIEWPORT } from "@t3tools/contracts/preview";
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type ComponentProps, useEffect, useEffectEvent, useState } from "react";

import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";

import { isElectron } from "~/env";
import { useClientSettingsHydrated } from "~/hooks/useSettings";
import { useDesktopHostedPreviewSessions } from "~/components/preview/usePreviewSession";
import {
  applyPreviewServerEvent,
  readActivePreviewSessions,
  reconcilePreviewServerSessionIndex,
  type ThreadPreviewState,
  useActivePreviewSessions,
} from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { previewEnvironment } from "~/state/preview";
import { readPreviewTunnelUrl } from "~/state/previewTunnel";
import { useEnvironmentScope } from "~/state/session";

import { readPreviewAnnotationTheme } from "./annotationTheme";
import { useBrowserDefaults } from "./browserDefaults";
import { useBrowserPointerStore } from "./browserPointerStore";
import { HostedBrowserWebview } from "./HostedBrowserWebview";
import { openUrlInPreview } from "./openFileInPreview";
import { holdPreviewHostFocus } from "./previewHostFocus";
import { rendersServerTabNatively } from "./previewRuntime";
import { previewRuntimeTabId } from "./previewRuntimeTabId";

/** Every session this window renders as a hosted webview, in a fixed (non-display) order. */
function hostedBrowserSessions(
  previewByThreadKey: Record<string, ThreadPreviewState>,
  primaryEnvironmentId: EnvironmentId | null,
) {
  const activeSessions = Object.entries(previewByThreadKey).flatMap(([threadKey, previewState]) => {
    const threadRef = parseScopedThreadKey(threadKey);
    return threadRef
      ? Object.values(previewState.sessions)
          .filter(
            (snapshot) =>
              snapshot.runtime !== "server" ||
              rendersServerTabNatively(threadRef.environmentId, primaryEnvironmentId, snapshot),
          )
          .map((snapshot) => ({
            threadRef,
            snapshot,
            runtimeTabId: previewRuntimeTabId(threadRef, previewState.serverEpoch, snapshot.tabId),
            pictureInPicture:
              previewState.desktopByTabId[snapshot.tabId]?.pictureInPicture ?? false,
            zoomFactor: previewState.desktopByTabId[snapshot.tabId]?.zoomFactor ?? 1,
          }))
      : [];
  });
  // Electron destroys a moved webview's guest, so the render order must not follow the server's
  // updatedAt order. Any fixed order works; this one is not a display order.
  return activeSessions.toSorted((left, right) =>
    left.runtimeTabId < right.runtimeTabId ? -1 : left.runtimeTabId > right.runtimeTabId ? 1 : 0,
  );
}

function startAnnotationThemeSync(preview: DesktopPreviewBridge): () => void {
  let lastSerializedTheme = "";
  const syncTheme = () => {
    const theme = readPreviewAnnotationTheme();
    const serializedTheme = JSON.stringify(theme);
    if (serializedTheme === lastSerializedTheme) return;
    lastSerializedTheme = serializedTheme;
    void preview.setAnnotationTheme(theme).catch(() => {
      lastSerializedTheme = "";
    });
  };
  // App services start before the first paint, when the theme styles may not be applied yet.
  const frameId = window.requestAnimationFrame(syncTheme);
  const observer = new MutationObserver(syncTheme);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style"],
  });
  const headObserver = new MutationObserver(syncTheme);
  headObserver.observe(document.head, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  return () => {
    window.cancelAnimationFrame(frameId);
    observer.disconnect();
    headObserver.disconnect();
  };
}

function openLinkInPreview({ tabId, url, background }: DesktopPreviewOpenLinkEvent): void {
  const source = hostedBrowserSessions(
    readActivePreviewSessions(),
    appAtomRegistry.get(primaryEnvironmentIdAtom),
  ).find((session) => session.runtimeTabId === tabId);
  if (!source) return;
  void openUrlInPreview({
    threadRef: source.threadRef,
    url,
    openPreview: (input) => runAtomCommand(appAtomRegistry, previewEnvironment.open, input),
    profileId: source.snapshot.profileId,
    background,
  });
}

/** App-lifetime listeners for the desktop preview bridge: annotation theme, agent pointer, links. */
export function startElectronBrowserHost(): () => void {
  const preview = window.desktopBridge?.preview;
  if (!preview) return () => {};
  const disposers = [
    startAnnotationThemeSync(preview),
    preview.onPointerEvent((event) => {
      useBrowserPointerStore.getState().apply(event);
    }),
    preview.onOpenLink(openLinkInPreview),
    preview.onTunnelAccessRequest(({ requestId, environmentId }) => {
      void readPreviewTunnelUrl(environmentId).then((url) =>
        preview.resolveTunnelAccess(requestId, url),
      );
    }),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

export function ElectronBrowserHost() {
  const previewByThreadKey = useActivePreviewSessions();
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  useDesktopHostedPreviewSessions(primaryEnvironmentId);
  const sessions = hostedBrowserSessions(previewByThreadKey, primaryEnvironmentId);

  const onAgentInput = useEffectEvent(
    ({ threadId, tabId, active }: DesktopPreviewAgentInput, releases: Map<string, () => void>) => {
      const key = `${threadId}\u0000${tabId}`;
      releases.get(key)?.();
      releases.delete(key);
      if (!active) return;
      const session = sessions.find(
        (candidate) =>
          candidate.threadRef.environmentId === primaryEnvironmentId &&
          candidate.threadRef.threadId === threadId &&
          candidate.snapshot.tabId === tabId,
      );
      if (session) releases.set(key, holdPreviewHostFocus(session.runtimeTabId));
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to the desktop bridge's agent-input channel for this host's lifetime.
  useEffect(() => {
    const preview = window.desktopBridge?.preview;
    if (!preview?.onAgentInput) return;
    const releases = new Map<string, () => void>();
    return preview.onAgentInput((input) => onAgentInput(input, releases));
  }, []);

  if (!isElectron) return null;
  return (
    <>
      {primaryEnvironmentId ? (
        <ElectronBrowserEventSync environmentId={primaryEnvironmentId} />
      ) : null}
      <div className="contents" data-electron-browser-host>
        {sessions.map(({ threadRef, snapshot, runtimeTabId, pictureInPicture, zoomFactor }) => {
          const url = snapshot.navStatus._tag === "Idle" ? null : snapshot.navStatus.url;
          return (
            <AuthorizedBrowserWebview
              key={runtimeTabId}
              threadRef={threadRef}
              tabId={snapshot.tabId}
              runtimeTabId={runtimeTabId}
              initialUrl={url}
              viewport={snapshot.viewport ?? FILL_PREVIEW_VIEWPORT}
              pictureInPicture={pictureInPicture}
              profileId={snapshot.profileId}
              zoomFactor={zoomFactor}
              serverDriven={snapshot.runtime === "server"}
              {...(snapshot.runtime === "server"
                ? {
                    serverRendering: {
                      colorScheme: snapshot.colorScheme ?? "system",
                      zoomFactor: snapshot.zoomFactor ?? 1,
                      audioMuted: snapshot.audioMuted,
                    },
                  }
                : {})}
            />
          );
        })}
      </div>
    </>
  );
}

/**
 * The desktop owns persistent browser profiles for the whole local server, not
 * just the thread currently visible in its window. Listen once at app scope so
 * a tab opened from a remote web client or agent can attach to that profile.
 */
function ElectronBrowserEventSync({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const listResult = useAtomValue(
    previewEnvironment.list({
      environmentId,
      input: {},
    }),
  );
  const eventResult = useAtomValue(
    previewEnvironment.events({
      environmentId,
      input: {},
    }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mirrors the server's session list into the module-level preview store.
  useEffect(() => {
    if (!AsyncResult.isSuccess(listResult)) return;
    reconcilePreviewServerSessionIndex(environmentId, listResult.value);
  }, [environmentId, listResult]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Applies each streamed preview event to the module-level preview store once.
  useEffect(() => {
    if (!AsyncResult.isSuccess(eventResult)) return;
    applyPreviewServerEvent(
      scopeThreadRef(environmentId, ThreadId.make(eventResult.value.threadId)),
      eventResult.value,
    );
  }, [environmentId, eventResult]);

  return null;
}

function AuthorizedBrowserWebview(props: ComponentProps<typeof HostedBrowserWebview>) {
  const canOperatePreview = useEnvironmentScope(
    props.threadRef.environmentId,
    AuthPreviewOperateScope,
  );
  const profileId = useTabProfileId(props.profileId);
  return canOperatePreview ? <HostedBrowserWebview {...props} profileId={profileId} /> : null;
}

// Latch after hydration: Electron fixes the partition when the guest attaches.
function useTabProfileId(profileId: string | undefined): string | undefined {
  const hydrated = useClientSettingsHydrated();
  const defaultProfileId = useBrowserDefaults().profileId;
  const [fallback, setFallback] = useState<string | undefined>(undefined);
  if (profileId === undefined && hydrated && fallback === undefined) {
    setFallback(defaultProfileId);
  }
  return profileId ?? fallback;
}
