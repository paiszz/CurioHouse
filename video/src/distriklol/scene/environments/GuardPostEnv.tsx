import React from "react";
import { GROUND_Y, SURFACE_OVERLAY_Y } from "../sceneConfig";

const BARRIER_SEGMENTS = [-1.8, -1.0, -0.2, 0.6, 1.4, 2.2] as const;
const CURB_Z_SEGMENTS = [-1.8, -0.4, 1.0, 2.4, 3.8] as const;

/**
 * `guard_post` — Pos Satpam & Gerbang Komplek (Increment 3.6M-G-H1 polished).
 * Foreground: asphalt road, stop-line, yellow-charcoal curbstones, blue 19L water gallon
 * (left), and reflective orange traffic cone (right) framed cleanly inside 9:16 portrait;
 * Midground/Background: iconic red-and-white boom barrier positioned behind Bara (`z = -2.85`)
 * so it never cuts across Bara's torso, plus blue-roofed security post & perimeter complex wall.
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
        <meshStandardMaterial color="#5E6570" roughness={0.92} />
      </mesh>

      {/* Road center dashed stripes */}
      {([-1.0, 1.6, 4.1] as const).map((z, idx) => (
        <mesh
          key={`dash-${idx}`}
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, SURFACE_OVERLAY_Y, z]}
        >
          <planeGeometry args={[0.24, 1.15]} />
          <meshStandardMaterial color="#F8FAFC" roughness={0.85} />
        </mesh>
      ))}

      {/* Subtle painted stop-line across lower foreground road (below subtitle zone) */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, SURFACE_OVERLAY_Y, 3.65]}
      >
        <planeGeometry args={[3.4, 0.16]} />
        <meshStandardMaterial color="#E2E8F0" roughness={0.88} />
      </mesh>

      {/* Alternating yellow-charcoal complex road curbstones (left & right edges) */}
      {([-1.68, 1.68] as const).map((sideX, sideIdx) =>
        CURB_Z_SEGMENTS.map((cz, idx) => (
          <mesh
            key={`curb-${sideIdx}-${idx}`}
            position={[sideX, 0.09, cz]}
            castShadow
            receiveShadow
          >
            <boxGeometry args={[0.24, 0.18, 1.36]} />
            <meshStandardMaterial
              color={(idx + sideIdx) % 2 === 0 ? "#EAB308" : "#1E293B"}
              roughness={0.82}
            />
          </mesh>
        ))
      )}

      {/* Foreground Prop (Left): Iconic 19L Blue Water Gallon (`water_gallon`) */}
      <group name="prop-water-gallon" position={[-1.08, 0, 2.75]}>
        {/* Main translucent-style blue gallon body */}
        <mesh position={[0, 0.25, 0]} castShadow receiveShadow>
          <cylinderGeometry args={[0.19, 0.2, 0.48, 12]} />
          <meshStandardMaterial color="#38BDF8" roughness={0.35} />
        </mesh>
        {/* Center grip ring */}
        <mesh position={[0, 0.26, 0]} castShadow>
          <cylinderGeometry args={[0.205, 0.205, 0.08, 12]} />
          <meshStandardMaterial color="#E0F2FE" roughness={0.5} />
        </mesh>
        {/* Tapered shoulder */}
        <mesh position={[0, 0.53, 0]} castShadow>
          <cylinderGeometry args={[0.08, 0.19, 0.1, 12]} />
          <meshStandardMaterial color="#0EA5E9" roughness={0.35} />
        </mesh>
        {/* Gallon neck & blue cap */}
        <mesh position={[0, 0.61, 0]} castShadow>
          <cylinderGeometry args={[0.065, 0.065, 0.08, 10]} />
          <meshStandardMaterial color="#0369A1" roughness={0.45} />
        </mesh>
      </group>

      {/* Foreground Prop (Right): Reflective Orange Traffic Cone (`traffic_cone`) */}
      <group name="prop-traffic-cone" position={[1.12, 0, 2.55]}>
        <mesh position={[0, 0.035, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.44, 0.07, 0.44]} />
          <meshStandardMaterial color="#EA580C" roughness={0.8} />
        </mesh>
        <mesh position={[0, 0.31, 0]} castShadow>
          <coneGeometry args={[0.19, 0.52, 10]} />
          <meshStandardMaterial color="#F97316" roughness={0.72} />
        </mesh>
        {/* White reflective safety collar */}
        <mesh position={[0, 0.33, 0]}>
          <cylinderGeometry args={[0.095, 0.135, 0.11, 10]} />
          <meshStandardMaterial color="#F8FAFC" roughness={0.55} />
        </mesh>
      </group>

      {/* Secondary midground traffic cone near guard post */}
      <group position={[-1.48, 0, -1.05]}>
        <mesh position={[0, 0.03, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.42, 0.06, 0.42]} />
          <meshStandardMaterial color="#EA580C" roughness={0.8} />
        </mesh>
        <mesh position={[0, 0.28, 0]} castShadow>
          <coneGeometry args={[0.18, 0.48, 10]} />
          <meshStandardMaterial color="#F97316" roughness={0.72} />
        </mesh>
      </group>

      {/* Midground/Background red-and-white boom barrier gate (cleanly behind Bara z=-2.05) */}
      <group name="prop-boom-barrier" position={[0.4, 0, -2.85]}>
        {/* Yellow mechanical pivot housing */}
        <mesh position={[-2.35, 0.62, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.62, 1.24, 0.58]} />
          <meshStandardMaterial color="#E6B84C" roughness={0.75} />
        </mesh>
        {/* Dark pivot cap */}
        <mesh position={[-2.35, 1.26, 0]} castShadow>
          <boxGeometry args={[0.66, 0.1, 0.62]} />
          <meshStandardMaterial color="#1E293B" roughness={0.7} />
        </mesh>
        {/* Striped barrier arm angled slightly upward for clean silhouette behind Bara */}
        <group position={[0, 1.22, 0]} rotation={[0, 0, 0.14]}>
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
        {/* Open window + sill */}
        <mesh position={[0, 1.75, 1.22]}>
          <boxGeometry args={[1.6, 1.05, 0.08]} />
          <meshStandardMaterial color="#1E293B" roughness={0.6} />
        </mesh>
        <mesh position={[0, 1.2, 1.28]} castShadow>
          <boxGeometry args={[1.76, 0.1, 0.2]} />
          <meshStandardMaterial color="#CBD5E1" roughness={0.75} />
        </mesh>
        {/* Blue lower accent stripe */}
        <mesh position={[0, 0.45, 1.22]}>
          <boxGeometry args={[2.52, 0.9, 0.06]} />
          <meshStandardMaterial color="#1D4ED8" roughness={0.8} />
        </mesh>
      </group>

      {/* Perimeter complex wall with top coping trim & tree */}
      <mesh position={[2.8, 1.35, -5.2]} castShadow receiveShadow>
        <boxGeometry args={[6.2, 2.7, 0.45]} />
        <meshStandardMaterial color="#D6D3CD" roughness={0.88} />
      </mesh>
      <mesh position={[2.8, 2.74, -5.2]} castShadow>
        <boxGeometry args={[6.3, 0.14, 0.56]} />
        <meshStandardMaterial color="#94A3B8" roughness={0.82} />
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
