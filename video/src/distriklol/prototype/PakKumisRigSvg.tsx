/**
 * Modular Articulated 2D SVG Rig for Pak Kumis (`DistriklolMultiCharPrototype` — Increment 2).
 *
 * Character Preservation Guarantee:
 * - Directly reuses Pak Kumis's original `512×768` geometry, palette, outline `#111827`,
 *   neutral shirt (`#E2E8F0`), slate trousers (`#334155`), dark shoes (`#1E293B`),
 *   skin tone (`#E8B892`), short dark side hair (`#1F2937`), and iconic thick black
 *   mustache (`#111827`) from `assets/distriklol/characters/pak_kumis/base.svg`.
 * - Integrates the official security guard accessory (`#1D4ED8` blue cap + yellow star
 *   + chest badge `#FACC15`) from `assets/distriklol/accessories/satpam.svg`.
 * - Adds articulated arms (with rounded shoulder/elbow caps + mounted `ClipboardPropGroup`),
 *   legs, head/torso pivots, gaze, auto-blink, expressive brows, and 8-viseme mouth below mustache.
 */

import React from "react";
import { ClipboardPropGroup } from "./StagePropsSvg";
import type { EyeGazeTarget, RigPoseState, VisemeId } from "./types";

export type PakKumisExpressionId = "tegas" | "curiga" | "datar" | "geleng";

export type PakKumisFaceState = {
  expression: PakKumisExpressionId;
  viseme: VisemeId;
  jawOpen: number;
  blinkProgress: number;
  gaze: EyeGazeTarget;
};

export type PakKumisRigSvgProps = {
  pose: RigPoseState;
  face: PakKumisFaceState;
  width?: number;
  height?: number;
  showSatpamAccessory?: boolean;
  holdClipboard?: boolean;
  showGroundShadow?: boolean;
};

function rotateAround(deg: number, cx: number, cy: number): string {
  return `rotate(${deg} ${cx} ${cy})`;
}

/**
 * 8-viseme mouth layer positioned cleanly beneath Pak Kumis's signature mustache (`y ~ 318`).
 */
const PakKumisMouthLayer: React.FC<{
  viseme: VisemeId;
  expression: PakKumisExpressionId;
}> = ({ viseme, expression }) => {
  if (viseme === "REST") {
    if (expression === "tegas") {
      // Stern firm frown below mustache
      return (
        <path
          d="M236 322 Q256 314 276 322"
          fill="none"
          stroke="#111827"
          strokeWidth={6}
          strokeLinecap="round"
        />
      );
    }
    if (expression === "curiga" || expression === "geleng") {
      // Skeptical pursed side line
      return (
        <path
          d="M238 320 Q258 324 276 316"
          fill="none"
          stroke="#111827"
          strokeWidth={6}
          strokeLinecap="round"
        />
      );
    }
    // Exact original line from `pak_kumis/base.svg`
    return (
      <path
        d="M236 318 Q256 328 276 318"
        fill="none"
        stroke="#111827"
        strokeWidth={6}
        strokeLinecap="round"
      />
    );
  }

  if (viseme === "MBP") {
    return (
      <path
        d="M236 318 Q256 314 276 318 Q256 323 236 318 Z"
        fill="#D19A72"
        stroke="#111827"
        strokeWidth={5}
        strokeLinejoin="round"
      />
    );
  }

  if (viseme === "FV") {
    return (
      <g>
        <path
          d="M238 315 L274 315 L270 323 Q256 327 242 323 Z"
          fill="#FFFFFF"
          stroke="#111827"
          strokeWidth={5}
          strokeLinejoin="round"
        />
      </g>
    );
  }

  if (viseme === "LNT") {
    return (
      <g>
        <path
          d="M236 314 Q256 311 276 314 Q276 329 256 330 Q236 329 236 314 Z"
          fill="#7F1D1D"
          stroke="#111827"
          strokeWidth={5}
          strokeLinejoin="round"
        />
        <rect x={242} y={314} width={28} height={5} rx={2} fill="#FFFFFF" />
      </g>
    );
  }

  if (viseme === "EE") {
    return (
      <g>
        <path
          d="M230 314 Q256 311 282 314 Q280 330 256 330 Q232 330 230 314 Z"
          fill="#7F1D1D"
          stroke="#111827"
          strokeWidth={5}
          strokeLinejoin="round"
        />
        <rect x={236} y={315} width={40} height={5.5} rx={2} fill="#FFFFFF" />
      </g>
    );
  }

  if (viseme === "OO") {
    return (
      <g>
        <ellipse
          cx={256}
          cy={322}
          rx={13}
          ry={14}
          fill="#7F1D1D"
          stroke="#111827"
          strokeWidth={5.5}
        />
        <ellipse cx={256} cy={330} rx={6.5} ry={4} fill="#EF4444" />
      </g>
    );
  }

  if (viseme === "AA") {
    return (
      <g>
        <path
          d="M234 312 Q256 309 278 312 Q280 336 256 338 Q232 336 234 312 Z"
          fill="#7F1D1D"
          stroke="#111827"
          strokeWidth={5.5}
          strokeLinejoin="round"
        />
        <rect x={241} y={313} width={30} height={5.5} rx={2} fill="#FFFFFF" />
        <ellipse cx={256} cy={331} rx={12} ry={5.5} fill="#EF4444" />
      </g>
    );
  }

  // `WIDE` emphatic shout (e.g. "Stop!")
  return (
    <g>
      <ellipse
        cx={256}
        cy={324}
        rx={20}
        ry={19}
        fill="#7F1D1D"
        stroke="#111827"
        strokeWidth={5.5}
      />
      <ellipse cx={256} cy={334} rx={11} ry={6} fill="#EF4444" />
    </g>
  );
};

