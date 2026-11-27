"use client";

import type {
  AgentId,
  ChannelSimulationData,
  EmployeeSnapshot,
} from "@/lib/studio-mock";
import { PixelCharacterSprite } from "@/components/PixelSprites";

interface IsometricOfficeCanvasProps {
  channel: ChannelSimulationData;
  selectedAgentId: AgentId;
  onSelectAgent: (id: AgentId) => void;
}

interface DeskPosition {
  id: AgentId;
  leftPct: number;
  topPct: number;
  zIndex: number;
}

const DESK_LAYOUT: DeskPosition[] = [
  { id: "boss", leftPct: 50, topPct: 24, zIndex: 10 },
  { id: "nolan", leftPct: 24, topPct: 43, zIndex: 20 },
  { id: "tifa", leftPct: 76, topPct: 43, zIndex: 20 },
  { id: "rohan", leftPct: 22, topPct: 65, zIndex: 30 },
  { id: "marika", leftPct: 78, topPct: 65, zIndex: 30 },
  { id: "ekko", leftPct: 35, topPct: 83, zIndex: 40 },
  { id: "evelyn", leftPct: 68, topPct: 83, zIndex: 40 },
];

function DeskPropSvg({ id }: { id: AgentId }) {
  return (
    <svg
      viewBox="0 0 40 20"
      width="74"
      height="37"
      shapeRendering="crispEdges"
      className="pixel-art pointer-events-none"
      aria-hidden="true"
    >
      {/* Base Isometric-feel Pixel Desk */}
      <rect x="4" y="8" width="32" height="6" fill="#a86f3e" />
      <rect x="4" y="7" width="32" height="2" fill="#c98a4b" />
      <rect x="4" y="14" width="32" height="2" fill="#6b4222" />
      <rect x="6" y="16" width="3" height="4" fill="#523219" />
      <rect x="31" y="16" width="3" height="4" fill="#523219" />
      {/* Dark pixel outline */}
      <rect x="3" y="7" width="1" height="9" fill="#2b211a" />
      <rect x="36" y="7" width="1" height="9" fill="#2b211a" />
      <rect x="4" y="6" width="32" height="1" fill="#2b211a" />
      <rect x="4" y="16" width="32" height="1" fill="#2b211a" />

      {/* Role-specific desk props */}
      {id === "boss" ? (
        <>
          <rect x="13" y="1" width="14" height="7" fill="#2b211a" />
          <rect x="14" y="2" width="12" height="5" fill="#3da5d9" />
          <rect x="15" y="3" width="5" height="1" fill="#f7c948" />
          <rect x="18" y="8" width="4" height="1" fill="#2b211a" />
          {/* Gold nameplate */}
          <rect x="28" y="9" width="6" height="3" fill="#f7c948" />
        </>
      ) : null}

      {id === "nolan" ? (
        <>
          {/* Investigation files + blue monitor */}
          <rect x="7" y="4" width="7" height="5" fill="#fdf3dc" />
          <rect x="8" y="5" width="5" height="1" fill="#e0533c" />
          <rect x="18" y="2" width="11" height="6" fill="#1e293b" />
          <rect x="19" y="3" width="9" height="4" fill="#3da5d9" />
          <rect x="30" y="5" width="4" height="4" fill="#e2e8f0" />
        </>
      ) : null}

      {id === "tifa" ? (
        <>
          {/* Script PC + sticky notes + mug */}
          <rect x="12" y="2" width="12" height="6" fill="#2b211a" />
          <rect x="13" y="3" width="10" height="4" fill="#fdf3dc" />
          <rect x="14" y="4" width="6" height="1" fill="#e0533c" />
          <rect x="14" y="6" width="8" height="1" fill="#2b211a" />
          <rect x="27" y="5" width="4" height="4" fill="#f7c948" />
          <rect x="7" y="6" width="3" height="3" fill="#e0533c" />
        </>
      ) : null}

      {id === "rohan" ? (
        <>
          {/* Sketchpad + storyboard frames */}
          <rect x="8" y="3" width="11" height="6" fill="#ffffff" />
          <rect x="9" y="4" width="4" height="4" fill="#3fa35b" />
          <rect x="14" y="4" width="4" height="4" fill="#f7c948" />
          <rect x="22" y="4" width="10" height="5" fill="#fdf3dc" />
          <rect x="23" y="5" width="8" height="1" fill="#2b211a" />
        </>
      ) : null}

      {id === "marika" ? (
        <>
          {/* Audio mixer console + mic */}
          <rect x="9" y="4" width="16" height="5" fill="#1e293b" />
          <rect x="11" y="5" width="2" height="3" fill="#3fa35b" />
          <rect x="15" y="5" width="2" height="3" fill="#f7c948" />
          <rect x="19" y="5" width="2" height="3" fill="#3da5d9" />
          <rect x="22" y="5" width="2" height="3" fill="#e0533c" />
          {/* Boom mic */}
          <rect x="29" y="2" width="3" height="4" fill="#475569" />
          <rect x="30" y="6" width="1" height="3" fill="#2b211a" />
        </>
      ) : null}

      {id === "ekko" ? (
        <>
          {/* Dual monitors with timeline */}
          <rect x="7" y="1" width="12" height="7" fill="#1e293b" />
          <rect x="8" y="2" width="10" height="5" fill="#0f172a" />
          <rect x="9" y="4" width="8" height="1" fill="#e0533c" />
          <rect x="9" y="6" width="5" height="1" fill="#3da5d9" />
          <rect x="21" y="1" width="12" height="7" fill="#1e293b" />
          <rect x="22" y="2" width="10" height="5" fill="#334155" />
          <rect x="24" y="3" width="6" height="3" fill="#f7c948" />
        </>
      ) : null}

      {id === "evelyn" ? (
        <>
          {/* 4 mini social screens: YT red, TT cyan, IG pink, FB blue */}
          <rect x="7" y="2" width="26" height="6" fill="#1e1b2e" />
          <rect x="9" y="3" width="4" height="4" fill="#ef4444" />
          <rect x="15" y="3" width="4" height="4" fill="#22d3ee" />
          <rect x="21" y="3" width="4" height="4" fill="#ec4899" />
          <rect x="27" y="3" width="4" height="4" fill="#3b82f6" />
        </>
      ) : null}
    </svg>
  );
}

