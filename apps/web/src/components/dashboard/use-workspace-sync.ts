"use client";

import type { SyncChangesResponseDto, SyncStatus } from "@rv/types";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  apiClient,
  getErrorMessage,
  isNetworkError,
  isUnauthorizedError,
} from "../../lib/api-client";

export interface UseWorkspaceSyncOptions {
  readonly enabled: boolean;
  readonly workspaceId: string;
  readonly initialSeq?: number | null;
  readonly pollIntervalMs?: number;
  readonly onRemoteChanges: (delta: SyncChangesResponseDto) => Promise<void> | void;
  readonly onUnauthorized: () => void;
}

export interface WorkspaceSyncController {
  readonly syncStatus: SyncStatus;
  readonly latestSeq: number;
  readonly lastSyncedAt: string | null;
  readonly syncError: string | null;
  readonly retryAttempt: number;
  readonly syncNow: () => Promise<void>;
  readonly markConflict: () => void;
  readonly clearConflict: () => void;
}

const DEFAULT_POLL_INTERVAL_MS = 4_000;
const BASE_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 30_000;
const MAX_DRAIN_PAGES = 5;

function computeBackoffMs(attempt: number): number {
  const exponent = Math.max(0, Math.min(attempt - 1, 5));
  return Math.min(BASE_BACKOFF_MS * 2 ** exponent, MAX_BACKOFF_MS);
}

/**
 * Server-authoritative incremental synchronization loop for a workspace.
 * - Polls /api/v1/workspaces/:wsId/sync/changes?since=<seq> gently while visible
 * - Triggers immediate delta catch-up on window focus, visibility restore, and browser online events
 * - Recovers gracefully from temporary network failures with capped exponential backoff
 */
