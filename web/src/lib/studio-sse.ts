import "server-only";
import type { StudioSnapshotDto } from "@/lib/supabase/studio-repository";

export const DEFAULT_POLL_INTERVAL_MS = 2800;
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15000;
export const SSE_RETRY_MS = 3000;

export type SseEventName = "snapshot" | "update" | "ping";

export function formatSseEvent(event: SseEventName, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export interface StudioSseStreamOptions {
  initialSnapshot: StudioSnapshotDto;
  fetchSnapshot: () => Promise<StudioSnapshotDto>;
  signal: AbortSignal;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  onTransientError?: (message: string) => void;
}

/**
 * Builds a reconnect-friendly ReadableStream for CurioHouse SSE updates.
 *
 * Guarantees:
 * - Emits `retry` hint + initial `snapshot` immediately on connect.
 * - Uses sequential `setTimeout` polling (never overlaps slow queries).
 * - Emits `update` ONLY when `snapshot.fingerprint` changes.
 * - Emits `ping` heartbeat on a separate timer without altering fingerprint state.
 * - Cleans up all timers & listeners on `signal` abort, `cancel()`, or enqueue failure.
 * - Never calls `controller.enqueue()` after stream closure.
 */
export function createStudioSseStream(
  options: StudioSseStreamOptions
): ReadableStream<Uint8Array> {
  const {
    initialSnapshot,
    fetchSnapshot,
    signal,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
    onTransientError,
  } = options;

  const encoder = new TextEncoder();
  let closed = false;
  let isPolling = false;
  let lastFingerprint = initialSnapshot.fingerprint;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let abortListener: (() => void) | null = null;

  const cleanup = () => {
    if (closed) return;
    closed = true;

    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (abortListener) {
      signal.removeEventListener("abort", abortListener);
      abortListener = null;
    }
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const safeEnqueue = (chunk: string): boolean => {
        if (closed) return false;
        try {
          controller.enqueue(encoder.encode(chunk));
          return true;
        } catch {
          cleanup();
          return false;
        }
      };

      const safeClose = () => {
        cleanup();
        try {
          controller.close();
        } catch {
          // Stream may already be closed or errored by disconnect
        }
      };

      abortListener = () => {
        safeClose();
      };

      if (signal.aborted) {
        safeClose();
        return;
      }
      signal.addEventListener("abort", abortListener, { once: true });

      // 1. Reconnect hint + initial snapshot from Supabase
      if (!safeEnqueue(`retry: ${SSE_RETRY_MS}\n\n`)) {
        return;
      }
      if (!safeEnqueue(formatSseEvent("snapshot", initialSnapshot))) {
        return;
      }

      // 2. Heartbeat timer (`ping`)
      heartbeatTimer = setInterval(() => {
        if (closed) return;
        safeEnqueue(
          formatSseEvent("ping", { timestamp: new Date().toISOString() })
        );
      }, heartbeatIntervalMs);

      // 3. Non-overlapping sequential poll loop (`update` only on fingerprint change)
      const scheduleNextPoll = () => {
        if (closed) return;
        pollTimer = setTimeout(() => {
          pollTimer = null;
          void runPoll();
        }, pollIntervalMs);
      };

      const runPoll = async () => {
        if (closed || isPolling) return;
        isPolling = true;
        try {
          const nextSnapshot = await fetchSnapshot();
          if (!closed && nextSnapshot.fingerprint !== lastFingerprint) {
            lastFingerprint = nextSnapshot.fingerprint;
            safeEnqueue(formatSseEvent("update", nextSnapshot));
          }
        } catch (error) {
          const safeMessage =
            error instanceof Error ? error.message : "UNKNOWN_ERROR";
          onTransientError?.(safeMessage);
        } finally {
          isPolling = false;
          if (!closed) {
            scheduleNextPoll();
          }
        }
      };

      scheduleNextPoll();
    },

    cancel() {
      cleanup();
    },
  });
}
