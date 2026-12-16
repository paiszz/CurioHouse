/**
 * Modular Articulated 2D SVG Rig for Kiko (`DistriklolRigPrototype` — Increment 1).
 *
 * Character Preservation Guarantee:
 * - Directly reuses Kiko's original `512×768` geometry, silhouette, palette,
 *   thick `#111827` outlines, bright blue hoodie (`#2563EB`), dark joggers (`#1F2937`),
 *   white sneakers (`#F8FAFC`), spiky dark hair (`#1E293B`), and iconic bright yellow
 *   beanie (`#F4C430` / `#EAB308`) from `assets/distriklol/characters/kiko/datar.svg`.
 * - Only arms, legs, head/torso pivots, eyelids/pupils/eyebrows, and 8-viseme mouth
 *   layers are modularized for smooth frame-driven articulation.
 */

import React from "react";
import type {
  KikoExpressionId,
  RigFaceState,
  RigPoseState,
  VisemeId,
} from "./types";

export type KikoRigSvgProps = {
  pose: RigPoseState;
  face: RigFaceState;
  width?: number;
  height?: number;
  showGroundShadow?: boolean;
};

function rotateAround(deg: number, cx: number, cy: number): string {
  return `rotate(${deg} ${cx} ${cy})`;
}

/**
 * Renders 8 visually distinct cartoon mouth shapes centered at `(256, 308)`.
 * When `viseme === "REST"`, mouth shape reflects the active expression cleanly.
 */