function getStateDotColor(state: EmployeeSnapshot["state"]): string {
  switch (state) {
    case "on_fire":
      return "#ff5a1f";
    case "working":
      return "#3da5d9";
    case "waiting_approval":
      return "#f7c948";
    case "done":
      return "#3fa35b";
    case "error":
      return "#e0533c";
    default:
      return "#a89882";
  }
}

export function IsometricOfficeCanvas({
  channel,
  selectedAgentId,
  onSelectAgent,
}: IsometricOfficeCanvasProps) {
  const isNoir = channel.slug === "lunavault";

  return (
    <div className="relative w-full aspect-[4/3] min-h-[340px] sm:min-h-[410px] overflow-hidden border-[3px] border-[#2b211a] bg-[#2b211a] shadow-[inset_0_0_0_2px_#5b4636,4px_4px_0_#17110d] select-none">
      {/* Isometric Studio Room Background SVG */}
      <svg
        viewBox="0 0 640 480"
        preserveAspectRatio="xMidYMid slice"
        shapeRendering="crispEdges"
        className="pixel-art absolute inset-0 w-full h-full"
        aria-hidden="true"
      >
        {/* Outer studio void */}
        <rect width="640" height="480" fill={isNoir ? "#1c1721" : "#2d241c"} />

        {/* Isometric Floor Diamond */}
        <polygon
          points="320,104 616,252 320,460 24,252"
          fill={isNoir ? "#7c6758" : "#d9b27c"}
          stroke="#2b211a"
          strokeWidth="6"
        />

        {/* Floor Wood Grid Lines */}
        <g
          stroke={isNoir ? "#645144" : "#c49860"}
          strokeWidth="2"
          opacity="0.7"
        >
          <line x1="260" y1="134" x2="556" y2="282" />
          <line x1="200" y1="164" x2="496" y2="312" />
          <line x1="140" y1="194" x2="436" y2="342" />
          <line x1="80" y1="224" x2="376" y2="372" />
          <line x1="380" y1="134" x2="84" y2="282" />
          <line x1="440" y1="164" x2="144" y2="312" />
          <line x1="500" y1="194" x2="204" y2="342" />
          <line x1="560" y1="224" x2="264" y2="372" />
        </g>

        {/* Left Isometric Wall */}
        <polygon
          points="24,252 320,104 320,14 24,162"
          fill={isNoir ? "#3a3140" : "#f5e6c8"}
          stroke="#2b211a"
          strokeWidth="5"
        />
        {/* Left Wall Baseboard */}
        <polygon
          points="24,252 320,104 320,90 24,238"
          fill={isNoir ? "#251e29" : "#8b5e34"}
        />

        {/* Right Isometric Wall */}
        <polygon
          points="320,104 616,252 616,162 320,14"
          fill={isNoir ? "#2d2633" : "#ead6b0"}
          stroke="#2b211a"
          strokeWidth="5"
        />
        {/* Right Wall Baseboard */}
        <polygon
          points="320,104 616,252 616,238 320,90"
          fill={isNoir ? "#1e1822" : "#734b28"}
        />

        {/* Left Wall Window (Sky / Noir Night) */}
        <polygon
          points="100,180 200,130 200,72 100,122"
          fill={isNoir ? "#1e293b" : "#7dd3fc"}
          stroke="#2b211a"
          strokeWidth="4"
        />
        {/* Window frame divider */}
        <line
          x1="150"
          y1="97"
          x2="150"
          y2="155"
          stroke="#2b211a"
          strokeWidth="3"
        />
        {isNoir ? (
          <>
            <rect x="122" y="114" width="6" height="6" fill="#f7c948" />
            <rect x="170" y="96" width="4" height="4" fill="#fdf3dc" />
          </>
        ) : (
          <>
            <rect x="116" y="120" width="20" height="6" fill="#ffffff" />
            <rect x="164" y="100" width="22" height="6" fill="#ffffff" />
          </>
        )}

        {/* Right Wall Corkboard / Investigation Board */}
        <polygon
          points="426,120 532,173 532,116 426,63"
          fill="#c98a4b"
          stroke="#2b211a"
          strokeWidth="4"
        />
        {/* Red string & notes on corkboard */}
        <rect x="444" y="88" width="14" height="14" fill="#fdf3dc" />
        <rect x="480" y="106" width="14" height="14" fill="#f7c948" />
        <rect x="504" y="128" width="14" height="14" fill="#fdf3dc" />
        <line
          x1="452"
          y1="95"
          x2="487"
          y2="113"
          stroke="#e0533c"
          strokeWidth="2"
        />
        <line
          x1="487"
          y1="113"
          x2="511"
          y2="135"
          stroke="#e0533c"
          strokeWidth="2"
        />

        {/* Center Studio Banner Plaque */}
        <rect
          x="252"
          y="26"
          width="136"
          height="32"
          fill="#2b211a"
          stroke="#f7c948"
          strokeWidth="3"
        />
        <text
          x="320"
          y="46"
          textAnchor="middle"
          fill="#f7c948"
          fontSize="12"
          fontFamily="monospace"
          fontWeight="bold"
        >
          CURIOHOUSE
        </text>

        {/* Boss Executive Carpet */}
        <polygon
          points="320,124 410,169 320,214 230,169"
          fill={isNoir ? "#7f1d1d" : "#b93829"}
          stroke="#f7c948"
          strokeWidth="3"
        />

        {/* Decorative Pixel Plants in Corners */}
        <g>
          <rect x="50" y="236" width="16" height="14" fill="#b45309" stroke="#2b211a" strokeWidth="2" />
          <rect x="46" y="218" width="24" height="18" fill="#3fa35b" stroke="#2b211a" strokeWidth="2" />
          <rect x="52" y="210" width="12" height="10" fill="#52c46f" />
        </g>
        <g>
          <rect x="574" y="236" width="16" height="14" fill="#b45309" stroke="#2b211a" strokeWidth="2" />
          <rect x="570" y="218" width="24" height="18" fill="#3fa35b" stroke="#2b211a" strokeWidth="2" />
          <rect x="576" y="210" width="12" height="10" fill="#52c46f" />
        </g>
      </svg>

      {/* Channel Style Tag Overlay (Top-Left of Canvas) */}
      <div className="absolute top-2.5 left-2.5 z-50 bg-[#2b211a]/95 border-2 border-[#f5e6c8] px-2 py-1 flex items-center gap-1.5 shadow-[2px_2px_0_#17110d]">
        <span
          className="w-2.5 h-2.5 border border-[#fdf3dc] inline-block"
          style={{ backgroundColor: channel.accentColor }}
        />
        <span className="font-pixel text-[8px] sm:text-[9px] text-[#fdf3dc]">
          {channel.name.toUpperCase()}
        </span>
      </div>

      {/* Live Demo Badge (Top-Right of Canvas) */}
      <div className="absolute top-2.5 right-2.5 z-50 bg-[#fdf3dc] border-2 border-[#2b211a] px-2 py-1 font-pixel text-[8px] text-[#2b211a] shadow-[2px_2px_0_#2b211a]">
        TAP KARAKTER
      </div>

      {/* Interactive Boss + 6 Pixel Employees */}
      {DESK_LAYOUT.map((slot) => {
        const emp = channel.employees[slot.id];
        const isSelected = selectedAgentId === slot.id;
        const showBubble =
          isSelected ||
          emp.state === "on_fire" ||
          emp.state === "waiting_approval";

        return (
          <button
            key={slot.id}
            type="button"
            onClick={() => onSelectAgent(slot.id)}
            style={{
              left: `${slot.leftPct}%`,
              top: `${slot.topPct}%`,
              zIndex: isSelected ? 48 : slot.zIndex,
            }}
            aria-label={`Inspeksi ${emp.name} (${emp.role})`}
            aria-pressed={isSelected}
            className="group absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center cursor-pointer focus-visible:outline-none"
          >
            {/* Floating Kairosoft Speech Bubble */}
            {showBubble ? (
              <div
                className={`mb-1 px-2 py-1 border-2 border-[#2b211a] text-[10px] font-bold leading-tight whitespace-nowrap max-w-[148px] truncate shadow-[2px_2px_0_#2b211a] transition-transform ${
                  emp.state === "waiting_approval"
                    ? "bg-[#f7c948] text-[#2b211a]"
                    : emp.state === "on_fire"
                      ? "bg-[#ffefe6] text-[#9a280a]"
                      : "bg-[#fdf3dc] text-[#2b211a]"
                }`}
              >
                {emp.bubbleText}
              </div>
            ) : null}

            {/* Character + Desk Assembly */}
            <div
              className={`relative flex flex-col items-center p-1 transition-transform group-hover:-translate-y-0.5 ${
                isSelected
                  ? "ring-3 ring-[#f7c948] bg-[#f7c948]/20"
                  : "group-focus-visible:ring-3 group-focus-visible:ring-[#3da5d9]"
              }`}
            >
              <div className="-mb-3 z-10">
                <PixelCharacterSprite
                  id={emp.id}
                  state={emp.state}
                  size={slot.id === "boss" ? 46 : 42}
                />
              </div>
              <DeskPropSvg id={emp.id} />
            </div>

            {/* Crisp Retro Nameplate */}
            <div
              className={`mt-0.5 px-1.5 py-0.5 border-2 border-[#2b211a] flex items-center gap-1 shadow-[2px_2px_0_#2b211a] ${
                isSelected
                  ? "bg-[#f7c948] text-[#2b211a]"
                  : "bg-[#2b211a] text-[#fdf3dc]"
              }`}
            >
              <span
                className="w-2 h-2 border border-[#2b211a] shrink-0"
                style={{ backgroundColor: getStateDotColor(emp.state) }}
              />
              <span className="font-pixel text-[8px] leading-none">
                {emp.id === "boss" ? "BOS" : emp.name}
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );
}
