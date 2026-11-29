import React from "react";
import { AbsoluteFill, interpolate } from "remotion";
import type { RedStringPoint } from "../viewModel";

export type RedStringProps = {
  points: readonly RedStringPoint[];
  sceneProgress: number;
};

/**
 * Lightweight frame-driven SVG investigation red string connecting evidence pins.
 * Draws progressively using `strokeDashoffset` driven strictly by `sceneProgress`.
 */
export const RedString: React.FC<RedStringProps> = ({
  points,
  sceneProgress,
}) => {
  if (!Array.isArray(points) || points.length < 2) {
    return null;
  }

  let totalLength = 0;
  for (let i = 1; i < points.length; i += 1) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    totalLength += Math.hypot(dx, dy);
  }
  const safeLength = Math.max(1, Math.round(totalLength));

  const drawProgress = interpolate(sceneProgress, [0, 0.45], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const dashOffset = safeLength * (1 - drawProgress);
  const pathData = points
    .map((pt, idx) => `${idx === 0 ? "M" : "L"} ${pt.x} ${pt.y}`)
    .join(" ");

  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      <svg
        width="1080"
        height="1920"
        viewBox="0 0 1080 1920"
        style={{ width: "100%", height: "100%" }}
      >
        <path
          d={pathData}
          fill="none"
          stroke="#A82828"
          strokeWidth={4}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={safeLength}
          strokeDashoffset={dashOffset}
          opacity={0.86}
        />
        {points.map((pt, idx) => {
          const pinThreshold = idx / Math.max(1, points.length - 1);
          const pinOpacity = interpolate(
            drawProgress,
            [Math.max(0, pinThreshold - 0.12), Math.min(1, pinThreshold + 0.05)],
            [0.25, 1],
            {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            }
          );
          return (
            <g key={idx} opacity={pinOpacity}>
              <circle cx={pt.x} cy={pt.y} r={9} fill="#8E2222" />
              <circle cx={pt.x} cy={pt.y} r={4} fill="#E6D8C3" />
            </g>
          );
        })}
      </svg>
    </AbsoluteFill>
  );
};
