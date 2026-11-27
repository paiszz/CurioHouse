"use client";

import { useState } from "react";
import type {
  AgentId,
  ChannelSimulationData,
} from "@/lib/studio-mock";
import { PixelCharacterSprite } from "@/components/PixelSprites";

interface InspectionPanelProps {
  channel: ChannelSimulationData;
  selectedAgentId: AgentId;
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

export function InspectionPanel({
  channel,
  selectedAgentId,
  onSelectAgent,
  onApprove,
  onRequestRevision,
  onCloseMobile,
}: InspectionPanelProps) {
  const [activePlatformIdx, setActivePlatformIdx] = useState(0);
  const employee = channel.employees[selectedAgentId];

  return (
    <aside className="pixel-panel p-4 flex flex-col gap-4 h-full">
      {/* Header: Selected Employee Identity */}
      <div className="pixel-panel-dark px-3.5 py-3 text-[#fdf3dc] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="bg-[#fdf3dc] border-2 border-[#f7c948] p-1 shrink-0">
            <PixelCharacterSprite
              id={employee.id}
              state={employee.state}
              size={40}
            />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-pixel text-[11px] text-[#f7c948] truncate">
                {employee.name}
              </span>
              <span className="font-mono text-[10px] bg-[#2b211a] border border-[#f5e6c8]/50 px-1.5 py-0.5 text-[#f5e6c8]">
                MEJA {employee.deskNumber}
              </span>
            </div>
            <p className="text-xs text-[#f5e6c8]/90 mt-0.5 truncate">
              {employee.role}
            </p>
          </div>
        </div>

        {onCloseMobile ? (
          <button
            type="button"
            onClick={onCloseMobile}
            className="pixel-btn min-h-[36px] px-2.5 bg-[#f5e6c8] text-[#2b211a] font-pixel text-[9px] cursor-pointer shrink-0"
          >
            TUTUP ✕
          </button>
        ) : null}
      </div>

      {/* Quick Roster Strip */}
      <div className="flex flex-wrap gap-1.5">
        {AGENT_ORDER.map((id) => {
          const item = channel.employees[id];
          const active = id === selectedAgentId;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectAgent(id)}
              className={`pixel-btn px-2.5 py-1.5 font-pixel text-[8px] cursor-pointer ${
                active
                  ? "bg-[#f7c948] text-[#2b211a]"
                  : "bg-[#fffaf0] text-[#5b4636]"
              }`}
            >
              {id === "boss" ? "BOS" : item.name}
            </button>
          );
        })}
      </div>

      {/* Status Summary Banner */}
      <div className="bg-[#f5e6c8] border-2 border-[#2b211a] px-3 py-2.5 text-xs text-[#2b211a]">
        <p className="font-bold">
          Status: &ldquo;{employee.bubbleText}&rdquo;
        </p>
        <p className="text-[#5b4636] mt-0.5 leading-relaxed">
          {employee.summary}
        </p>
      </div>

      {/* Role-Specific Deliverable Content */}
      <div className="flex-1 overflow-y-auto pr-1 space-y-3">
        {selectedAgentId === "boss" ? (
          <div className="space-y-3">
            <div className="bg-[#fffaf0] border-2 border-[#2b211a] p-3.5 shadow-[2px_2px_0_#2b211a]">
              <p className="font-pixel text-[9px] text-[#e0533c] mb-1.5">
                HUMAN-IN-THE-LOOP APPROVAL
              </p>
              <p className="text-sm font-bold text-[#2b211a]">
                {channel.approvalCheckpoint}
              </p>
              <p className="text-xs text-[#5b4636] mt-1 leading-relaxed">
                Episode aktif: <strong>{channel.episodeCode}</strong> —{" "}
                {channel.episodeTitle}
              </p>
              <p className="text-xs text-[#5b4636] mt-1">
                Style: {channel.styleLabel}
              </p>

              <div className="grid grid-cols-2 gap-2.5 mt-4">
                <button
                  type="button"
                  onClick={onApprove}
                  disabled={!channel.waitingApproval}
                  className="pixel-btn min-h-[44px] bg-[#3fa35b] text-[#fdf3dc] font-pixel text-[9px] cursor-pointer disabled:opacity-50"
                >
                  ✓ APPROVE
                </button>
                <button
                  type="button"
                  onClick={onRequestRevision}
                  disabled={!channel.waitingApproval}
                  className="pixel-btn min-h-[44px] bg-[#e0533c] text-[#fdf3dc] font-pixel text-[9px] cursor-pointer disabled:opacity-50"
                >
                  ↺ REVISI
                </button>
              </div>
            </div>

            <div className="bg-[#fffaf0] border-2 border-[#2b211a] p-3 text-xs text-[#5b4636]">
              <p className="font-bold text-[#2b211a] mb-1">
                Ringkasan Kualitas Episode:
              </p>
              <ul className="list-disc pl-4 space-y-1">
                <li>Skor Hook terbaik (Tifa): <strong>{channel.metrics.hookScore}/100</strong></li>
                <li>Total adegan storyboard (Rohan): <strong>{channel.metrics.sceneCount} scene</strong></li>
                <li>Estimasi durasi: <strong>{channel.metrics.durationSec} detik</strong> (9:16)</li>
                <li>Potensi retensi (Hype): <strong>{channel.metrics.hypeScore}%</strong></li>
              </ul>
            </div>
          </div>
        ) : null}

        {selectedAgentId === "nolan" ? (
          <div className="space-y-2.5">
            <h3 className="font-pixel text-[9px] text-[#2b211a]">
              HASIL RISET ANTI-DUPLIKAT ({channel.deliverables.nolanIdeas.length} IDE)
            </h3>
            {channel.deliverables.nolanIdeas.map((idea, idx) => (
              <div
                key={idx}
                className="bg-[#fffaf0] border-2 border-[#2b211a] p-3 shadow-[2px_2px_0_#2b211a]"
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span
                    className={`font-pixel text-[8px] px-1.5 py-0.5 border border-[#2b211a] ${
                      idea.status === "Dipilih"
                        ? "bg-[#3fa35b] text-[#fdf3dc]"
                        : "bg-[#f5e6c8] text-[#2b211a]"
                    }`}
                  >
                    {idea.status.toUpperCase()}
                  </span>
                  <span className="font-pixel text-[9px] text-[#3da5d9]">
                    SKOR {idea.score}
                  </span>
                </div>
                <p className="text-sm font-bold text-[#2b211a]">{idea.title}</p>
                <p className="text-xs text-[#5b4636] mt-1 leading-relaxed">
                  {idea.angle}
                </p>
              </div>
            ))}
          </div>
        ) : null}

        {selectedAgentId === "tifa" ? (
          <div className="space-y-3">
            <h3 className="font-pixel text-[9px] text-[#2b211a]">
              3 VERSI HOOK (A / B / C) + SCORING
            </h3>
            <div className="space-y-2">
              {channel.deliverables.tifaHooks.map((hook) => (
                <div
                  key={hook.label}
                  className={`border-2 border-[#2b211a] p-2.5 shadow-[2px_2px_0_#2b211a] ${
                    hook.isWinner ? "bg-[#fff7d6]" : "bg-[#fffaf0]"
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-pixel text-[9px] text-[#2b211a]">
                      HOOK {hook.label} {hook.isWinner ? "★ PEMENANG" : ""}
                    </span>
                    <span className="font-pixel text-[9px] text-[#e0533c]">
                      {hook.score}/100
                    </span>
                  </div>
                  <p className="text-xs text-[#2b211a] leading-relaxed">
                    &ldquo;{hook.text}&rdquo;
                  </p>
                </div>
              ))}
            </div>

            <h3 className="font-pixel text-[9px] text-[#2b211a] pt-1">
              SKRIP PENUH ({channel.metrics.durationSec} DETIK)
            </h3>
            <div className="bg-[#fffaf0] border-2 border-[#2b211a] p-3 space-y-2 text-xs text-[#2b211a]">
              {channel.deliverables.tifaScript.map((line, i) => (
                <p key={i} className="leading-relaxed border-b border-dashed border-[#d8c3a5] pb-1.5 last:border-b-0 last:pb-0">
                  {line}
                </p>
              ))}
            </div>
          </div>
        ) : null}

        {selectedAgentId === "rohan" ? (
          <div className="space-y-2.5">
            <h3 className="font-pixel text-[9px] text-[#2b211a]">
              JSON STORYBOARD (HARD CUT 1–3 DETIK)
            </h3>
            {channel.deliverables.rohanScenes.map((scene, idx) => (
              <div
                key={idx}
                className="bg-[#fffaf0] border-2 border-[#2b211a] p-3 shadow-[2px_2px_0_#2b211a] text-xs space-y-1"
              >
                <div className="flex items-center justify-between">
                  <span className="font-pixel text-[8px] bg-[#2b211a] text-[#f7c948] px-1.5 py-0.5">
                    {scene.timeRange}
                  </span>
                  <span className="font-mono text-[11px] font-bold text-[#3fa35b]">
                    {scene.camera}
                  </span>
                </div>
                <p className="font-bold text-[#2b211a]">
                  {scene.character} — {scene.expressionOrPose}
                </p>
                <p className="text-[#5b4636]">Latar: {scene.location}</p>
                <p className="font-mono text-[11px] bg-[#f5e6c8] border border-[#2b211a] px-2 py-0.5 inline-block mt-1">
                  SUB: {scene.highlightText}
                </p>
              </div>
            ))}
          </div>
        ) : null}

        {selectedAgentId === "marika" ? (
          <div className="bg-[#fffaf0] border-2 border-[#2b211a] p-3.5 shadow-[2px_2px_0_#2b211a] text-xs space-y-2.5">
            <h3 className="font-pixel text-[9px] text-[#2b211a]">
              ENGINE AUDIO (EDGE-TTS + FFMPEG)
            </h3>
            <p>
              <strong>Suara:</strong> {channel.deliverables.marikaAudio.voiceId}
            </p>
            <p>
              <strong>Tempo:</strong> {channel.deliverables.marikaAudio.tempo}
            </p>
            <p>
              <strong>BGM:</strong> {channel.deliverables.marikaAudio.bgm}
            </p>
            <p>
              <strong>Word Timestamps:</strong>{" "}
              {channel.deliverables.marikaAudio.wordTimestampsCount} kata terindeks
            </p>
            <div>
              <p className="font-bold mb-1">SFX Mix:</p>
              <div className="flex flex-wrap gap-1.5">
                {channel.deliverables.marikaAudio.sfxList.map((sfx) => (
                  <span
                    key={sfx}
                    className="bg-[#f5e6c8] border border-[#2b211a] px-2 py-0.5 font-mono text-[11px]"
                  >
                    {sfx}
                  </span>
                ))}
              </div>
            </div>
          </div>
        ) : null}

        {selectedAgentId === "ekko" ? (
          <div className="bg-[#fffaf0] border-2 border-[#2b211a] p-3.5 shadow-[2px_2px_0_#2b211a] text-xs space-y-2.5">
            <h3 className="font-pixel text-[9px] text-[#2b211a]">
              PIPELINE RENDER (REMOTION + THREE.JS)
            </h3>
            <p>
              <strong>Resolusi:</strong> {channel.deliverables.ekkoRender.resolution}
            </p>
            <p>
              <strong>Engine:</strong> {channel.deliverables.ekkoRender.engine}
            </p>
            <p>
              <strong>Estimasi Ukuran:</strong> ~{channel.deliverables.ekkoRender.estimatedSizeMb} MB
            </p>
            <div>
              <div className="flex justify-between font-pixel text-[8px] mb-1">
                <span>PROGRESS RENDER</span>
                <span>{channel.deliverables.ekkoRender.progress}%</span>
              </div>
              <div className="w-full h-3.5 bg-[#2b211a] p-0.5">
                <div
                  className="h-full bg-[#e0533c]"
                  style={{ width: `${channel.deliverables.ekkoRender.progress}%` }}
                />
              </div>
            </div>
            <p className="text-[#5b4636] leading-relaxed">
              {channel.deliverables.ekkoRender.statusNote}
            </p>
          </div>
        ) : null}

        {selectedAgentId === "evelyn" ? (
          <div className="space-y-2.5">
            <h3 className="font-pixel text-[9px] text-[#2b211a]">
              PAKET CAPTION 4 PLATFORM
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {channel.deliverables.evelynCaptions.map((item, idx) => (
                <button
                  key={item.platform}
                  type="button"
                  onClick={() => setActivePlatformIdx(idx)}
                  className={`pixel-btn px-2 py-1 text-[10px] font-bold cursor-pointer ${
                    activePlatformIdx === idx
                      ? "bg-[#9b6bff] text-[#fdf3dc]"
                      : "bg-[#fffaf0] text-[#2b211a]"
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
                <div className="bg-[#fffaf0] border-2 border-[#2b211a] p-3 shadow-[2px_2px_0_#2b211a] text-xs space-y-2">
                  {current.title ? (
                    <div>
                      <p className="font-pixel text-[8px] text-[#5b4636]">JUDUL SEO</p>
                      <p className="font-bold text-[#2b211a] mt-0.5">{current.title}</p>
                    </div>
                  ) : null}
                  <div>
                    <p className="font-pixel text-[8px] text-[#5b4636]">CAPTION</p>
                    <p className="text-[#2b211a] mt-0.5 leading-relaxed">
                      {current.caption}
                    </p>
                  </div>
                  <p className="font-mono text-[11px] text-[#3da5d9]">
                    {current.hashtags}
                  </p>
                </div>
              );
            })()}
          </div>
        ) : null}
      </div>
    </aside>
  );
}
