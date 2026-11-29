import React from "react";
import {
  AbsoluteFill,
  Audio,
  Img,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import {
  extractSafeAudioFileName,
  validateSafeAssetPublicPath,
  type RenderAssetFileRef,
  type RenderProps,
  type RenderTimelineScene,
  type RenderWordTimestamp,
} from "../contracts";

function findActiveScene(
  timeline: readonly RenderTimelineScene[],
  currentSec: number
): RenderTimelineScene | null {
  for (const scene of timeline) {
    if (currentSec >= scene.startSec && currentSec < scene.endSec) {
      return scene;
    }
  }
  return timeline.length > 0 ? timeline[timeline.length - 1] : null;
}

function findActiveWord(
  words: readonly RenderWordTimestamp[],
  currentSec: number
): RenderWordTimestamp | null {
  for (const item of words) {
    if (currentSec >= item.startSec && currentSec <= item.endSec) {
      return item;
    }
  }
  return null;
}

function resolveSafeStaticSrc(
  ref: RenderAssetFileRef | null | undefined
): string | null {
  const safePath = validateSafeAssetPublicPath(ref?.publicPath);
  return safePath ? staticFile(safePath) : null;
}

export const AssetSmokeComposition: React.FC<RenderProps> = (props) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const currentSec = fps > 0 ? frame / fps : 0;

  const timeline = Array.isArray(props.timeline) ? props.timeline : [];
  const words = Array.isArray(props.words) ? props.words : [];

  const activeScene = findActiveScene(timeline, currentSec);
  const activeWord = findActiveWord(words, currentSec);
  const audioFileName = extractSafeAudioFileName(props.audio?.localPath);

  const channelSlug = props.episode?.channelSlug ?? "distriklol";
  const isLunaVault = channelSlug === "lunavault";
  const channelLabel = channelSlug.toUpperCase();
  const episodeNumber =
    typeof props.episode?.episodeNumber === "number" &&
    props.episode.episodeNumber > 0
      ? `EP #${String(props.episode.episodeNumber).padStart(2, "0")}`
      : "ASSET SMOKE";

  const elements = props.assets?.elements ?? {};
  const archiveBoardSrc = resolveSafeStaticSrc(elements.archive_board);
  const newspaperSrc = resolveSafeStaticSrc(elements.newspaper_clipping);
  const sepiaMapSrc = resolveSafeStaticSrc(elements.sepia_map);
  const rahasiaSrc = resolveSafeStaticSrc(elements.rahasia);
  const redactedSrc = resolveSafeStaticSrc(elements.redacted);

  const sceneAssets = activeScene?.assets;
  const charRef = sceneAssets?.characterAsset;
  const accRef = sceneAssets?.accessoryAsset;
  const charSrc = resolveSafeStaticSrc(charRef);
  const accSrc = resolveSafeStaticSrc(accRef);

  const charAspectWidth =
    typeof charRef?.width === "number" && charRef.width > 0 ? charRef.width : 512;
  const charAspectHeight =
    typeof charRef?.height === "number" && charRef.height > 0 ? charRef.height : 768;
  const stageMaxHeight = isLunaVault ? 860 : 940;
  const stageWidth = Math.round(
    (stageMaxHeight * charAspectWidth) / charAspectHeight
  );

  const captionText =
    activeWord?.word ?? activeScene?.highlightText ?? "CurioHouse Asset Smoke";

  const progressPct =
    durationInFrames > 0
      ? Math.min(100, Math.round(((frame + 1) / durationInFrames) * 100))
      : 0;

  const activeAssetLabel = sceneAssets
    ? [
        sceneAssets.characterName,
        sceneAssets.variantId,
        sceneAssets.accessoryId ? `+ ${sceneAssets.accessoryId}` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "No scene asset attached";

  return (
    <AbsoluteFill
      style={{
        backgroundColor: isLunaVault ? "#121318" : "#1E1F24",
        color: "#F6F1E7",
        fontFamily: "sans-serif",
        overflow: "hidden",
      }}
    >
      {audioFileName ? <Audio src={staticFile(audioFileName)} /> : null}

      {/* Optional channel background texture (e.g. LunaVault archive_board) */}
      {archiveBoardSrc ? (
        <AbsoluteFill style={{ opacity: 0.42 }}>
          <Img
            src={archiveBoardSrc}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
            }}
          />
        </AbsoluteFill>
      ) : null}

      {/* Optional channel collage elements (e.g. LunaVault newspaper_clipping & sepia_map) */}
      {newspaperSrc ? (
        <Img
          src={newspaperSrc}
          style={{
            position: "absolute",
            top: 230,
            left: 52,
            width: 470,
            height: 315,
            objectFit: "contain",
            transform: "rotate(-4deg)",
            opacity: 0.92,
          }}
        />
      ) : null}

      {sepiaMapSrc ? (
        <Img
          src={sepiaMapSrc}
          style={{
            position: "absolute",
            top: 250,
            right: 48,
            width: 470,
            height: 315,
            objectFit: "contain",
            transform: "rotate(3deg)",
            opacity: 0.92,
          }}
        />
      ) : null}

      {/* Main layout overlay */}
      <AbsoluteFill
        style={{
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "72px 56px 64px 56px",
          boxSizing: "border-box",
        }}
      >
        {/* Top HUD bar */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            borderBottom: "2px solid #4A4F57",
            paddingBottom: 20,
            fontSize: 30,
            letterSpacing: 2,
            backgroundColor: "rgba(30, 31, 36, 0.78)",
            padding: "16px 24px",
            borderRadius: 16,
          }}
        >
          <span style={{ color: "#E6B84C", fontWeight: 700 }}>{channelLabel}</span>
          <span style={{ color: "#DFC49F", fontWeight: 600 }}>{episodeNumber}</span>
        </div>

        {/* Center Visual Stage: Character + Optional Accessory Overlay + Stamps */}
        <div
          style={{
            position: "relative",
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 20,
            marginTop: isLunaVault ? 240 : 12,
          }}
        >
          <div
            style={{
              position: "relative",
              width: stageWidth,
              height: stageMaxHeight,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              borderRadius: 24,
              backgroundColor: isLunaVault
                ? "rgba(22, 24, 30, 0.45)"
                : "rgba(223, 196, 159, 0.12)",
              border: "2px solid rgba(223, 196, 159, 0.35)",
            }}
          >
            {charSrc ? (
              <Img
                src={charSrc}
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
                  fontSize: 30,
                  color: "#A3A8B2",
                  textAlign: "center",
                  padding: 32,
                }}
              >
                No Character Asset
              </div>
            )}

            {/* Accessory overlay aligned identically to base character canvas */}
            {accSrc ? (
              <Img
                src={accSrc}
                style={{
                  position: "absolute",
                  inset: 0,
                  width: "100%",
                  height: "100%",
                  objectFit: "contain",
                }}
              />
            ) : null}

            {/* Optional LunaVault stamp overlays */}
            {rahasiaSrc ? (
              <Img
                src={rahasiaSrc}
                style={{
                  position: "absolute",
                  top: 24,
                  right: -36,
                  width: 300,
                  height: 112,
                  objectFit: "contain",
                  transform: "rotate(12deg)",
                }}
              />
            ) : null}

            {redactedSrc ? (
              <Img
                src={redactedSrc}
                style={{
                  position: "absolute",
                  bottom: 24,
                  left: -32,
                  width: 280,
                  height: 70,
                  objectFit: "contain",
                }}
              />
            ) : null}
          </div>

          <div
            style={{
              fontSize: 24,
              color: "#DFC49F",
              backgroundColor: "rgba(30, 31, 36, 0.85)",
              padding: "10px 24px",
              borderRadius: 12,
              border: "1px solid #4A4F57",
            }}
          >
            {activeScene
              ? `Scene ${activeScene.sceneIndex + 1} · ${activeAssetLabel}`
              : activeAssetLabel}
          </div>
        </div>

        {/* Bottom Caption & Progress */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 16,
            backgroundColor: "rgba(30, 31, 36, 0.88)",
            padding: "24px 28px",
            borderRadius: 20,
            border: "2px solid #4E7EA8",
          }}
        >
          <div
            style={{
              fontSize: 52,
              fontWeight: 800,
              lineHeight: 1.15,
              textAlign: "center",
              color: "#F6F1E7",
            }}
          >
            {captionText}
          </div>

          <div
            style={{
              width: "100%",
              height: 10,
              backgroundColor: "#33363F",
              borderRadius: 6,
              overflow: "hidden",
            }}
          >
            <div
              style={{
                width: `${progressPct}%`,
                height: "100%",
                backgroundColor: "#4F9A6A",
              }}
            />
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              fontSize: 22,
              color: "#A3A8B2",
            }}
          >
            <span>{`t=${currentSec.toFixed(2)}s`}</span>
            <span>{`frame ${frame + 1}/${durationInFrames}`}</span>
          </div>
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