export function useWorkspaceSync({
  enabled,
  workspaceId,
  initialSeq = null,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  onRemoteChanges,
  onUnauthorized,
}: UseWorkspaceSyncOptions): WorkspaceSyncController {
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("synced");
  const [latestSeq, setLatestSeq] = useState<number>(initialSeq ?? 0);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [retryAttempt, setRetryAttempt] = useState<number>(0);

  const cursorRef = useRef<number | null>(initialSeq);
  const workspaceRef = useRef<string>(workspaceId);
  const activeTokenRef = useRef<number>(0);
  const inFlightTokenRef = useRef<number | null>(null);
  const retryCountRef = useRef<number>(0);
  const conflictRef = useRef<boolean>(false);
  const timerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const onRemoteChangesRef = useRef(onRemoteChanges);
  const onUnauthorizedRef = useRef(onUnauthorized);

  onRemoteChangesRef.current = onRemoteChanges;
  onUnauthorizedRef.current = onUnauthorized;

  const clearScheduledTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const pullChanges = useCallback(
    async (options: { readonly manual?: boolean } = {}) => {
      if (!enabled || !workspaceId) return;

      // Allow manual syncs to preempt an older in-flight request; coalesce concurrent background polls
      if (inFlightTokenRef.current !== null && !options.manual) {
        return;
      }

      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setSyncStatus("offline");
        setSyncError("You appear to be offline. Sync will resume automatically once connected.");
        return;
      }

      abortRef.current?.abort();
      const token = activeTokenRef.current + 1;
      activeTokenRef.current = token;
      inFlightTokenRef.current = token;
      const controller = new AbortController();
      abortRef.current = controller;

      if (options.manual || retryCountRef.current > 0) {
        setSyncStatus("syncing");
      }

      const targetWorkspaceId = workspaceId;

      try {
        // Bootstrap cursor cleanly from server state only if no pre-snapshot cursor was seeded
        if (cursorRef.current === null) {
          const state = await apiClient.getSyncState(targetWorkspaceId, controller.signal);
          if (workspaceRef.current !== targetWorkspaceId || activeTokenRef.current !== token) {
            return;
          }
          cursorRef.current = state.latestSeq;
          setLatestSeq(state.latestSeq);
          setLastSyncedAt(state.serverTime);
          retryCountRef.current = 0;
          setRetryAttempt(0);
          setSyncError(null);
          setSyncStatus(conflictRef.current ? "conflict" : "synced");
          return;
        }

        const initialSince = cursorRef.current;
        let currentSince = initialSince;
        let lastDelta: SyncChangesResponseDto | null = null;
        let receivedAnyChanges = false;
        let triggeredFullResync = false;
        const accumulatedChanges: SyncChangesResponseDto["changes"][number][] = [];
        const accumulatedResources = new Map<
          string,
          SyncChangesResponseDto["entities"]["resources"][number]
        >();
        const accumulatedCollections = new Map<
          string,
          SyncChangesResponseDto["entities"]["collections"][number]
        >();
        const accumulatedTags = new Map<
          string,
          SyncChangesResponseDto["entities"]["tags"][number]
        >();

        for (let page = 0; page < MAX_DRAIN_PAGES; page += 1) {
          const delta = await apiClient.getSyncChanges(
            targetWorkspaceId,
            { since: currentSince, limit: 100, includeEntities: true },
            controller.signal,
          );
          if (workspaceRef.current !== targetWorkspaceId || activeTokenRef.current !== token) {
            return;
          }

          lastDelta = delta;
          if (delta.fullResyncRequired) {
            triggeredFullResync = true;
            currentSince = delta.latestSeq;
            accumulatedChanges.length = 0;
            accumulatedResources.clear();
            accumulatedCollections.clear();
            accumulatedTags.clear();
            break;
          }

          if (delta.changes.length > 0) {
            receivedAnyChanges = true;
            accumulatedChanges.push(...delta.changes);
            for (const change of delta.changes) {
              if (change.operation === "delete") {
                if (change.entityType === "resource") accumulatedResources.delete(change.entityId);
                else if (change.entityType === "collection")
                  accumulatedCollections.delete(change.entityId);
                else if (change.entityType === "tag") accumulatedTags.delete(change.entityId);
              }
            }
            for (const res of delta.entities.resources) accumulatedResources.set(res.id, res);
            for (const col of delta.entities.collections) accumulatedCollections.set(col.id, col);
            for (const tag of delta.entities.tags) accumulatedTags.set(tag.id, tag);

            const maxPageSeq = delta.changes[delta.changes.length - 1]!.seq;
            currentSince = Math.max(currentSince, maxPageSeq);
          } else {
            currentSince = Math.max(currentSince, delta.latestSeq);
          }

          if (!delta.hasMore) {
            break;
          }
        }

        if (workspaceRef.current !== targetWorkspaceId || activeTokenRef.current !== token) {
          return;
        }

        // Apply remote changes BEFORE advancing cursor so transient UI refresh failures retry cleanly
        if (lastDelta && (receivedAnyChanges || triggeredFullResync)) {
          const mergedDelta: SyncChangesResponseDto = {
            workspaceId: lastDelta.workspaceId,
            sinceSeq: initialSince,
            latestSeq: Math.max(lastDelta.latestSeq, currentSince),
            hasMore: lastDelta.hasMore,
            fullResyncRequired: triggeredFullResync,
            serverTime: lastDelta.serverTime,
            changes: accumulatedChanges,
            entities: {
              resources: [...accumulatedResources.values()],
              collections: [...accumulatedCollections.values()],
              tags: [...accumulatedTags.values()],
            },
          };
          await onRemoteChangesRef.current(mergedDelta);
          if (workspaceRef.current !== targetWorkspaceId || activeTokenRef.current !== token) {
            return;
          }
        }

        cursorRef.current = currentSince;
        setLatestSeq(currentSince);
        if (lastDelta) {
          setLastSyncedAt(lastDelta.serverTime);
        }

        retryCountRef.current = 0;
        setRetryAttempt(0);
        setSyncError(null);
        setSyncStatus(conflictRef.current ? "conflict" : "synced");
      } catch (error) {
        if (
          (error instanceof Error && error.name === "AbortError") ||
          activeTokenRef.current !== token
        ) {
          return;
        }
        if (isUnauthorizedError(error)) {
          onUnauthorizedRef.current();
          return;
        }

        const nextAttempt = retryCountRef.current + 1;
        retryCountRef.current = nextAttempt;
        setRetryAttempt(nextAttempt);

        const offlineNow =
          (typeof navigator !== "undefined" && navigator.onLine === false) || isNetworkError(error);
        setSyncStatus(offlineNow ? "offline" : "error");
        setSyncError(
          offlineNow
            ? "Connection lost — retrying sync automatically."
            : getErrorMessage(error, "Sync check failed — retrying automatically."),
        );
      } finally {
        if (inFlightTokenRef.current === token) {
          inFlightTokenRef.current = null;
        }
      }
    },
    [enabled, workspaceId],
  );

  // Reset cursor when switching workspaces and manage adaptive polling/backoff loop
  useEffect(() => {
    workspaceRef.current = workspaceId;
    cursorRef.current = initialSeq;
    retryCountRef.current = 0;
    conflictRef.current = false;
    setRetryAttempt(0);
    setSyncError(null);
    setLatestSeq(initialSeq ?? 0);

    if (!enabled || !workspaceId) {
      setSyncStatus("synced");
      return;
    }

    let disposed = false;

    const scheduleNext = () => {
      if (disposed) return;
      clearScheduledTimer();
      const delay =
        retryCountRef.current > 0 ? computeBackoffMs(retryCountRef.current) : pollIntervalMs;
      timerRef.current = window.setTimeout(() => {
        if (disposed) return;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          scheduleNext();
          return;
        }
        void pullChanges().finally(scheduleNext);
      }, delay);
    };

    if (cursorRef.current === null) {
      void pullChanges().finally(scheduleNext);
    } else {
      scheduleNext();
    }

    const handleVisibilityOrFocus = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      clearScheduledTimer();
      void pullChanges().finally(scheduleNext);
    };

    const handleOnline = () => {
      retryCountRef.current = 0;
      setRetryAttempt(0);
      clearScheduledTimer();
      void pullChanges({ manual: true }).finally(scheduleNext);
    };

    const handleOffline = () => {
      setSyncStatus("offline");
      setSyncError("You are offline — changes will synchronize once connectivity returns.");
    };

    window.addEventListener("focus", handleVisibilityOrFocus);
    document.addEventListener("visibilitychange", handleVisibilityOrFocus);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      disposed = true;
      clearScheduledTimer();
      activeTokenRef.current += 1;
      inFlightTokenRef.current = null;
      abortRef.current?.abort();
      window.removeEventListener("focus", handleVisibilityOrFocus);
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [enabled, workspaceId, initialSeq, pollIntervalMs, pullChanges, clearScheduledTimer]);

  const syncNow = useCallback(async () => {
    retryCountRef.current = 0;
    setRetryAttempt(0);
    await pullChanges({ manual: true });
  }, [pullChanges]);

  const markConflict = useCallback(() => {
    conflictRef.current = true;
    setSyncStatus("conflict");
  }, []);

  const clearConflict = useCallback(() => {
    conflictRef.current = false;
    setSyncStatus(retryCountRef.current > 0 ? "offline" : "synced");
  }, []);

  return {
    syncStatus,
    latestSeq,
    lastSyncedAt,
    syncError,
    retryAttempt,
    syncNow,
    markConflict,
    clearConflict,
  };
}
