"use client";

import type { StudioAiTextJobView } from "@/lib/studio-adapter";
import type { StudioAiTextAgentId } from "@/lib/supabase/studio-repository";
import type {
  WorkerFallbackAttemptStatus,
  WorkerJobStatus,
} from "@/lib/supabase/types";

interface AgentAiTextJobCardProps {
  agentId: StudioAiTextAgentId;
  episodeId: string | null;
  jobs: StudioAiTextJobView[];
  maxAttemptsPerJob: number;
}

const JOB_STATUS_STYLE: Record<
  WorkerJobStatus,
  { label: string; dot: string; bg: string; border: string }
> = {
  queued: {
    label: "Queued",
    dot: "var(--ch-neutral-muted)",
    bg: "rgba(110, 116, 126, 0.14)",
    border: "rgba(110, 116, 126, 0.42)",
  },
  running: {
    label: "Running",
    dot: "var(--ch-accent-blue)",
    bg: "rgba(78, 126, 168, 0.16)",
    border: "rgba(78, 126, 168, 0.5)",
  },
  completed: {
    label: "Completed",
    dot: "var(--ch-success-green)",
    bg: "rgba(79, 154, 106, 0.16)",
    border: "rgba(79, 154, 106, 0.48)",
  },
  failed: {
    label: "Failed",
    dot: "var(--ch-error-red)",
    bg: "rgba(200, 90, 83, 0.18)",
    border: "rgba(200, 90, 83, 0.55)",
  },
  cancelled: {
    label: "Cancelled",
    dot: "var(--ch-neutral-muted)",
    bg: "rgba(110, 116, 126, 0.14)",
    border: "rgba(110, 116, 126, 0.42)",
  },
};

const ATTEMPT_STATUS_STYLE: Record<
  WorkerFallbackAttemptStatus,
  { label: string; dot: string; bg: string; border: string }
> = {
  claimed: {
    label: "Claimed",
    dot: "var(--ch-accent-blue)",
    bg: "rgba(78, 126, 168, 0.16)",
    border: "rgba(78, 126, 168, 0.48)",
  },
  running: {
    label: "Running",
    dot: "var(--ch-accent-blue)",
    bg: "rgba(78, 126, 168, 0.18)",
    border: "rgba(78, 126, 168, 0.55)",
  },
  draining: {
    label: "Draining",
    dot: "var(--ch-approval-yellow)",
    bg: "rgba(230, 184, 76, 0.2)",
    border: "rgba(230, 184, 76, 0.65)",
  },
  completed: {
    label: "Completed",
    dot: "var(--ch-success-green)",
    bg: "rgba(79, 154, 106, 0.16)",
    border: "rgba(79, 154, 106, 0.48)",
  },
  failed: {
    label: "Failed",
    dot: "var(--ch-error-red)",
    bg: "rgba(200, 90, 83, 0.18)",
    border: "rgba(200, 90, 83, 0.55)",
  },
};

