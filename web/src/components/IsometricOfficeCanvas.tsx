"use client";

import { useEffect, useRef, useState } from "react";
import type { AgentId, ChannelSimulationData } from "@/lib/studio-mock";
import {
  CANVAS_H,
  CANVAS_W,
  DESK_ANCHORS,
  ROAM_WAYPOINTS,
  drawCharacter,
  drawDesk,
  drawFloatingStat,
  drawNameplate,
  drawOfficeChair,
  drawOfficeRoom,
  isoToScreen,
  type FloatingStat,
  type LiveActor,
  type Point2D,
} from "@/lib/kairosoft-renderer";

export interface HandoffSignal {
  nonce: number;
  from: AgentId;
  to: AgentId;
  icon: "idea" | "script" | "video";
}

interface IsometricOfficeCanvasProps {
  channel: ChannelSimulationData;
  selectedAgentId: AgentId;
  onSelectAgent: (id: AgentId) => void;
  handoffSignal?: HandoffSignal | null;
}

interface ActorBrain {
  x: number;
  y: number;
  facing: 1 | -1;
  waypoints: Point2D[];
  pauseTicks: number;
  carryingIcon: "idea" | "script" | "video" | null;
}

const ALL_AGENTS: AgentId[] = [
  "boss",
  "nolan",
  "tifa",
  "rohan",
  "marika",
  "ekko",
  "evelyn",
];

const ROAM_SPOTS: Point2D[] = [
  ROAM_WAYPOINTS.vendingFront,
  ROAM_WAYPOINTS.aisleCenter,
  ROAM_WAYPOINTS.loungeFront,
  ROAM_WAYPOINTS.lobbyCenter,
  ROAM_WAYPOINTS.podGap,
];

const STAT_META: Record<AgentId, { text: string; color: string }> = {
  boss: { text: "+1", color: "#f7c948" },
  nolan: { text: "+3", color: "#3da5d9" },
  tifa: { text: "+7", color: "#ff5a1f" },
  rohan: { text: "+2", color: "#3fa35b" },
  marika: { text: "+4", color: "#f7c948" },
  ekko: { text: "+5", color: "#ff7b1a" },
  evelyn: { text: "+2", color: "#c084fc" },
};

function getSeatScreen(id: AgentId): Point2D {
  const a = DESK_ANCHORS[id];
  return isoToScreen(a.seatU, a.seatV);
}

function getDeskScreen(id: AgentId): Point2D {
  const a = DESK_ANCHORS[id];
  return isoToScreen(a.deskU, a.deskV);
}

function createInitialBrains(): Record<AgentId, ActorBrain> {
  const result = {} as Record<AgentId, ActorBrain>;
  for (const id of ALL_AGENTS) {
    const a = DESK_ANCHORS[id];
    const seat = getSeatScreen(id);
    result[id] = {
      x: seat.x,
      y: seat.y,
      facing: a.seatFacing,
      waypoints: [],
      pauseTicks: 22 + Math.floor(Math.random() * 42),
      carryingIcon: null,
    };
  }
  return result;
}

