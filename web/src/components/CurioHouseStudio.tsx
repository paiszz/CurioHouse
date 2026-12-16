"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { AgentId, ChannelSlug } from "@/lib/studio-mock";
import type {
  StudioAiTextAgentId,
  StudioSnapshotDto,
} from "@/lib/supabase/studio-repository";
import type {
  StudioGovernanceView,
  StudioAiTextJobView,
} from "@/lib/studio-adapter";
import {
  mapSnapshotToGovernanceView,
  mapSnapshotToLiveChannels,
} from "@/lib/studio-adapter";
import {
  buildFallbackAttemptSlotKey,
  clearHeavyComputeQuarantine,
  enqueueAiTextJob,
  enqueueWorkerMediaJob,
  getOrCreateFallbackIdempotencyKey,
  isManualFallbackModalSlotValid,
  reconcileFallbackIdempotencyKeys,
  recoverStaleFallbackAttempts,
  triggerManualFallback,
  type FallbackIdempotencyKeyStore,
  type RecoverStaleFallbacksResult,
  type TriggerManualFallbackResult,
} from "@/lib/studio-governance-actions";
import { useStudioStream } from "@/hooks/use-studio-stream";
import { TopHud } from "@/components/TopHud";
import { IsometricOfficeCanvas } from "@/components/IsometricOfficeCanvas";
import { BottomHud } from "@/components/BottomHud";
import { InspectionPanel } from "@/components/InspectionPanel";
import { ClearQuarantineModal } from "@/components/ClearQuarantineModal";
import {
  ManualFallbackModal,
  type ManualFallbackDrainingInfo,
} from "@/components/ManualFallbackModal";
import type { CeoGovernanceFeedback } from "@/components/GovernanceOverviewCard";

type StudioActionRequest =
  | { action: "start_mission"; channelSlug: ChannelSlug }
  | { action: "approve_episode"; episodeId: string }
  | { action: "request_revision"; episodeId: string }
  | { action: "reset_agents_idle" };

interface StudioActionApiResponse {
  ok?: boolean;
  action?: string;
  message?: string;
  error?: string;
  snapshot?: StudioSnapshotDto;
}

export interface ExecuteRecoverStaleFallbacksDeps {
  isRecoveringRef: { current: boolean };
  isRunningManualFallbackRef: { current: boolean };
  recoverFn: () => Promise<RecoverStaleFallbacksResult>;
  setIsRecovering: (value: boolean) => void;
  setFeedback: (value: CeoGovernanceFeedback | null) => void;
  showToast: (message: string, tone?: "info" | "error") => void;
  onUnauthorized: () => void;
  refreshNow: () => void;
}

export function guardManualFallbackAgainstActiveRecovery(deps: {
  isRecoveringStaleRef: { current: boolean };
  setManualFallbackFeedback: (value: CeoGovernanceFeedback | null) => void;
  setManualFallbackModalError?: (value: string | null) => void;
  showToast: (message: string, tone?: "info" | "error") => void;
}): boolean {
  if (!deps.isRecoveringStaleRef.current) return true;
  const busyMsg =
    "Pemulihan attempt stale sedang berjalan. Tunggu hingga selesai sebelum menjalankan manual fallback.";
  deps.setManualFallbackModalError?.(busyMsg);
  deps.setManualFallbackFeedback({ tone: "error", message: busyMsg });
  deps.showToast(busyMsg, "error");
  return false;
}

export interface ExecuteOpenManualFallbackDeps {
  jobId: string;
  governance: StudioGovernanceView | null;
  isRunningManualFallbackRef: { current: boolean };
  isRecoveringStaleRef: { current: boolean };
  pendingFallbackKeysRef: { current: FallbackIdempotencyKeyStore };
  getOrCreateKey?: typeof getOrCreateFallbackIdempotencyKey;
  setManualFallbackJobId: (value: string | null) => void;
  setManualFallbackOpenedSlotCount: (value: number | null) => void;
  setManualFallbackActiveKey: (value: string | null) => void;
  setManualFallbackModalError: (value: string | null) => void;
  setManualFallbackModalSuccess: (value: string | null) => void;
  setManualFallbackDrainingInfo: (
    value: ManualFallbackDrainingInfo | null
  ) => void;
  setManualFallbackFeedback: (value: CeoGovernanceFeedback | null) => void;
  showToast: (message: string, tone?: "info" | "error") => void;
}

/**
 * Pure parent controller for opening the CEO Manual 3-Tier Fallback modal.
 * Rejects synchronously if a manual fallback or stale recovery is in flight
 * BEFORE creating an idempotency key or opening the modal.
 */
