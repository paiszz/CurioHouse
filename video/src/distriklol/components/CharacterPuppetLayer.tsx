import React from "react";
import { Img, staticFile } from "remotion";
import type { DistriklolPuppet25DState } from "../camera/types";
import {
  CHARACTER_BOTTOM_PX,
  CHARACTER_CONTACT_SHADOW_BOTTOM_PX,
  CHARACTER_CONTACT_SHADOW_HEIGHT_PX,
  CHARACTER_CONTACT_SHADOW_WIDTH_PX,
  CHARACTER_DISPLAY_HEIGHT,
  CHARACTER_TRANSFORM_ORIGIN,
} from "../layoutConfig";
import type { PuppetMotionState } from "../puppetMotion";
import type { DistriklolCharacterState } from "../viewModel";

export type CharacterPuppetLayerProps = {
  character: DistriklolCharacterState;
  puppetMotion: PuppetMotionState;
  puppet25D: DistriklolPuppet25DState;
};

/**
 * Re-exported baseline layout constants sourced from `layoutConfig.ts` (Option C+).
 */
export const DISTRIKLOL_CHARACTER_DISPLAY_HEIGHT = CHARACTER_DISPLAY_HEIGHT;
export const DISTRIKLOL_CHARACTER_BOTTOM_PX = CHARACTER_BOTTOM_PX;

/**
 * 2D Cartoon Cutout Puppet Layer for Distriklol (Kiko, Bara, Pak Kumis + accessory).
 *
 * - Renders staged SVGs via Remotion `<Img>` + `staticFile()` for crisp vectors
 *   and deterministic frame-ready loading (no async WebGL texture race).
 * - Uses an aspect-locked `512×768` box with feet pivot (`50% 94%`) so switching
 *   expressions or stacking Pak Kumis overlays never causes layout shift.
 */
export const CharacterPuppetLayer: React.FC<CharacterPuppetLayerProps> = ({
  character,
  puppetMotion,
  puppet25D,
}) => {
  const safeW =
    typeof character.width === "number" && character.width > 0
      ? character.width
      : 512;
  const safeH =
    typeof character.height === "number" && character.height > 0
      ? character.height
      : 768;

  const displayHeight = DISTRIKLOL_CHARACTER_DISPLAY_HEIGHT;
  const displayWidth = Math.round((displayHeight * safeW) / safeH);

  const safeShadowScaleX =
    Number.isFinite(puppetMotion.shadowScaleX) && puppetMotion.shadowScaleX > 0
      ? puppetMotion.shadowScaleX
      : 1;
  const safeShadowOpacity = Number.isFinite(puppetMotion.shadowOpacity)
    ? Math.max(0, Math.min(1, puppetMotion.shadowOpacity / 0.28))
    : 1;

  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: DISTRIKLOL_CHARACTER_BOTTOM_PX,
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-end",
        pointerEvents: "none",
        zIndex: 20,
      }}
    >
      {/* Camera-coupled 2.5D grounded stage: moves and scales both character and
          ground contact shadow coherently with `rig3D` around the feet pivot. */}
      <div
        style={{
          position: "relative",
          width: displayWidth,
          height: displayHeight,
          transform: puppet25D.cssTransform,
          transformOrigin: CHARACTER_TRANSFORM_ORIGIN,
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "center",
        }}
      >
        {/* Subtle feathered ground ambient shadow anchored directly at the shoes
            (inside the 2.5D camera stage, outside the puppet bounce transform so
            it stays planted on the floor across every camera preset and bounce). */}
        <div
          style={{
            position: "absolute",
            bottom: CHARACTER_CONTACT_SHADOW_BOTTOM_PX,
            width: CHARACTER_CONTACT_SHADOW_WIDTH_PX,
            height: CHARACTER_CONTACT_SHADOW_HEIGHT_PX,
            borderRadius: "50%",
            background:
              "radial-gradient(ellipse at center, rgba(15, 23, 42, 0.18) 0%, rgba(15, 23, 42, 0.07) 52%, rgba(15, 23, 42, 0) 76%)",
            transform: `scaleX(${safeShadowScaleX})`,
            opacity: safeShadowOpacity,
            pointerEvents: "none",
          }}
        />

        <div
          style={{
            position: "relative",
            width: displayWidth,
            height: displayHeight,
            transform: puppetMotion.cssTransform,
            transformOrigin: CHARACTER_TRANSFORM_ORIGIN,
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
          }}
        >
        {character.characterPublicPath ? (
          <Img
            src={staticFile(character.characterPublicPath)}
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              objectFit: "contain",
            }}
          />
        ) : (
          <div
            style={{
              width: 340,
              height: 460,
              borderRadius: 24,
              border: "4px solid #111827",
              backgroundColor: "rgba(244, 196, 48, 0.9)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontFamily: "sans-serif",
              fontSize: 32,
              fontWeight: 900,
              color: "#111827",
              textTransform: "uppercase",
            }}
          >
            {character.characterName}
          </div>
        )}

        {/* Optional Pak Kumis accessory overlay aligned 1:1 on the same 512×768 canvas */}
        {character.accessoryPublicPath ? (
          <Img
            src={staticFile(character.accessoryPublicPath)}
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              objectFit: "contain",
            }}
          />
        ) : null}
        </div>
      </div>
    </div>
  );
};
