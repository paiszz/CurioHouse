import React from "react";
import { GROUND_Y, SURFACE_OVERLAY_Y } from "../sceneConfig";

const AWNING_STRIPES = [-2.25, -1.5, -0.75, 0, 0.75, 1.5, 2.25] as const;
const SHELF_JARS = [
  { x: -1.45, h: 0.34, color: "#F59E0B" },
  { x: -0.95, h: 0.4, color: "#EF4444" },
  { x: -0.45, h: 0.32, color: "#22C55E" },
  { x: 0.48, h: 0.38, color: "#38BDF8" },
  { x: 1.02, h: 0.34, color: "#FDE047" },
] as const;

/**
 * `shop_warung` — Warung / Toko Pak Kumis (Increment 3.6M-G-H1 polished).
 * Foreground: blue & red plastic warung stools framed visibly inside 9:16 portrait,
 * plus concrete forecourt curb & tile apron seams;
 * Midground: wooden counter, etalase, colorful snack jars & interior back-wall shelf;
 * Background: warung stall with red-and-cream striped awning and framed signboard.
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
        <meshStandardMaterial color="#8E97A3" roughness={0.9} />
      </mesh>

      {/* Subtle concrete forecourt pavement seam lines */}
      {([2.05, 3.65] as const).map((sz, idx) => (
        <mesh
          key={`seam-${idx}`}
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, SURFACE_OVERLAY_Y, sz]}
        >
          <planeGeometry args={[6.8, 0.05]} />
          <meshStandardMaterial color="#64748B" roughness={0.92} />
        </mesh>
      ))}

      {/* Raised warung tile apron */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, SURFACE_OVERLAY_Y, -2.0]}
        receiveShadow
      >
        <planeGeometry args={[6.6, 5.2]} />
        <meshStandardMaterial color="#D8D2C5" roughness={0.85} />
      </mesh>

      {/* Front curb trim separating tile apron from forecourt */}
      <mesh position={[0, 0.04, 0.62]} receiveShadow>
        <boxGeometry args={[6.65, 0.08, 0.16]} />
        <meshStandardMaterial color="#CBD5E1" roughness={0.82} />
      </mesh>

      {/* Foreground plastic warung stools framed inside 9:16 portrait (left blue, right red) */}
      <group name="prop-plastic-stool-left" position={[-0.92, 0, 2.95]}>
        <mesh position={[0, 0.36, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.46, 0.08, 0.46]} />
          <meshStandardMaterial color="#2563EB" roughness={0.65} />
        </mesh>
        <mesh position={[0, 0.17, 0]} castShadow>
          <cylinderGeometry args={[0.17, 0.23, 0.34, 4]} />
          <meshStandardMaterial color="#1D4ED8" roughness={0.7} />
        </mesh>
      </group>
      <group name="prop-plastic-stool-right" position={[0.98, 0, 2.85]}>
        <mesh position={[0, 0.36, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.46, 0.08, 0.46]} />
          <meshStandardMaterial color="#DC2626" roughness={0.65} />
        </mesh>
        <mesh position={[0, 0.17, 0]} castShadow>
          <cylinderGeometry args={[0.17, 0.23, 0.34, 4]} />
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
        {/* Warm recessed interior counter opening */}
        <mesh position={[0, 2.0, 0.5]}>
          <boxGeometry args={[4.4, 1.75, 0.12]} />
          <meshStandardMaterial color="#3B2F2F" roughness={0.92} />
        </mesh>
        {/* Interior wooden display shelf + colorful jars/bottles for depth */}
        <mesh position={[0, 1.92, 0.58]} castShadow>
          <boxGeometry args={[4.1, 0.09, 0.28]} />
          <meshStandardMaterial color="#92400E" roughness={0.82} />
        </mesh>
        {SHELF_JARS.map((jar, idx) => (
          <group key={`shelf-jar-${idx}`} position={[jar.x, 1.96 + jar.h / 2, 0.62]}>
            <mesh castShadow>
              <cylinderGeometry args={[0.11, 0.12, jar.h, 8]} />
              <meshStandardMaterial color={jar.color} roughness={0.45} />
            </mesh>
            <mesh position={[0, jar.h / 2 + 0.03, 0]}>
              <cylinderGeometry args={[0.09, 0.1, 0.05, 8]} />
              <meshStandardMaterial color="#1E293B" roughness={0.6} />
            </mesh>
          </group>
        ))}
        {/* Hanging warm interior warung bulb */}
        <mesh position={[0, 2.74, 0.62]}>
          <cylinderGeometry args={[0.02, 0.02, 0.24, 6]} />
          <meshStandardMaterial color="#1E293B" roughness={0.8} />
        </mesh>
        <mesh position={[0, 2.58, 0.62]}>
          <sphereGeometry args={[0.1, 10, 8]} />
          <meshStandardMaterial
            color="#FEF08A"
            emissive="#FDE047"
            emissiveIntensity={0.45}
            roughness={0.3}
          />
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

        {/* Stylized snack jars / glass etalase on counter */}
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

        {/* Framed warung signboard above awning (dark wood frame + yellow board + red trim) */}
        <group name="prop-warung-signboard" position={[0, 4.12, 0.62]}>
          {/* Outer wooden frame */}
          <mesh castShadow>
            <boxGeometry args={[3.62, 0.82, 0.12]} />
            <meshStandardMaterial color="#78350F" roughness={0.82} />
          </mesh>
          {/* Main warm yellow board */}
          <mesh position={[0, 0, 0.04]} castShadow>
            <boxGeometry args={[3.36, 0.62, 0.08]} />
            <meshStandardMaterial color="#E6B84C" roughness={0.75} />
          </mesh>
          {/* Top & bottom accent trim bars */}
          <mesh position={[0, 0.24, 0.09]}>
            <boxGeometry args={[3.16, 0.07, 0.04]} />
            <meshStandardMaterial color="#C85A53" roughness={0.72} />
          </mesh>
          <mesh position={[0, -0.24, 0.09]}>
            <boxGeometry args={[3.16, 0.07, 0.04]} />
            <meshStandardMaterial color="#C85A53" roughness={0.72} />
          </mesh>
          {/* Stylized central emblem stripe (clean geometric warung motif, no unreadable text) */}
          <mesh position={[0, 0, 0.09]}>
            <boxGeometry args={[1.65, 0.16, 0.04]} />
            <meshStandardMaterial color="#1E293B" roughness={0.75} />
          </mesh>
          {/* Two vertical mounting brackets */}
          <mesh position={[-1.25, -0.48, -0.02]}>
            <boxGeometry args={[0.12, 0.26, 0.1]} />
            <meshStandardMaterial color="#475569" roughness={0.8} />
          </mesh>
          <mesh position={[1.25, -0.48, -0.02]}>
            <boxGeometry args={[0.12, 0.26, 0.1]} />
            <meshStandardMaterial color="#475569" roughness={0.8} />
          </mesh>
        </group>
      </group>
    </group>
  );
};
