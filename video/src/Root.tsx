import React from "react";
import { Composition, type CalculateMetadataFunction } from "remotion";
import {
  DEFAULT_COMPOSITION_FPS,
  DEFAULT_COMPOSITION_FRAMES,
  DEFAULT_COMPOSITION_HEIGHT,
  DEFAULT_COMPOSITION_WIDTH,
  DEFAULT_SMOKE_RENDER_PROPS,
  type RenderProps,
} from "./contracts";
import { AssetSmokeComposition } from "./compositions/AssetSmokeComposition";
import { BaseSmokeComposition } from "./compositions/BaseSmokeComposition";
import { DistriklolComposition } from "./distriklol/DistriklolComposition";
import {
  Hybrid25DComposition,
  type Hybrid25DCompositionProps,
} from "./distriklol/hybrid25d/Hybrid25DComposition";
import {
  DEFAULT_KIKO_PROTOTYPE_PROPS,
  KikoPrototypeComposition,
  PROTOTYPE_DEFAULT_FPS,
  PROTOTYPE_DEFAULT_FRAMES,
} from "./distriklol/prototype/KikoPrototypeComposition";
import {
  DEFAULT_MULTI_CHAR_PROTOTYPE_PROPS,
  MultiCharPrototypeComposition,
} from "./distriklol/prototype/MultiCharPrototypeComposition";
import {
  DEFAULT_HYBRID3D_PROOF_PROPS,
  Hybrid3DProofComposition,
} from "./distriklol/prototype/hybrid3d/Hybrid3DProofComposition";
import {
  DEFAULT_HYBRID3D_MULTICHAR_PROPS,
  Hybrid3DMultiCharComposition,
} from "./distriklol/prototype/hybrid3d/Hybrid3DMultiCharComposition";
import type { KikoPrototypeProps } from "./distriklol/prototype/types";
import { LunaVaultComposition } from "./lunavault/LunaVaultComposition";

const calculateSmokeMetadata: CalculateMetadataFunction<RenderProps> = ({
  props,
}) => {
  const width =
    typeof props.video?.width === "number" &&
    Number.isInteger(props.video.width) &&
    props.video.width > 0
      ? props.video.width
      : DEFAULT_COMPOSITION_WIDTH;

  const height =
    typeof props.video?.height === "number" &&
    Number.isInteger(props.video.height) &&
    props.video.height > 0
      ? props.video.height
      : DEFAULT_COMPOSITION_HEIGHT;

  const fps =
    typeof props.video?.fps === "number" &&
    Number.isInteger(props.video.fps) &&
    props.video.fps > 0
      ? props.video.fps
      : DEFAULT_COMPOSITION_FPS;

  const durationInFrames =
    typeof props.video?.totalFrames === "number" &&
    Number.isInteger(props.video.totalFrames) &&
    props.video.totalFrames > 0
      ? props.video.totalFrames
      : DEFAULT_COMPOSITION_FRAMES;

  return {
    width,
    height,
    fps,
    durationInFrames,
  };
};

const calculateHybrid25DMetadata: CalculateMetadataFunction<
  Hybrid25DCompositionProps
> = ({ props }) => {
  const width =
    typeof props.video?.width === "number" &&
    Number.isInteger(props.video.width) &&
    props.video.width > 0
      ? props.video.width
      : DEFAULT_COMPOSITION_WIDTH;

  const height =
    typeof props.video?.height === "number" &&
    Number.isInteger(props.video.height) &&
    props.video.height > 0
      ? props.video.height
      : DEFAULT_COMPOSITION_HEIGHT;

  const fps =
    typeof props.video?.fps === "number" &&
    Number.isInteger(props.video.fps) &&
    props.video.fps > 0
      ? props.video.fps
      : DEFAULT_COMPOSITION_FPS;

  const durationInFrames =
    typeof props.video?.totalFrames === "number" &&
    Number.isInteger(props.video.totalFrames) &&
    props.video.totalFrames > 0
      ? props.video.totalFrames
      : DEFAULT_COMPOSITION_FRAMES;

  return {
    width,
    height,
    fps,
    durationInFrames,
  };
};

const calculatePrototypeMetadata: CalculateMetadataFunction<
  KikoPrototypeProps
