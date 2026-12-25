/**
 * Pak Kumis Character Accessory Variants (`satpam`, `pak_rt`, `pedagang`, `bos`)
 * for Distriklol Hybrid 2.5D Engine (Increment 3.6D).
 *
 * Character Preservation & Non-Invasive Reuse:
 * - Wraps the existing articulated `PakKumisRigSvg` (`prototype/PakKumisRigSvg.tsx`)
 *   WITHOUT modifying any file inside `prototype/`.
 * - Every accessory's SVG bounding box is strictly validated against Pak Kumis's
 *   verified face safe zones (`512×768` viewBox):
 *     - Eyes + brows safe zone : `y ∈ [206, 265]`
 *     - Mustache + 8-viseme mouth safe zone : `y ∈ [272, 346]`
 *   Headwear stays strictly above eyes (`maxY <= 198`) and torso/chest accessories
 *   stay strictly below mouth/chin (`minY >= 368`), guaranteeing zero obstruction
 *   of eyes, brows, mustache, or lip-sync visemes!
 * - Default deterministic fallback is `"satpam"`.
 */

import React from "react";
import {
  PakKumisRigSvg,
  type PakKumisRigSvgProps,
} from "../prototype/PakKumisRigSvg";
import type { PakKumisAccessoryVariant } from "./types";

export const DEFAULT_PAK_KUMIS_VARIANT: Exclude<PakKumisAccessoryVariant, "none"> =
  "satpam";

export const PAK_KUMIS_SUPPORTED_VARIANTS: readonly Exclude<
  PakKumisAccessoryVariant,
  "none"
>[] = ["satpam", "pak_rt", "pedagang", "bos"] as const;

export type SvgRectBounds = Readonly<{
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}>;

/** Verified face safe zones from `PakKumisRigSvg.tsx` (`512×768` viewBox). */
export const PAK_KUMIS_EYE_SAFE_ZONE: SvgRectBounds = {
  minX: 190,
  maxX: 322,
  minY: 206,
  maxY: 265,
};

export const PAK_KUMIS_MOUTH_SAFE_ZONE: SvgRectBounds = {
  minX: 192,
  maxX: 320,
  minY: 272,
  maxY: 346,
};

export type PakKumisVariantSpec = Readonly<{
  id: Exclude<PakKumisAccessoryVariant, "none">;
  label: string;
  description: string;
  headwearBounds: SvgRectBounds | null;
  chestBounds: SvgRectBounds | null;
}>;

const VARIANT_SPECS: Readonly<
  Record<Exclude<PakKumisAccessoryVariant, "none">, PakKumisVariantSpec>
> = {
  satpam: {
    id: "satpam",
    label: "Pak Kumis — Satpam",
    description: "Topi satpam biru dengan bintang kuning dan lencana dada resmi.",
    headwearBounds: { minX: 156, maxX: 356, minY: 84, maxY: 196 },
    chestBounds: { minX: 278, maxX: 326, minY: 406, maxY: 462 },
  },
  pak_rt: {
    id: "pak_rt",
    label: "Pak Kumis — Pak RT",
    description: "Peci hitam nasional dengan list emas halus dan pin jabatan di dada.",
    headwearBounds: { minX: 170, maxX: 342, minY: 92, maxY: 176 },
    chestBounds: { minX: 282, maxX: 324, minY: 408, maxY: 446 },
  },
  pedagang: {
    id: "pedagang",
    label: "Pak Kumis — Pedagang Warung",
    description: "Topi koki/warung putih krem dan tali celemek merah bata di dada.",
    headwearBounds: { minX: 172, maxX: 340, minY: 74, maxY: 176 },
    chestBounds: { minX: 198, maxX: 314, minY: 382, maxY: 520 },
  },
  bos: {
    id: "bos",
    label: "Pak Kumis — Bos / Atasan",
    description: "Dasi merah formal di kerah kemeja dan pin emas eksekutif.",
    headwearBounds: null,
    chestBounds: { minX: 238, maxX: 322, minY: 372, maxY: 516 },
  },
};

