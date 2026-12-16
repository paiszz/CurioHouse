/**
 * Lightweight 2.5D Comic-Outlined Guard Post Stage (`DistriklolMultiCharPrototype` — Increment 2).
 *
 * Pure layered SVG background (0 MB WebGL VRAM, crisp comic outlines `#111827`)
 * matching `GuardPostEnv.tsx` landmarks:
 * - Layer 0 (0.25× parallax): Sky gradient, soft clouds, complex perimeter wall, trees.
 * - Layer 1 (0.55× parallax): Blue-roofed Pos Satpam booth + `"POS SATPAM"` sign +
 *   yellow pivot housing + red-and-white boom barrier gate (`portalRattleDeg`).
 * - Layer 2 (1.0× parallax): Perspective asphalt road, center dashes, orange traffic cones.
 */

import React from "react";

export type GuardPostStage25DProps = {
  cameraPanX: number;
  cameraPanY: number;
  cameraScale: number;
  portalRattleDeg: number;
};

const BARRIER_STRIPES = [0, 1, 2, 3, 4, 5, 6, 7] as const;

export const GuardPostStage25D: React.FC<GuardPostStage25DProps> = ({
  cameraPanX,
  cameraPanY,
  cameraScale,
  portalRattleDeg,
}) => {
  const farX = cameraPanX * 0.25;
  const farY = cameraPanY * 0.25;
  const midX = cameraPanX * 0.55;
  const midY = cameraPanY * 0.55;
  const nearX = cameraPanX;
  const nearY = cameraPanY;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 1080 1920"
      width={1080}
      height={1920}
      role="img"
      aria-label="Pos Satpam Komplek Distriklol 2.5D"
      style={{
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
      }}
    >
      <defs>
        <linearGradient id="distrikSkyGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#7DD3FC" />
          <stop offset="55%" stopColor="#CBEAFE" />
          <stop offset="100%" stopColor="#F0F9FF" />
        </linearGradient>
        <linearGradient id="distrikRoadGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#6B7280" />
          <stop offset="48%" stopColor="#5B6370" />
          <stop offset="100%" stopColor="#3F4754" />
        </linearGradient>
      </defs>

      {/* Sky base */}
      <rect x={0} y={0} width={1080} height={1920} fill="url(#distrikSkyGrad)" />

      {/* Master 2.5D camera zoom centered on upper-mid stage (540, 1020) */}
      <g
        transform={`translate(540 1020) scale(${cameraScale}) translate(-540 -1020)`}
      >
        {/* === LAYER 0: FAR SKY CLOUDS, COMPLEX WALL & TREES (0.25× parallax) === */}
        <g transform={`translate(${farX} ${farY})`}>
          {/* Soft stylized clouds */}
          <g fill="#FFFFFF" opacity={0.86}>
            <ellipse cx={210} cy={290} rx={110} ry={38} />
            <ellipse cx={270} cy={272} rx={76} ry={34} />
            <ellipse cx={830} cy={350} rx={125} ry={40} />
            <ellipse cx={770} cy={334} rx={72} ry={32} />
          </g>

          {/* Distant complex houses silhouettes (subtle depth cues) */}
          <g opacity={0.92}>
            <rect
              x={-40}
              y={740}
              width={230}
              height={290}
              fill="#E7E5E4"
              stroke="#111827"
              strokeWidth={5}
            />
            <polygon
              points="-58,742 75,650 208,742"
              fill="#B45309"
              stroke="#111827"
              strokeWidth={5}
              strokeLinejoin="round"
            />
            <rect
              x={38}
              y={786}
              width={64}
              height={58}
              rx={6}
              fill="#334155"
              stroke="#111827"
              strokeWidth={4}
            />
          </g>

          {/* Complex perimeter wall */}
          <rect
            x={-90}
            y={860}
            width={1260}
            height={210}
            fill="#D6D3CD"
            stroke="#111827"
            strokeWidth={6}
          />
          {/* Wall cap molding */}
          <rect
            x={-90}
            y={852}
            width={1260}
            height={22}
            fill="#E7E5E4"
            stroke="#111827"
            strokeWidth={5}
          />

          {/* Stylized low-poly / comic trees behind perimeter wall */}
          <g>
            <rect
              x={326}
              y={760}
              width={28}
              height={120}
              fill="#7C5438"
              stroke="#111827"
              strokeWidth={5}
            />
            <circle
              cx={340}
              cy={718}
              r={72}
              fill="#4F9A6A"
              stroke="#111827"
              strokeWidth={6}
            />
            <circle
              cx={296}
              cy={746}
              r={48}
              fill="#3E8256"
              stroke="#111827"
              strokeWidth={5}
            />
          </g>
          <g>
            <rect
              x={950}
              y={720}
              width={32}
              height={155}
              fill="#7C5438"
              stroke="#111827"
              strokeWidth={5}
            />
            <circle
              cx={966}
              cy={672}
              r={84}
              fill="#4F9A6A"
              stroke="#111827"
              strokeWidth={6}
            />
          </g>
        </g>

        {/* === LAYER 2 BASE: SIDEWALK & PERSPECTIVE ASPHALT ROAD (1.0× parallax) === */}
        <g transform={`translate(${nearX} ${nearY})`}>
          {/* Concrete sidewalk curb strip */}
          <rect
            x={-120}
            y={1048}
            width={1320}
            height={52}
            fill="#CBD5E1"
            stroke="#111827"
            strokeWidth={5}
          />
          {/* Asphalt road surface */}
          <rect
            x={-120}
            y={1096}
            width={1320}
            height={900}
            fill="url(#distrikRoadGrad)"
          />
          {/* Road curb top line */}
          <line
            x1={-120}
            y1={1096}
            x2={1200}
            y2={1096}
            stroke="#111827"
            strokeWidth={6}
          />
          {/* Perspective road center dashes */}
          <polygon points="528,1135 552,1135 558,1215 522,1215" fill="#F8FAFC" opacity={0.85} />
          <polygon points="518,1270 562,1270 572,1385 508,1385" fill="#F8FAFC" opacity={0.78} />
          <polygon points="502,1465 578,1465 594,1625 486,1625" fill="#F8FAFC" opacity={0.55} />
        </g>

        {/* === LAYER 1: POS SATPAM BOOTH & ANIMATABLE PORTAL BARRIER (0.55× parallax) === */}
        <g transform={`translate(${midX} ${midY})`}>
          {/* Pos Satpam (Right-Midground) */}
          <g>
            {/* Booth cream body */}
            <rect
              x={692}
              y={762}
              width={296}
              height={328}
              rx={8}
              fill="#F4F1EA"
              stroke="#111827"
              strokeWidth={7}
            />
            {/* Lower blue stripe matching GuardPostEnv */}
            <rect
              x={695}
              y={974}
              width={290}
              height={113}
              fill="#1D4ED8"
              stroke="#111827"
              strokeWidth={6}
            />
            {/* Open security window */}
            <rect
              x={734}
              y={822}
              width={212}
              height={118}
              rx={8}
              fill="#1E293B"
              stroke="#111827"
              strokeWidth={6}
            />
            {/* Subtle window glass shine */}
            <line
              x1={756}
              y1={840}
              x2={796}
              y2={920}
              stroke="#94A3B8"
              strokeWidth={6}
              strokeLinecap="round"
              opacity={0.35}
            />
            {/* Slanted Blue Security Roof */}
            <polygon
              points="660,768 1018,744 1002,714 676,736"
              fill="#2563EB"
              stroke="#111827"
              strokeWidth={7}
              strokeLinejoin="round"
            />
            {/* Signboard "POS SATPAM" */}
            <rect
              x={738}
              y={766}
              width={204}
              height={40}
              rx={6}
              fill="#1E3A8A"
              stroke="#111827"
              strokeWidth={5}
            />
            <text
              x={840}
              y={793}
              textAnchor="middle"
              fill="#FACC15"
              fontFamily="sans-serif"
              fontSize={22}
              fontWeight={900}
              letterSpacing={1.5}
            >
              POS SATPAM
            </text>
          </g>

          {/* Yellow Mechanical Pivot Housing (Left side of road) */}
          <rect
            x={42}
            y={940}
            width={76}
            height={158}
            rx={10}
            fill="#E6B84C"
            stroke="#111827"
            strokeWidth={7}
          />
          <circle
            cx={80}
            cy={986}
            r={16}
            fill="#1F2937"
            stroke="#111827"
            strokeWidth={5}
          />

          {/* Animatable Red-and-White Boom Barrier Arm (Portal) */}
          <g transform={`rotate(${portalRattleDeg} 80 986)`}>
            {BARRIER_STRIPES.map((idx) => (
              <rect
                key={`stripe-${idx}`}
                x={86 + idx * 72}
                y={974}
                width={72}
                height={24}
                fill={idx % 2 === 0 ? "#DC2626" : "#F8FAFC"}
                stroke="#111827"
                strokeWidth={5}
              />
            ))}
            {/* Barrier counterweight cap */}
            <circle
              cx={80}
              cy={986}
              r={10}
              fill="#FACC15"
              stroke="#111827"
              strokeWidth={4}
            />
          </g>
        </g>

        {/* === FOREGROUND ACCENT PROPS: ORANGE TRAFFIC CONES (1.0× parallax) === */}
        <g transform={`translate(${nearX} ${nearY})`}>
          {/* Left foreground cone (far left edge, clear of galon) */}
          <g transform="translate(36 1230)">
            <ellipse cx={30} cy={88} rx={32} ry={8} fill="#0F172A" opacity={0.28} />
            <rect
              x={4}
              y={74}
              width={52}
              height={14}
              rx={4}
              fill="#EA580C"
              stroke="#111827"
              strokeWidth={5}
            />
            <polygon
              points="12,74 30,10 48,74"
              fill="#F97316"
              stroke="#111827"
              strokeWidth={5}
              strokeLinejoin="round"
            />
            <polygon points="21,44 39,44 42,56 18,56" fill="#F8FAFC" />
          </g>
          {/* Right foreground cone (far right edge, clear of Pak Kumis) */}
          <g transform="translate(972 1220)">
            <ellipse cx={30} cy={88} rx={32} ry={8} fill="#0F172A" opacity={0.28} />
            <rect
              x={4}
              y={74}
              width={52}
              height={14}
              rx={4}
              fill="#EA580C"
              stroke="#111827"
              strokeWidth={5}
            />
            <polygon
              points="12,74 30,10 48,74"
              fill="#F97316"
              stroke="#111827"
              strokeWidth={5}
              strokeLinejoin="round"
            />
            <polygon points="21,44 39,44 42,56 18,56" fill="#F8FAFC" />
          </g>
        </g>
      </g>
    </svg>
  );
};
