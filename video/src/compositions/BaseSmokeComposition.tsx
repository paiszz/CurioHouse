import React from "react";
import {
  AbsoluteFill,
  Audio,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import {
  extractSafeAudioFileName,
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

export const BaseSmokeComposition: React.FC<RenderProps> = (props) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const currentSec = fps > 0 ? frame / fps : 0;

  const timeline = Array.isArray(props.timeline) ? props.timeline : [];
  const words = Array.isArray(props.words) ? props.words : [];

  const activeScene = findActiveScene(timeline, currentSec);
  const activeWord = findActiveWord(words, currentSec);
  const audioFileName = extractSafeAudioFileName(props.audio?.localPath);

  const channelLabel = props.episode?.channelSlug
    ? props.episode.channelSlug.toUpperCase()
    : "CURIOHOUSE";
  const episodeNumber =
    typeof props.episode?.episodeNumber === "number" && props.episode.episodeNumber > 0
      ? `EP #${String(props.episode.episodeNumber).padStart(2, "0")}`
      : "SMOKE";

  const captionText =
    activeWord?.word ?? activeScene?.highlightText ?? "CurioHouse Smoke Test";

  const progressPct =
    durationInFrames > 0
      ? Math.min(100, Math.round(((frame + 1) / durationInFrames) * 100))
      : 0;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#1E1F24",
        color: "#F6F1E7",
        fontFamily: "sans-serif",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: "96px 64px",
        boxSizing: "border-box",
      }}
    >
      {audioFileName ? <Audio src={staticFile(audioFileName)} /> : null}

      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          borderBottom: "2px solid #4A4F57",
          paddingBottom: 24,
          fontSize: 32,
          letterSpacing: 2,
        }}
      >
        <span style={{ color: "#E6B84C", fontWeight: 700 }}>{channelLabel}</span>
        <span style={{ color: "#DFC49F", fontWeight: 600 }}>{episodeNumber}</span>
      </div>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 32,
          textAlign: "center",
          padding: "48px 32px",
          borderRadius: 24,
          backgroundColor: "#2A2C33",
          border: "3px solid #4E7EA8",
        }}
      >
        <div
          style={{
            fontSize: 64,
            fontWeight: 800,
            lineHeight: 1.2,
            color: "#F6F1E7",
          }}
        >
          {captionText}
        </div>

        {activeScene ? (
          <div
            style={{
              fontSize: 28,
              color: "#DFC49F",
            }}
          >
            {`Scene ${activeScene.sceneIndex + 1} · ${activeScene.location}`}
          </div>
        ) : null}
      </div>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
      >
        <div
          style={{
            width: "100%",
            height: 12,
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
            fontSize: 24,
            color: "#A3A8B2",
          }}
        >
          <span>{`t=${currentSec.toFixed(2)}s`}</span>
          <span>{`frame ${frame + 1}/${durationInFrames}`}</span>
        </div>
      </div>
    </AbsoluteFill>
  );
};
