"use client";

import { useState } from "react";
import type {
  AgentId,
  AgentState,
  ChannelSimulationData,
} from "@/lib/studio-mock";
import { PixelCharacterSprite } from "@/components/PixelSprites";
import {
  GovernanceOverviewCard,
  type CeoGovernanceActionProps,
} from "@/components/GovernanceOverviewCard";
import { AgentAiTextJobCard } from "@/components/AgentAiTextJobCard";
import type { StudioGovernanceView } from "@/lib/studio-adapter";
import type { StreamConnectionStatus } from "@/hooks/use-studio-stream";
import type { StudioAiTextAgentId } from "@/lib/supabase/studio-repository";

interface InspectionPanelProps {
  channel: ChannelSimulationData;
  selectedAgentId: AgentId;
  activeEpisodeId?: string | null;
  governance?: StudioGovernanceView | null;
  connectionStatus?: StreamConnectionStatus;
  streamError?: string | null;
  snapshotUpdatedAt?: string | null;
  ceoGovernanceActions?: CeoGovernanceActionProps;
  isMutating?: boolean;
  onSelectAgent: (id: AgentId) => void;
  onApprove: () => void;
  onRequestRevision: () => void;
  onCloseMobile?: () => void;
}

const AGENT_ORDER: AgentId[] = [
  "boss",
  "nolan",
  "tifa",
  "rohan",
  "marika",
  "ekko",
  "evelyn",
];

const STATE_BADGE_MAP: Record<
  AgentState,
  { label: string; dot: string; bg: string; border: string }
> = {
  idle: {
    label: "Idle",
    dot: "var(--ch-neutral-muted)",
    bg: "rgba(110, 116, 126, 0.14)",
    border: "rgba(110, 116, 126, 0.42)",
  },
  working: {
    label: "Working",
    dot: "var(--ch-accent-blue)",
    bg: "rgba(78, 126, 168, 0.16)",
    border: "rgba(78, 126, 168, 0.48)",
  },
  on_fire: {
    label: "On Fire",
    dot: "var(--ch-error-red)",
    bg: "rgba(200, 90, 83, 0.16)",
    border: "rgba(200, 90, 83, 0.5)",
  },
  waiting_approval: {
    label: "Waiting Approval",
    dot: "var(--ch-approval-yellow)",
    bg: "rgba(230, 184, 76, 0.2)",
    border: "rgba(230, 184, 76, 0.6)",
  },
  done: {
    label: "Done",
    dot: "var(--ch-success-green)",
    bg: "rgba(79, 154, 106, 0.16)",
    border: "rgba(79, 154, 106, 0.48)",
  },
  error: {
    label: "Error",
    dot: "var(--ch-error-red)",
    bg: "rgba(200, 90, 83, 0.2)",
    border: "rgba(200, 90, 83, 0.6)",
  },
};

