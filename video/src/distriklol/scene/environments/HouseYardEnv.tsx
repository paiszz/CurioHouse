import React from "react";
import { GROUND_Y, SURFACE_OVERLAY_Y } from "../sceneConfig";

const FENCE_POST_X = [-2.35, -1.75, -1.15, 1.15, 1.75, 2.35] as const;

/**
 * `house_yard` — Halaman depan rumah Kiko (25 meshes).
 * Foreground: walkway & flower pots; Midground: white picket fence;
 * Background: Kiko's terracotta-roofed house & stylized trees.
 */
export const HouseYardEnv: React.FC = () => {
  return (
    <group name="env-house-yard">
      {/* Ground: warm daylight lawn */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, GROUND_Y, -2]}
        receiveShadow
      >
        <planeGeometry args={[28, 28]} />
        <meshStandardMaterial color="#8FC084" roughness={0.9} />
      </mesh>

      {/* Foreground-to-door concrete walkway */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, SURFACE_OVERLAY_Y, 0.2]}
        receiveShadow
      >
        <planeGeometry args={[2.1, 10.5]} />
        <meshStandardMaterial color="#D6D3CD" roughness={0.88} />
      </mesh>

      {/* Foreground flower pots flanking walkway */}
      {([-1.75, 1.75] as const).map((x, idx) => (
        <group key={`pot-${idx}`} position={[x, 0, 2.4]}>
          <mesh position={[0, 0.26, 0]} castShadow receiveShadow>
            <cylinderGeometry args={[0.3, 0.22, 0.52, 8]} />
            <meshStandardMaterial color="#C96F4B" roughness={0.85} />
          </mesh>
          <mesh position={[0, 0.68, 0]} castShadow>
            <dodecahedronGeometry args={[0.38, 0]} />
            <meshStandardMaterial color="#4D8B55" roughness={0.85} />
          </mesh>
        </group>
      ))}

      {/* Midground white picket fence (framed cleanly inside portrait frustum) */}
      {FENCE_POST_X.map((x, idx) => (
        <mesh key={`post-${idx}`} position={[x, 0.43, -2.5]} castShadow receiveShadow>
          <boxGeometry args={[0.14, 0.86, 0.14]} />
          <meshStandardMaterial color="#F4F1EA" roughness={0.8} />
        </mesh>
      ))}
      <mesh position={[-1.75, 0.58, -2.5]} castShadow>
        <boxGeometry args={[1.35, 0.11, 0.08]} />
        <meshStandardMaterial color="#F4F1EA" roughness={0.8} />
      </mesh>
      <mesh position={[1.75, 0.58, -2.5]} castShadow>
        <boxGeometry args={[1.35, 0.11, 0.08]} />
        <meshStandardMaterial color="#F4F1EA" roughness={0.8} />
      </mesh>

      {/* Background: Kiko's House */}
      <group position={[0, 0, -5.8]}>
        {/* Main facade */}
        <mesh position={[0, 1.9, 0]} castShadow receiveShadow>
          <boxGeometry args={[6.4, 3.8, 3.6]} />
          <meshStandardMaterial color="#F5ECD8" roughness={0.85} />
        </mesh>
        {/* Terracotta pyramid roof */}
        <mesh position={[0, 4.75, 0]} rotation={[0, Math.PI / 4, 0]} castShadow>
          <coneGeometry args={[5.2, 2.1, 4]} />
          <meshStandardMaterial color="#C85A43" roughness={0.82} />
        </mesh>
        {/* Wooden front door */}
        <mesh position={[0, 1.15, 1.83]} receiveShadow>
          <boxGeometry args={[1.15, 2.3, 0.08]} />
          <meshStandardMaterial color="#8B5A3C" roughness={0.8} />
        </mesh>
        {/* Left & right windows */}
        {([-2.0, 2.0] as const).map((wx, idx) => (
          <group key={`win-${idx}`} position={[wx, 2.1, 1.83]}>
            <mesh>
              <boxGeometry args={[1.22, 1.12, 0.08]} />
              <meshStandardMaterial color="#F8FAFC" roughness={0.75} />
            </mesh>
            <mesh position={[0, 0, 0.03]}>
              <boxGeometry args={[1.0, 0.9, 0.06]} />
              <meshStandardMaterial color="#7CB9E8" roughness={0.4} />
            </mesh>
          </group>
        ))}
      </group>

      {/* Background stylized flanking trees */}
      {([-4.6, 4.6] as const).map((tx, idx) => (
        <group key={`tree-${idx}`} position={[tx, 0, -4.4]}>
          <mesh position={[0, 1.0, 0]} castShadow>
            <cylinderGeometry args={[0.22, 0.28, 2.0, 7]} />
            <meshStandardMaterial color="#7C5438" roughness={0.9} />
          </mesh>
          <mesh position={[0, 2.55, 0]} castShadow>
            <dodecahedronGeometry args={[1.25, 0]} />
            <meshStandardMaterial color="#5A9A5E" roughness={0.85} />
          </mesh>
        </group>
      ))}
    </group>
  );
};