const PakKumisEyebrowsLayer: React.FC<{ expression: PakKumisExpressionId }> = ({
  expression,
}) => {
  if (expression === "tegas") {
    // Authoritative V-angled stern brows
    return (
      <g>
        <path
          d="M190 214 Q212 216 234 226"
          fill="none"
          stroke="#111827"
          strokeWidth={7.5}
          strokeLinecap="round"
        />
        <path
          d="M278 226 Q300 216 322 214"
          fill="none"
          stroke="#111827"
          strokeWidth={7.5}
          strokeLinecap="round"
        />
      </g>
    );
  }
  if (expression === "curiga") {
    // Classic raised-left / lowered-right skeptical guard brow
    return (
      <g>
        <path
          d="M192 218 Q212 206 232 218"
          fill="none"
          stroke="#111827"
          strokeWidth={7}
          strokeLinecap="round"
        />
        <path
          d="M280 226 Q300 222 320 228"
          fill="none"
          stroke="#111827"
          strokeWidth={7}
          strokeLinecap="round"
        />
      </g>
    );
  }
  if (expression === "geleng") {
    // Unimpressed tired flat brows
    return (
      <g>
        <line
          x1={192}
          y1={224}
          x2={232}
          y2={224}
          stroke="#111827"
          strokeWidth={7}
          strokeLinecap="round"
        />
        <line
          x1={280}
          y1={224}
          x2={320}
          y2={224}
          stroke="#111827"
          strokeWidth={7}
          strokeLinecap="round"
        />
      </g>
    );
  }
  // Original brows from `pak_kumis/base.svg`
  return (
    <g>
      <path
        d="M192 220 Q212 212 232 222"
        fill="none"
        stroke="#111827"
        strokeWidth={7}
        strokeLinecap="round"
      />
      <path
        d="M280 222 Q300 212 320 220"
        fill="none"
        stroke="#111827"
        strokeWidth={7}
        strokeLinecap="round"
      />
    </g>
  );
};