const KikoMouthLayer: React.FC<{
  viseme: VisemeId;
  expression: KikoExpressionId;
}> = ({ viseme, expression }) => {
  if (viseme === "REST") {
    if (expression === "senyum") {
      // Exact confident smirk from `kiko/senyum_pede.svg`
      return (
        <path
          d="M224 302 Q258 328 292 294"
          fill="none"
          stroke="#111827"
          strokeWidth={7}
          strokeLinecap="round"
        />
      );
    }
    if (expression === "bingung") {
      // Wavy uncertain closed mouth
      return (
        <path
          d="M234 312 Q245 304 256 311 Q267 318 278 308"
          fill="none"
          stroke="#111827"
          strokeWidth={6}
          strokeLinecap="round"
        />
      );
    }
    if (expression === "kaget") {
      // Tight shocked closed/clenched grimace when NOT speaking (speaker gated REST)
      return (
        <path
          d="M232 314 Q256 300 280 314"
          fill="none"
          stroke="#111827"
          strokeWidth={6.5}
          strokeLinecap="round"
        />
      );
    }
    // Exact calm neutral line from `kiko/datar.svg`
    return (
      <line
        x1={238}
        y1={308}
        x2={274}
        y2={308}
        stroke="#111827"
        strokeWidth={6}
        strokeLinecap="round"
      />
    );
  }

  if (viseme === "MBP") {
    // Pressed bilabial lips (m, b, p)
    return (
      <g>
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
    // Upper teeth touching lower lip (f, v)
    return (
      <g>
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
    // Medium open alveolar/velar shape with top teeth bar
    return (
      <g>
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
    // Wide horizontal grin/vowel (i, e) showing crisp upper teeth
    return (
      <g>
        <path
          d="M226 302 Q256 298 286 302 Q284 322 256 322 Q228 322 226 302 Z"
          fill="#7F1D1D"
          stroke="#111827"
          strokeWidth={5.5}
          strokeLinejoin="round"
        />
        <path
          d="M232 303 L280 303 L278 310 L234 310 Z"
          fill="#FFFFFF"
        />
      </g>
    );
  }

  if (viseme === "OO") {
    // Rounded pursed vowel (o, u)
    return (
      <g>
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
    // Tall open vowel (a) with visible tongue
    return (
      <g>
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

  // `WIDE`: Big shocked / emphatic exclamation mouth (based on `kiko/kaget_melotot.svg`)
  return (
    <g>
      <ellipse
        cx={256}
        cy={312}
        rx={23}
        ry={26}
        fill="#7F1D1D"
        stroke="#111827"
        strokeWidth={6}
      />
      <ellipse cx={256} cy={326} rx={12} ry={8} fill="#EF4444" />
    </g>
  );
};

const KikoEyebrowsLayer: React.FC<{ expression: KikoExpressionId }> = ({
  expression,
}) => {
  if (expression === "kaget") {
    // High shocked eyebrows from `kiko/kaget_melotot.svg`
    return (
      <g>
        <path
          d="M188 214 Q212 200 234 214"
          fill="none"
          stroke="#111827"
          strokeWidth={7}
          strokeLinecap="round"
        />
        <path
          d="M278 214 Q300 200 324 214"
          fill="none"
          stroke="#111827"
          strokeWidth={7}
          strokeLinecap="round"
        />
      </g>
    );
  }
  if (expression === "senyum") {
    // Confident asymmetric brows from `kiko/senyum_pede.svg`
    return (
      <g>
        <path
          d="M190 228 Q212 216 234 228"
          fill="none"
          stroke="#111827"
          strokeWidth={7}
          strokeLinecap="round"
        />
        <path
          d="M278 232 Q300 220 322 224"
          fill="none"
          stroke="#111827"
          strokeWidth={7}
          strokeLinecap="round"
        />
      </g>
    );
  }
  if (expression === "bingung") {
    // One raised curious brow, one slightly furrowed
    return (
      <g>
        <path
          d="M192 228 Q212 224 232 232"
          fill="none"
          stroke="#111827"
          strokeWidth={6.5}
          strokeLinecap="round"
        />
        <path
          d="M280 222 Q300 210 320 220"
          fill="none"
          stroke="#111827"
          strokeWidth={6.5}
          strokeLinecap="round"
        />
      </g>
    );
  }
  // Exact calm neutral eyebrows from `kiko/datar.svg`
  return (
    <g>
      <line
        x1={194}
        y1={226}
        x2={230}
        y2={226}
        stroke="#111827"
        strokeWidth={6}
        strokeLinecap="round"
      />
      <line
        x1={282}
        y1={226}
        x2={318}
        y2={226}
        stroke="#111827"
        strokeWidth={6}
        strokeLinecap="round"
      />
    </g>
  );
};

export const KikoRigSvg: React.FC<KikoRigSvgProps> = ({
  pose,
  face,
  width = 512,
  height = 768,
  showGroundShadow = true,
}) => {
  const isWideShock = face.expression === "kaget";
  const eyeRx = isWideShock ? 25 : 18;
  const eyeRy = isWideShock ? 25 : 16;
  const eyeCy = isWideShock ? 250 : 252;
  const pupilR = isWideShock ? 7 : 6;
  const gazeOffsetX = face.gaze.x * (isWideShock ? 7.5 : 5.5);
  const gazeOffsetY = face.gaze.y * (isWideShock ? 5.5 : 4.0);
  const blink = Math.max(0, Math.min(1, face.blinkProgress));
  const openEyeScaleY = Math.max(0.08, 1 - blink);

  // Subtle jaw coupling on head vertical stretch when speaking loudly
  const jawStretch = 1 + face.jawOpen * 0.018;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 768"
      width={width}
      height={height}
      role="img"
      aria-label={`Kiko Rig - ${face.expression} (${face.viseme})`}
      style={{ overflow: "visible" }}
    >
      {/* Ground drop shadow anchored independently from torso lean */}
      {showGroundShadow ? (
        <ellipse
          cx={256}
          cy={730}
          rx={132 * pose.squashX}
          ry={22}
          fill="#0F172A"
          opacity={0.28}
        />
      ) : null}

      {/* Root squash & stretch anchored at shoe contact line (256, 708) */}
      <g
        transform={`translate(256 708) scale(${pose.squashX} ${pose.stretchY}) translate(-256 -708)`}
      >
        {/* === LEFT LEG (2-segment articulated: hip -> knee -> sneaker) === */}
        <g transform={rotateAround(pose.leftThighDeg, 216, 565)}>
          {/* Thigh */}
          <path
            d="M194 560 L190 638 L240 638 L244 584 Z"
            fill="#1F2937"
            stroke="#111827"
            strokeWidth={8}
            strokeLinejoin="round"
          />
          {/* Shin + Sneaker */}
          <g transform={rotateAround(pose.leftShinDeg, 214, 634)}>
            <path
              d="M190 632 L186 686 Q186 704 206 704 L236 704 L240 632 Z"
              fill="#1F2937"
              stroke="#111827"
              strokeWidth={8}
              strokeLinejoin="round"
            />
            <path
              d="M174 700 Q174 684 208 684 L238 684 L238 716 L174 716 Z"
              fill="#F8FAFC"
              stroke="#111827"
              strokeWidth={7}
              strokeLinejoin="round"
            />
          </g>
        </g>

        {/* === RIGHT LEG (2-segment articulated: hip -> knee -> sneaker) === */}
        <g transform={rotateAround(pose.rightThighDeg, 296, 565)}>
          {/* Thigh */}
          <path
            d="M318 560 L322 638 L272 638 L268 584 Z"
            fill="#1F2937"
            stroke="#111827"
            strokeWidth={8}
            strokeLinejoin="round"
          />
          {/* Shin + Sneaker */}
          <g transform={rotateAround(pose.rightShinDeg, 298, 634)}>
            <path
              d="M322 632 L326 686 Q326 704 306 704 L276 704 L272 632 Z"
              fill="#1F2937"
              stroke="#111827"
              strokeWidth={8}
              strokeLinejoin="round"
            />
            <path
              d="M338 700 Q338 684 304 684 L274 684 L274 716 L338 716 Z"
              fill="#F8FAFC"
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
          {/* === BRIGHT BLUE HOODIE TORSO (Exact original paths from `kiko/datar.svg`) === */}
          <path
            d="M168 386 Q154 470 166 576 L346 576 Q358 470 344 386 Q312 362 256 362 Q200 362 168 386 Z"
            fill="#2563EB"
            stroke="#111827"
            strokeWidth={9}
            strokeLinejoin="round"
          />
          <path
            d="M204 494 L308 494 L318 552 L194 552 Z"
            fill="#1D4ED8"
            stroke="#111827"
            strokeWidth={6}
            strokeLinejoin="round"
          />
          <path
            d="M206 368 Q256 410 306 368"
            fill="#1E40AF"
            stroke="#111827"
            strokeWidth={7}
          />
          {/* Secondary motion: Hoodie drawstrings sway gently */}
          <g transform={rotateAround(pose.drawstringSwayDeg, 234, 392)}>
            <line
              x1={234}
              y1={392}
              x2={230}
              y2={452}
              stroke="#F8FAFC"
              strokeWidth={6}
              strokeLinecap="round"
            />
          </g>
          <g transform={rotateAround(pose.drawstringSwayDeg * 0.9, 278, 392)}>
            <line
              x1={278}
              y1={392}
              x2={282}
              y2={452}
              stroke="#F8FAFC"
              strokeWidth={6}
              strokeLinecap="round"
            />
          </g>

          {/* === LEFT ARM (Drawn over torso like original `kiko/datar.svg`, behind neck/head) === */}
          <g transform={rotateAround(pose.leftUpperArmDeg, 168, 404)}>
            {/* Rounded shoulder cap outline so high-angle rotations never show sharp corners */}
            <circle
              cx={168}
              cy={404}
              r={19}
              fill="#2563EB"
              stroke="#111827"
              strokeWidth={8}
            />
            {/* Upper sleeve */}
            <path
              d="M150 404 Q138 434 135 466 L167 468 L184 410 Z"
              fill="#2563EB"
              stroke="#111827"
              strokeWidth={8}
              strokeLinejoin="round"
            />
            {/* Forearm + Hand */}
            <g transform={rotateAround(pose.leftForearmDeg, 151, 466)}>
              <path
                d="M135 464 Q132 496 138 524 Q154 532 168 518 L167 464 Z"
                fill="#2563EB"
                stroke="#111827"
                strokeWidth={8}
                strokeLinejoin="round"
              />
              {/* Seamless elbow fill cap */}
              <circle cx={151} cy={466} r={13} fill="#2563EB" />
              <circle
                cx={148}
                cy={532}
                r={20}
                fill="#FCD5B5"
                stroke="#111827"
                strokeWidth={7}
              />
            </g>
            {/* Inner shoulder blend cap (hides interior seam against hoodie torso) */}
            <circle cx={170} cy={406} r={15.5} fill="#2563EB" />
          </g>

          {/* === RIGHT ARM (Drawn over torso like original `kiko/datar.svg`, behind neck/head) === */}
          <g transform={rotateAround(pose.rightUpperArmDeg, 344, 404)}>
            {/* Rounded shoulder cap outline so point_forward (-70deg) stays smooth */}
            <circle
              cx={344}
              cy={404}
              r={19}
              fill="#2563EB"
              stroke="#111827"
              strokeWidth={8}
            />
            {/* Upper sleeve */}
            <path
              d="M362 404 Q374 434 377 466 L345 468 L328 410 Z"
              fill="#2563EB"
              stroke="#111827"
              strokeWidth={8}
              strokeLinejoin="round"
            />
            {/* Forearm + Hand */}
            <g transform={rotateAround(pose.rightForearmDeg, 361, 466)}>
              <path
                d="M377 464 Q380 496 374 524 Q358 532 344 518 L345 464 Z"
                fill="#2563EB"
                stroke="#111827"
                strokeWidth={8}
                strokeLinejoin="round"
              />
              {/* Seamless elbow fill cap */}
              <circle cx={361} cy={466} r={13} fill="#2563EB" />
              <circle
                cx={364}
                cy={532}
                r={20}
                fill="#FCD5B5"
                stroke="#111827"
                strokeWidth={7}
              />
            </g>
            {/* Inner shoulder blend cap (hides interior seam against hoodie torso) */}
            <circle cx={342} cy={406} r={15.5} fill="#2563EB" />
          </g>

          {/* === NECK & ARTICULATED HEAD GROUP (Pivot 256, 352) === */}
          <rect
            x={234}
            y={336}
            width={44}
            height={40}
            rx={14}
            fill="#FCD5B5"
            stroke="#111827"
            strokeWidth={7}
          />

          <g
            transform={`translate(0 ${pose.headTranslateY}) ${rotateAround(pose.headTiltDeg, 256, 352)} translate(256 260) scale(1 ${jawStretch}) translate(-256 -260)`}
          >
            {/* Ears (Exact original) */}
            <circle
              cx={156}
              cy={264}
              r={20}
              fill="#FCD5B5"
              stroke="#111827"
              strokeWidth={7}
            />
            <circle
              cx={356}
              cy={264}
              r={20}
              fill="#FCD5B5"
              stroke="#111827"
              strokeWidth={7}
            />
            {/* Face (Exact original) */}
            <rect
              x={162}
              y={164}
              width={188}
              height={190}
              rx={82}
              fill="#FCD5B5"
              stroke="#111827"
              strokeWidth={9}
            />

            {/* Spiky Dark Hair (Exact original) */}
            <path
              d="M158 228 L130 202 L154 192 L138 168 L174 176 L186 154 L220 176 L256 150 L292 176 L326 154 L338 176 L374 168 L358 192 L382 202 L354 228 Q256 184 158 228 Z"
              fill="#1E293B"
              stroke="#111827"
              strokeWidth={7}
              strokeLinejoin="round"
            />

            {/* Iconic Bright Yellow Beanie (Exact original) */}
            <path
              d="M162 182 C162 94 204 66 256 66 C308 66 350 94 350 182 Z"
              fill="#F4C430"
              stroke="#111827"
              strokeWidth={9}
              strokeLinejoin="round"
            />
            <rect
              x={150}
              y={156}
              width={212}
              height={38}
              rx={18}
              fill="#EAB308"
              stroke="#111827"
              strokeWidth={8}
            />
            <line
              x1={202}
              y1={158}
              x2={202}
              y2={192}
              stroke="#111827"
              strokeWidth={5}
            />
            <line
              x1={256}
              y1={158}
              x2={256}
              y2={192}
              stroke="#111827"
              strokeWidth={5}
            />
            <line
              x1={310}
              y1={158}
              x2={310}
              y2={192}
              stroke="#111827"
              strokeWidth={5}
            />

            {/* === MODULAR FACE LAYER (Eyes + Gaze + Blink + Eyebrows + 8-Viseme Mouth) === */}
            <g id="kiko-modular-face">
              {/* Left Eye */}
              {blink >= 0.85 ? (
                <path
                  d={`M${212 - eyeRx} ${eyeCy} Q212 ${eyeCy + 6} ${212 + eyeRx} ${eyeCy}`}
                  fill="none"
                  stroke="#111827"
                  strokeWidth={6}
                  strokeLinecap="round"
                />
              ) : (
                <g
                  transform={`translate(212 ${eyeCy}) scale(1 ${openEyeScaleY}) translate(-212 -${eyeCy})`}
                >
                  <ellipse
                    cx={212}
                    cy={eyeCy}
                    rx={eyeRx}
                    ry={eyeRy}
                    fill="#FFFFFF"
                    stroke="#111827"
                    strokeWidth={6}
                  />
                  <circle
                    cx={214 + gazeOffsetX}
                    cy={eyeCy + gazeOffsetY}
                    r={pupilR}
                    fill="#111827"
                  />
                  <circle
                    cx={217 + gazeOffsetX}
                    cy={eyeCy - 4 + gazeOffsetY}
                    r={2.5}
                    fill="#FFFFFF"
                  />
                </g>
              )}

              {/* Right Eye */}
              {blink >= 0.85 ? (
                <path
                  d={`M${300 - eyeRx} ${eyeCy} Q300 ${eyeCy + 6} ${300 + eyeRx} ${eyeCy}`}
                  fill="none"
                  stroke="#111827"
                  strokeWidth={6}
                  strokeLinecap="round"
                />
              ) : (
                <g
                  transform={`translate(300 ${eyeCy}) scale(1 ${openEyeScaleY}) translate(-300 -${eyeCy})`}
                >
                  <ellipse
                    cx={300}
                    cy={eyeCy}
                    rx={eyeRx}
                    ry={eyeRy}
                    fill="#FFFFFF"
                    stroke="#111827"
                    strokeWidth={6}
                  />
                  <circle
                    cx={298 + gazeOffsetX}
                    cy={eyeCy + gazeOffsetY}
                    r={pupilR}
                    fill="#111827"
                  />
                  <circle
                    cx={301 + gazeOffsetX}
                    cy={eyeCy - 4 + gazeOffsetY}
                    r={2.5}
                    fill="#FFFFFF"
                  />
                </g>
              )}

              {/* Eyebrows */}
              <KikoEyebrowsLayer expression={face.expression} />

              {/* 8-Viseme Mouth */}
              <KikoMouthLayer viseme={face.viseme} expression={face.expression} />

              {/* Optional Comic FX: Sweat Drop */}
              {face.showSweat ? (
                <path
                  d="M342 204 C342 204 354 222 354 231 A12 12 0 1 1 330 231 C330 222 342 204 342 204 Z"
                  fill="#38BDF8"
                  stroke="#111827"
                  strokeWidth={4.5}
                  strokeLinejoin="round"
                />
              ) : null}

              {/* Optional Comic FX: Shock Lines (Exact original from `kiko/kaget_melotot.svg`) */}
              {face.showShockLines ? (
                <path
                  d="M126 176 L152 192 M118 220 L146 224 M386 176 L360 192 M394 220 L366 224"
                  stroke="#F4C430"
                  strokeWidth={7}
                  strokeLinecap="round"
                />
              ) : null}
            </g>
          </g>
        </g>
      </g>
    </svg>
  );
};
