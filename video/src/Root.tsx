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
    </>
  );
};
