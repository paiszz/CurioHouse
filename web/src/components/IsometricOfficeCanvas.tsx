"use client";

import { useEffect, useRef, useState } from "react";
import type { AgentId, ChannelSimulationData } from "@/lib/studio-mock";
import {
  CREATIVE_DESK_ANCHORS,
  CREATIVE_ROAM_WAYPOINTS,
  OFFICE_LOGICAL_H,
  OFFICE_LOGICAL_W,
  configureHiDpiCanvas,
  createStaticOfficeCache,
  drawCreativeChair,
  drawCreativeDesk,
  officeIsoToScreen,
  officeLogicalToPercent,
  renderDepthSortedScene,
  screenToOfficeLogical,
  type DepthSortableItem,
  type Point2D,
} from "@/lib/creative-office-renderer";
import {
  drawCreativeCharacter,
  drawCreativeFloatingStat,
  drawCreativeNameplate,
  type CreativeFloatingStat,
  type CreativeLiveActor,
} from "@/lib/creative-character-sprites";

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
  CREATIVE_ROAM_WAYPOINTS.coffeeCorner,
  CREATIVE_ROAM_WAYPOINTS.aisleCenter,
  CREATIVE_ROAM_WAYPOINTS.loungeFront,
  CREATIVE_ROAM_WAYPOINTS.lobbyCenter,
  CREATIVE_ROAM_WAYPOINTS.lowerAisle,
];

const STAT_META: Record<AgentId, { text: string; color: string }> = {
  boss: { text: "+1", color: "#E6B84C" },
  nolan: { text: "+3", color: "#4E7EA8" },
  tifa: { text: "+7", color: "#C85A53" },
  rohan: { text: "+2", color: "#4F9A6A" },
  marika: { text: "+4", color: "#E6B84C" },
  ekko: { text: "+5", color: "#C85A53" },
  evelyn: { text: "+2", color: "#4E7EA8" },
};

function getSeatScreen(id: AgentId): Point2D {
  const a = CREATIVE_DESK_ANCHORS[id];
  return officeIsoToScreen(a.seatU, a.seatV);
}

function getDeskScreen(id: AgentId): Point2D {
  const a = CREATIVE_DESK_ANCHORS[id];
  return officeIsoToScreen(a.deskU, a.deskV);
}

