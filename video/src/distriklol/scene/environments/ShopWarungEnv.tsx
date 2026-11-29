import React from "react";
import { GROUND_Y, SURFACE_OVERLAY_Y } from "../sceneConfig";

const AWNING_STRIPES = [-2.25, -1.5, -0.75, 0, 0.75, 1.5, 2.25] as const;

/**
 * `shop_warung` — Warung / Toko Pak Kumis (28 meshes).
 * Foreground: plastic warung stools & concrete forecourt;
 * Midground: wooden counter, etalase & colorful snack jars;
 * Background: warung stall with iconic red-and-cream striped awning canopy.
 */
export const ShopWarungEnv: React.FC = () => {
  return (
    <group name="env-shop-warung">
      {/* Concrete forecourt ground */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, GROUND_Y, -1.5]}
        receiveShadow
      >
        <planeGeometry args={[28, 28]} />
        <meshStandardMaterial color="#9BA3AE" roughness={0.9} />
      </mesh>

      {/* Raised warung tile apron */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, SURFACE_OVERLAY_Y, -2.0]}
        receiveShadow
      >
        <planeGeometry args={[6.6, 5.2]} />
        <meshStandardMaterial color="#D8D2C5" roughness={0.85} />
      </mesh>

      {/* Foreground plastic warung stools (left blue, right red) */}
      <group position={[-1.85, 0, 2.2]}>
        <mesh position={[0, 0.42, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.56, 0.1, 0.56]} />
          <meshStandardMaterial color="#2563EB" roughness={0.65} />
        </mesh>
        <mesh position={[0, 0.2, 0]} castShadow>
          <cylinderGeometry args={[0.22, 0.28, 0.4, 4]} />
          <meshStandardMaterial color="#1D4ED8" roughness={0.7} />
        </mesh>
      </group>
      <group position={[1.95, 0, 2.4]}>
        <mesh position={[0, 0.42, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.56, 0.1, 0.56]} />
          <meshStandardMaterial color="#DC2626" roughness={0.65} />
        </mesh>
        <mesh position={[0, 0.2, 0]} castShadow>
          <cylinderGeometry args={[0.22, 0.28, 0.4, 4]} />
          <meshStandardMaterial color="#B91C1C" roughness={0.7} />
        </mesh>
      </group>

      {/* Midground/Background Warung Stall */}
      <group position={[0, 0, -4.4]}>
        {/* Main stall body */}
        <mesh position={[0, 1.9, -0.7]} castShadow receiveShadow>
          <boxGeometry args={[5.8, 3.8, 2.4]} />
          <meshStandardMaterial color="#E8C99B" roughness={0.86} />
        </mesh>
        {/* Dark interior counter opening */}
        <mesh position={[0, 2.0, 0.52]}>
          <boxGeometry args={[4.4, 1.75, 0.12]} />
          <meshStandardMaterial color="#3B2F2F" roughness={0.92} />
        </mesh>
        {/* Wooden counter ledge */}
        <mesh position={[0, 1.05, 0.78]} castShadow receiveShadow>
          <boxGeometry args={[4.7, 0.18, 0.85]} />
          <meshStandardMaterial color="#9C6B43" roughness={0.8} />
        </mesh>
        {/* Lower counter apron */}
        <mesh position={[0, 0.5, 0.65]} castShadow receiveShadow>
          <boxGeometry args={[4.6, 1.0, 0.65]} />
          <meshStandardMaterial color="#4F9A6A" roughness={0.85} />
        </mesh>

        {/* Stylized snack jars / bottles on counter */}
        <mesh position={[-1.4, 1.34, 0.85]} castShadow>
          <cylinderGeometry args={[0.14, 0.14, 0.4, 8]} />
          <meshStandardMaterial color="#F4C430" roughness={0.4} />
        </mesh>
        <mesh position={[-0.95, 1.38, 0.85]} castShadow>
          <cylinderGeometry args={[0.14, 0.14, 0.48, 8]} />
          <meshStandardMaterial color="#E06D53" roughness={0.4} />
        </mesh>
        <mesh position={[1.3, 1.42, 0.82]} castShadow>
          <boxGeometry args={[0.95, 0.58, 0.45]} />
          <meshStandardMaterial color="#BAE6FD" roughness={0.3} opacity={0.78} transparent />
        </mesh>

        {/* Iconic red-and-cream striped awning canopy */}
        <group position={[0, 3.25, 1.05]} rotation={[0.32, 0, 0]}>
          {AWNING_STRIPES.map((sx, idx) => (
            <mesh key={`stripe-${idx}`} position={[sx, 0, 0]} castShadow>
              <boxGeometry args={[0.75, 0.12, 1.75]} />
              <meshStandardMaterial
                color={idx % 2 === 0 ? "#C85A53" : "#F6F1E7"}
                roughness={0.82}
              />
            </mesh>
          ))}
        </group>

        {/* Warung signboard plank above awning */}
        <mesh position={[0, 4.1, 0.62]} castShadow>
          <boxGeometry args={[3.4, 0.68, 0.14]} />
          <meshStandardMaterial color="#E6B84C" roughness={0.78} />
        </mesh>
      </group>
    </group>
  );
};