function formatCompactId(value: string | null | undefined): string {
  if (!value) return "—";
  return value.length > 14 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

function formatIsoTimestamp(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "—";
  const iso = parsed.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

export function AgentAiTextJobCard({
  agentId,
  episodeId,
  jobs,
  maxAttemptsPerJob,
}: AgentAiTextJobCardProps) {
  const visibleJobs = jobs.slice(0, 3);

  return (
    <section
      aria-label={`Governance AI Text ${agentId}`}
      data-testid={`agent-ai-text-governance-${agentId}`}
      className="space-y-2 pt-1"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <p className="ch-font-display text-[9px] text-[var(--ch-channel-accent)]">
          AI TEXT JOBS ({visibleJobs.length})
        </p>
        <span className="ch-font-meta text-[10px] px-1.5 py-0.5 rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] text-[var(--ch-channel-text-muted)]">
          Read-Only
        </span>
      </div>

      {visibleJobs.length === 0 ? (
        <div
          data-testid={`agent-ai-text-empty-${agentId}`}
          className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs text-[var(--ch-channel-text-muted)] leading-relaxed"
        >
          {episodeId
            ? `Belum ada pekerjaan AI Text tercatat untuk ${agentId} pada episode aktif.`
            : `Belum ada episode aktif atau pekerjaan AI Text untuk ${agentId}.`}
        </div>
      ) : (
        <div className="space-y-2">
          {visibleJobs.map((job) => {
            const jobBadge = JOB_STATUS_STYLE[job.status];
            return (
              <div
                key={job.id}
                data-testid={`ai-text-job-item-${job.id}`}
                className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span
                    className="ch-font-meta text-[11px] font-semibold text-[var(--ch-channel-text)]"
                    title={job.id}
                  >
                    Job {formatCompactId(job.id)}
                  </span>
                  <span
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold text-[var(--ch-channel-text)]"
                    style={{
                      backgroundColor: jobBadge.bg,
                      border: `1px solid ${jobBadge.border}`,
                    }}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{ backgroundColor: jobBadge.dot }}
                    />
                    {jobBadge.label}
                  </span>
                </div>

                <dl className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px]">
                  <dt className="text-[var(--ch-channel-text-muted)]">Episode</dt>
                  <dd
                    className="ch-font-meta text-right text-[var(--ch-channel-text)] truncate"
                    title={job.episodeId}
                  >
                    {formatCompactId(job.episodeId)}
                  </dd>

                  <dt className="text-[var(--ch-channel-text-muted)]">Agent</dt>
                  <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
                    {job.agentId}
                  </dd>

                  <dt className="text-[var(--ch-channel-text-muted)]">Attempts</dt>
                  <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
                    {job.attempts}/{job.maxAttempts}
                  </dd>

                  <dt className="text-[var(--ch-channel-text-muted)]">Fallback Count</dt>
                  <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
                    {job.fallbackCount}/{maxAttemptsPerJob}
                  </dd>

                  <dt className="text-[var(--ch-channel-text-muted)]">Provider</dt>
                  <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
                    {job.providerUsed ?? "—"}
                  </dd>

                  <dt className="text-[var(--ch-channel-text-muted)]">Diperbarui</dt>
                  <dd className="ch-font-meta text-right text-[10px] text-[var(--ch-channel-text)]">
                    {formatIsoTimestamp(job.updatedAt)}
                  </dd>
                </dl>

                {job.lastError ? (
                  <div className="rounded-[var(--ch-radius-xs)] border border-[var(--ch-error-red)]/50 bg-[var(--ch-error-red)]/12 px-2 py-1.5 text-[11px] text-[var(--ch-channel-text)] break-words">
                    <span className="font-semibold text-[var(--ch-error-red)]">
                      Error:{" "}
                    </span>
                    {job.lastError}
                  </div>
                ) : null}

                <p className="text-[11px] text-[var(--ch-channel-text-muted)] leading-relaxed">
                  {job.canTriggerManualFallback
                    ? `Status fallback: memenuhi syarat (sisa ${job.remainingFallbackAttempts}/${maxAttemptsPerJob} percobaan, menunggu aksi CEO).`
                    : (job.fallbackIneligibleReason ??
                      "Status fallback belum memenuhi syarat.")}
                </p>

                {/* D. Manual Fallback Attempts */}
                <div className="pt-1.5 border-t border-[var(--ch-channel-border)] space-y-1.5">
                  <p className="ch-font-display text-[8px] text-[var(--ch-channel-text-muted)]">
                    MANUAL FALLBACK ATTEMPTS ({job.fallbackAttempts.length})
                  </p>

                  {job.fallbackAttempts.length === 0 ? (
                    <p className="text-[11px] text-[var(--ch-channel-text-muted)]">
                      Belum ada percobaan manual fallback untuk job ini.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {job.fallbackAttempts.map((attempt) => {
                        const attBadge = ATTEMPT_STATUS_STYLE[attempt.status];
                        return (
                          <div
                            key={attempt.attemptId}
                            data-testid={`fallback-attempt-${attempt.attemptId}`}
                            className="rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] p-2 text-[11px] space-y-1"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1">
                              <span className="ch-font-meta font-semibold text-[var(--ch-channel-text)]">
                                Attempt #{attempt.attemptNumber}/{maxAttemptsPerJob}
                              </span>
                              <span
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold text-[var(--ch-channel-text)]"
                                style={{
                                  backgroundColor: attBadge.bg,
                                  border: `1px solid ${attBadge.border}`,
                                }}
                              >
                                <span
                                  className="w-1.5 h-1.5 rounded-full"
                                  style={{ backgroundColor: attBadge.dot }}
                                />
                                {attBadge.label}
                              </span>
                            </div>

                            <dl className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px]">
                              <dt className="text-[var(--ch-channel-text-muted)]">
                                Provider
                              </dt>
                              <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
                                {attempt.providerUsed ?? "—"}
                              </dd>

                              <dt className="text-[var(--ch-channel-text-muted)]">
                                Termination
                              </dt>
                              <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
                                {attempt.providerTerminationState}
                              </dd>

                              <dt className="text-[var(--ch-channel-text-muted)]">
                                Lease Exp.
                              </dt>
                              <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
                                {formatIsoTimestamp(attempt.leaseExpiresAt)}
                              </dd>

                              <dt className="text-[var(--ch-channel-text-muted)]">
                                Drain Deadline
                              </dt>
                              <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
                                {formatIsoTimestamp(attempt.drainUntil)}
                              </dd>
                            </dl>

                            {attempt.errorCode || attempt.errorMessage ? (
                              <div className="pt-0.5 text-[10px] text-[var(--ch-channel-text)] break-words">
                                {attempt.errorCode ? (
                                  <span className="ch-font-meta text-[var(--ch-error-red)] mr-1.5">
                                    [{attempt.errorCode}]
                                  </span>
                                ) : null}
                                {attempt.errorMessage ?? ""}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