export function executeOpenManualFallback(
  deps: ExecuteOpenManualFallbackDeps
): boolean {
  if (deps.isRunningManualFallbackRef.current || !deps.governance) return false;
  if (
    !guardManualFallbackAgainstActiveRecovery({
      isRecoveringStaleRef: deps.isRecoveringStaleRef,
      setManualFallbackFeedback: deps.setManualFallbackFeedback,
      showToast: deps.showToast,
    })
  ) {
    return false;
  }
  const latestJob = deps.governance.aiTextJobs.find((j) => j.id === deps.jobId);
  if (!latestJob || !latestJob.canTriggerManualFallback) {
    const msg =
      latestJob?.fallbackIneligibleReason ??
      "Pekerjaan AI Text tidak memenuhi syarat manual fallback.";
    deps.setManualFallbackFeedback({ tone: "error", message: msg });
    deps.showToast(msg, "error");
    return false;
  }

  const key = deps.getOrCreateKey
    ? deps.getOrCreateKey(
        deps.pendingFallbackKeysRef.current,
        latestJob.id,
        latestJob.fallbackCount
      )
    : getOrCreateFallbackIdempotencyKey(
        deps.pendingFallbackKeysRef.current,
        latestJob.id,
        latestJob.fallbackCount
      );
  deps.setManualFallbackJobId(latestJob.id);
  deps.setManualFallbackOpenedSlotCount(latestJob.fallbackCount);
  deps.setManualFallbackActiveKey(key);
  deps.setManualFallbackModalError(null);
  deps.setManualFallbackModalSuccess(null);
  deps.setManualFallbackDrainingInfo(null);
  return true;
}

export interface ExecuteConfirmManualFallbackDeps {
  payload: {
    jobId: string;
    idempotencyKey: string;
    ceoFallbackApproved: true;
    reason: string;
  };
  selectedManualFallbackJob: StudioAiTextJobView | null;
  manualFallbackOpenedSlotCount: number | null;
  isRunningManualFallbackRef: { current: boolean };
  isRecoveringStaleRef: { current: boolean };
  activeFallbackSlotKeyRef: { current: string | null };
  triggerFn: (input: {
    jobId: string;
    idempotencyKey: string;
    ceoFallbackApproved: true;
    reason: string;
  }) => Promise<TriggerManualFallbackResult>;
  closeModal: () => void;
  setManualFallbackJobId: (value: string | null) => void;
  setManualFallbackOpenedSlotCount: (value: number | null) => void;
  setManualFallbackActiveKey: (value: string | null) => void;
  setIsRunningManualFallback: (value: boolean) => void;
  setManualFallbackModalError: (value: string | null) => void;
  setManualFallbackModalSuccess: (value: string | null) => void;
  setManualFallbackDrainingInfo: (
    value: ManualFallbackDrainingInfo | null
  ) => void;
  setManualFallbackFeedback: (value: CeoGovernanceFeedback | null) => void;
  showToast: (message: string, tone?: "info" | "error") => void;
  onUnauthorized: () => void;
  refreshNow: () => void;
}

/**
 * Pure parent controller for confirming a CEO Manual 3-Tier Fallback attempt.
 * Rejects synchronously if a manual fallback or stale recovery is in flight
 * BEFORE calling `triggerFn`, locks synchronously, and always releases in `finally`.
 */
export async function executeConfirmManualFallback(
  deps: ExecuteConfirmManualFallbackDeps
): Promise<boolean> {
  if (deps.isRunningManualFallbackRef.current) return false;
  if (
    !guardManualFallbackAgainstActiveRecovery({
      isRecoveringStaleRef: deps.isRecoveringStaleRef,
      setManualFallbackFeedback: deps.setManualFallbackFeedback,
      setManualFallbackModalError: deps.setManualFallbackModalError,
      showToast: deps.showToast,
    })
  ) {
    return false;
  }
  if (
    !isManualFallbackModalSlotValid(
      deps.selectedManualFallbackJob,
      deps.manualFallbackOpenedSlotCount
    ) ||
    deps.manualFallbackOpenedSlotCount === null
  ) {
    deps.closeModal();
    const msg =
      "Status slot percobaan berubah di server. Silakan buka kembali modal untuk mengonfirmasi ulang.";
    deps.setManualFallbackFeedback({ tone: "error", message: msg });
    deps.showToast(msg, "error");
    return false;
  }

  deps.isRunningManualFallbackRef.current = true;
  deps.setIsRunningManualFallback(true);
  deps.setManualFallbackModalError(null);
  deps.setManualFallbackModalSuccess(null);
  deps.setManualFallbackDrainingInfo(null);
  deps.setManualFallbackFeedback(null);

  // Freeze submitted identifiers & protect active slot key during the in-flight request
  const frozenJobId = deps.payload.jobId;
  const frozenSlotCount = deps.manualFallbackOpenedSlotCount;
  const frozenKey = deps.payload.idempotencyKey;
  const frozenReason = deps.payload.reason;
  deps.activeFallbackSlotKeyRef.current = buildFallbackAttemptSlotKey(
    frozenJobId,
    frozenSlotCount
  );

  try {
    const result = await deps.triggerFn({
      jobId: frozenJobId,
      idempotencyKey: frozenKey,
      ceoFallbackApproved: true,
      reason: frozenReason,
    });

    if (!result.ok) {
      if (result.unauthorized) {
        deps.setManualFallbackJobId(null);
        deps.setManualFallbackOpenedSlotCount(null);
        deps.setManualFallbackActiveKey(null);
        deps.showToast(result.error, "error");
        deps.onUnauthorized();
        return false;
      }

      deps.setManualFallbackModalError(result.error);
      deps.setManualFallbackFeedback({ tone: "error", message: result.error });
      if (result.attemptStatus === "draining" || result.drainUntil) {
        deps.setManualFallbackDrainingInfo({
          attemptStatus: result.attemptStatus,
          providerTerminationState: result.providerTerminationState,
          drainUntil: result.drainUntil,
        });
      }
      deps.showToast(result.error, "error");

      // Keep idempotency key preserved; refresh snapshot on network error or 409/429/502/504
      if (
        result.networkError ||
        result.conflict ||
        result.rateLimited ||
        result.status === 502 ||
        result.status === 504
      ) {
        deps.refreshNow();
      }
      return false;
    }

    const providerLabel = result.providerUsed ?? "3-Tier";
    const replayNote = result.idempotentReplay ? " (replay idempoten)" : "";
    const successMsg = `Manual fallback selesai via ${providerLabel} (Attempt #${result.attemptNumber}/2${replayNote}). Menunggu persetujuan Bos.`;
    deps.setManualFallbackModalSuccess(successMsg);
    deps.setManualFallbackFeedback({ tone: "success", message: successMsg });
    deps.showToast(successMsg, "info");
    // Do NOT delete idempotency key directly; wait for server snapshot reconciliation
    deps.refreshNow();
    return true;
  } finally {
    deps.activeFallbackSlotKeyRef.current = null;
    deps.isRunningManualFallbackRef.current = false;
    deps.setIsRunningManualFallback(false);
  }
}

