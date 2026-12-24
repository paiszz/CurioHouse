/**
 * Isolated Hybrid 2.5D Composition Entry Point (Increment 3.6F).
 *
 * Integrates all Increment 3.6A–3.6E foundations into one isolated Remotion
 * composition consuming Production `RenderProps` (`schemaVersion: 1`) with
 * ZERO hard-coded EP #9002 data and ZERO modifications to `Root.tsx` or
 * Production compositions:
 * - 3.6A: `buildHybrid25DFrameState()` pure adapter
 * - 3.6B: `speakerGating.ts` fail-closed verified speaker gating
 * - 3.6C: `cameraMapping.ts` 12-preset Production -> 3D perspective mapping
 * - 3.6D: `environmentRegistry.ts` (5 environments) & `pakKumisVariants.tsx` (4 variants)
 * - 3.6E: `SvgTextureCache` & `useHybrid25DSvgTexture` bounded cached billboards
 */

import React, { useCallback, useEffect, useMemo, useRef } from "react";
import {
  AbsoluteFill,
  Audio,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type * as THREE from "three";
import type { RenderProps } from "../../contracts";
import {
  BaraRigSvg,
  type BaraExpressionId,
} from "../prototype/BaraRigSvg";
import {
  KikoRigSvg,
  type KikoRigSvgProps,
} from "../prototype/KikoRigSvg";
import type { PakKumisExpressionId } from "../prototype/PakKumisRigSvg";
import { PROTOTYPE_SUBTITLE_LAYOUT } from "../prototype/KikoPrototypeComposition";
import {
  HYBRID3D_SVG_HEIGHT,
  HYBRID3D_SVG_WIDTH,
} from "../prototype/hybrid3d/hybrid3dMath";
import { buildHybrid25DFrameState } from "./adapter";
import {
  Hybrid25DScene,
  type Hybrid25DSceneProps,
} from "./Hybrid25DScene";
import { useHybrid25DSvgTexture } from "./Hybrid25DSvgBillboard";
import { PakKumisHybridRigSvg } from "./pakKumisVariants";
import {
  DEFAULT_SVG_TEXTURE_CACHE_MAX_ENTRIES,
  SvgTextureCache,
  type SvgTextureCacheStats,
} from "./svgTextureCache";
import {
  HYBRID25D_ACTOR_IDS,
  type Hybrid25DActorId,
  type Hybrid25DFrameOptions,
  type Hybrid25DFrameState,
  type PakKumisAccessoryVariant,
} from "./types";

export function mapActorExpressionToPakKumisExpression(
  expression: Hybrid25DFrameState["actors"]["pak_kumis"]["face"]["expression"],
  gesture?: string
): PakKumisExpressionId {
  if (expression === "bingung" || expression === "kaget") {
    return "curiga";
  }
  if (gesture === "hands_on_hips") {
    return "tegas";
  }
  return "datar";
}

export function buildHybrid25DPakKumisRigElement(
  actor: Hybrid25DFrameState["actors"]["pak_kumis"]
): React.ReactElement {
  return (
    <PakKumisHybridRigSvg
      accessoryVariant={actor.accessoryVariant}
      pose={actor.pose}
      face={{
        expression: mapActorExpressionToPakKumisExpression(
          actor.face.expression,
          actor.gesture
        ),
        viseme: actor.face.viseme,
        jawOpen: actor.face.jawOpen,
        blinkProgress: actor.face.blinkProgress,
        gaze: actor.face.gaze,
      }}
      width={HYBRID3D_SVG_WIDTH}
      height={HYBRID3D_SVG_HEIGHT}
      showGroundShadow={false}
    />
  );
}

export function mapActorExpressionToBaraExpression(
  expression: Hybrid25DFrameState["actors"]["bara"]["face"]["expression"]
): BaraExpressionId {
  if (expression === "senyum") {
    return "sinis";
  }
  if (expression === "bingung" || expression === "kaget") {
    return "angkat_alis";
  }
  return "datar";
}

export function buildHybrid25DBaraRigElement(
  actor: Hybrid25DFrameState["actors"]["bara"]
): React.ReactElement {
  // Bara keeps iconic hands-in-pockets during REST/listener/idle and uses his
  // articulated maroon sleeves (`handsInPockets=false`) while actively speaking.
  const handsInPockets = !actor.isSpeaking;
  return (
    <BaraRigSvg
      pose={actor.pose}
      face={{
        expression: mapActorExpressionToBaraExpression(actor.face.expression),
        viseme: actor.face.viseme,
        blinkProgress: actor.face.blinkProgress,
        gaze: actor.face.gaze,
      }}
      handsInPockets={handsInPockets}
      width={HYBRID3D_SVG_WIDTH}
      height={HYBRID3D_SVG_HEIGHT}
      showGroundShadow={false}
    />
  );
}

export type Hybrid25DCompositionProps = Omit<RenderProps, "speakerTimeline"> & {
  /** Optional verified speaker attribution (never inferred from timeline/words). */
  speakerTimeline?: Hybrid25DFrameOptions["speakerTimeline"];
  /** Optional verified Pak Kumis accessory variant override. */
  pakKumisAccessoryVariant?: Hybrid25DFrameOptions["pakKumisAccessoryVariant"];
  /** Optional explicit scene actor presence list (decoupled from speech activity). */
  visibleActors?: Hybrid25DFrameOptions["visibleActors"];
  /** Optional diagnostics overlay (default `false`; hidden in normal renders). */
  showDiagnostics?: boolean;
};

export type Hybrid25DDiagnosticsSnapshot = {
  environmentId: Hybrid25DFrameState["environmentId"];
  activeSpeaker: Hybrid25DFrameState["speaker"]["activeSpeaker"];
  speakerResolutionReason: Hybrid25DFrameState["speaker"]["resolutionReason"];
  cameraPreset: Hybrid25DFrameState["cameraPreset"];
  visibleActorCount: number;
  visibleActors: Hybrid25DActorId[];
  pakKumisAccessoryVariant: PakKumisAccessoryVariant;
  audioFileName: string | null;
  hasSafeAudio: boolean;
  usedFallback: boolean;
  missingOrInvalidInputs: string[];
  cacheStats: SvgTextureCacheStats | null;
};

/**
 * Pure diagnostics builder used for optional 3.6F/3.6G inspection without
 * attaching any permanent debug HUD to rendered frames.
 */
export function buildHybrid25DDiagnostics(
  state: Hybrid25DFrameState,
  cacheStats: SvgTextureCacheStats | null = null
): Hybrid25DDiagnosticsSnapshot {
  const visibleActors = HYBRID25D_ACTOR_IDS.filter(
    (id) => state.actors[id].visible
  );
  const missingOrInvalidInputs: string[] = [];

  if (state.totalScenes === 0) {
    missingOrInvalidInputs.push("empty_timeline");
  }
  if (state.locationMatch.isFallback) {
    missingOrInvalidInputs.push("location_fallback");
  }
  if (!state.audio.hasSafeAudio) {
    missingOrInvalidInputs.push("missing_or_unsafe_audio");
  }
  if (state.speaker.resolutionReason === "no_verified_source") {
    missingOrInvalidInputs.push("no_verified_speaker_timeline");
  }
  if (state.productionCameraState.usedFallback) {
    missingOrInvalidInputs.push("camera_fallback");
  }

  return {
    environmentId: state.environmentId,
    activeSpeaker: state.speaker.activeSpeaker,
    speakerResolutionReason: state.speaker.resolutionReason,
    cameraPreset: state.cameraPreset,
    visibleActorCount: visibleActors.length,
    visibleActors,
    pakKumisAccessoryVariant: state.actors.pak_kumis.accessoryVariant,
    audioFileName: state.audio.audioFileName,
    hasSafeAudio: state.audio.hasSafeAudio,
    usedFallback: state.usedFallback,
    missingOrInvalidInputs,
    cacheStats,
  };
}

export type Hybrid25DCompositionViewProps = {
  props: Hybrid25DCompositionProps | null | undefined;
  frame: number;
  fps: number;
  width: number;
  height: number;
  /** Optional externally owned cache (for lifecycle/integration testing). */
  textureCache?: SvgTextureCache<THREE.CanvasTexture>;
  /** Optional scene renderer override for headless SSR/integration tests. */
  renderScene?: (sceneProps: Hybrid25DSceneProps, state: Hybrid25DFrameState) => React.ReactNode;
  /** Optional audio renderer override for headless SSR/integration tests (defaults to Remotion `<Audio />`). */
  renderAudio?: (audioFileName: string, startFrom: number) => React.ReactNode;
};

/**
 * Core Composition View accepting explicit `(frame, fps, width, height)` so it
 * can be driven both by Remotion hooks (`Hybrid25DComposition`) and deterministic
 * React integration tests without hard-coded EP #9002 data.
 */
export const Hybrid25DCompositionView: React.FC<Hybrid25DCompositionViewProps> = ({
  props,
  frame,
  fps,
  width,
  height,
  textureCache,
  renderScene,
  renderAudio,
}) => {
  const ownCacheRef = useRef<SvgTextureCache<THREE.CanvasTexture> | null>(null);
  if (!textureCache && ownCacheRef.current === null) {
    ownCacheRef.current = new SvgTextureCache<THREE.CanvasTexture>(
      DEFAULT_SVG_TEXTURE_CACHE_MAX_ENTRIES
    );
  }
  const activeCache = textureCache ?? ownCacheRef.current!;

  // Dispose internally created cache cleanly on composition unmount
  useEffect(() => {
    const owned = ownCacheRef.current;
    return () => {
      if (!textureCache && owned) {
        owned.disposeAll();
      }
    };
  }, [textureCache]);

  const state = useMemo(
    () =>
      buildHybrid25DFrameState(props as RenderProps | null | undefined, frame, fps, {
        speakerTimeline: props?.speakerTimeline,
        pakKumisAccessoryVariant: props?.pakKumisAccessoryVariant,
        visibleActors: props?.visibleActors,
      }),
    [props, frame, fps]
  );

  // 1. Kiko cached SVG texture (skipped when hidden)
  const kikoVisualState = useMemo(
    () => ({
      actorId: "kiko" as const,
      width: HYBRID3D_SVG_WIDTH,
      height: HYBRID3D_SVG_HEIGHT,
      accessoryVariant: "none" as const,
      face: state.actors.kiko.face,
      pose: state.actors.kiko.pose,
    }),
    [state.actors.kiko.face, state.actors.kiko.pose]
  );
  const renderKikoSvg = useCallback(
    () => (
      <KikoRigSvg
        pose={state.actors.kiko.pose}
        face={state.actors.kiko.face as KikoRigSvgProps["face"]}
        width={HYBRID3D_SVG_WIDTH}
        height={HYBRID3D_SVG_HEIGHT}
        showGroundShadow={false}
      />
    ),
    [state.actors.kiko.pose, state.actors.kiko.face]
  );
  const kikoTex = useHybrid25DSvgTexture({
    visible: state.actors.kiko.visible,
    visualState: kikoVisualState,
    renderSvgElement: renderKikoSvg,
    cache: activeCache,
    label: "hybrid25d-kiko",
  });

  // 2. Pak Kumis cached SVG texture with 4 verified variants (skipped when hidden)
  const pkVisualState = useMemo(
    () => ({
      actorId: "pak_kumis" as const,
      width: HYBRID3D_SVG_WIDTH,
      height: HYBRID3D_SVG_HEIGHT,
      accessoryVariant: state.actors.pak_kumis.accessoryVariant,
      face: state.actors.pak_kumis.face,
      pose: state.actors.pak_kumis.pose,
    }),
    [
      state.actors.pak_kumis.accessoryVariant,
      state.actors.pak_kumis.face,
      state.actors.pak_kumis.pose,
    ]
  );
  const renderPakKumisSvg = useCallback(
    () => buildHybrid25DPakKumisRigElement(state.actors.pak_kumis),
    [state.actors.pak_kumis]
  );
  const pakKumisTex = useHybrid25DSvgTexture({
    visible: state.actors.pak_kumis.visible,
    visualState: pkVisualState,
    renderSvgElement: renderPakKumisSvg,
    cache: activeCache,
    label: "hybrid25d-pak-kumis",
  });

  // 3. Bara cached SVG texture (skipped when hidden)
  const baraHandsInPockets = !state.actors.bara.isSpeaking;
  const baraVisualState = useMemo(
    () => ({
      actorId: "bara" as const,
      width: HYBRID3D_SVG_WIDTH,
      height: HYBRID3D_SVG_HEIGHT,
      accessoryVariant: "none" as const,
      handsInPockets: baraHandsInPockets,
      face: state.actors.bara.face,
      pose: state.actors.bara.pose,
    }),
    [baraHandsInPockets, state.actors.bara.face, state.actors.bara.pose]
  );
  const renderBaraSvg = useCallback(
    () => buildHybrid25DBaraRigElement(state.actors.bara),
    [state.actors.bara]
  );
  const baraTex = useHybrid25DSvgTexture({
    visible: state.actors.bara.visible,
    visualState: baraVisualState,
    renderSvgElement: renderBaraSvg,
    cache: activeCache,
    label: "hybrid25d-bara",
  });

  const sceneProps: Hybrid25DSceneProps = {
    width,
    height,
    environment: state.environment,
    camera: state.camera,
    kiko: {
      visible: state.actors.kiko.visible,
      texture: kikoTex.texture,
      revision: kikoTex.revision,
      transform: state.actors.kiko.transform,
    },
    pakKumis: {
      visible: state.actors.pak_kumis.visible,
      texture: pakKumisTex.texture,
      revision: pakKumisTex.revision,
      transform: state.actors.pak_kumis.transform,
    },
    bara: {
      visible: state.actors.bara.visible,
      texture: baraTex.texture,
      revision: baraTex.revision,
      transform: state.actors.bara.transform,
    },
  };

  const showDiagnostics = Boolean(props?.showDiagnostics);
  const diagnostics = showDiagnostics
    ? buildHybrid25DDiagnostics(state, activeCache.getStats())
    : null;

  const activeLine = state.subtitle.line;
  const activeIdx = state.subtitle.activeWordIndexInLine;

  return (
    <AbsoluteFill
      data-hybrid25d-composition="true"
      data-environment-id={state.environmentId}
      data-camera-preset={state.cameraPreset}
      data-active-speaker={state.speaker.activeSpeaker}
      data-pak-kumis-variant={state.actors.pak_kumis.accessoryVariant}
      data-used-fallback={String(state.usedFallback)}
      style={{
        backgroundColor: state.environment.palette.skyColor,
        overflow: "hidden",
      }}
    >
      {/* Audio strictly from validated RenderProps.audio.localPath (no hard-coded EP #9002) */}
      {state.audio.hasSafeAudio && state.audio.audioFileName ? (
        renderAudio ? (
          renderAudio(state.audio.audioFileName, state.audio.audioStartFrame)
        ) : (
          <Audio
            src={staticFile(state.audio.audioFileName)}
            startFrom={state.audio.audioStartFrame}
          />
        )
      ) : null}

      {/* Layer 1–5: Unified 3D Environment, Props, Ground/Shadow & Cached Character Billboards */}
      {renderScene ? renderScene(sceneProps, state) : <Hybrid25DScene {...sceneProps} />}

      {/* Layer 6: Centered 9:16 Safe-Area Subtitles (Increment 3.3 approved layout) */}
      {activeLine ? (
        <div
          data-hybrid25d-subtitle="true"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: PROTOTYPE_SUBTITLE_LAYOUT.bottomPx,
            display: "flex",
            justifyContent: "center",
            paddingLeft: PROTOTYPE_SUBTITLE_LAYOUT.symmetricPaddingXPx,
            paddingRight: PROTOTYPE_SUBTITLE_LAYOUT.symmetricPaddingXPx,
            pointerEvents: "none",
            zIndex: 40,
          }}
        >
          <div
            style={{
              textAlign: "center",
              fontFamily: "'Plus Jakarta Sans', 'Segoe UI', sans-serif",
              fontWeight: 800,
              fontSize: 48,
              lineHeight: 1.24,
              color: "#FFFFFF",
              textShadow:
                "0 4px 12px rgba(15,23,42,0.88), -2px -2px 0 #0F172A, 2px -2px 0 #0F172A, -2px 2px 0 #0F172A, 2px 2px 0 #0F172A",
            }}
          >
            {activeLine.words.map((entry, idx) => (
              <span
                key={`${activeLine.lineIndex}-${idx}`}
                style={{
                  color: idx === activeIdx ? "#FACC15" : "#FFFFFF",
                  marginRight: idx < activeLine.words.length - 1 ? 12 : 0,
                }}
              >
                {entry.word.word}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {/* Layer 7: Optional Diagnostics Overlay (OFF by default, never on final output) */}
      {diagnostics ? (
        <div
          data-hybrid25d-diagnostics="true"
          style={{
            position: "absolute",
            top: 24,
            left: 24,
            padding: "10px 14px",
            borderRadius: 8,
            backgroundColor: "rgba(15, 23, 42, 0.78)",
            color: "#F8FAFC",
            fontFamily: "'JetBrains Mono', monospace",
            fontSize: 16,
            lineHeight: 1.4,
            zIndex: 80,
          }}
        >
          <div>{`env=${diagnostics.environmentId} | cam=${diagnostics.cameraPreset}`}</div>
          <div>{`speaker=${diagnostics.activeSpeaker} (${diagnostics.speakerResolutionReason})`}</div>
          <div>{`actors=${diagnostics.visibleActorCount} | pk=${diagnostics.pakKumisAccessoryVariant} | fb=${diagnostics.usedFallback}`}</div>
        </div>
      ) : null}
    </AbsoluteFill>
  );
};

/**
 * Remotion Composition Entry Point for Hybrid 2.5D (Isolated — NOT registered in `Root.tsx`).
 */
export const Hybrid25DComposition: React.FC<Hybrid25DCompositionProps> = (
  props
) => {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();

  return (
    <Hybrid25DCompositionView
      props={props}
      frame={frame}
      fps={fps}
      width={width}
      height={height}
    />
  );
};