export function IsometricOfficeCanvas({
  channel,
  selectedAgentId,
  onSelectAgent,
  handoffSignal,
}: IsometricOfficeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const brainsRef = useRef<Record<AgentId, ActorBrain>>(createInitialBrains());
  const statsRef = useRef<FloatingStat[]>([]);
  const nextStatIdRef = useRef(1);
  const channelRef = useRef(channel);
  const selectedRef = useRef(selectedAgentId);

  const [bubbleCoords, setBubbleCoords] = useState<
    Record<AgentId, { xPct: number; yPct: number }>
  >(() => {
    const init = {} as Record<AgentId, { xPct: number; yPct: number }>;
    for (const id of ALL_AGENTS) {
      const seat = getSeatScreen(id);
      init[id] = {
        xPct: (seat.x / CANVAS_W) * 100,
        yPct: ((seat.y - 32) / CANVAS_H) * 100,
      };
    }
    return init;
  });

  useEffect(() => {
    channelRef.current = channel;
  }, [channel]);

  useEffect(() => {
    selectedRef.current = selectedAgentId;
  }, [selectedAgentId]);

  useEffect(() => {
    if (!handoffSignal) return;
    const fromBrain = brainsRef.current[handoffSignal.from];
    const fromSeat = getSeatScreen(handoffSignal.from);
    if (!fromBrain) return;

    const visitPoint: Point2D =
      handoffSignal.to === "boss"
        ? ROAM_WAYPOINTS.bossFront
        : handoffSignal.to === "tifa" || handoffSignal.to === "nolan"
          ? ROAM_WAYPOINTS.aisleCenter
          : ROAM_WAYPOINTS.podGap;

    fromBrain.carryingIcon = handoffSignal.icon;
    fromBrain.pauseTicks = 0;
    fromBrain.waypoints = [
      ROAM_WAYPOINTS.aisleCenter,
      visitPoint,
      { x: fromSeat.x, y: fromSeat.y },
    ];
  }, [handoffSignal]);

  useEffect(() => {
    let rafId = 0;
    let lastTime = 0;
    let tick = 0;
    const STEP_MS = 105;

    const stepSimulation = () => {
      tick += 1;
      const currentChannel = channelRef.current;
      const brains = brainsRef.current;

      for (const id of ALL_AGENTS) {
        const brain = brains[id];
        const anchor = DESK_ANCHORS[id];
        const seat = getSeatScreen(id);
        const emp = currentChannel.employees[id];

        if (brain.waypoints.length > 0) {
          const target = brain.waypoints[0];
          const dx = target.x - brain.x;
          const dy = target.y - brain.y;
          const dist = Math.hypot(dx, dy);
          const speed = 3.0;

          if (dist <= speed) {
            brain.x = target.x;
            brain.y = target.y;
            brain.waypoints.shift();

            if (brain.waypoints.length === 0) {
              brain.facing = anchor.seatFacing;
              brain.carryingIcon = null;
              brain.pauseTicks = 40 + Math.floor(Math.random() * 55);
            } else if (brain.waypoints.length === 1) {
              brain.pauseTicks = 16;
            }
          } else if (brain.pauseTicks > 0) {
            brain.pauseTicks -= 1;
          } else {
            brain.x += (dx / dist) * speed;
            brain.y += (dy / dist) * speed;
            if (Math.abs(dx) > 0.4) {
              brain.facing = dx > 0 ? 1 : -1;
            }
          }
        } else if (
          id !== "boss" &&
          (emp.state === "idle" || emp.state === "done")
        ) {
          brain.pauseTicks -= 1;
          if (brain.pauseTicks <= 0) {
            const spot =
              ROAM_SPOTS[Math.floor(Math.random() * ROAM_SPOTS.length)];
            brain.waypoints = [
              ROAM_WAYPOINTS.aisleCenter,
              spot,
              ROAM_WAYPOINTS.aisleCenter,
              { x: seat.x, y: seat.y },
            ];
            brain.pauseTicks = 0;
          }
        } else if (
          (emp.state === "working" || emp.state === "on_fire") &&
          tick % (emp.state === "on_fire" ? 16 : 28) ===
            (ALL_AGENTS.indexOf(id) * 3) % 16
        ) {
          const meta = STAT_META[id];
          statsRef.current.push({
            id: nextStatIdRef.current++,
            x: brain.x + (Math.random() * 10 - 5),
            y: brain.y - 24,
            text: meta.text,
            color: meta.color,
            age: 0,
          });
        }
      }

      statsRef.current = statsRef.current
        .map((s) => ({ ...s, age: s.age + 0.055 }))
        .filter((s) => s.age < 1);

      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (ctx) {
        ctx.imageSmoothingEnabled = false;
        drawOfficeRoom(ctx, currentChannel.slug, tick);

        type RenderItem = {
          y: number;
          draw: () => void;
        };
        const queue: RenderItem[] = [];

        for (const id of ALL_AGENTS) {
          const anchor = DESK_ANCHORS[id];
          const emp = currentChannel.employees[id];
          const brain = brains[id];
          const seatPt = getSeatScreen(id);
          const deskPt = getDeskScreen(id);

          // Permanent office chair drawn slightly behind seated character
          queue.push({
            y: seatPt.y - 1,
            draw: () => drawOfficeChair(ctx, anchor),
          });

          queue.push({
            y: deskPt.y + 4,
            draw: () => drawDesk(ctx, anchor, emp.state, tick),
          });

          const actor: LiveActor = {
            id,
            x: brain.x,
            y: brain.y,
            facing: brain.facing,
            isWalking: brain.waypoints.length > 0 && brain.pauseTicks === 0,
            state: emp.state,
            carryingIcon: brain.carryingIcon,
          };

          queue.push({
            y: brain.y,
            draw: () =>
              drawCharacter(ctx, actor, selectedRef.current === id, tick),
          });
        }

        queue.sort((a, b) => a.y - b.y);
        for (const item of queue) {
          item.draw();
        }

        // Draw crisp nameplates on top so every character is easy to identify
        for (const id of ALL_AGENTS) {
          const brain = brains[id];
          const anchor = DESK_ANCHORS[id];
          drawNameplate(
            ctx,
            brain.x,
            brain.y,
            anchor.shortLabel,
            selectedRef.current === id
          );
        }

        for (const stat of statsRef.current) {
          drawFloatingStat(ctx, stat);
        }
      }

      if (tick % 3 === 0) {
        const nextCoords = {} as Record<AgentId, { xPct: number; yPct: number }>;
        for (const id of ALL_AGENTS) {
          const b = brains[id];
          const emp = currentChannel.employees[id];
          const extraTop =
            id === "boss" && emp.state === "waiting_approval"
              ? 36
              : emp.state === "on_fire"
                ? 34
                : 27;
          nextCoords[id] = {
            xPct: Math.max(12, Math.min(88, (b.x / CANVAS_W) * 100)),
            yPct: Math.max(7, Math.min(86, ((b.y - extraTop) / CANVAS_H) * 100)),
          };
        }
        setBubbleCoords(nextCoords);
      }
    };

    const loop = (now: number) => {
      if (now - lastTime >= STEP_MS) {
        lastTime = now;
        stepSimulation();
      }
      rafId = window.requestAnimationFrame(loop);
    };

    stepSimulation();
    rafId = window.requestAnimationFrame(loop);

    return () => window.cancelAnimationFrame(rafId);
  }, []);

  function handleCanvasClick(event: React.MouseEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cx = ((event.clientX - rect.left) / rect.width) * CANVAS_W;
    const cy = ((event.clientY - rect.top) / rect.height) * CANVAS_H;

    let closestId: AgentId | null = null;
    let closestDist = 28;

    for (const id of ALL_AGENTS) {
      const b = brainsRef.current[id];
      const dist = Math.hypot(cx - b.x, cy - (b.y - 10));
      if (dist < closestDist) {
        closestDist = dist;
        closestId = id;
      }
    }

    if (closestId) {
      onSelectAgent(closestId);
    }
  }

  return (
    <div className="relative w-full aspect-[320/260] overflow-hidden border-[3px] border-[#2b211a] bg-[#8c694a] shadow-[4px_4px_0_#17110d] select-none">
      <canvas
        ref={canvasRef}
        width={CANVAS_W}
        height={CANVAS_H}
        onClick={handleCanvasClick}
        className="pixel-art block w-full h-full cursor-pointer"
        aria-label="Kanvas kantor pixel-art CurioHouse. Tap karyawan untuk inspeksi."
      />

      {/* Top-Left Studio Plaque */}
      <div className="pointer-events-none absolute top-2 left-2 z-20 bg-[#fdf3dc]/95 border-2 border-[#2b211a] px-2 py-1 flex items-center gap-1.5 shadow-[2px_2px_0_#2b211a]">
        <span
          className="w-2.5 h-2.5 border border-[#2b211a] inline-block"
          style={{ backgroundColor: channel.accentColor }}
        />
        <span className="font-pixel text-[8px] sm:text-[9px] text-[#2b211a]">
          {channel.name.toUpperCase()}
        </span>
      </div>

      {/* Speech Bubbles: show Selected Character + Boss alert without clutter */}
      {ALL_AGENTS.map((id) => {
        const emp = channel.employees[id];
        const isSelected = selectedAgentId === id;
        const isBossWaiting = id === "boss" && emp.state === "waiting_approval";
        if (!isSelected && !isBossWaiting) return null;

        const pos = bubbleCoords[id];
        return (
          <button
            key={id}
            type="button"
            onClick={() => onSelectAgent(id)}
            style={{
              left: `${pos.xPct}%`,
              top: `${pos.yPct}%`,
              zIndex: isSelected ? 35 : 30,
            }}
            className={`absolute -translate-x-1/2 -translate-y-full px-1.5 py-0.5 border-2 border-[#2b211a] text-[9px] sm:text-[10px] font-bold leading-tight whitespace-nowrap max-w-[138px] truncate shadow-[2px_2px_0_rgba(43,33,26,0.85)] cursor-pointer ${
              isBossWaiting
                ? "bg-[#fff4c2] text-[#2b211a]"
                : "bg-[#ffffff] text-[#1d3557]"
            }`}
          >
            {emp.bubbleText}
            <span
              className={`absolute left-1/2 -translate-x-1/2 -bottom-[5px] w-2 h-2 rotate-45 border-r-2 border-b-2 border-[#2b211a] ${
                isBossWaiting ? "bg-[#fff4c2]" : "bg-[#ffffff]"
              }`}
              aria-hidden="true"
            />
          </button>
        );
      })}

      <div className="pointer-events-none absolute bottom-1.5 left-1/2 -translate-x-1/2 z-20 bg-[#2b211a]/85 border border-[#f5e6c8]/70 px-2 py-0.5 text-[9px] font-pixel text-[#fdf3dc] whitespace-nowrap">
        TAP KARYAWAN: {channel.employees[selectedAgentId].name.toUpperCase()}
      </div>
    </div>
  );
}