/**
 * Pure parent controller for CEO manual stale fallback recovery.
 * Enforces synchronous double-submit lock, avoids overlapping with an active
 * manual fallback request, never retries automatically, never mutates
 * `pendingFallbackKeysRef`, and refreshes snapshot on success.
 */
export async function executeRecoverStaleFallbacks(
  deps: ExecuteRecoverStaleFallbacksDeps
): Promise<boolean> {
  if (deps.isRecoveringRef.current) return false;
  if (deps.isRunningManualFallbackRef.current) {
    const busyMsg =
      "Manual fallback sedang berjalan. Tunggu hingga selesai sebelum menjalankan pemulihan stale.";
    deps.setFeedback({ tone: "error", message: busyMsg });
    deps.showToast(busyMsg, "error");
    return false;
  }

  deps.isRecoveringRef.current = true;
  deps.setIsRecovering(true);
  deps.setFeedback(null);

  try {
    const result = await deps.recoverFn();

    if (!result.ok) {
      if (result.unauthorized) {
        deps.showToast(result.error, "error");
        deps.onUnauthorized();
        return false;
      }

      const safeError = result.rateLimited
        ? result.error || "Terlalu banyak permintaan pemulihan. Coba lagi beberapa saat."
        : result.error || "Gagal memulihkan percobaan manual fallback yang kedaluwarsa.";
      deps.setFeedback({ tone: "error", message: safeError });
      deps.showToast(safeError, "error");
      return false;
    }

    const summaryMsg =
      result.recoveredCount > 0
        ? `Berhasil memulihkan ${result.recoveredCount} attempt stale (${result.recoveredDrainingCount} draining, ${result.recoveredExpiredCount} expired).`
        : "Tidak ada attempt stale yang melewati batas grace/drain saat ini.";
    deps.setFeedback({ tone: "success", message: summaryMsg });
    deps.showToast(summaryMsg, "info");
    deps.refreshNow();
    return true;
  } finally {
    deps.isRecoveringRef.current = false;
    deps.setIsRecovering(false);
  }
}

