import React from "react";
import { GROUND_Y, SURFACE_OVERLAY_Y } from "../sceneConfig";

/**
 * `living_room` — Ruang tamu / dalam rumah Kiko (22 meshes).
 * Foreground: oak floor & woven rug; Midground: low coffee table & sofa;
 * Background: warm ivory walls, framed daylight window, wall shelf, & indoor plant.
 */
export const LivingRoomEnv: React.FC = () => {
  return (
    <group name="env-living-room">
      {/* Light oak interior floor */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, GROUND_Y, -1.5]}
        receiveShadow
      >
        <planeGeometry args={[16, 16]} />
        <meshStandardMaterial color="#C8A984" roughness={0.82} />
      </mesh>

      {/* Woven accent rug */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, SURFACE_OVERLAY_Y, 0.6]}
        receiveShadow
      >
        <planeGeometry args={[4.4, 3.6]} />
        <meshStandardMaterial color="#4E7EA8" roughness={0.92} />
      </mesh>

      {/* Interior back & side walls */}
      <mesh position={[0, 3.4, -4.6]} receiveShadow>
        <boxGeometry args={[12.5, 6.8, 0.3]} />
        <meshStandardMaterial color="#F3E8D6" roughness={0.88} />
      </mesh>
      <mesh position={[-5.6, 3.4, -0.4]} receiveShadow>
        <boxGeometry args={[0.3, 6.8, 9.0]} />
        <meshStandardMaterial color="#EADDC6" roughness={0.88} />
      </mesh>
      <mesh position={[5.6, 3.4, -0.4]} receiveShadow>
        <boxGeometry args={[0.3, 6.8, 9.0]} />
        <meshStandardMaterial color="#EADDC6" roughness={0.88} />
      </mesh>
      {/* Baseboard trim */}
      <mesh position={[0, 0.14, -4.42]}>
        <boxGeometry args={[11.2, 0.28, 0.08]} />
        <meshStandardMaterial color="#8B684C" roughness={0.8} />
      </mesh>

      {/* Midground sofa */}
      <group position={[0, 0, -3.1]}>
        {/* Seat cushion */}
        <mesh position={[0, 0.52, 0]} castShadow receiveShadow>
          <boxGeometry args={[3.8, 0.56, 1.35]} />
          <meshStandardMaterial color="#5B6B7C" roughness={0.88} />
        </mesh>
        {/* Backrest */}
        <mesh position={[0, 1.15, -0.48]} castShadow receiveShadow>
          <boxGeometry args={[3.8, 0.92, 0.38]} />
          <meshStandardMaterial color="#4B5B6B" roughness={0.88} />
        </mesh>
        {/* Armrests */}
        <mesh position={[-1.78, 0.78, 0]} castShadow>
          <boxGeometry args={[0.32, 0.82, 1.38]} />
          <meshStandardMaterial color="#4B5B6B" roughness={0.88} />
        </mesh>
        <mesh position={[1.78, 0.78, 0]} castShadow>
          <boxGeometry args={[0.32, 0.82, 1.38]} />
          <meshStandardMaterial color="#4B5B6B" roughness={0.88} />
        </mesh>
        {/* Throw pillow */}
        <mesh position={[-1.15, 0.95, -0.1]} rotation={[0, 0.2, 0.12]} castShadow>
          <boxGeometry args={[0.55, 0.52, 0.22]} />
          <meshStandardMaterial color="#E6B84C" roughness={0.85} />
        </mesh>
      </group>

      {/* Foreground-side low coffee table */}
      <group position={[1.85, 0, 2.3]}>
        <mesh position={[0, 0.45, 0]} castShadow receiveShadow>
          <boxGeometry args={[1.35, 0.1, 0.85]} />
          <meshStandardMaterial color="#A87C56" roughness={0.78} />
        </mesh>
        <mesh position={[-0.52, 0.22, -0.3]} castShadow>
          <boxGeometry args={[0.08, 0.44, 0.08]} />
          <meshStandardMaterial color="#7C5438" roughness={0.82} />
        </mesh>
        <mesh position={[0.52, 0.22, -0.3]} castShadow>
          <boxGeometry args={[0.08, 0.44, 0.08]} />
          <meshStandardMaterial color="#7C5438" roughness={0.82} />
        </mesh>
        <mesh position={[0, 0.58, 0]} castShadow>
          <cylinderGeometry args={[0.1, 0.09, 0.18, 8]} />
          <meshStandardMaterial color="#F8FAFC" roughness={0.5} />
        </mesh>
      </group>

      {/* Back wall daylight window */}
      <group position={[-1.55, 2.95, -4.42]}>
        <mesh>
          <boxGeometry args={[2.1, 1.7, 0.1]} />
          <meshStandardMaterial color="#F8FAFC" roughness={0.75} />
        </mesh>
        <mesh position={[0, 0, 0.03]}>
          <boxGeometry args={[1.82, 1.42, 0.08]} />
          <meshStandardMaterial color="#CBE8FF" roughness={0.35} />
        </mesh>
      </group>

      {/* Back wall shelf + framed picture */}
      <mesh position={[1.7, 2.65, -4.32]} castShadow>
        <boxGeometry args={[1.8, 0.12, 0.34]} />
        <meshStandardMaterial color="#8B684C" roughness={0.8} />
      </mesh>
      <mesh position={[1.7, 3.35, -4.42]}>
        <boxGeometry args={[1.1, 0.9, 0.08]} />
        <meshStandardMaterial color="#C85A53" roughness={0.8} />
      </mesh>

      {/* Potted indoor plant */}
      <group position={[-3.2, 0, -2.8]}>
        <mesh position={[0, 0.36, 0]} castShadow>
          <cylinderGeometry args={[0.34, 0.26, 0.72, 8]} />
          <meshStandardMaterial color="#C96F4B" roughness={0.85} />
        </mesh>
        <mesh position={[0, 1.05, 0]} castShadow>
          <dodecahedronGeometry args={[0.62, 0]} />
          <meshStandardMaterial color="#4F9A6A" roughness={0.85} />
        </mesh>
      </group>
    </group>
  );
};
