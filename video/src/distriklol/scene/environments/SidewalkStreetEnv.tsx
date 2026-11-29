import React from "react";
import { GROUND_Y, SURFACE_OVERLAY_Y } from "../sceneConfig";

const CURB_Z = [-4.2, -2.4, -0.6, 1.2, 3.0] as const;

/**
 * `sidewalk_street` — Trotoar & Jalanan Distrik (28 meshes, default fallback).
 * Foreground: asphalt street + yellow/charcoal curb blocks + sidewalks;
 * Midground: street lamp post & stylized roadside trees;
 * Background: low-poly neighborhood shophouses framing perspective.
 */
export const SidewalkStreetEnv: React.FC = () => {
  return (
    <group name="env-sidewalk-street">
      {/* Base street asphalt */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, GROUND_Y, -3]}
        receiveShadow
      >
        <planeGeometry args={[28, 32]} />
        <meshStandardMaterial color="#5B616A" roughness={0.92} />
      </mesh>

      {/* Left & right elevated sidewalks */}
      <mesh position={[-4.2, 0.1, -3]} receiveShadow>
        <boxGeometry args={[4.4, 0.2, 28]} />
        <meshStandardMaterial color="#D8D4CC" roughness={0.86} />
      </mesh>
      <mesh position={[4.2, 0.1, -3]} receiveShadow>
        <boxGeometry args={[4.4, 0.2, 28]} />
        <meshStandardMaterial color="#D8D4CC" roughness={0.86} />
      </mesh>

      {/* Iconic yellow & charcoal curb blocks (kanstin) */}
      {CURB_Z.map((z, idx) => (
        <React.Fragment key={`curb-${idx}`}>
          <mesh position={[-2.02, 0.13, z]} receiveShadow>
            <boxGeometry args={[0.16, 0.24, 1.75]} />
            <meshStandardMaterial
              color={idx % 2 === 0 ? "#F4C430" : "#1E293B"}
              roughness={0.82}
            />
          </mesh>
          <mesh position={[2.02, 0.13, z]} receiveShadow>
            <boxGeometry args={[0.16, 0.24, 1.75]} />
            <meshStandardMaterial
              color={idx % 2 === 0 ? "#1E293B" : "#F4C430"}
              roughness={0.82}
            />
          </mesh>
        </React.Fragment>
      ))}

      {/* Road center dashed markings */}
      {([-3.8, -0.6, 2.6] as const).map((z, idx) => (
        <mesh
          key={`stripe-${idx}`}
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, SURFACE_OVERLAY_Y, z]}
        >
          <planeGeometry args={[0.24, 1.4]} />
          <meshStandardMaterial color="#F8FAFC" roughness={0.85} />
        </mesh>
      ))}

      {/* Midground street lamp */}
      <group position={[2.45, 0, -1.4]}>
        <mesh position={[0, 2.2, 0]} castShadow>
          <cylinderGeometry args={[0.07, 0.1, 4.4, 7]} />
          <meshStandardMaterial color="#334155" roughness={0.7} />
        </mesh>
        <mesh position={[-0.45, 4.3, 0]} castShadow>
          <boxGeometry args={[0.95, 0.1, 0.1]} />
          <meshStandardMaterial color="#334155" roughness={0.7} />
        </mesh>
        <mesh position={[-0.82, 4.18, 0]}>
          <boxGeometry args={[0.32, 0.14, 0.22]} />
          <meshStandardMaterial color="#FEF08A" emissive="#FACC15" emissiveIntensity={0.4} />
        </mesh>
      </group>

      {/* Midground roadside tree */}
      <group position={[-2.75, 0, -2.0]}>
        <mesh position={[0, 1.0, 0]} castShadow>
          <cylinderGeometry args={[0.18, 0.24, 2.0, 7]} />
          <meshStandardMaterial color="#7C5438" roughness={0.9} />
        </mesh>
        <mesh position={[0, 2.45, 0]} castShadow>
          <dodecahedronGeometry args={[1.05, 0]} />
          <meshStandardMaterial color="#5A9A5E" roughness={0.85} />
        </mesh>
      </group>

      {/* Background low-poly neighborhood shophouses framing perspective */}
      <group position={[-4.5, 0, -6.4]}>
        <mesh position={[0, 2.1, 0]} castShadow receiveShadow>
          <boxGeometry args={[3.4, 4.2, 3.2]} />
          <meshStandardMaterial color="#F5ECD8" roughness={0.86} />
        </mesh>
        <mesh position={[0, 4.9, 0]} rotation={[0, Math.PI / 4, 0]} castShadow>
          <coneGeometry args={[2.8, 1.5, 4]} />
          <meshStandardMaterial color="#C85A43" roughness={0.82} />
        </mesh>
      </group>
      <group position={[4.5, 0, -6.8]}>
        <mesh position={[0, 2.4, 0]} castShadow receiveShadow>
          <boxGeometry args={[3.6, 4.8, 3.2]} />
          <meshStandardMaterial color="#D6E4F0" roughness={0.86} />
        </mesh>
        <mesh position={[0, 5.4, 0]} rotation={[0, Math.PI / 4, 0]} castShadow>
          <coneGeometry args={[2.9, 1.4, 4]} />
          <meshStandardMaterial color="#4E7EA8" roughness={0.82} />
        </mesh>
      </group>
      <group position={[0, 0, -11.5]}>
        <mesh position={[0, 2.2, 0]} receiveShadow>
          <boxGeometry args={[6.8, 4.4, 3.0]} />
          <meshStandardMaterial color="#E6D5BC" roughness={0.88} />
        </mesh>
      </group>
    </group>
  );
};