export type PakKumisVariantResolution = {
  variant: Exclude<PakKumisAccessoryVariant, "none">;
  spec: PakKumisVariantSpec;
  usedVariantFallback: boolean;
};

function normalizeVariantToken(raw: unknown): string {
  if (typeof raw !== "string") {
    return "";
  }
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/**
 * Explicit compatibility aliases from Ekko staged accessory asset IDs to
 * canonical Hybrid 2.5D Pak Kumis variant IDs (Increment 3.6M-G-H3E).
 */
const PAK_KUMIS_VARIANT_ALIASES: Readonly<
  Record<string, Exclude<PakKumisAccessoryVariant, "none">>
> = {
  penjual: "pedagang",
};

/**
 * Resolves a verified Pak Kumis accessory variant deterministically.
 * - Omitted (`null`/`undefined`/`""`): returns default `"satpam"` (`usedVariantFallback: false`).
 * - Known variant (`satpam`, `pak_rt`, `pedagang`, `bos`) or explicit alias (`penjual` -> `pedagang`):
 *   returns matched canonical variant (`usedVariantFallback: false`).
 * - Unknown non-empty value: falls back deterministically to `"satpam"` (`usedVariantFallback: true`).
 */
export function resolvePakKumisAccessoryVariant(
  rawVariant: unknown
): PakKumisVariantResolution {
  if (rawVariant === null || rawVariant === undefined) {
    return {
      variant: DEFAULT_PAK_KUMIS_VARIANT,
      spec: VARIANT_SPECS[DEFAULT_PAK_KUMIS_VARIANT],
      usedVariantFallback: false,
    };
  }

  if (typeof rawVariant !== "string") {
    return {
      variant: DEFAULT_PAK_KUMIS_VARIANT,
      spec: VARIANT_SPECS[DEFAULT_PAK_KUMIS_VARIANT],
      usedVariantFallback: true,
    };
  }

  const trimmed = rawVariant.trim();
  if (trimmed.length === 0) {
    return {
      variant: DEFAULT_PAK_KUMIS_VARIANT,
      spec: VARIANT_SPECS[DEFAULT_PAK_KUMIS_VARIANT],
      usedVariantFallback: false,
    };
  }

  const normalized = normalizeVariantToken(trimmed);
  const canonical = PAK_KUMIS_VARIANT_ALIASES[normalized] ?? normalized;
  if (
    canonical === "satpam" ||
    canonical === "pak_rt" ||
    canonical === "pedagang" ||
    canonical === "bos"
  ) {
    return {
      variant: canonical,
      spec: VARIANT_SPECS[canonical],
      usedVariantFallback: false,
    };
  }

  return {
    variant: DEFAULT_PAK_KUMIS_VARIANT,
    spec: VARIANT_SPECS[DEFAULT_PAK_KUMIS_VARIANT],
    usedVariantFallback: true,
  };
}

export function getPakKumisVariantSpec(
  variant: Exclude<PakKumisAccessoryVariant, "none">
): PakKumisVariantSpec {
  return VARIANT_SPECS[variant];
}

export function rectsOverlap(a: SvgRectBounds, b: SvgRectBounds): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
}

export type PakKumisHybridRigSvgProps = Omit<
  PakKumisRigSvgProps,
  "showSatpamAccessory"
> & {
  accessoryVariant?: PakKumisAccessoryVariant | string | null;
};

/**
 * Renders Pak Kumis reusing `PakKumisRigSvg` directly and layering verified
 * profession accessories (`satpam`, `pak_rt`, `pedagang`, `bos`) cleanly outside
 * the eye (`206..265`) and mouth/mustache (`272..346`) zones.
 */
