"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { StudioSnapshotDto } from "@/lib/supabase/studio-repository";

export type StreamConnectionStatus =
  | "loading"
  | "live"
  | "reconnecting"
  | "paused"
  | "error";

const BACKOFF_SCHEDULE_MS = [1000, 2000, 5000, 15000] as const;

export interface UseStudioStreamResult {
  snapshot: StudioSnapshotDto | null;
  isLoading: boolean;
  connectionStatus: StreamConnectionStatus;
  error: string | null;
  lastPingAt: string | null;
  refreshNow: () => Promise<void>;
  applySnapshot: (next: StudioSnapshotDto) => void;
}

/**
 * Client hook managing live CurioHouse studio state from Supabase via:
 * - Initial snapshot fetch: `GET /api/studio/state`
 * - Authenticated live SSE stream: `GET /api/studio/stream` (`snapshot`, `update`, `ping`)
 * - Exponential backoff reconnect: 1s -> 2s -> 5s -> 15s max
 * - Automatic pause when `document.hidden` and state resync when tab becomes visible
 * - Strict Mode safe connection lifecycle (never creates duplicate EventSource instances)
 */
export function useStudioStream(): UseStudioStreamResult {
  const router = useRouter();
  const [snapshot, setSnapshot] = useState<StudioSnapshotDto | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [connectionStatus, setConnectionStatus] =
    useState<StreamConnectionStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const [lastPingAt, setLastPingAt] = useState<string | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshInFlightRef = useRef(false);
  const refreshAbortRef = useRef<AbortController | null>(null);
  const backoffAttemptRef = useRef(0);
  const mountedRef = useRef(false);
  const hasSnapshotRef = useRef(false);

  const applySnapshot = useCallback((next: StudioSnapshotDto) => {
    hasSnapshotRef.current = true;
    setSnapshot(next);
    setError(null);
    setIsLoading(false);
  }, []);

  const closeEventSource = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
  }, []);

  const fetchInitialOrResync = useCallback(
    async (signal?: AbortSignal): Promise<"ok" | "unauthorized" | "error"> => {
      try {
        const res = await fetch("/api/studio/state", {
          method: "GET",
          cache: "no-store",
          signal,
        });

        if (res.status === 401) {
          closeEventSource();
          router.replace("/login");
          return "unauthorized";
        }

        const body = (await res.json().catch(() => null)) as
          | StudioSnapshotDto
          | { ok?: false; error?: string }
          | null;

        if (!res.ok || !body || body.ok !== true) {
          const msg =
            body && "error" in body && typeof body.error === "string"
              ? body.error
              : "Gagal memuat data studio dari server.";
          if (mountedRef.current) {
            setError(msg);
            setIsLoading(false);
            if (!hasSnapshotRef.current) {
              setConnectionStatus("error");
            }
          }
          return "error";
        }

        if (mountedRef.current) {
          applySnapshot(body);
        }
        return "ok";
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          return "error";
        }
        if (mountedRef.current) {
          setError("Tidak dapat terhubung ke server CurioHouse.");
          setIsLoading(false);
          if (!hasSnapshotRef.current) {
            setConnectionStatus("error");
          }
        }
        return "error";
      }
    },
    [applySnapshot, closeEventSource, router]
  );

  const connectSseRef = useRef<() => void>(() => {});
  const scheduleReconnectRef = useRef<() => void>(() => {});

  useEffect(() => {
    scheduleReconnectRef.current = () => {
      if (!mountedRef.current) return;
      if (typeof document !== "undefined" && document.hidden) {
        setConnectionStatus("paused");
        return;
      }

      setConnectionStatus("reconnecting");
      const delayIdx = Math.min(
        backoffAttemptRef.current,
        BACKOFF_SCHEDULE_MS.length - 1
      );
      const delayMs = BACKOFF_SCHEDULE_MS[delayIdx];
      backoffAttemptRef.current += 1;

      if (reconnectTimerRef.current !== null) {
        clearTimeout(reconnectTimerRef.current);
      }
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        if (!mountedRef.current || document.hidden) return;
        void fetchInitialOrResync().then((status) => {
          if (!mountedRef.current || document.hidden) return;
          if (status === "ok") {
            connectSseRef.current();
          } else if (status === "error") {
            scheduleReconnectRef.current();
          }
        });
      }, delayMs);
    };

    connectSseRef.current = () => {
      if (!mountedRef.current) return;
      if (typeof document !== "undefined" && document.hidden) {
        setConnectionStatus("paused");
        return;
      }

      // Guarantee single active EventSource (Strict Mode safe)
      closeEventSource();

      const es = new EventSource("/api/studio/stream");
      eventSourceRef.current = es;

      const handleSnapshotPayload = (event: MessageEvent<string>) => {
        if (!mountedRef.current) return;
        try {
          const parsed = JSON.parse(event.data) as StudioSnapshotDto;
          if (parsed && parsed.ok === true) {
            backoffAttemptRef.current = 0;
            applySnapshot(parsed);
            setConnectionStatus("live");
          }
        } catch {
          // Ignore malformed SSE payload safely without corrupting last valid snapshot
        }
      };

      const handlePingPayload = (event: MessageEvent<string>) => {
        if (!mountedRef.current) return;
        backoffAttemptRef.current = 0;
        setConnectionStatus("live");
        try {
          const parsed = JSON.parse(event.data) as { timestamp?: string };
          if (typeof parsed.timestamp === "string") {
            setLastPingAt(parsed.timestamp);
          }
        } catch {
          // Ignore non-JSON ping payload
        }
      };

      es.addEventListener("snapshot", handleSnapshotPayload);
      es.addEventListener("update", handleSnapshotPayload);
      es.addEventListener("ping", handlePingPayload);

      es.onopen = () => {
        if (!mountedRef.current) return;
        backoffAttemptRef.current = 0;
        setConnectionStatus("live");
      };

      es.onerror = () => {
        if (!mountedRef.current) return;
        es.close();
        if (eventSourceRef.current === es) {
          eventSourceRef.current = null;
        }
        scheduleReconnectRef.current();
      };
    };
  }, [applySnapshot, closeEventSource, fetchInitialOrResync]);

  const refreshNow = useCallback(async () => {
    if (refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;

    const controller = new AbortController();
    refreshAbortRef.current = controller;

    setError(null);
    if (!hasSnapshotRef.current) {
      setIsLoading(true);
      setConnectionStatus("loading");
    }

    try {
      const status = await fetchInitialOrResync(controller.signal);
      if (status === "ok" && mountedRef.current && !document.hidden) {
        backoffAttemptRef.current = 0;
        if (!eventSourceRef.current) {
          connectSseRef.current();
        }
      }
    } finally {
      refreshInFlightRef.current = false;
      if (refreshAbortRef.current === controller) {
        refreshAbortRef.current = null;
      }
    }
  }, [fetchInitialOrResync]);

  useEffect(() => {
    mountedRef.current = true;
    const abortController = new AbortController();

    const bootstrap = async () => {
      const status = await fetchInitialOrResync(abortController.signal);
      if (status === "ok" && mountedRef.current && !document.hidden) {
        connectSseRef.current();
      }
    };

    const handleVisibilityChange = () => {
      if (!mountedRef.current) return;
      if (document.hidden) {
        closeEventSource();
        setConnectionStatus("paused");
      } else {
        backoffAttemptRef.current = 0;
        setConnectionStatus("reconnecting");
        void fetchInitialOrResync().then((status) => {
          if (!mountedRef.current || document.hidden) return;
          if (status === "ok") {
            connectSseRef.current();
          } else if (status === "error") {
            scheduleReconnectRef.current();
          }
        });
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    void bootstrap();

    return () => {
      mountedRef.current = false;
      abortController.abort();
      refreshAbortRef.current?.abort();
      refreshAbortRef.current = null;
      refreshInFlightRef.current = false;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      closeEventSource();
    };
  }, [closeEventSource, fetchInitialOrResync]);

  return {
    snapshot,
    isLoading,
    connectionStatus,
    error,
    lastPingAt,
    refreshNow,
    applySnapshot,
  };
}
