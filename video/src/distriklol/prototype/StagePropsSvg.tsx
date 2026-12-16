/**
 * Reusable Comic-Outlined Props for `DistriklolMultiCharPrototype` (Increment 2).
 *
 * Matches Distriklol's exact thick `#111827` comic outline aesthetic:
 * - `WaterGallonPropSvg`: 19L Indonesian blue water gallon (`galon air`).
 * - `ClipboardPropSvg`: Pak Kumis's wooden evaluation board (`papan nilai`).
 */

import React from "react";

export type WaterGallonPropSvgProps = {
  width?: number;
  height?: number;
  tiltDeg?: number;
  bounceY?: number;
};

/**
 * Iconic Indonesian 19L translucent blue water gallon with water line,
 * molded grip ribs, blue cap, specular highlight, and grounded shadow.
 */
export const WaterGallonPropSvg: React.FC<WaterGallonPropSvgProps> = ({
  width = 128,
  height = 176,
  tiltDeg = 0,
  bounceY = 0,
}) => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 160 220"
      width={width}
      height={height}
      role="img"
      aria-label="Galon Air Distriklol"
      style={{ overflow: "visible" }}
    >
      {/* Independent grounded contact shadow */}
      <ellipse cx={80} cy={204} rx={52} ry={11} fill="#0F172A" opacity={0.28} />

      <g
        transform={`translate(0 ${bounceY}) rotate(${tiltDeg} 80 198)`}
      >
        {/* Neck & Blue Seal Cap */}
        <rect
          x={63}
          y={20}
          width={34}
          height={24}
          rx={6}
          fill="#0284C7"
          stroke="#111827"
          strokeWidth={6}
        />
        <rect
          x={58}
          y={12}
          width={44}
          height={14}
          rx={6}
          fill="#1D4ED8"
          stroke="#111827"
          strokeWidth={6}
        />

        {/* Gallon Main Body (Light Blue Translucent Plastic) */}
        <path
          d="M62 44 L36 74 Q26 86 26 102 L26 184 Q26 198 42 198 L118 198 Q134 198 134 184 L134 102 Q134 86 124 74 L98 44 Z"
          fill="#BAE6FD"
          stroke="#111827"
          strokeWidth={7}
          strokeLinejoin="round"
        />

        {/* Inner Water Volume */}
        <path
          d="M31 106 Q56 98 80 105 Q104 112 129 104 L129 182 Q129 193 116 193 L44 193 Q31 193 31 182 Z"
          fill="#38BDF8"
          opacity={0.78}
        />

        {/* Structural Horizontal Ribs */}
        <line
          x1={32}
          y1={126}
          x2={128}
          y2={126}
          stroke="#0284C7"
          strokeWidth={4.5}
          opacity={0.65}
        />
        <line
          x1={32}
          y1={154}
          x2={128}
          y2={154}
          stroke="#0284C7"
          strokeWidth={4.5}
          opacity={0.65}
        />

        {/* Glossy Highlight Reflection */}
        <path
          d="M46 86 Q40 100 40 120 L40 170"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth={7}
          strokeLinecap="round"
          opacity={0.8}
        />

        {/* Re-stroke clean outer silhouette */}
        <path
          d="M62 44 L36 74 Q26 86 26 102 L26 184 Q26 198 42 198 L118 198 Q134 198 134 184 L134 102 Q134 86 124 74 L98 44 Z"
          fill="none"
          stroke="#111827"
          strokeWidth={7}
          strokeLinejoin="round"
        />
      </g>
    </svg>
  );
};

export type ClipboardPropSvgProps = {
  /** Local SVG transform inside Pak Kumis's hand coordinate frame. */
  x?: number;
  y?: number;
  rotateDeg?: number;
  scale?: number;
};

/**
 * Pak Kumis's evaluation clipboard (`papan nilai`), designed to mount inside
 * his SVG hand `<g>` so it moves naturally with forearm gestures.
 */
export const ClipboardPropGroup: React.FC<ClipboardPropSvgProps> = ({
  x = 0,
  y = 0,
  rotateDeg = 0,
  scale = 1,
}) => {
  return (
    <g
      transform={`translate(${x} ${y}) rotate(${rotateDeg}) scale(${scale})`}
      aria-label="Clipboard Papan Nilai"
    >
      {/* Wooden board */}
      <rect
        x={-44}
        y={-64}
        width={88}
        height={118}
        rx={12}
        fill="#B45309"
        stroke="#111827"
        strokeWidth={6}
      />
      {/* White rubric paper */}
      <rect
        x={-34}
        y={-48}
        width={68}
        height={90}
        rx={5}
        fill="#F8FAFC"
        stroke="#111827"
        strokeWidth={4}
      />
      {/* Metal clip */}
      <rect
        x={-20}
        y={-72}
        width={40}
        height={20}
        rx={6}
        fill="#94A3B8"
        stroke="#111827"
        strokeWidth={5}
      />
      {/* Rubric lines & red grade mark */}
      <line
        x1={-22}
        y1={-26}
        x2={18}
        y2={-26}
        stroke="#475569"
        strokeWidth={4.5}
        strokeLinecap="round"
      />
      <line
        x1={-22}
        y1={-10}
        x2={14}
        y2={-10}
        stroke="#475569"
        strokeWidth={4.5}
        strokeLinecap="round"
      />
      <line
        x1={-22}
        y1={6}
        x2={20}
        y2={6}
        stroke="#475569"
        strokeWidth={4.5}
        strokeLinecap="round"
      />
      {/* Red score box */}
      <rect
        x={-20}
        y={18}
        width={40}
        height={16}
        rx={4}
        fill="#FEE2E2"
        stroke="#DC2626"
        strokeWidth={3.5}
      />
      <line
        x1={-10}
        y1={26}
        x2={10}
        y2={26}
        stroke="#DC2626"
        strokeWidth={3.5}
        strokeLinecap="round"
      />
    </g>
  );
};