export function InspectionPanel({
  channel,
  selectedAgentId,
  activeEpisodeId = null,
  governance = null,
  connectionStatus = "live",
  streamError = null,
  snapshotUpdatedAt = null,
  ceoGovernanceActions,
  isMutating = false,
  onSelectAgent,
  onApprove,
  onRequestRevision,
  onCloseMobile,
}: InspectionPanelProps) {
  const [activePlatformIdx, setActivePlatformIdx] = useState(0);
  const employee = channel.employees[selectedAgentId];
  const badge = STATE_BADGE_MAP[employee.state];
  const maxFallbackAttempts =
    governance?.fallbackPolicy.maxAttemptsPerJob ?? 2;

  function getAgentJobs(agentId: StudioAiTextAgentId) {
    if (!governance) return [];
    const episodeScoped = activeEpisodeId
      ? (governance.aiTextJobsByEpisode[activeEpisodeId] ?? [])
      : governance.aiTextJobs;
    return episodeScoped.filter((job) => job.agentId === agentId);
  }

  return (
    <aside
      aria-label="Panel Inspeksi Karyawan"
      className="ch-surface bg-[var(--ch-channel-surface)] text-[var(--ch-channel-text)] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-panel)] rounded-[var(--ch-radius-md)] p-3.5 flex flex-col gap-3 h-full overflow-hidden"
    >
      {/* Creative Employee Profile Header */}
      <div className="flex items-start justify-between gap-3 pb-3 border-b border-[var(--ch-channel-border)]">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-12 h-12 rounded-[var(--ch-radius-sm)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] flex items-center justify-center shrink-0">
            <PixelCharacterSprite
              id={employee.id}
              state={employee.state}
              size={38}
            />
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h2 className="text-sm font-bold text-[var(--ch-channel-text)] truncate">
                {employee.name}
              </h2>
              <span className="ch-font-meta text-[10px] px-1.5 py-0.5 rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] text-[var(--ch-channel-text-muted)]">
                MEJA {employee.deskNumber}
              </span>
            </div>
            <p className="text-xs text-[var(--ch-channel-text-muted)] mt-0.5 truncate">
              {employee.role}
            </p>
            <span
              className="mt-1.5 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold text-[var(--ch-channel-text)]"
              style={{
                backgroundColor: badge.bg,
                border: `1px solid ${badge.border}`,
              }}
            >
              <span
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: badge.dot }}
              />
              {badge.label}
            </span>
          </div>
        </div>

        {onCloseMobile ? (
          <button
            type="button"
            onClick={onCloseMobile}
            className="ch-btn min-h-[34px] px-2.5 text-xs font-semibold bg-[var(--ch-channel-surface-alt)] text-[var(--ch-channel-text)] border border-[var(--ch-channel-border)] cursor-pointer shrink-0"
          >
            Tutup ✕
          </button>
        ) : null}
      </div>

      {/* Compact Studio Roster Switcher */}
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Pilih karyawan">
        {AGENT_ORDER.map((id) => {
          const item = channel.employees[id];
          const active = id === selectedAgentId;
          const itemBadge = STATE_BADGE_MAP[item.state];
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onSelectAgent(id)}
              className={`ch-btn inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold border cursor-pointer ${
                active
                  ? "bg-[var(--ch-accent-blue)] text-[#F6F1E7] border-[var(--ch-accent-blue)]"
                  : "bg-[var(--ch-channel-surface-alt)] text-[var(--ch-channel-text-muted)] border-[var(--ch-channel-border)] hover:text-[var(--ch-channel-text)]"
              }`}
            >
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{
                  backgroundColor: active ? "#F6F1E7" : itemBadge.dot,
                }}
              />
              {id === "boss" ? "Bos" : item.name}
            </button>
          );
        })}
      </div>

      {/* Current Activity Note */}
      <div className="rounded-[var(--ch-radius-sm)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] px-3 py-2 text-xs">
        <p className="font-semibold text-[var(--ch-channel-text)]">
          &ldquo;{employee.bubbleText}&rdquo;
        </p>
        <p className="text-[var(--ch-channel-text-muted)] mt-0.5 leading-relaxed">
          {employee.summary}
        </p>
      </div>

      {/* Role-Specific Deliverables (Scrollable within fixed height on Desktop) */}
      <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-2.5">
        {selectedAgentId === "boss" ? (
          <div className="space-y-2.5">
            <div className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3.5">
              <p className="ch-font-display text-[9px] text-[var(--ch-approval-yellow)] mb-1.5">
                HUMAN-IN-THE-LOOP APPROVAL
              </p>
              <p className="text-sm font-bold text-[var(--ch-channel-text)]">
                {channel.approvalCheckpoint}
              </p>
              <p className="text-xs text-[var(--ch-channel-text-muted)] mt-1 leading-relaxed">
                Episode aktif:{" "}
                <strong className="text-[var(--ch-channel-text)]">
                  {channel.episodeCode}
                </strong>{" "}
                — {channel.episodeTitle}
              </p>
              <p className="text-xs text-[var(--ch-channel-text-muted)] mt-1">
                Style: {channel.styleLabel}
              </p>

              <div className="grid grid-cols-2 gap-2 mt-3.5">
                <button
                  type="button"
                  onClick={onApprove}
                  disabled={!channel.waitingApproval || isMutating}
                  className="ch-btn min-h-[40px] bg-[var(--ch-success-green)] text-[#F6F1E7] text-xs font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed hover:brightness-105"
                >
                  {isMutating ? "Memproses..." : "✓ Approve"}
                </button>
                <button
                  type="button"
                  onClick={onRequestRevision}
                  disabled={!channel.waitingApproval || isMutating}
                  className="ch-btn min-h-[40px] bg-[var(--ch-error-red)] text-[#F6F1E7] text-xs font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed hover:brightness-105"
                >
                  {isMutating ? "Memproses..." : "↺ Revisi"}
                </button>
              </div>
            </div>

            <div className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs text-[var(--ch-channel-text-muted)]">
              <p className="font-semibold text-[var(--ch-channel-text)] mb-1.5">
                Ringkasan Kualitas Episode
              </p>
              <ul className="list-disc pl-4 space-y-1">
                <li>
                  Skor Hook terbaik (Tifa):{" "}
                  <strong className="text-[var(--ch-channel-text)]">
                    {channel.metrics.hookScore}/100
                  </strong>
                </li>
                <li>
                  Total adegan storyboard (Rohan):{" "}
                  <strong className="text-[var(--ch-channel-text)]">
                    {channel.metrics.sceneCount} scene
                  </strong>
                </li>
                <li>
                  Estimasi durasi:{" "}
                  <strong className="text-[var(--ch-channel-text)]">
                    {channel.metrics.durationSec} detik
                  </strong>{" "}
                  (9:16)
                </li>
                <li>
                  Potensi retensi (Hype):{" "}
                  <strong className="text-[var(--ch-channel-text)]">
                    {channel.metrics.hypeScore}%
                  </strong>
                </li>
              </ul>
            </div>

            <GovernanceOverviewCard
              governance={governance}
              connectionStatus={connectionStatus}
              error={streamError}
              snapshotUpdatedAt={snapshotUpdatedAt}
              ceoActions={ceoGovernanceActions}
            />
          </div>
        ) : null}

        {selectedAgentId === "nolan" ? (
          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--ch-channel-text-muted)]">
              Hasil Riset Anti-Duplikat ({channel.deliverables.nolanIdeas.length} Ide)
            </h3>
            {channel.deliverables.nolanIdeas.length === 0 ? (
              <div className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs text-[var(--ch-channel-text-muted)] leading-relaxed">
                Belum ada ide riset tersimpan di database untuk channel ini.
              </div>
            ) : (
              channel.deliverables.nolanIdeas.map((idea, idx) => (
                <div key={idx} className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        idea.status === "Dipilih"
                          ? "bg-[var(--ch-success-green)] text-[#F6F1E7]"
                          : "bg-[var(--ch-channel-surface-alt)] text-[var(--ch-channel-text-muted)]"
                      }`}
                    >
                      {idea.status}
                    </span>
                    <span className="ch-font-meta text-xs font-bold text-[var(--ch-channel-accent)]">
                      Skor {idea.score}
                    </span>
                  </div>
                  <p className="text-sm font-semibold text-[var(--ch-channel-text)]">
                    {idea.title}
                  </p>
                  <p className="text-xs text-[var(--ch-channel-text-muted)] mt-1 leading-relaxed">
                    {idea.angle}
                  </p>
                </div>
              ))
            )}

            <AgentAiTextJobCard
              agentId="nolan"
              episodeId={activeEpisodeId}
              jobs={getAgentJobs("nolan")}
              maxAttemptsPerJob={maxFallbackAttempts}
            />
          </div>
        ) : null}

        {selectedAgentId === "tifa" ? (
          <div className="space-y-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--ch-channel-text-muted)]">
              3 Versi Hook (A / B / C) + Scoring
            </h3>
            {channel.deliverables.tifaHooks.length === 0 ? (
              <div className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs text-[var(--ch-channel-text-muted)] leading-relaxed">
                Belum ada variasi hook tersimpan di database untuk episode ini.
              </div>
            ) : (
              <div className="space-y-2">
                {channel.deliverables.tifaHooks.map((hook) => (
                  <div
                    key={hook.label}
                    className={`rounded-[var(--ch-radius-sm)] p-2.5 border ${
                      hook.isWinner
                        ? "bg-[var(--ch-approval-yellow)]/16 border-[var(--ch-approval-yellow)]/65"
                        : "ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)]"
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-xs font-bold text-[var(--ch-channel-text)]">
                        Hook {hook.label}{" "}
                        {hook.isWinner ? (
                          <span className="ml-1 text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--ch-approval-yellow)] text-[#1E1F24]">
                            ★ Pemenang
                          </span>
                        ) : null}
                      </span>
                      <span className="ch-font-meta text-xs font-bold text-[var(--ch-channel-accent)]">
                        {hook.score}/100
                      </span>
                    </div>
                    <p className="text-xs text-[var(--ch-channel-text)] leading-relaxed">
                      &ldquo;{hook.text}&rdquo;
                    </p>
                  </div>
                ))}
              </div>
            )}

            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--ch-channel-text-muted)] pt-1">
              Skrip Penuh ({channel.metrics.durationSec} Detik)
            </h3>
            <div className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 space-y-2 text-xs text-[var(--ch-channel-text)]">
              {channel.deliverables.tifaScript.length === 0 ? (
                <p className="text-[var(--ch-channel-text-muted)] leading-relaxed">
                  Belum ada naskah tersimpan di database (menunggu integrasi agen AI).
                </p>
              ) : (
                channel.deliverables.tifaScript.map((line, i) => (
                  <p
                    key={i}
                    className="leading-relaxed border-b border-dashed border-[var(--ch-channel-border)] pb-1.5 last:border-b-0 last:pb-0"
                  >
                    {line}
                  </p>
                ))
              )}
            </div>

            <AgentAiTextJobCard
              agentId="tifa"
              episodeId={activeEpisodeId}
              jobs={getAgentJobs("tifa")}
              maxAttemptsPerJob={maxFallbackAttempts}
            />
          </div>
        ) : null}

        {selectedAgentId === "rohan" ? (
          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--ch-channel-text-muted)]">
              Storyboard (Hard Cut 1–3 Detik)
            </h3>
            {channel.deliverables.rohanScenes.length === 0 ? (
              <div className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs text-[var(--ch-channel-text-muted)] leading-relaxed">
                Belum ada storyboard tersimpan di database untuk episode ini.
              </div>
            ) : (
              channel.deliverables.rohanScenes.map((scene, idx) => (
                <div
                  key={idx}
                  className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between">
                    <span className="ch-font-meta text-[11px] font-bold bg-[var(--ch-bg-charcoal)] text-[var(--ch-approval-yellow)] px-1.5 py-0.5 rounded-[var(--ch-radius-xs)]">
                      {scene.timeRange}
                    </span>
                    <span className="ch-font-meta text-[11px] font-semibold text-[var(--ch-success-green)]">
                      {scene.camera}
                    </span>
                  </div>
                  <p className="font-semibold text-[var(--ch-channel-text)]">
                    {scene.character} — {scene.expressionOrPose}
                  </p>
                  <p className="text-[var(--ch-channel-text-muted)]">
                    Latar: {scene.location}
                  </p>
                  <p className="ch-font-meta text-[11px] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] px-2 py-0.5 rounded-[var(--ch-radius-xs)] inline-block mt-1 text-[var(--ch-channel-text)]">
                    SUB: {scene.highlightText}
                  </p>
                </div>
              ))
            )}

            <AgentAiTextJobCard
              agentId="rohan"
              episodeId={activeEpisodeId}
              jobs={getAgentJobs("rohan")}
              maxAttemptsPerJob={maxFallbackAttempts}
            />
          </div>
        ) : null}

        {selectedAgentId === "marika" ? (
          <div className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3.5 text-xs space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--ch-channel-text-muted)]">
              Engine Audio (Edge-TTS + FFmpeg)
            </h3>
            <p>
              <strong className="text-[var(--ch-channel-text)]">Suara:</strong>{" "}
              <span className="text-[var(--ch-channel-text-muted)]">
                {channel.deliverables.marikaAudio.voiceId}
              </span>
            </p>
            <p>
              <strong className="text-[var(--ch-channel-text)]">Tempo:</strong>{" "}
              <span className="text-[var(--ch-channel-text-muted)]">
                {channel.deliverables.marikaAudio.tempo}
              </span>
            </p>
            <p>
              <strong className="text-[var(--ch-channel-text)]">BGM:</strong>{" "}
              <span className="text-[var(--ch-channel-text-muted)]">
                {channel.deliverables.marikaAudio.bgm}
              </span>
            </p>
            <p>
              <strong className="text-[var(--ch-channel-text)]">
                Word Timestamps:
              </strong>{" "}
              <span className="ch-font-meta text-[var(--ch-channel-text-muted)]">
                {channel.deliverables.marikaAudio.wordTimestampsCount} kata
              </span>
            </p>
            <div className="pt-1">
              <p className="font-semibold text-[var(--ch-channel-text)] mb-1.5">
                SFX Mix
              </p>
              {channel.deliverables.marikaAudio.sfxList.length === 0 ? (
                <p className="text-[var(--ch-channel-text-muted)]">
                  Belum ada daftar SFX untuk episode ini.
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {channel.deliverables.marikaAudio.sfxList.map((sfx) => (
                    <span
                      key={sfx}
                      className="ch-font-meta text-[11px] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] px-2 py-0.5 rounded-[var(--ch-radius-xs)] text-[var(--ch-channel-text)]"
                    >
                      {sfx}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : null}

        {selectedAgentId === "ekko" ? (
          <div className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3.5 text-xs space-y-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--ch-channel-text-muted)]">
              Pipeline Render (Remotion + Three.js)
            </h3>
            <p>
              <strong className="text-[var(--ch-channel-text)]">Resolusi:</strong>{" "}
              <span className="ch-font-meta text-[var(--ch-channel-text-muted)]">
                {channel.deliverables.ekkoRender.resolution}
              </span>
            </p>
            <p>
              <strong className="text-[var(--ch-channel-text)]">Engine:</strong>{" "}
              <span className="text-[var(--ch-channel-text-muted)]">
                {channel.deliverables.ekkoRender.engine}
              </span>
            </p>
            <p>
              <strong className="text-[var(--ch-channel-text)]">
                Estimasi Ukuran:
              </strong>{" "}
              <span className="ch-font-meta text-[var(--ch-channel-text-muted)]">
                ~{channel.deliverables.ekkoRender.estimatedSizeMb} MB
              </span>
            </p>
            <div>
              <div className="flex justify-between text-[11px] font-semibold mb-1">
                <span className="text-[var(--ch-channel-text-muted)]">
                  Progress Render
                </span>
                <span className="ch-font-meta text-[var(--ch-channel-text)]">
                  {channel.deliverables.ekkoRender.progress}%
                </span>
              </div>
              <div className="w-full h-2.5 rounded-full bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--ch-accent-blue)] transition-all duration-300"
                  style={{
                    width: `${channel.deliverables.ekkoRender.progress}%`,
                  }}
                />
              </div>
            </div>
            <p className="text-[var(--ch-channel-text-muted)] leading-relaxed">
              {channel.deliverables.ekkoRender.statusNote}
            </p>
          </div>
        ) : null}

        {selectedAgentId === "evelyn" ? (
          <div className="space-y-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--ch-channel-text-muted)]">
              Paket Caption 4 Platform
            </h3>
            {channel.deliverables.evelynCaptions.length === 0 ? (
              <div className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs text-[var(--ch-channel-text-muted)] leading-relaxed">
                Belum ada paket caption tersimpan di database untuk episode ini.
              </div>
            ) : (
              <>
                <div className="flex flex-wrap gap-1.5">
                  {channel.deliverables.evelynCaptions.map((item, idx) => (
                    <button
                      key={item.platform}
                      type="button"
                      onClick={() => setActivePlatformIdx(idx)}
                      className={`ch-btn px-2.5 py-1 text-[11px] font-semibold border cursor-pointer ${
                        activePlatformIdx === idx
                          ? "bg-[var(--ch-accent-blue)] text-[#F6F1E7] border-[var(--ch-accent-blue)]"
                          : "bg-[var(--ch-channel-surface-alt)] text-[var(--ch-channel-text-muted)] border-[var(--ch-channel-border)] hover:text-[var(--ch-channel-text)]"
                      }`}
                    >
                      {item.platform}
                    </button>
                  ))}
                </div>
                {(() => {
                  const current =
                    channel.deliverables.evelynCaptions[activePlatformIdx] ??
                    channel.deliverables.evelynCaptions[0];
                  if (!current) return null;
                  return (
                    <div className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs space-y-2">
                      {current.title ? (
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--ch-channel-text-muted)]">
                            Judul SEO
                          </p>
                          <p className="font-semibold text-[var(--ch-channel-text)] mt-0.5">
                            {current.title}
                          </p>
                        </div>
                      ) : null}
                      <div>
                        <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--ch-channel-text-muted)]">
                          Caption
                        </p>
                        <p className="text-[var(--ch-channel-text)] mt-0.5 leading-relaxed">
                          {current.caption}
                        </p>
                      </div>
                      <p className="ch-font-meta text-[11px] text-[var(--ch-channel-accent)]">
                        {current.hashtags}
                      </p>
                    </div>
                  );
                })()}
              </>
            )}

            <AgentAiTextJobCard
              agentId="evelyn"
              episodeId={activeEpisodeId}
              jobs={getAgentJobs("evelyn")}
              maxAttemptsPerJob={maxFallbackAttempts}
            />
          </div>
        ) : null}
      </div>
    </aside>
  );
}