function createInitialBrains(): Record<AgentId, ActorBrain> {
  const result = {} as Record<AgentId, ActorBrain>;
  for (const id of ALL_AGENTS) {
    const a = CREATIVE_DESK_ANCHORS[id];
    const seat = getSeatScreen(id);
    result[id] = {
      x: seat.x,
      y: seat.y,
      facing: a.seatFacing,
      waypoints: [],
      pauseTicks: 30 + Math.floor(Math.random() * 50),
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
  const cacheRef = useRef(createStaticOfficeCache());
  const dprRef = useRef(1);
  const brainsRef = useRef<Record<AgentId, ActorBrain>>(createInitialBrains());
  const statsRef = useRef<CreativeFloatingStat[]>([]);
  const nextStatIdRef = useRef(1);
  const channelRef = useRef(channel);
  const selectedRef = useRef(selectedAgentId);

  const [bubbleCoords, setBubbleCoords] = useState<
    Record<AgentId, { xPct: number; yPct: number }>
  >(() => {
    const init = {} as Record<AgentId, { xPct: number; yPct: number }>;
    for (const id of ALL_AGENTS) {
      const seat = getSeatScreen(id);
      init[id] = officeLogicalToPercent(seat.x, seat.y - 60);
    }
    return init;
  });

  useEffect(() => {
    channelRef.current = channel;
  }, [channel]);

  useEffect(() => {
    selectedRef.current = selectedAgentId;
  }, [selectedAgentId]);

  // Trigger handoff walk when CEO approves / requests revision / starts mission
  useEffect(() => {
    if (!handoffSignal) return;
    const fromBrain = brainsRef.current[handoffSignal.from];
    const fromSeat = getSeatScreen(handoffSignal.from);
    if (!fromBrain) return;

    const visitPoint: Point2D =
      handoffSignal.to === "boss"
        ? CREATIVE_ROAM_WAYPOINTS.bossFront
        : handoffSignal.to === "tifa" || handoffSignal.to === "nolan"
          ? CREATIVE_ROAM_WAYPOINTS.aisleCenter
          : CREATIVE_ROAM_WAYPOINTS.lowerAisle;

    fromBrain.carryingIcon = handoffSignal.icon;
    fromBrain.pauseTicks = 0;
    fromBrain.waypoints = [
      CREATIVE_ROAM_WAYPOINTS.aisleCenter,
      visitPoint,
      { x: fromSeat.x, y: fromSeat.y },
    ];
  }, [handoffSignal]);

  // Single stepped animation loop with HiDPI backing store, offscreen cache & visibility pause
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const syncCanvasDpr = () => {
      const nextDpr =
        typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      const surface = configureHiDpiCanvas(canvas, nextDpr);
      if (dprRef.current !== surface.dpr) {
        dprRef.current = surface.dpr;
        cacheRef.current.invalidate();
      }
    };

    syncCanvasDpr();
    window.addEventListener("resize", syncCanvasDpr);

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
        const anchor = CREATIVE_DESK_ANCHORS[id];
        const seat = getSeatScreen(id);
        const emp = currentChannel.employees[id];

        // If employee becomes actively working/on_fire/waiting_approval, return directly to desk
        const mustSitAtDesk =
          emp.state === "working" ||
          emp.state === "on_fire" ||
          emp.state === "waiting_approval" ||
          emp.state === "error";

        if (mustSitAtDesk && brain.waypoints.length > 1 && !brain.carryingIcon) {
          brain.waypoints = [{ x: seat.x, y: seat.y }];
          brain.pauseTicks = 0;
        }

        if (brain.waypoints.length > 0) {
          const target = brain.waypoints[0];
          const dx = target.x - brain.x;
          const dy = target.y - brain.y;
          const dist = Math.hypot(dx, dy);
          const speed = 5.6; // scaled cleanly for 640x520 logical space

          if (dist <= speed) {
            brain.x = target.x;
            brain.y = target.y;
            brain.waypoints.shift();

            if (brain.waypoints.length === 0) {
              brain.facing = anchor.seatFacing;
              brain.carryingIcon = null;
              brain.pauseTicks = 48 + Math.floor(Math.random() * 64);
            } else if (brain.waypoints.length === 1) {
              brain.pauseTicks = 18;
            }
          } else if (brain.pauseTicks > 0) {
            brain.pauseTicks -= 1;
          } else {
            brain.x += (dx / dist) * speed;
            brain.y += (dy / dist) * speed;
            if (Math.abs(dx) > 0.6) {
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
              CREATIVE_ROAM_WAYPOINTS.aisleCenter,
              spot,
              CREATIVE_ROAM_WAYPOINTS.aisleCenter,
              { x: seat.x, y: seat.y },
            ];
            brain.pauseTicks = 0;
          }
        } else if (
          (emp.state === "working" || emp.state === "on_fire") &&
          tick % (emp.state === "on_fire" ? 18 : 30) ===
            (ALL_AGENTS.indexOf(id) * 3) % 18
        ) {
          const meta = STAT_META[id];
          statsRef.current.push({
            id: nextStatIdRef.current++,
            x: brain.x + (Math.random() * 18 - 9),
            y: brain.y - 46,
            text: meta.text,
            color: meta.color,
            age: 0,
          });
        }
      }

      statsRef.current = statsRef.current
        .map((s) => ({ ...s, age: s.age + 0.055 }))
        .filter((s) => s.age < 1);

      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.imageSmoothingEnabled = false;
        cacheRef.current.drawCachedRoom(ctx, currentChannel.slug, dprRef.current);

        const queue: DepthSortableItem[] = [];

        for (const id of ALL_AGENTS) {
          const anchor = CREATIVE_DESK_ANCHORS[id];
          const emp = currentChannel.employees[id];
          const brain = brains[id];
          const seatPt = getSeatScreen(id);
          const deskPt = getDeskScreen(id);

          queue.push({
            y: seatPt.y - 2,
            draw: () => drawCreativeChair(ctx, anchor, currentChannel.slug),
          });

          queue.push({
            y: deskPt.y + 8,
            draw: () =>
              drawCreativeDesk(
                ctx,
                anchor,
                currentChannel.slug,
                emp.state,
                tick
              ),
          });

          const actor: CreativeLiveActor = {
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
              drawCreativeCharacter(
                ctx,
                actor,
                currentChannel.slug,
                selectedRef.current === id,
                tick
              ),
          });
        }

        renderDepthSortedScene(queue);

        for (const id of ALL_AGENTS) {
          const brain = brains[id];
          const anchor = CREATIVE_DESK_ANCHORS[id];
          const emp = currentChannel.employees[id];
          drawCreativeNameplate(
            ctx,
            brain.x,
            brain.y,
            anchor.shortLabel,
            emp.state,
            currentChannel.slug,
            selectedRef.current === id
          );
        }

        for (const stat of statsRef.current) {
          drawCreativeFloatingStat(ctx, stat);
        }
      }

      if (tick % 3 === 0) {
        const nextCoords = {} as Record<AgentId, { xPct: number; yPct: number }>;
        for (const id of ALL_AGENTS) {
          const b = brains[id];
          const emp = currentChannel.employees[id];
          const extraTop =
            emp.state === "waiting_approval"
              ? 74
              : emp.state === "on_fire"
                ? 68
                : 54;
          const pos = officeLogicalToPercent(b.x, b.y - extraTop);
          nextCoords[id] = {
            xPct: Math.max(15, Math.min(85, pos.xPct)),
            yPct: Math.max(11, Math.min(86, pos.yPct)),
          };
        }
        setBubbleCoords(nextCoords);
      }
    };

    const loop = (now: number) => {
      if (!document.hidden && now - lastTime >= STEP_MS) {
        lastTime = now;
        stepSimulation();
      }
      rafId = window.requestAnimationFrame(loop);
    };

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        lastTime = performance.now();
        stepSimulation();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    stepSimulation();
    rafId = window.requestAnimationFrame(loop);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", syncCanvasDpr);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  function handleCanvasClick(event: React.MouseEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const { x: cx, y: cy } = screenToOfficeLogical(
      event.clientX,
      event.clientY,
      rect
    );

    let closestId: AgentId | null = null;
    let closestDist = 54; // generous DPR-independent tap radius in 640x520 logical space

    for (const id of ALL_AGENTS) {
      const b = brainsRef.current[id];
      const dist = Math.hypot(cx - b.x, cy - (b.y - 20));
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
    <div className="relative w-full aspect-[640/520] overflow-hidden border-[3px] border-[#2b211a] bg-[#1e1f24] shadow-[4px_4px_0_#17110d] select-none">
      <canvas
        ref={canvasRef}
        width={OFFICE_LOGICAL_W}
        height={OFFICE_LOGICAL_H}
        onClick={handleCanvasClick}
        className="pixel-art block w-full h-full cursor-pointer"
        aria-label="Kanvas kantor Modern Isometric Creative Office CurioHouse. Tap karyawan untuk inspeksi."
      />

      {/* Top-Left Studio Plaque */}
      <div className="pointer-events-none absolute top-2 left-2 z-20 bg-[#f6f1e7]/95 border-2 border-[#2b2d34] px-2 py-1 flex items-center gap-1.5 shadow-[2px_2px_0_#1e1f24]">
        <span
          className="w-2.5 h-2.5 border border-[#2b2d34] inline-block"
          style={{ backgroundColor: channel.accentColor }}
        />
        <span className="font-pixel text-[8px] sm:text-[9px] text-[#1e1f24]">
          {channel.name.toUpperCase()}
        </span>
      </div>

      {/* Speech Bubbles: Selected Character + Boss Approval Alert without clipping */}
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
            className={`absolute -translate-x-1/2 -translate-y-full px-2 py-0.5 border-2 border-[#2b2d34] text-[10px] sm:text-[11px] font-semibold leading-tight whitespace-nowrap max-w-[160px] truncate shadow-[2px_2px_0_rgba(30,31,36,0.85)] cursor-pointer ${
              isBossWaiting
                ? "bg-[#fcf3d9] text-[#1e1f24]"
                : "bg-[#fffdfa] text-[#1e1f24]"
            }`}
          >
            {emp.bubbleText}
            <span
              className={`absolute left-1/2 -translate-x-1/2 -bottom-[5px] w-2 h-2 rotate-45 border-r-2 border-b-2 border-[#2b2d34] ${
                isBossWaiting ? "bg-[#fcf3d9]" : "bg-[#fffdfa]"
              }`}
              aria-hidden="true"
            />
          </button>
        );
      })}

      <div className="pointer-events-none absolute bottom-1.5 left-1/2 -translate-x-1/2 z-20 bg-[#1e1f24]/90 border border-[#f6f1e7]/50 px-2.5 py-0.5 text-[9px] font-pixel text-[#f6f1e7] whitespace-nowrap">
        TAP KARYAWAN: {channel.employees[selectedAgentId].name.toUpperCase()}
      </div>
    </div>
  );
}