export function CurioHouseStudio() {
  const router = useRouter();
  const {
    snapshot,
    isLoading,
    connectionStatus,
    error,
    refreshNow,
    applySnapshot,
  } = useStudioStream();

  const [activeSlug, setActiveSlug] = useState<ChannelSlug>("distriklol");
  const [selectedAgentId, setSelectedAgentId] = useState<AgentId>("boss");
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const isMutatingRef = useRef(false);
  const [isEnqueueing, setIsEnqueueing] = useState(false);
  const isEnqueueingRef = useRef(false);
  const [enqueueFeedback, setEnqueueFeedback] =
    useState<CeoGovernanceFeedback | null>(null);
  const [clearQuarantineOpen, setClearQuarantineOpen] = useState(false);
  const [isClearingQuarantine, setIsClearingQuarantine] = useState(false);
  const isClearingQuarantineRef = useRef(false);
  const [clearQuarantineModalError, setClearQuarantineModalError] = useState<
    string | null
  >(null);
  const [clearQuarantineFeedback, setClearQuarantineFeedback] =
    useState<CeoGovernanceFeedback | null>(null);
  const pendingFallbackKeysRef = useRef<FallbackIdempotencyKeyStore>({});
  const isRunningManualFallbackRef = useRef(false);
  const activeFallbackSlotKeyRef = useRef<string | null>(null);
  const [manualFallbackJobId, setManualFallbackJobId] = useState<string | null>(
    null
  );
  const [manualFallbackOpenedSlotCount, setManualFallbackOpenedSlotCount] =
    useState<number | null>(null);
  const [manualFallbackActiveKey, setManualFallbackActiveKey] = useState<
    string | null
  >(null);
  const [isRunningManualFallback, setIsRunningManualFallback] = useState(false);
  const [manualFallbackModalError, setManualFallbackModalError] = useState<
    string | null
  >(null);
  const [manualFallbackModalSuccess, setManualFallbackModalSuccess] = useState<
    string | null
  >(null);
  const [manualFallbackDrainingInfo, setManualFallbackDrainingInfo] =
    useState<ManualFallbackDrainingInfo | null>(null);
  const [manualFallbackFeedback, setManualFallbackFeedback] =
    useState<CeoGovernanceFeedback | null>(null);
  const isRecoveringStaleRef = useRef(false);
  const [isRecoveringStaleFallbacks, setIsRecoveringStaleFallbacks] =
    useState(false);
  const [recoverStaleFeedback, setRecoverStaleFeedback] =
    useState<CeoGovernanceFeedback | null>(null);
  const isEnqueueingAudioRef = useRef(false);
  const [isEnqueueingAudio, setIsEnqueueingAudio] = useState(false);
  const [enqueueAudioFeedback, setEnqueueAudioFeedback] =
    useState<CeoGovernanceFeedback | null>(null);
  const isEnqueueingRenderRef = useRef(false);
  const [isEnqueueingRender, setIsEnqueueingRender] = useState(false);
  const [enqueueRenderFeedback, setEnqueueRenderFeedback] =
    useState<CeoGovernanceFeedback | null>(null);
  const [toast, setToast] = useState<{
    message: string;
    tone: "info" | "error";
  } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

  const liveChannels = useMemo(
    () => (snapshot ? mapSnapshotToLiveChannels(snapshot) : null),
    [snapshot]
  );

  const governance = useMemo(
    () => (snapshot ? mapSnapshotToGovernanceView(snapshot) : null),
    [snapshot]
  );

  useEffect(() => {
    if (!governance) return;
    reconcileFallbackIdempotencyKeys(
      pendingFallbackKeysRef.current,
      governance.aiTextJobs,
      activeFallbackSlotKeyRef.current
    );
  }, [governance]);

  const selectedManualFallbackJob = useMemo(() => {
    if (!manualFallbackJobId || !governance) return null;
    return (
      governance.aiTextJobs.find((job) => job.id === manualFallbackJobId) ??
      null
    );
  }, [governance, manualFallbackJobId]);

  const isManualFallbackModalVisible =
    Boolean(selectedManualFallbackJob) &&
    Boolean(manualFallbackActiveKey) &&
    Boolean(governance?.fallbackPolicy) &&
    (isRunningManualFallback ||
      isManualFallbackModalSlotValid(
        selectedManualFallbackJob,
        manualFallbackOpenedSlotCount
      ));

  const activeChannel =
    liveChannels?.[activeSlug] ??
    liveChannels?.distriklol ??
    liveChannels?.lunavault ??
    null;

  function showToast(message: string, tone: "info" | "error" = "info") {
    setToast({ message, tone });
    if (toastTimerRef.current !== null) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
      toastTimerRef.current = null;
    }, 3600);
  }

  function handleSelectAgent(id: AgentId) {
    setSelectedAgentId(id);
    setMobileSheetOpen(true);
  }

  async function runStudioAction(payload: StudioActionRequest): Promise<boolean> {
    if (isMutatingRef.current) return false;
    isMutatingRef.current = true;
    setIsMutating(true);
    try {
      const res = await fetch("/api/studio/actions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        cache: "no-store",
        body: JSON.stringify(payload),
      });

      if (res.status === 401) {
        router.replace("/login");
        return false;
      }

      const data = (await res.json().catch(() => null)) as
        | StudioActionApiResponse
        | null;

      if (res.status === 409) {
        showToast(
          data?.error ??
            "Konflik status data studio. Menyinkronkan ulang status terbaru...",
          "error"
        );
        void refreshNow();
        return false;
      }

      if (!res.ok || !data || data.ok !== true || !data.snapshot) {
        showToast(
          data?.error ?? "Aksi gagal diproses oleh server CurioHouse.",
          "error"
        );
        return false;
      }

      applySnapshot(data.snapshot);
      if (data.message) {
        showToast(data.message, "info");
      }
      return true;
    } catch {
      showToast("Koneksi ke server terputus saat memproses aksi.", "error");
      return false;
    } finally {
      isMutatingRef.current = false;
      setIsMutating(false);
    }
  }

  async function handleApprove() {
    if (!activeChannel?.latestEpisodeId) {
      showToast("Tidak ada episode aktif yang dapat disetujui.", "error");
      return;
    }
    await runStudioAction({
      action: "approve_episode",
      episodeId: activeChannel.latestEpisodeId,
    });
  }

  async function handleRequestRevision() {
    if (!activeChannel?.latestEpisodeId) {
      showToast("Tidak ada episode aktif yang dapat direvisi.", "error");
      return;
    }
    await runStudioAction({
      action: "request_revision",
      episodeId: activeChannel.latestEpisodeId,
    });
  }

  async function handleStartNewMission() {
    const ok = await runStudioAction({
      action: "start_mission",
      channelSlug: activeSlug,
    });
    if (ok) {
      setSelectedAgentId("boss");
    }
  }

  async function handleResetAgentsIdle() {
    setMenuOpen(false);
    await runStudioAction({ action: "reset_agents_idle" });
  }

  async function handleEnqueueAiText(payload: {
    agentId: StudioAiTextAgentId;
    topic?: string;
    ideaId?: string;
  }) {
    if (isEnqueueingRef.current) return;
    if (!activeChannel?.latestEpisodeId) {
      const msg = "Tidak ada episode aktif yang dapat diantrekan ke Worker.";
      setEnqueueFeedback({ tone: "error", message: msg });
      showToast(msg, "error");
      return;
    }

    isEnqueueingRef.current = true;
    setIsEnqueueing(true);
    setEnqueueFeedback(null);

    try {
      const result = await enqueueAiTextJob({
        episodeId: activeChannel.latestEpisodeId,
        agentId: payload.agentId,
        channelSlug: activeChannel.slug,
        topic: payload.topic,
        ideaId: payload.ideaId,
      });

      if (!result.ok) {
        if (result.unauthorized) {
          router.replace("/login");
          return;
        }
        setEnqueueFeedback({ tone: "error", message: result.error });
        showToast(result.error, "error");
        if (result.conflict) {
          void refreshNow();
        }
        return;
      }

      const successMsg = `Job AI Text ${result.agentId} diantrekan (${result.status}, ID: ${result.jobId.slice(0, 8)}…).`;
      setEnqueueFeedback({ tone: "success", message: successMsg });
      showToast(successMsg, "info");
      void refreshNow();
    } finally {
      isEnqueueingRef.current = false;
      setIsEnqueueing(false);
    }
  }

  async function handleEnqueueMarikaAudio() {
    if (isEnqueueingAudioRef.current) return;
    if (!activeChannel?.latestEpisodeId) {
      const msg = "Tidak ada episode aktif yang dapat diantrekan ke Marika.";
      setEnqueueAudioFeedback({ tone: "error", message: msg });
      showToast(msg, "error");
      return;
    }

    isEnqueueingAudioRef.current = true;
    setIsEnqueueingAudio(true);
    setEnqueueAudioFeedback(null);

    try {
      const result = await enqueueWorkerMediaJob({
        episodeId: activeChannel.latestEpisodeId,
        jobType: "audio",
        channelSlug: activeChannel.slug,
      });

      if (!result.ok) {
        if (result.unauthorized) {
          router.replace("/login");
          return;
        }
        setEnqueueAudioFeedback({ tone: "error", message: result.error });
        showToast(result.error, "error");
        if (result.conflict) {
          void refreshNow();
        }
        return;
      }

      const successMsg = `Job audio Marika diantrekan (${result.status}, ID: ${result.jobId.slice(0, 8)}…).`;
      setEnqueueAudioFeedback({ tone: "success", message: successMsg });
      showToast(successMsg, "info");
      void refreshNow();
    } finally {
      isEnqueueingAudioRef.current = false;
      setIsEnqueueingAudio(false);
    }
  }

  async function handleEnqueueEkkoRender() {
    if (isEnqueueingRenderRef.current) return;
    if (!activeChannel?.latestEpisodeId) {
      const msg = "Tidak ada episode aktif yang dapat diantrekan ke Ekko.";
      setEnqueueRenderFeedback({ tone: "error", message: msg });
      showToast(msg, "error");
      return;
    }

    isEnqueueingRenderRef.current = true;
    setIsEnqueueingRender(true);
    setEnqueueRenderFeedback(null);

    try {
      const result = await enqueueWorkerMediaJob({
        episodeId: activeChannel.latestEpisodeId,
        jobType: "render",
        channelSlug: activeChannel.slug,
      });

      if (!result.ok) {
        if (result.unauthorized) {
          router.replace("/login");
          return;
        }
        setEnqueueRenderFeedback({ tone: "error", message: result.error });
        showToast(result.error, "error");
        if (result.conflict) {
          void refreshNow();
        }
        return;
      }

      const successMsg = `Job render Ekko diantrekan (${result.status}, ID: ${result.jobId.slice(0, 8)}…).`;
      setEnqueueRenderFeedback({ tone: "success", message: successMsg });
      showToast(successMsg, "info");
      void refreshNow();
    } finally {
      isEnqueueingRenderRef.current = false;
      setIsEnqueueingRender(false);
    }
  }

  async function handleConfirmClearQuarantine(payload: {
    expectedQuarantineId: string;
    expectedEpoch: number;
    reason: string;
    confirmedProcessesStopped: boolean;
  }) {
    if (isClearingQuarantineRef.current) return;
    isClearingQuarantineRef.current = true;
    setIsClearingQuarantine(true);
    setClearQuarantineModalError(null);
    setClearQuarantineFeedback(null);

    try {
      const result = await clearHeavyComputeQuarantine(payload);

      if (!result.ok) {
        if (result.unauthorized) {
          setClearQuarantineOpen(false);
          router.replace("/login");
          return;
        }
        setClearQuarantineModalError(result.error);
        setClearQuarantineFeedback({ tone: "error", message: result.error });
        showToast(result.error, "error");
        if (result.conflict) {
          void refreshNow();
        }
        return;
      }

      const successMsg = `Quarantine dibersihkan oleh CEO (status lease: ${result.resourceStatus}).`;
      setClearQuarantineOpen(false);
      setClearQuarantineModalError(null);
      setClearQuarantineFeedback({ tone: "success", message: successMsg });
      showToast(successMsg, "info");
      void refreshNow();
    } finally {
      isClearingQuarantineRef.current = false;
      setIsClearingQuarantine(false);
    }
  }

  function handleOpenManualFallback(jobId: string) {
    executeOpenManualFallback({
      jobId,
      governance,
      isRunningManualFallbackRef,
      isRecoveringStaleRef,
      pendingFallbackKeysRef,
      setManualFallbackJobId,
      setManualFallbackOpenedSlotCount,
      setManualFallbackActiveKey,
      setManualFallbackModalError,
      setManualFallbackModalSuccess,
      setManualFallbackDrainingInfo,
      setManualFallbackFeedback,
      showToast,
    });
  }

  function handleCloseManualFallbackModal() {
    if (isRunningManualFallbackRef.current) return;
    // Key remains preserved in pendingFallbackKeysRef across modal close/reopen
    setManualFallbackJobId(null);
    setManualFallbackOpenedSlotCount(null);
    setManualFallbackActiveKey(null);
    setManualFallbackModalError(null);
    setManualFallbackModalSuccess(null);
    setManualFallbackDrainingInfo(null);
  }

  async function handleConfirmManualFallback(payload: {
    jobId: string;
    idempotencyKey: string;
    ceoFallbackApproved: true;
    reason: string;
  }) {
    await executeConfirmManualFallback({
      payload,
      selectedManualFallbackJob,
      manualFallbackOpenedSlotCount,
      isRunningManualFallbackRef,
      isRecoveringStaleRef,
      activeFallbackSlotKeyRef,
      triggerFn: (input) => triggerManualFallback(input),
      closeModal: handleCloseManualFallbackModal,
      setManualFallbackJobId,
      setManualFallbackOpenedSlotCount,
      setManualFallbackActiveKey,
      setIsRunningManualFallback,
      setManualFallbackModalError,
      setManualFallbackModalSuccess,
      setManualFallbackDrainingInfo,
      setManualFallbackFeedback,
      showToast,
      onUnauthorized: () => router.replace("/login"),
      refreshNow: () => void refreshNow(),
    });
  }

  async function handleRecoverStaleFallbacks() {
    await executeRecoverStaleFallbacks({
      isRecoveringRef: isRecoveringStaleRef,
      isRunningManualFallbackRef,
      recoverFn: () => recoverStaleFallbackAttempts(),
      setIsRecovering: setIsRecoveringStaleFallbacks,
      setFeedback: setRecoverStaleFeedback,
      showToast,
      onUnauthorized: () => router.replace("/login"),
      refreshNow: () => void refreshNow(),
    });
  }

  // Initial loading shell — never injects mock data
  if (isLoading && !activeChannel) {
    return (
      <div
        data-channel={activeSlug}
        className="ch-studio-shell bg-[var(--ch-channel-backdrop,var(--ch-bg-charcoal))] text-[var(--ch-channel-text)] min-h-dvh w-full flex items-center justify-center p-4"
      >
        <div className="ch-surface bg-[var(--ch-channel-surface)] text-[var(--ch-channel-text)] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-panel)] rounded-[var(--ch-radius-md)] max-w-sm w-full p-5 text-center space-y-2.5">
          <p className="ch-font-display text-[11px] text-[var(--ch-channel-accent)]">
            CURIOHOUSE STUDIO
          </p>
          <p className="text-sm font-semibold text-[var(--ch-channel-text)]">
            Memuat data live dari Supabase...
          </p>
          <p className="text-xs text-[var(--ch-channel-text-muted)]">
            Menyinkronkan status channel, episode, dan 7 anggota studio.
          </p>
        </div>
      </div>
    );
  }

  // Initial error / empty DB shell — never falls back to mock data
  if (!activeChannel) {
    return (
      <div
        data-channel={activeSlug}
        className="ch-studio-shell bg-[var(--ch-channel-backdrop,var(--ch-bg-charcoal))] text-[var(--ch-channel-text)] min-h-dvh w-full flex items-center justify-center p-4"
      >
        <div className="ch-surface bg-[var(--ch-channel-surface)] text-[var(--ch-channel-text)] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-panel)] rounded-[var(--ch-radius-md)] max-w-md w-full p-5 space-y-3">
          <p className="ch-font-display text-[10px] text-[var(--ch-error-red)]">
            KONEKSI STUDIO TERGANGGU
          </p>
          <p className="text-sm font-semibold text-[var(--ch-channel-text)]">
            {error ?? "Data channel CurioHouse tidak ditemukan di database."}
          </p>
          <p className="text-xs text-[var(--ch-channel-text-muted)] leading-relaxed">
            Pastikan koneksi database Supabase aktif dan tabel channels sudah
            terisi. CurioHouse tidak menampilkan data simulasi palsu saat
            database tidak tersedia.
          </p>
          <button
            type="button"
            onClick={() => void refreshNow()}
            className="ch-btn min-h-[40px] w-full bg-[var(--ch-accent-blue)] text-[#F6F1E7] text-xs font-bold cursor-pointer hover:brightness-105"
          >
            ↻ Coba Muat Ulang
          </button>
        </div>
      </div>
    );
  }

  const ceoGovernanceActions = {
    activeEpisodeId: activeChannel.latestEpisodeId,
    activeEpisodeCode: activeChannel.episodeCode,
    availableIdeas: activeChannel.recentIdeas,
    isEnqueueing,
    enqueueFeedback,
    onEnqueueAiText: (payload: {
      agentId: StudioAiTextAgentId;
      topic?: string;
      ideaId?: string;
    }) => void handleEnqueueAiText(payload),
    isEnqueueingAudio,
    enqueueAudioFeedback,
    onEnqueueMarikaAudio: () => void handleEnqueueMarikaAudio(),
    isEnqueueingRender,
    enqueueRenderFeedback,
    onEnqueueEkkoRender: () => void handleEnqueueEkkoRender(),
    isClearingQuarantine,
    clearQuarantineFeedback,
    onOpenClearQuarantine: () => {
      setClearQuarantineModalError(null);
      setClearQuarantineOpen(true);
    },
    isRunningManualFallback,
    runningManualFallbackJobId: manualFallbackJobId,
    manualFallbackFeedback,
    onOpenManualFallback: handleOpenManualFallback,
    isRecoveringStaleFallbacks,
    recoverStaleFeedback,
    onRecoverStaleFallbacks: () => void handleRecoverStaleFallbacks(),
  };

  return (
    <div
      data-channel={activeSlug}
      className="ch-studio-shell bg-[var(--ch-channel-backdrop,var(--ch-bg-charcoal))] text-[var(--ch-channel-text)] min-h-dvh lg:h-dvh lg:overflow-hidden w-full px-2.5 py-2.5 sm:px-3.5 sm:py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex flex-col"
    >
      {/* Live Feedback Toast */}
      {toast ? (
        <div
          role="status"
          className={`fixed top-4 left-1/2 -translate-x-1/2 z-[70] bg-[var(--ch-bg-charcoal-elevated)] border rounded-[var(--ch-radius-sm)] px-4 py-2 text-xs font-semibold text-[#F6F1E7] shadow-[var(--ch-shadow-floating)] ${
            toast.tone === "error"
              ? "border-[var(--ch-error-red)]"
              : "border-[var(--ch-approval-yellow)]"
          }`}
        >
          {toast.message}
        </div>
      ) : null}

      {/* Unified Studio Frame: Top HUD + Responsive 2-Column Creative Workspace */}
      <div className="mx-auto w-full max-w-[1600px] flex-1 min-h-0 flex flex-col gap-2.5">
        <TopHud
          activeChannel={activeSlug}
          channel={activeChannel}
          hasActiveEpisode={activeChannel.hasActiveEpisode}
          episodeStatusLabel={activeChannel.statusLabel}
          episodeStatusTone={activeChannel.statusTone}
          connectionStatus={connectionStatus}
          governance={governance}
          onInspectGovernance={() => handleSelectAgent("boss")}
          onSwitchChannel={(slug) => {
            setActiveSlug(slug);
          }}
        />

        {/* Workspace Grid: Mobile Tight Stack | Desktop 2-Column Fitted to Viewport */}
        <div className="lg:flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_420px] gap-2.5 items-stretch">
          {/* LEFT: Main Office Canvas Stage + Compact Production Bottom HUD */}
          <div className="flex flex-col min-h-0 gap-2.5">
            <div className="lg:flex-1 min-h-0 flex items-center justify-center">
              <IsometricOfficeCanvas
                channel={activeChannel}
                selectedAgentId={selectedAgentId}
                onSelectAgent={handleSelectAgent}
                handoffSignal={null}
                className="w-full lg:w-auto lg:h-full max-w-full max-h-full"
              />
            </div>

            <BottomHud
              channel={activeChannel}
              hasActiveEpisode={activeChannel.hasActiveEpisode}
              activeBlockedLabel={activeChannel.blockedActionLabel}
              activeBlockedHint={activeChannel.blockedActionHint}
              isMutating={isMutating}
              onPrimaryAction={() => {
                if (activeChannel.waitingApproval) {
                  setSelectedAgentId("boss");
                  setMobileSheetOpen(true);
                } else {
                  void handleStartNewMission();
                }
              }}
              onOpenMenu={() => setMenuOpen(true)}
            />
          </div>

          {/* RIGHT (Desktop Command Center — Employee Profile & Deliverables) */}
          <div className="hidden lg:block min-h-0 h-full">
            <InspectionPanel
              channel={activeChannel}
              selectedAgentId={selectedAgentId}
              activeEpisodeId={activeChannel.latestEpisodeId}
              governance={governance}
              connectionStatus={connectionStatus}
              streamError={error}
              snapshotUpdatedAt={snapshot?.updatedAt ?? null}
              ceoGovernanceActions={ceoGovernanceActions}
              isMutating={isMutating}
              onSelectAgent={setSelectedAgentId}
              onApprove={() => void handleApprove()}
              onRequestRevision={() => void handleRequestRevision()}
            />
          </div>
        </div>
      </div>

      {/* MOBILE PWA SLIDE-UP SHEET (< lg) */}
      {mobileSheetOpen ? (
        <div
          className="fixed inset-0 z-50 lg:hidden bg-black/65 backdrop-blur-[1px] flex items-end justify-center p-2"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileSheetOpen(false);
          }}
        >
          <div className="w-full max-w-lg max-h-[85dvh] flex flex-col">
            <InspectionPanel
              channel={activeChannel}
              selectedAgentId={selectedAgentId}
              activeEpisodeId={activeChannel.latestEpisodeId}
              governance={governance}
              connectionStatus={connectionStatus}
              streamError={error}
              snapshotUpdatedAt={snapshot?.updatedAt ?? null}
              ceoGovernanceActions={ceoGovernanceActions}
              isMutating={isMutating}
              onSelectAgent={setSelectedAgentId}
              onApprove={() => void handleApprove()}
              onRequestRevision={() => void handleRequestRevision()}
              onCloseMobile={() => setMobileSheetOpen(false)}
            />
          </div>
        </div>
      ) : null}

      {/* CLEAR QUARANTINE CEO CONFIRMATION MODAL */}
      {clearQuarantineOpen && governance?.heavyComputeLease.isQuarantined ? (
        <ClearQuarantineModal
          lease={governance.heavyComputeLease}
          isSubmitting={isClearingQuarantine}
          errorMessage={clearQuarantineModalError}
          onConfirm={(payload) => void handleConfirmClearQuarantine(payload)}
          onClose={() => {
            setClearQuarantineModalError(null);
            setClearQuarantineOpen(false);
          }}
        />
      ) : null}

      {/* MANUAL 3-TIER FALLBACK CEO APPROVAL MODAL */}
      {isManualFallbackModalVisible &&
      selectedManualFallbackJob &&
      manualFallbackActiveKey &&
      governance?.fallbackPolicy ? (
        <ManualFallbackModal
          job={selectedManualFallbackJob}
          policy={governance.fallbackPolicy}
          idempotencyKey={manualFallbackActiveKey}
          isSubmitting={isRunningManualFallback}
          errorMessage={manualFallbackModalError}
          successMessage={manualFallbackModalSuccess}
          drainingInfo={manualFallbackDrainingInfo}
          onConfirm={(payload) => void handleConfirmManualFallback(payload)}
          onClose={handleCloseManualFallbackModal}
        />
      ) : null}

      {/* STUDIO MENU MODAL */}
      {menuOpen ? (
        <div
          className="fixed inset-0 z-[60] bg-black/65 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMenuOpen(false);
          }}
        >
          <div className="ch-surface bg-[var(--ch-channel-surface)] text-[var(--ch-channel-text)] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-panel)] rounded-[var(--ch-radius-md)] w-full max-w-sm p-4 space-y-3.5">
            <div className="flex items-center justify-between pb-2.5 border-b border-[var(--ch-channel-border)]">
              <span className="ch-font-display text-[10px] text-[var(--ch-channel-accent)]">
                MENU CURIOHOUSE
              </span>
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                className="ch-btn px-2 py-1 text-xs font-semibold text-[var(--ch-channel-text-muted)] hover:text-[var(--ch-channel-text)] cursor-pointer"
                aria-label="Tutup menu"
              >
                ✕
              </button>
            </div>

            <p className="text-xs text-[var(--ch-channel-text-muted)] leading-relaxed">
              Mode <strong className="text-[var(--ch-channel-text)]">Live Database (Supabase + SSE)</strong>.
              Seluruh status episode dan karyawan disinkronkan langsung dari
              database. Agen AI dan worker render akan dihubungkan pada fase
              berikutnya.
            </p>

            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                disabled={isMutating || activeChannel.hasActiveEpisode}
                onClick={() => {
                  setMenuOpen(false);
                  void handleStartNewMission();
                }}
                className="ch-btn min-h-[42px] bg-[var(--ch-success-green)] text-[#F6F1E7] text-xs font-bold cursor-pointer hover:brightness-105 disabled:opacity-45 disabled:cursor-not-allowed"
              >
                {activeChannel.hasActiveEpisode
                  ? activeChannel.blockedActionLabel
                  : "+ Buat Draft Misi Baru"}
              </button>
              <button
                type="button"
                disabled={isMutating}
                onClick={() => void handleResetAgentsIdle()}
                className="ch-btn min-h-[42px] bg-[var(--ch-channel-surface-alt)] text-[var(--ch-channel-text)] border border-[var(--ch-channel-border)] text-xs font-semibold cursor-pointer hover:border-[var(--ch-channel-accent)] disabled:opacity-45 disabled:cursor-not-allowed"
              >
                ↺ Reset Status Karyawan (Idle)
              </button>
              <button
                type="button"
                disabled={isMutating}
                onClick={() => {
                  setMenuOpen(false);
                  void refreshNow();
                }}
                className="ch-btn min-h-[42px] bg-[var(--ch-channel-surface-alt)] text-[var(--ch-channel-text-muted)] border border-[var(--ch-channel-border)] text-xs font-semibold cursor-pointer hover:text-[var(--ch-channel-text)] disabled:opacity-45"
              >
                ↻ Sinkronkan Ulang dari Server
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