export const PakKumisHybridRigSvg: React.FC<PakKumisHybridRigSvgProps> = ({
  accessoryVariant,
  pose,
  face,
  width = 512,
  height = 768,
  holdClipboard = false,
  showGroundShadow = false,
}) => {
  const { variant } = resolvePakKumisAccessoryVariant(accessoryVariant);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 768"
      width={width}
      height={height}
      data-pak-kumis-variant={variant}
    >
      {/* Base articulated Pak Kumis rig (Satpam built-in when variant === "satpam") */}
      <PakKumisRigSvg
        pose={pose}
        face={face}
        width={512}
        height={768}
        showSatpamAccessory={variant === "satpam"}
        holdClipboard={holdClipboard}
        showGroundShadow={showGroundShadow}
      />

      {/* Non-intrusive profession accessory overlays for pak_rt, pedagang, bos */}
      {variant === "pak_rt" ? (
        <g data-accessory-layer="pak_rt">
          {/* Black Indonesian Peci above eyes (y: 92..176) */}
          <g
            transform={`translate(0 ${pose.torsoTranslateY + pose.headTranslateY}) rotate(${pose.headTiltDeg} 256 348)`}
          >
            <path
              d="M174 172 L182 102 Q256 90 330 102 L338 172 Q256 180 174 172 Z"
              fill="#111827"
              stroke="#090D16"
              strokeWidth={7}
              strokeLinejoin="round"
            />
            <path
              d="M180 158 Q256 166 332 158"
              fill="none"
              stroke="#EAB308"
              strokeWidth={5}
            />
          </g>
          {/* Gold RT chest pin below chin (y: 408..446) */}
          <g transform={`translate(0 ${pose.torsoTranslateY})`}>
            <rect
              x={284}
              y={410}
              width={38}
              height={22}
              rx={5}
              fill="#1E3A8A"
              stroke="#111827"
              strokeWidth={4}
            />
            <line
              x1={292}
              y1={421}
              x2={314}
              y2={421}
              stroke="#FACC15"
              strokeWidth={4}
              strokeLinecap="round"
            />
          </g>
        </g>
      ) : null}

      {variant === "pedagang" ? (
        <g data-accessory-layer="pedagang">
          {/* Classic Warung / Chef Cap above eyes (y: 74..176) */}
          <g
            transform={`translate(0 ${pose.torsoTranslateY + pose.headTranslateY}) rotate(${pose.headTiltDeg} 256 348)`}
          >
            <path
              d="M182 146 C168 106 202 74 256 76 C310 74 344 106 330 146 Z"
              fill="#FFFBEB"
              stroke="#111827"
              strokeWidth={7}
              strokeLinejoin="round"
            />
            <rect
              x={178}
              y={144}
              width={156}
              height={28}
              rx={8}
              fill="#FDE68A"
              stroke="#111827"
              strokeWidth={6}
            />
          </g>
          {/* Apron bib & straps on torso below mouth (y: 382..520) */}
          <g transform={`translate(0 ${pose.torsoTranslateY})`}>
            <path
              d="M210 388 L226 388 L226 424 L286 424 L286 388 L302 388 L308 516 L204 516 Z"
              fill="#C2410C"
              stroke="#111827"
              strokeWidth={6}
              strokeLinejoin="round"
            />
            <rect
              x={230}
              y={452}
              width={52}
              height={32}
              rx={6}
              fill="#9A3412"
              stroke="#111827"
              strokeWidth={4}
            />
          </g>
        </g>
      ) : null}

      {variant === "bos" ? (
        <g data-accessory-layer="bos">
          {/* Formal red power tie & gold executive lapel pin on torso (y: 372..516) */}
          <g transform={`translate(0 ${pose.torsoTranslateY})`}>
            <polygon
              points="244,376 268,376 262,400 250,400"
              fill="#DC2626"
              stroke="#111827"
              strokeWidth={5}
              strokeLinejoin="round"
            />
            <polygon
              points="250,400 262,400 272,494 256,514 240,494"
              fill="#B91C1C"
              stroke="#111827"
              strokeWidth={5}
              strokeLinejoin="round"
            />
            <circle
              cx={304}
              cy={424}
              r={10}
              fill="#FACC15"
              stroke="#111827"
              strokeWidth={4}
            />
          </g>
        </g>
      ) : null}
    </svg>
  );
};