export const PakKumisRigSvg: React.FC<PakKumisRigSvgProps> = ({
  pose,
  face,
  width = 512,
  height = 768,
  showSatpamAccessory = true,
  holdClipboard = true,
  showGroundShadow = true,
}) => {
  const gazeOffsetX = face.gaze.x * 5.0;
  const gazeOffsetY = face.gaze.y * 3.5;
  const blink = Math.max(0, Math.min(1, face.blinkProgress));
  const openEyeScaleY = Math.max(0.08, 1 - blink);
  // Signature mustache subtly bobs with jawOpen when Pak Kumis speaks!
  const mustacheLiftY = -face.jawOpen * 3.5;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 768"
      width={width}
      height={height}
      role="img"
      aria-label={`Pak Kumis Rig - ${face.expression} (${face.viseme})`}
      style={{ overflow: "visible" }}
    >
      {showGroundShadow ? (
        <ellipse
          cx={256}
          cy={730}
          rx={144 * pose.squashX}
          ry={22}
          fill="#0F172A"
          opacity={0.28}
        />
      ) : null}

      {/* Root squash & stretch anchored at shoe line (256, 708) */}
      <g
        transform={`translate(256 708) scale(${pose.squashX} ${pose.stretchY}) translate(-256 -708)`}
      >
        {/* === LEFT LEG (2-segment slate trousers + dark shoes) === */}
        <g transform={rotateAround(pose.leftThighDeg, 214, 568)}>
          <path
            d="M188 564 L185 640 L240 640 L244 590 Z"
            fill="#334155"
            stroke="#111827"
            strokeWidth={8}
            strokeLinejoin="round"
          />
          <g transform={rotateAround(pose.leftShinDeg, 212, 636)}>
            <path
              d="M185 634 L182 688 Q182 704 204 704 L238 704 L240 634 Z"
              fill="#334155"
              stroke="#111827"
              strokeWidth={8}
              strokeLinejoin="round"
            />
            <path
              d="M170 700 Q170 684 206 684 L240 684 L240 716 L170 716 Z"
              fill="#1E293B"
              stroke="#111827"
              strokeWidth={7}
              strokeLinejoin="round"
            />
          </g>
        </g>

        {/* === RIGHT LEG (2-segment slate trousers + dark shoes) === */}
        <g transform={rotateAround(pose.rightThighDeg, 298, 568)}>
          <path
            d="M324 564 L327 640 L272 640 L268 590 Z"
            fill="#334155"
            stroke="#111827"
            strokeWidth={8}
            strokeLinejoin="round"
          />
          <g transform={rotateAround(pose.rightShinDeg, 300, 636)}>
            <path
              d="M327 634 L330 688 Q330 704 308 704 L274 704 L272 634 Z"
              fill="#334155"
              stroke="#111827"
              strokeWidth={8}
              strokeLinejoin="round"
            />
            <path
              d="M342 700 Q342 684 306 684 L272 684 L272 716 L342 716 Z"
              fill="#1E293B"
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
          {/* Neutral Base Shirt (Exact original from `pak_kumis/base.svg`) */}
          <path
            d="M156 382 Q138 480 158 580 L354 580 Q374 480 356 382 Q318 358 256 358 Q194 358 156 382 Z"
            fill="#E2E8F0"
            stroke="#111827"
            strokeWidth={9}
            strokeLinejoin="round"
          />
          <line
            x1={256}
            y1={364}
            x2={256}
            y2={578}
            stroke="#94A3B8"
            strokeWidth={5}
          />

          {/* Official Security Chest Badge from `accessories/satpam.svg` */}
          {showSatpamAccessory ? (
            <path
              d="M294 426 L326 426 L326 458 L310 474 L294 458 Z"
              fill="#FACC15"
              stroke="#111827"
              strokeWidth={5}
              strokeLinejoin="round"
            />
          ) : null}

          {/* === SCREEN-LEFT ARM (Expressive authority gesture: Stop / Point toward Kiko) === */}
          <g transform={rotateAround(pose.leftUpperArmDeg, 158, 404)}>
            <circle
              cx={158}
              cy={404}
              r={19}
              fill="#E2E8F0"
              stroke="#111827"
              strokeWidth={8}
            />
            <path
              d="M140 404 Q128 434 128 466 L160 468 L174 410 Z"
              fill="#E2E8F0"
              stroke="#111827"
              strokeWidth={8}
              strokeLinejoin="round"
            />
            <g transform={rotateAround(pose.leftForearmDeg, 144, 466)}>
              <path
                d="M128 464 Q126 496 136 524 Q152 532 166 518 L160 464 Z"
                fill="#E2E8F0"
                stroke="#111827"
                strokeWidth={8}
                strokeLinejoin="round"
              />
              <circle cx={144} cy={466} r={13} fill="#E2E8F0" />
              <circle
                cx={146}
                cy={532}
                r={20}
                fill="#E8B892"
                stroke="#111827"
                strokeWidth={7}
              />
            </g>
            <circle cx={160} cy={406} r={15.5} fill="#E2E8F0" />
          </g>

          {/* === SCREEN-RIGHT ARM (Holds Clipboard Prop cleanly without blocking face) === */}
          <g transform={rotateAround(pose.rightUpperArmDeg, 354, 404)}>
            <circle
              cx={354}
              cy={404}
              r={19}
              fill="#E2E8F0"
              stroke="#111827"
              strokeWidth={8}
            />
            <path
              d="M372 404 Q384 434 384 466 L352 468 L338 410 Z"
              fill="#E2E8F0"
              stroke="#111827"
              strokeWidth={8}
              strokeLinejoin="round"
            />
            <g transform={rotateAround(pose.rightForearmDeg, 368, 466)}>
              <path
                d="M384 464 Q386 496 376 524 Q360 532 346 518 L352 464 Z"
                fill="#E2E8F0"
                stroke="#111827"
                strokeWidth={8}
                strokeLinejoin="round"
              />
              <circle cx={368} cy={466} r={13} fill="#E2E8F0" />
              {/* Clipboard mounted behind/beside right hand so hand grips edge naturally */}
              {holdClipboard ? (
                <ClipboardPropGroup x={402} y={504} rotateDeg={12} scale={0.96} />
              ) : null}
              <circle
                cx={366}
                cy={532}
                r={20}
                fill="#E8B892"
                stroke="#111827"
                strokeWidth={7}
              />
            </g>
            <circle cx={352} cy={406} r={15.5} fill="#E2E8F0" />
          </g>

          {/* === NECK & ARTICULATED HEAD GROUP (Pivot 256, 348) === */}
          <rect
            x={232}
            y={330}
            width={48}
            height={40}
            rx={14}
            fill="#E8B892"
            stroke="#111827"
            strokeWidth={7}
          />

          <g
            transform={`translate(0 ${pose.headTranslateY}) ${rotateAround(pose.headTiltDeg, 256, 348)}`}
          >
            {/* Ears & Head Base (Exact original from `pak_kumis/base.svg`) */}
            <circle
              cx={154}
              cy={256}
              r={20}
              fill="#E8B892"
              stroke="#111827"
              strokeWidth={7}
            />
            <circle
              cx={358}
              cy={256}
              r={20}
              fill="#E8B892"
              stroke="#111827"
              strokeWidth={7}
            />
            <rect
              x={160}
              y={156}
              width={192}
              height={192}
              rx={74}
              fill="#E8B892"
              stroke="#111827"
              strokeWidth={9}
            />

            {/* Short Side Hair (Exact original) */}
            <path
              d="M160 222 C158 164 198 144 256 144 C314 144 354 164 352 222 C332 186 296 178 256 178 C216 178 180 186 160 222 Z"
              fill="#1F2937"
              stroke="#111827"
              strokeWidth={7}
            />

            {/* Official Blue Security Cap from `accessories/satpam.svg` */}
            {showSatpamAccessory ? (
              <g>
                <path
                  d="M166 164 C168 102 206 84 256 84 C306 84 344 102 346 164 Z"
                  fill="#1D4ED8"
                  stroke="#111827"
                  strokeWidth={8}
                  strokeLinejoin="round"
                />
                <path
                  d="M156 164 Q256 190 356 164 L344 184 Q256 206 168 184 Z"
                  fill="#1E3A8A"
                  stroke="#111827"
                  strokeWidth={7}
                  strokeLinejoin="round"
                />
                <polygon
                  points="256,108 264,126 282,126 268,136 274,154 256,144 238,154 244,136 230,126 248,126"
                  fill="#FACC15"
                  stroke="#111827"
                  strokeWidth={4}
                />
              </g>
            ) : null}

            {/* === EYES + GAZE + BLINK === */}
            {blink >= 0.85 ? (
              <>
                <path
                  d="M196 244 Q212 250 228 244"
                  fill="none"
                  stroke="#111827"
                  strokeWidth={6}
                  strokeLinecap="round"
                />
                <path
                  d="M284 244 Q300 250 316 244"
                  fill="none"
                  stroke="#111827"
                  strokeWidth={6}
                  strokeLinecap="round"
                />
              </>
            ) : (
              <>
                <g
                  transform={`translate(212 244) scale(1 ${openEyeScaleY}) translate(-212 -244)`}
                >
                  <ellipse
                    cx={212}
                    cy={244}
                    rx={16}
                    ry={15}
                    fill="#FFFFFF"
                    stroke="#111827"
                    strokeWidth={6}
                  />
                  <circle
                    cx={212 + gazeOffsetX}
                    cy={245 + gazeOffsetY}
                    r={6}
                    fill="#111827"
                  />
                  <circle
                    cx={215 + gazeOffsetX}
                    cy={241 + gazeOffsetY}
                    r={2.2}
                    fill="#FFFFFF"
                  />
                </g>
                <g
                  transform={`translate(300 244) scale(1 ${openEyeScaleY}) translate(-300 -244)`}
                >
                  <ellipse
                    cx={300}
                    cy={244}
                    rx={16}
                    ry={15}
                    fill="#FFFFFF"
                    stroke="#111827"
                    strokeWidth={6}
                  />
                  <circle
                    cx={300 + gazeOffsetX}
                    cy={245 + gazeOffsetY}
                    r={6}
                    fill="#111827"
                  />
                  <circle
                    cx={303 + gazeOffsetX}
                    cy={241 + gazeOffsetY}
                    r={2.2}
                    fill="#FFFFFF"
                  />
                </g>
              </>
            )}

            {/* Eyebrows */}
            <PakKumisEyebrowsLayer expression={face.expression} />

            {/* 8-Viseme Mouth below mustache */}
            <PakKumisMouthLayer
              viseme={face.viseme}
              expression={face.expression}
            />

            {/* Signature Thick Mustache (Exact original path, subtly bobbing with speech) */}
            <g transform={`translate(0 ${mustacheLiftY})`}>
              <path
                d="M192 298 C206 272 238 272 256 286 C274 272 306 272 320 298 C306 312 276 310 256 298 C236 310 206 312 192 298 Z"
                fill="#111827"
                stroke="#090D16"
                strokeWidth={5}
                strokeLinejoin="round"
              />
            </g>
          </g>
        </g>
      </g>
    </svg>
  );
};
