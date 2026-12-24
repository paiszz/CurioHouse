/**
 * Modular Articulated 2D SVG Rig for Bara (`DistriklolMultiCharPrototype` — Increment 2).
 *
 * Character Preservation Guarantee:
 * - Directly reuses Bara's original `512×768` geometry, palette, outline `#111827`,
 *   maroon hoodie (`#7F1D1D` / `#641515` / `#581111`), dark relaxed pants (`#111827`),
 *   gray sneakers (`#374151`), skin tone (`#F1C29B`), iconic backward charcoal baseball
 *   cap (`#374151` / `#1F2937`), heavy deadpan eyelids, and sarcastic half-smirk from
 *   `assets/distriklol/characters/bara/datar.svg`.
 * - Mouth is strictly non-speaking (`REST` expression only) in Increment 2 because
 *   Bara has no dialogue in the `11.00–24.70s` EP #9002 window.
 */

import React from "react";
import type { EyeGazeTarget, RigPoseState, VisemeId } from "./types";

export type BaraExpressionId = "datar" | "sinis" | "angkat_alis" | "malas";

export type BaraFaceState = {
  expression: BaraExpressionId;
  /** Supports full 8-viseme set; strictly `"REST"` when not speaking (fail-closed). */
  viseme: VisemeId;
  blinkProgress: number;
  gaze: EyeGazeTarget;
};

export type BaraRigSvgProps = {
  pose: RigPoseState;
  face: BaraFaceState;
  handsInPockets?: boolean;
  width?: number;
  height?: number;
  showGroundShadow?: boolean;
};

function rotateAround(deg: number, cx: number, cy: number): string {
  return `rotate(${deg} ${cx} ${cy})`;
}

const BaraMouth: React.FC<{
  expression: BaraExpressionId;
  viseme: VisemeId;
}> = ({ expression, viseme }) => {
  if (viseme === "REST") {
    if (expression === "sinis") {
      return (
        <g data-bara-viseme="REST">
          <path
            d="M228 308 Q260 310 290 292"
            fill="none"
            stroke="#111827"
            strokeWidth={7}
            strokeLinecap="round"
          />
        </g>
      );
    }
    if (expression === "malas") {
      return (
        <g data-bara-viseme="REST">
          <line
            x1={234}
            y1={308}
            x2={278}
            y2={308}
            stroke="#111827"
            strokeWidth={7}
            strokeLinecap="round"
          />
        </g>
      );
    }
    return (
      <g data-bara-viseme="REST">
        <path
          d="M230 308 L276 302 Q284 300 288 294"
          fill="none"
          stroke="#111827"
          strokeWidth={7}
          strokeLinecap="round"
        />
      </g>
    );
  }

  if (viseme === "MBP") {
    return (
      <g data-bara-viseme="MBP">
        <path
          d="M234 308 Q256 303 278 308 Q256 313 234 308 Z"
          fill="#E5A989"
          stroke="#111827"
          strokeWidth={5.5}
          strokeLinejoin="round"
        />
      </g>
    );
  }

  if (viseme === "FV") {
    return (
      <g data-bara-viseme="FV">
        <path
          d="M236 304 L276 304 L272 314 Q256 318 240 314 Z"
          fill="#FFFFFF"
          stroke="#111827"
          strokeWidth={5.5}
          strokeLinejoin="round"
        />
        <path
          d="M234 314 Q256 322 278 314"
          fill="none"
          stroke="#111827"
          strokeWidth={5.5}
          strokeLinecap="round"
        />
      </g>
    );
  }

  if (viseme === "LNT") {
    return (
      <g data-bara-viseme="LNT">
        <path
          d="M234 302 Q256 298 278 302 Q278 320 256 321 Q234 320 234 302 Z"
          fill="#7F1D1D"
          stroke="#111827"
          strokeWidth={5.5}
          strokeLinejoin="round"
        />
        <rect x={240} y={302} width={32} height={6} rx={2} fill="#FFFFFF" />
      </g>
    );
  }

  if (viseme === "EE") {
    return (
      <g data-bara-viseme="EE">
        <path
          d="M226 302 Q256 298 286 302 Q284 322 256 322 Q228 322 226 302 Z"
          fill="#7F1D1D"
          stroke="#111827"
          strokeWidth={5.5}
          strokeLinejoin="round"
        />
        <path d="M232 303 L280 303 L278 310 L234 310 Z" fill="#FFFFFF" />
      </g>
    );
  }

  if (viseme === "OO") {
    return (
      <g data-bara-viseme="OO">
        <ellipse
          cx={256}
          cy={310}
          rx={14}
          ry={17}
          fill="#7F1D1D"
          stroke="#111827"
          strokeWidth={6}
        />
        <ellipse cx={256} cy={320} rx={7} ry={4.5} fill="#EF4444" />
      </g>
    );
  }

  if (viseme === "AA") {
    return (
      <g data-bara-viseme="AA">
        <path
          d="M232 298 Q256 295 280 298 Q282 328 256 330 Q230 328 232 298 Z"
          fill="#7F1D1D"
          stroke="#111827"
          strokeWidth={6}
          strokeLinejoin="round"
        />
        <rect x={239} y={299} width={34} height={6} rx={2} fill="#FFFFFF" />
        <ellipse cx={256} cy={322} rx={13} ry={6.5} fill="#EF4444" />
      </g>
    );
  }

  // `WIDE`
  return (
    <g data-bara-viseme="WIDE">
      <ellipse
        cx={256}
        cy={312}
        rx={22}
        ry={24}
        fill="#7F1D1D"
        stroke="#111827"
        strokeWidth={6}
      />
      <ellipse cx={256} cy={324} rx={11} ry={7.5} fill="#EF4444" />
    </g>
  );
};

