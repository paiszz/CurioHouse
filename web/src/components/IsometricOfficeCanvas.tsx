"use client";

import { useEffect, useRef, useState } from "react";
import type {
  AgentId,
  ChannelSimulationData,
} from "@/lib/studio-mock";
import {
  CANVAS_H,
  CANVAS_W,
  DESK_ANCHORS,
  ROAM_WAYPOINTS,
  drawCharacter,
  drawDesk,
  drawFloatingStat,
  drawOfficeRoom,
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
  ROAM_WAYPOINTS.vending,
  ROAM_WAYPOINTS.aisleCenter,
  ROAM_WAYPOINTS.lounge,
  ROAM_WAYPOINTS.entrance,
  ROAM_WAYPOINTS.podLeftMid,
  ROAM_WAYPOINTS.podRightMid,
];

const STAT_META: Record<
  AgentId,
  { text: string; color: string; icon: FloatingStat["icon"] }
> = {
  boss: { text: "+1", color: "#f7c948", icon: "idea" },
  nolan: { text: "+3", color: "#3da5d9", icon: "idea" },
  tifa: { text: "+7", color: "#ff5a1f", icon: "fire" },
  rohan: { text: "+2", color: "#3fa35b", icon: "art" },
  marika: { text: "+4", color: "#f7c948", icon: "note" },
  ekko: { text: "+5", color: "#ff7b1a", icon: "render" },
  evelyn: { text: "+2", color: "#c084fc", icon: "heart" },
};