> = ({ props }) => {
  const fps =
    typeof props.fps === "number" && Number.isInteger(props.fps) && props.fps > 0
      ? props.fps
      : PROTOTYPE_DEFAULT_FPS;
  const durationInFrames =
    typeof props.totalFrames === "number" &&
    Number.isInteger(props.totalFrames) &&
    props.totalFrames > 0
      ? props.totalFrames
      : PROTOTYPE_DEFAULT_FRAMES;
  return {
    width: DEFAULT_COMPOSITION_WIDTH,
    height: DEFAULT_COMPOSITION_HEIGHT,
    fps,
    durationInFrames,
  };
};

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="BaseSmokeComposition"
        component={BaseSmokeComposition}
        width={DEFAULT_COMPOSITION_WIDTH}
        height={DEFAULT_COMPOSITION_HEIGHT}
        fps={DEFAULT_COMPOSITION_FPS}
        durationInFrames={DEFAULT_COMPOSITION_FRAMES}
        defaultProps={DEFAULT_SMOKE_RENDER_PROPS}
        calculateMetadata={calculateSmokeMetadata}
      />
      <Composition
        id="AssetSmokeComposition"
        component={AssetSmokeComposition}
        width={DEFAULT_COMPOSITION_WIDTH}
        height={DEFAULT_COMPOSITION_HEIGHT}
        fps={DEFAULT_COMPOSITION_FPS}
        durationInFrames={DEFAULT_COMPOSITION_FRAMES}
        defaultProps={DEFAULT_SMOKE_RENDER_PROPS}
        calculateMetadata={calculateSmokeMetadata}
      />
      <Composition
        id="LunaVaultComposition"
        component={LunaVaultComposition}
        width={DEFAULT_COMPOSITION_WIDTH}
        height={DEFAULT_COMPOSITION_HEIGHT}
        fps={DEFAULT_COMPOSITION_FPS}
        durationInFrames={DEFAULT_COMPOSITION_FRAMES}
        defaultProps={DEFAULT_SMOKE_RENDER_PROPS}
        calculateMetadata={calculateSmokeMetadata}
      />
      <Composition
        id="Distriklol"
        component={DistriklolComposition}
        width={DEFAULT_COMPOSITION_WIDTH}
        height={DEFAULT_COMPOSITION_HEIGHT}
        fps={DEFAULT_COMPOSITION_FPS}
        durationInFrames={DEFAULT_COMPOSITION_FRAMES}
        defaultProps={DEFAULT_SMOKE_RENDER_PROPS}
        calculateMetadata={calculateSmokeMetadata}
      />
      <Composition
        id="DistriklolHybrid25D"
        component={Hybrid25DComposition}
        width={DEFAULT_COMPOSITION_WIDTH}
        height={DEFAULT_COMPOSITION_HEIGHT}
        fps={DEFAULT_COMPOSITION_FPS}
        durationInFrames={DEFAULT_COMPOSITION_FRAMES}
        defaultProps={DEFAULT_SMOKE_RENDER_PROPS}
        calculateMetadata={calculateHybrid25DMetadata}
      />
      <Composition
        id="DistriklolRigPrototype"
        component={KikoPrototypeComposition}
        width={DEFAULT_COMPOSITION_WIDTH}
        height={DEFAULT_COMPOSITION_HEIGHT}
        fps={PROTOTYPE_DEFAULT_FPS}
        durationInFrames={PROTOTYPE_DEFAULT_FRAMES}
        defaultProps={DEFAULT_KIKO_PROTOTYPE_PROPS}
        calculateMetadata={calculatePrototypeMetadata}
      />
      <Composition
        id="DistriklolMultiCharPrototype"
        component={MultiCharPrototypeComposition}
        width={DEFAULT_COMPOSITION_WIDTH}
        height={DEFAULT_COMPOSITION_HEIGHT}
        fps={PROTOTYPE_DEFAULT_FPS}
        durationInFrames={PROTOTYPE_DEFAULT_FRAMES}
        defaultProps={DEFAULT_MULTI_CHAR_PROTOTYPE_PROPS}
        calculateMetadata={calculatePrototypeMetadata}
      />
      <Composition
        id="DistriklolHybrid3DProof"
        component={Hybrid3DProofComposition}
        width={DEFAULT_COMPOSITION_WIDTH}
        height={DEFAULT_COMPOSITION_HEIGHT}
        fps={PROTOTYPE_DEFAULT_FPS}
        durationInFrames={PROTOTYPE_DEFAULT_FRAMES}
        defaultProps={DEFAULT_HYBRID3D_PROOF_PROPS}
        calculateMetadata={calculatePrototypeMetadata}
      />
      <Composition
        id="DistriklolHybrid3DMultiChar"
        component={Hybrid3DMultiCharComposition}
        width={DEFAULT_COMPOSITION_WIDTH}
        height={DEFAULT_COMPOSITION_HEIGHT}
        fps={PROTOTYPE_DEFAULT_FPS}
        durationInFrames={PROTOTYPE_DEFAULT_FRAMES}
        defaultProps={DEFAULT_HYBRID3D_MULTICHAR_PROPS}
        calculateMetadata={calculatePrototypeMetadata}
      />
    </>
  );
};