export const BaraRigSvg: React.FC<BaraRigSvgProps> = ({
  pose,
  face,
  handsInPockets = true,
  width = 512,
  height = 768,
  showGroundShadow = true,
}) => {
  const gazeOffsetX = face.gaze.x * 5.5;
  const gazeOffsetY = face.gaze.y * 3.0;
  const blink = Math.max(0, Math.min(1, face.blinkProgress));
  const openEyeScaleY = Math.max(0.08, 1 - blink);

  // Heavy deadpan eyelid height varies subtly by expression
  const leftLidHeight =
    face.expression === "angkat_alis"
      ? 9
      : face.expression === "malas"
        ? 16
        : 14;
  const rightLidHeight =
    face.expression === "angkat_alis"
      ? 15
      : face.expression === "malas"
        ? 16
        : 14;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 768"
      width={width}
      height={height}
      role="img"
      aria-label={`Bara Rig - ${face.expression} (${face.viseme})`}
      style={{ overflow: "visible" }}
    >
      {showGroundShadow ? (
        <ellipse
          cx={256}
          cy={730}
          rx={136 * pose.squashX}
          ry={22}
          fill="#0F172A"
          opacity={0.28}
        />
      ) : null}

      <g
        transform={`translate(256 708) scale(${pose.squashX} ${pose.stretchY}) translate(-256 -708)`}
      >
        {/* === LEFT LEG (2-segment dark relaxed pants + gray sneakers) === */}
        <g transform={rotateAround(pose.leftThighDeg, 216, 565)}>
          <path
            d="M192 560 L189 638 L240 638 L244 586 Z"
            fill="#111827"
            stroke="#090D16"
            strokeWidth={8}
            strokeLinejoin="round"
          />
          <g transform={rotateAround(pose.leftShinDeg, 214, 634)}>
            <path
              d="M189 632 L186 688 Q186 704 206 704 L236 704 L240 632 Z"
              fill="#111827"
              stroke="#090D16"
              strokeWidth={8}
              strokeLinejoin="round"
            />
            <path
              d="M174 700 Q174 684 208 684 L238 684 L238 716 L174 716 Z"
              fill="#374151"
              stroke="#111827"
              strokeWidth={7}
              strokeLinejoin="round"
            />
          </g>
        </g>

        {/* === RIGHT LEG (2-segment dark relaxed pants + gray sneakers) === */}
        <g transform={rotateAround(pose.rightThighDeg, 296, 565)}>
          <path
            d="M320 560 L323 638 L272 638 L268 586 Z"
            fill="#111827"
            stroke="#090D16"
            strokeWidth={8}
            strokeLinejoin="round"
          />
          <g transform={rotateAround(pose.rightShinDeg, 298, 634)}>
            <path
              d="M323 632 L326 688 Q326 704 306 704 L276 704 L272 632 Z"
              fill="#111827"
              stroke="#090D16"
              strokeWidth={8}
              strokeLinejoin="round"
            />
            <path
              d="M338 700 Q338 684 304 684 L274 684 L274 716 L338 716 Z"
              fill="#374151"
              stroke="#111827"
              strokeWidth={7}
              strokeLinejoin="round"
            />
          </g>
        </g>

        {/* === UPPER BODY GROUP (Hip Pivot 256, 565) === */}
        <g
          transform={`translate(0 ${pose.torsoTranslateY}) ${rotateAround(pose.torsoTiltDeg, 256, 565)}`}
        >
          {/* Maroon Hoodie Torso (Exact original paths from `bara/datar.svg`) */}
          <path
            d="M160 384 Q146 474 162 578 L350 578 Q366 474 352 384 Q316 360 256 360 Q196 360 160 384 Z"
            fill="#7F1D1D"
            stroke="#111827"
            strokeWidth={9}
            strokeLinejoin="round"
          />
          <path
            d="M194 494 L318 494 L326 554 L186 554 Z"
            fill="#641515"
            stroke="#111827"
            strokeWidth={6}
            strokeLinejoin="round"
          />
          <path
            d="M206 366 Q256 408 306 366"
            fill="#581111"
            stroke="#111827"
            strokeWidth={7}
          />

          {/* Arms: Iconic hands-in-pockets mode OR articulated maroon sleeves for subtle reactions */}
          {handsInPockets ? (
            <g>
              <g transform={rotateAround(pose.leftUpperArmDeg * 0.2, 164, 398)}>
                <path
                  d="M164 398 Q128 468 196 522"
                  fill="none"
                  stroke="#111827"
                  strokeWidth={10}
                  strokeLinecap="round"
                />
              </g>
              <g transform={rotateAround(pose.rightUpperArmDeg * 0.2, 348, 398)}>
                <path
                  d="M348 398 Q384 468 316 522"
                  fill="none"
                  stroke="#111827"
                  strokeWidth={10}
                  strokeLinecap="round"
                />
              </g>
            </g>
          ) : (
            <>
              <g transform={rotateAround(pose.leftUpperArmDeg, 164, 402)}>
                <circle
                  cx={164}
                  cy={402}
                  r={18}
                  fill="#7F1D1D"
                  stroke="#111827"
                  strokeWidth={8}
                />
                <path
                  d="M146 402 Q134 434 134 466 L166 468 L178 408 Z"
                  fill="#7F1D1D"
                  stroke="#111827"
                  strokeWidth={8}
                  strokeLinejoin="round"
                />
                <g transform={rotateAround(pose.leftForearmDeg, 150, 466)}>
                  <path
                    d="M134 464 Q132 496 138 522 Q154 530 168 516 L166 464 Z"
                    fill="#7F1D1D"
                    stroke="#111827"
                    strokeWidth={8}
                    strokeLinejoin="round"
                  />
                  <circle cx={150} cy={466} r={12.5} fill="#7F1D1D" />
                  <circle
                    cx={148}
                    cy={528}
                    r={19}
                    fill="#F1C29B"
                    stroke="#111827"
                    strokeWidth={7}
                  />
                </g>
                <circle cx={166} cy={404} r={14.5} fill="#7F1D1D" />
              </g>
              <g transform={rotateAround(pose.rightUpperArmDeg, 348, 402)}>
                <circle
                  cx={348}
                  cy={402}
                  r={18}
                  fill="#7F1D1D"
                  stroke="#111827"
                  strokeWidth={8}
                />
                <path
                  d="M366 402 Q378 434 378 466 L346 468 L334 408 Z"
                  fill="#7F1D1D"
                  stroke="#111827"
                  strokeWidth={8}
                  strokeLinejoin="round"
                />
                <g transform={rotateAround(pose.rightForearmDeg, 362, 466)}>
                  <path
                    d="M378 464 Q380 496 374 522 Q358 530 344 516 L346 464 Z"
                    fill="#7F1D1D"
                    stroke="#111827"
                    strokeWidth={8}
                    strokeLinejoin="round"
                  />
                  <circle cx={362} cy={466} r={12.5} fill="#7F1D1D" />
                  <circle
                    cx={364}
                    cy={528}
                    r={19}
                    fill="#F1C29B"
                    stroke="#111827"
                    strokeWidth={7}
                  />
                </g>
                <circle cx={346} cy={404} r={14.5} fill="#7F1D1D" />
              </g>
            </>
          )}

          {/* === NECK & ARTICULATED HEAD GROUP (Pivot 256, 350) === */}
          <rect
            x={234}
            y={334}
            width={44}
            height={40}
            rx={14}
            fill="#F1C29B"
            stroke="#111827"
            strokeWidth={7}
          />

          <g
            transform={`translate(0 ${pose.headTranslateY}) ${rotateAround(pose.headTiltDeg, 256, 350)}`}
          >
            {/* Ears & Face (Exact original from `bara/datar.svg`) */}
            <circle
              cx={158}
              cy={262}
              r={19}
              fill="#F1C29B"
              stroke="#111827"
              strokeWidth={7}
            />
            <circle
              cx={354}
              cy={262}
              r={19}
              fill="#F1C29B"
              stroke="#111827"
              strokeWidth={7}
            />
            <rect
              x={164}
              y={164}
              width={184}
              height={188}
              rx={76}
              fill="#F1C29B"
              stroke="#111827"
              strokeWidth={9}
            />

            {/* Iconic Backward Baseball Cap (Exact original) */}
            <path
              d="M342 178 L412 192 Q422 204 406 214 L340 202 Z"
              fill="#1F2937"
              stroke="#111827"
              strokeWidth={8}
              strokeLinejoin="round"
            />
            <path
              d="M162 194 C162 114 202 88 256 88 C310 88 350 114 350 194 Z"
              fill="#374151"
              stroke="#111827"
              strokeWidth={9}
              strokeLinejoin="round"
            />
            <path
              d="M160 186 Q256 168 352 186"
              fill="none"
              stroke="#111827"
              strokeWidth={8}
            />
            <rect x={228} y={144} width={56} height={24} rx={10} fill="#111827" />

            {/* === DEADPAN / SARCASTIC EYES + GAZE + BLINK === */}
            {blink >= 0.85 ? (
              <>
                <line
                  x1={193}
                  y1={254}
                  x2={231}
                  y2={254}
                  stroke="#111827"
                  strokeWidth={6}
                  strokeLinecap="round"
                />
                <line
                  x1={281}
                  y1={254}
                  x2={319}
                  y2={254}
                  stroke="#111827"
                  strokeWidth={6}
                  strokeLinecap="round"
                />
              </>
            ) : (
              <>
                <g
                  transform={`translate(212 252) scale(1 ${openEyeScaleY}) translate(-212 -252)`}
                >
                  <ellipse
                    cx={212}
                    cy={252}
                    rx={19}
                    ry={13}
                    fill="#FFFFFF"
                    stroke="#111827"
                    strokeWidth={6}
                  />
                  <circle
                    cx={212 + gazeOffsetX}
                    cy={254 + gazeOffsetY}
                    r={6}
                    fill="#111827"
                  />
                </g>
                <g
                  transform={`translate(300 252) scale(1 ${openEyeScaleY}) translate(-300 -252)`}
                >
                  <ellipse
                    cx={300}
                    cy={252}
                    rx={19}
                    ry={13}
                    fill="#FFFFFF"
                    stroke="#111827"
                    strokeWidth={6}
                  />
                  <circle
                    cx={300 + gazeOffsetX}
                    cy={254 + gazeOffsetY}
                    r={6}
                    fill="#111827"
                  />
                </g>
                {/* Heavy bored eyelids */}
                <rect
                  x={190}
                  y={236}
                  width={44}
                  height={leftLidHeight}
                  fill="#F1C29B"
                  stroke="#111827"
                  strokeWidth={6}
                />
                <rect
                  x={278}
                  y={236}
                  width={44}
                  height={rightLidHeight}
                  fill="#F1C29B"
                  stroke="#111827"
                  strokeWidth={6}
                />
              </>
            )}

            {/* Articulated 8-Viseme Mouth (REST preserves original deadpan/sarcastic mood) */}
            <BaraMouth expression={face.expression} viseme={face.viseme} />
          </g>
        </g>
      </g>
    </svg>
  );
};