function createInitialBrains(): Record<AgentId, ActorBrain> {
  const result = {} as Record<AgentId, ActorBrain>;
  for (const id of ALL_AGENTS) {
    const a = DESK_ANCHORS[id];
    result[id] = {
      x: a.seatX,
      y: a.seatY,
      facing: a.seatFacing,
      waypoints: [],
      pauseTicks: 18 + Math.floor(Math.random() * 40),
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
      const a = DESK_ANCHORS[id];
      init[id] = {
        xPct: (a.seatX / CANVAS_W) * 100,
        yPct: ((a.seatY - 26) / CANVAS_H) * 100,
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

  // Trigger handoff walk whenever CEO approves / requests revision / starts mission
  useEffect(() => {
    if (!handoffSignal) return;
    const fromBrain = brainsRef.current[handoffSignal.from];
    const fromSeat = DESK_ANCHORS[handoffSignal.from];
    const targetSeat = DESK_ANCHORS[handoffSignal.to];
    if (!fromBrain || !fromSeat || !targetSeat) return;

    const visitPoint: Point2D =
      handoffSignal.to === "boss"
        ? ROAM_WAYPOINTS.bossFront
        : {
            x: Math.max(32, Math.min(288, targetSeat.seatX - 18)),
            y: Math.max(106, Math.min(224, targetSeat.seatY + 10)),
          };

    fromBrain.carryingIcon = handoffSignal.icon;
    fromBrain.pauseTicks = 0;
    fromBrain.waypoints = [
      ROAM_WAYPOINTS.aisleCenter,
      visitPoint,
      { x: fromSeat.seatX, y: fromSeat.seatY },
    ];
  }, [handoffSignal]);

  // Stepped Kairosoft ~10 FPS animation loop
  useEffect(() => {
    let rafId = 0;
    let lastTime = 0;
    let tick = 0;
    const STEP_MS = 105; // crisp retro pixel-step feel

    const stepSimulation = () => {
      tick += 1;
      const currentChannel = channelRef.current;
      const brains = brainsRef.current;

      // 1. Update each character's movement & roaming AI
      for (const id of ALL_AGENTS) {
        const brain = brains[id];
        const anchor = DESK_ANCHORS[id];
        const emp = currentChannel.employees[id];

        if (brain.waypoints.length > 0) {
          const target = brain.waypoints[0];
          const dx = target.x - brain.x;
          const dy = target.y - brain.y;
          const dist = Math.hypot(dx, dy);
          const speed = 3.2;

          if (dist <= speed) {
            brain.x = target.x;
            brain.y = target.y;
            brain.waypoints.shift();

            // Arrived back at seat
            if (brain.waypoints.length === 0) {
              brain.facing = anchor.seatFacing;
              brain.carryingIcon = null;
              brain.pauseTicks = 35 + Math.floor(Math.random() * 55);
            } else if (brain.waypoints.length === 1) {
              // Brief pause at destination (vending machine / sofa / teammate)
              brain.pauseTicks = 16;
            }
          } else {
            if (brain.pauseTicks > 0) {
              brain.pauseTicks -= 1;
            } else {
              brain.x += (dx / dist) * speed;
              brain.y += (dy / dist) * speed;
              if (Math.abs(dx) > 0.4) {
                brain.facing = dx > 0 ? 1 : -1;
              }
            }
          }
        } else {
          // Seated at desk: occasionally roam if idle/done (except Boss who stays at executive desk)
          if (id !== "boss" && (emp.state === "idle" || emp.state === "done")) {
            brain.pauseTicks -= 1;
            if (brain.pauseTicks <= 0) {
              const spot =
                ROAM_SPOTS[Math.floor(Math.random() * ROAM_SPOTS.length)];
              brain.waypoints = [
                spot,
                { x: anchor.seatX, y: anchor.seatY },
              ];
              brain.pauseTicks = 0;
            }
          } else {
            // Working / On Fire: stay at desk and periodically emit Kairosoft +stat popups!
            if (
              (emp.state === "working" || emp.state === "on_fire") &&
              tick % (emp.state === "on_fire" ? 14 : 26) ===
                (ALL_AGENTS.indexOf(id) * 3) % 14
            ) {
              const meta = STAT_META[id];
              statsRef.current.push({
                id: nextStatIdRef.current++,
                x: brain.x + (Math.random() * 12 - 6),
                y: brain.y - 24,
                text: meta.text,
                color: meta.color,
                icon: meta.icon,
                age: 0,
              });
            }
          }
        }
      }

      // 2. Advance floating Kairosoft stat popups
      statsRef.current = statsRef.current
        .map((s) => ({ ...s, age: s.age + 0.055 }))
        .filter((s) => s.age < 1);

      // 3. Render full 320x260 pixel-art scene to canvas
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (ctx) {
        ctx.imageSmoothingEnabled = false;
        drawOfficeRoom(ctx, currentChannel.slug, tick);

        // Depth-sort desks and characters by Y so overlapping looks authentic!
        type RenderItem = {
          y: number;
          draw: () => void;
        };
        const queue: RenderItem[] = [];

        for (const id of ALL_AGENTS) {
          const anchor = DESK_ANCHORS[id];
          const emp = currentChannel.employees[id];
          const brain = brains[id];

          queue.push({
            y: anchor.seatY + (anchor.deskType === "counter" ? 14 : 4),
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
            y: brain.y + 1,
            draw: () =>
              drawCharacter(ctx, actor, selectedRef.current === id, tick),
          });
        }

        queue.sort((a, b) => a.y - b.y);
        for (const item of queue) {
          item.draw();
        }

        // Draw floating +stat popups on top
        for (const stat of statsRef.current) {
          drawFloatingStat(ctx, stat);
        }
      }

      // 4. Sync speech bubble coordinates every 3 ticks (~3.3 Hz) for smooth DOM bubbles
      if (tick % 3 === 0) {
        const nextCoords = {} as Record<AgentId, { xPct: number; yPct: number }>;
        for (const id of ALL_AGENTS) {
          const b = brains[id];
          nextCoords[id] = {
            xPct: Math.max(14, Math.min(86, (b.x / CANVAS_W) * 100)),
            yPct: Math.max(8, Math.min(88, ((b.y - 28) / CANVAS_H) * 100)),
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

    // Draw initial frame immediately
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
    let closestDist = 28; // generous tap radius in native 320x260 pixels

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
      {/* Crisp Pixel-Art Game Canvas */}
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

      {/* Crisp Kairosoft White Speech Bubbles synced to live character positions */}
      {ALL_AGENTS.map((id) => {
        const emp = channel.employees[id];
        const isSelected = selectedAgentId === id;
        const showBubble =
          isSelected ||
          emp.state === "on_fire" ||
          emp.state === "waiting_approval";
        if (!showBubble) return null;

        const pos = bubbleCoords[id];
        return (
          <button
            key={id}
            type="button"
            onClick={() => onSelectAgent(id)}
            style={{
              left: `${pos.xPct}%`,
              top: `${pos.yPct}%`,
            }}
            className={`absolute -translate-x-1/2 -translate-y-full z-30 px-2 py-0.5 border-2 border-[#2b211a] text-[10px] sm:text-[11px] font-bold leading-tight whitespace-nowrap max-w-[165px] truncate shadow-[2px_2px_0_rgba(43,33,26,0.85)] cursor-pointer ${
              emp.state === "waiting_approval"
                ? "bg-[#fff4c2] text-[#2b211a]"
                : "bg-[#ffffff] text-[#1d3557]"
            }`}
          >
            {emp.bubbleText}
          </button>
        );
      })}

      {/* Bottom-Right Subtle Roster Hint Bar for Quick Tap on Mobile */}
      <div className="pointer-events-none absolute bottom-1.5 left-1/2 -translate-x-1/2 z-20 bg-[#2b211a]/85 border border-[#f5e6c8]/70 px-2 py-0.5 text-[9px] font-pixel text-[#fdf3dc] whitespace-nowrap">
        TAP KARYAWAN: {channel.employees[selectedAgentId].name.toUpperCase()}
      </div>
    </div>
  );
}
