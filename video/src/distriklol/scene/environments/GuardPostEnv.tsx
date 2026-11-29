import React from "react";
import { GROUND_Y, SURFACE_OVERLAY_Y } from "../sceneConfig";

const BARRIER_SEGMENTS = [-1.8, -1.0, -0.2, 0.6, 1.4, 2.2] as const;

/**
 * `guard_post` — Pos Satpam & Gerbang Komplek (26 meshes).
 * Foreground: asphalt road, dashed line, & orange traffic cones;
 * Midground: red-and-white striped boom barrier gate;
 * Background: blue-roofed security post & perimeter complex wall.
 */
export const GuardPostEnv: React.FC = () => {
  return (
    <group name="env-guard-post">
      {/* Asphalt road ground */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, GROUND_Y, -2]}
        receiveShadow
      >
        <planeGeometry args={[28, 28]} />
        <meshStandardMaterial color="#646B75" roughness={0.92} />
      </mesh>

      {/* Road center dashed stripes */}
      {([-1.0, 1.8, 4.4] as const).map((z, idx) => (
        <mesh
          key={`dash-${idx}`}
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, SURFACE_OVERLAY_Y, z]}
        >
          <planeGeometry args={[0.26, 1.3]} />
          <meshStandardMaterial color="#F8FAFC" roughness={0.85} />
        </mesh>
      ))}

      {/* Foreground orange traffic cones */}
      {([-2.1, 2.1] as const).map((cx, idx) => (
        <group key={`cone-${idx}`} position={[cx, 0, 2.3]}>
          <mesh position={[0, 0.04, 0]} castShadow receiveShadow>
            <boxGeometry args={[0.56, 0.08, 0.56]} />
            <meshStandardMaterial color="#EA580C" roughness={0.8} />
          </mesh>
          <mesh position={[0, 0.36, 0]} castShadow>
            <coneGeometry args={[0.24, 0.64, 8]} />
            <meshStandardMaterial color="#F97316" roughness={0.75} />
          </mesh>
        </group>
      ))}

      {/* Midground red-and-white boom barrier gate */}
      <group position={[0.4, 0, -2.0]}>
        {/* Yellow mechanical pivot housing */}
        <mesh position={[-2.45, 0.62, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.62, 1.24, 0.58]} />
          <meshStandardMaterial color="#E6B84C" roughness={0.75} />
        </mesh>
        {/* Striped barrier arm */}
        <group position={[0, 1.05, 0]} rotation={[0, 0, 0.05]}>
          {BARRIER_SEGMENTS.map((bx, idx) => (
            <mesh key={`bar-${idx}`} position={[bx, 0, 0]} castShadow>
              <boxGeometry args={[0.78, 0.14, 0.1]} />
              <meshStandardMaterial
                color={idx % 2 === 0 ? "#DC2626" : "#F8FAFC"}
                roughness={0.7}
              />
            </mesh>
          ))}
        </group>
      </group>

      {/* Background: Security Post (Pos Satpam) */}
      <group position={[-2.2, 0, -4.8]}>
        <mesh position={[0, 1.45, 0]} castShadow receiveShadow>
          <boxGeometry args={[2.5, 2.9, 2.4]} />
          <meshStandardMaterial color="#F4F1EA" roughness={0.85} />
        </mesh>
        {/* Slanted blue security roof */}
        <mesh position={[0, 3.12, 0.1]} rotation={[0.14, 0, 0]} castShadow>
          <boxGeometry args={[3.0, 0.24, 2.9]} />
          <meshStandardMaterial color="#2563EB" roughness={0.78} />
        </mesh>
        {/* Open window */}
        <mesh position={[0, 1.75, 1.22]}>
          <boxGeometry args={[1.6, 1.05, 0.08]} />
          <meshStandardMaterial color="#1E293B" roughness={0.6} />
        </mesh>
        {/* Blue lower accent stripe */}
        <mesh position={[0, 0.45, 1.22]}>
          <boxGeometry args={[2.52, 0.9, 0.06]} />
          <meshStandardMaterial color="#1D4ED8" roughness={0.8} />
        </mesh>
      </group>

      {/* Perimeter complex wall & tree */}
      <mesh position={[2.8, 1.35, -5.2]} castShadow receiveShadow>
        <boxGeometry args={[6.2, 2.7, 0.45]} />
        <meshStandardMaterial color="#D6D3CD" roughness={0.88} />
      </mesh>
      <group position={[3.6, 0, -6.2]}>
        <mesh position={[0, 1.4, 0]} castShadow>
          <cylinderGeometry args={[0.24, 0.3, 2.8, 7]} />
          <meshStandardMaterial color="#7C5438" roughness={0.9} />
        </mesh>
        <mesh position={[0, 3.25, 0]} castShadow>
          <dodecahedronGeometry args={[1.35, 0]} />
          <meshStandardMaterial color="#4F9A6A" roughness={0.85} />
        </mesh>
      </group>
    </group>
  );
};
