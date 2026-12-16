/**
 * Refined Stylized Low-Poly 3D Environment (`DistriklolHybrid3DProof` — Increment 3.1.1).
 *
 * Upgraded from initial blockout into a cohesive stylized Indonesian komplek cartoon world:
 * - Detailed 3D Pos Satpam (plinth, corner pilasters, lower blue wainscot, wooden service
 *   counter shelf, recessed dark glass window with white mullions & diagonal shine, side
 *   wooden door with brass knob, layered blue roof + fascia + warm wall lamp + signboard).
 * - Multi-tone asphalt road, shoulder gutters, dashed center lines, iconic Indonesian
 *   yellow-black painted sidewalk curb blocks, and concrete tile seams.
 * - Architectural pillared perimeter wall with top stone cap, iron fence rail, distant
 *   terracotta complex house roof, and low-poly stylized clouds.
 * - Organic multi-cluster low-poly foliage trees & roadside shrubs (no bare single spheres).
 * - Constructed 3D boom barrier gate (concrete pedestal, yellow housing, vent louvers,
 *   red warning beacon, silver pivot hub, counterweight, striped arm, right-side support fork).
 * - Detailed 3D 19L ribbed water gallon & reflective-banded orange traffic cone.
 * - Warm-cool balanced daylight lighting + soft shadows (`1024×1024`, `dpr={1}`).
 */

import React, { useEffect, useLayoutEffect, useMemo } from "react";
import { ThreeCanvas } from "@remotion/three";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import {
  MAX_SHADOW_MAP_SIZE,
  THREE_CANVAS_DPR,
} from "../../scene/sceneConfig";
import {
  HYBRID3D_GROUND_Y,
  HYBRID3D_PROOF_LANDMARKS,
  type Hybrid3DActorWorldTransform,
  type Hybrid3DCameraState,
} from "./hybrid3dMath";
import { SvgBillboardMesh3D } from "./SvgBillboard3D";

export type Hybrid3DProofSceneProps = {
  width: number;
  height: number;
  camera: Hybrid3DCameraState;
  kikoTexture: THREE.CanvasTexture | null;
  kikoRevision: number;
  kikoTransform: Hybrid3DActorWorldTransform;
};

const CameraController3D: React.FC<{ cameraState: Hybrid3DCameraState }> = ({
  cameraState,
}) => {
  const camera = useThree((state) => state.camera);
  const invalidate = useThree((state) => state.invalidate);

  useLayoutEffect(() => {
    camera.position.set(
      cameraState.position[0],
      cameraState.position[1],
      cameraState.position[2]
    );
    camera.lookAt(
      cameraState.lookAt[0],
      cameraState.lookAt[1],
      cameraState.lookAt[2]
    );
    if (camera instanceof THREE.PerspectiveCamera && camera.fov !== cameraState.fov) {
      camera.fov = cameraState.fov;
      camera.updateProjectionMatrix();
    }
    invalidate();
  }, [camera, cameraState, invalidate]);

  return null;
};

/** Stylized low-poly box with crisp dark `#111827` comic edge outlines. */
const OutlinedBox: React.FC<{
  args: [number, number, number];
  position?: [number, number, number];
  rotation?: [number, number, number];
  color: string;
  roughness?: number;
  castShadow?: boolean;
  receiveShadow?: boolean;
  outline?: boolean;
}> = ({
  args,
  position = [0, 0, 0],
  rotation = [0, 0, 0],
  color,
  roughness = 0.85,
  castShadow = true,
  receiveShadow = true,
  outline = true,
}) => {
  const [w, h, d] = args;
  const { boxGeo, edgesGeo } = useMemo(() => {
    const b = new THREE.BoxGeometry(w, h, d);
    const e = outline ? new THREE.EdgesGeometry(b, 20) : null;
    return { boxGeo: b, edgesGeo: e };
  }, [w, h, d, outline]);

  useEffect(() => {
    return () => {
      boxGeo.dispose();
      edgesGeo?.dispose();
    };
  }, [boxGeo, edgesGeo]);

  return (
    <group position={position} rotation={rotation}>
      <mesh
        geometry={boxGeo}
        castShadow={castShadow}
        receiveShadow={receiveShadow}
      >
        <meshStandardMaterial color={color} roughness={roughness} />
      </mesh>
      {edgesGeo ? (
        <lineSegments geometry={edgesGeo}>
          <lineBasicMaterial color="#1E293B" />
        </lineSegments>
      ) : null}
    </group>
  );
};

/** Organic multi-cluster stylized low-poly tree (avoiding single geometric sphere). */
const StylizedTree3D: React.FC<{
  position: [number, number, number];
  scale?: number;
  rotationY?: number;
}> = ({ position, scale = 1, rotationY = 0 }) => {
  return (
    <group position={position} scale={[scale, scale, scale]} rotation={[0, rotationY, 0]}>
      {/* Tapered trunk */}
      <mesh position={[0, 1.15, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[0.16, 0.28, 2.3, 7]} />
        <meshStandardMaterial color="#7C5438" roughness={0.92} />
      </mesh>
      {/* Small side branch */}
      <mesh position={[0.32, 1.75, 0.08]} rotation={[0, 0, -0.58]} castShadow>
        <cylinderGeometry args={[0.07, 0.12, 0.85, 6]} />
        <meshStandardMaterial color="#7C5438" roughness={0.92} />
      </mesh>
      {/* Clustered asymmetric foliage puffs in layered warm-cool greens */}
      <mesh position={[0, 2.85, 0]} castShadow receiveShadow>
        <dodecahedronGeometry args={[1.02, 0]} />
        <meshStandardMaterial color="#4F9A6A" roughness={0.86} />
      </mesh>
      <mesh position={[-0.68, 2.48, 0.28]} castShadow receiveShadow>
        <dodecahedronGeometry args={[0.72, 0]} />
        <meshStandardMaterial color="#3E8256" roughness={0.88} />
      </mesh>
      <mesh position={[0.66, 2.52, -0.18]} castShadow receiveShadow>
        <dodecahedronGeometry args={[0.78, 0]} />
        <meshStandardMaterial color="#5EA978" roughness={0.84} />
      </mesh>
      <mesh position={[0.12, 3.42, 0.14]} castShadow>
        <dodecahedronGeometry args={[0.64, 0]} />
        <meshStandardMaterial color="#6BB884" roughness={0.84} />
      </mesh>
    </group>
  );
};

/** Low-poly roadside shrub cluster. */
const StylizedShrub3D: React.FC<{
  position: [number, number, number];
  scale?: number;
}> = ({ position, scale = 1 }) => (
  <group position={position} scale={[scale, scale, scale]}>
    <mesh position={[0, 0.34, 0]} castShadow receiveShadow>
      <dodecahedronGeometry args={[0.42, 0]} />
      <meshStandardMaterial color="#3E8256" roughness={0.88} />
    </mesh>
    <mesh position={[0.34, 0.26, 0.12]} castShadow receiveShadow>
      <dodecahedronGeometry args={[0.32, 0]} />
      <meshStandardMaterial color="#4F9A6A" roughness={0.86} />
    </mesh>
    <mesh position={[-0.3, 0.25, 0.1]} castShadow receiveShadow>
      <dodecahedronGeometry args={[0.28, 0]} />
      <meshStandardMaterial color="#5EA978" roughness={0.86} />
    </mesh>
  </group>
);

const BARRIER_SEGMENTS_X = [-1.62, -0.98, -0.34, 0.3, 0.94, 1.58] as const;
const CURB_BLOCKS_X = [-6.3, -5.4, -4.5, -3.6, -2.7, -1.8, -0.9, 0, 0.9, 1.8, 2.7, 3.6, 4.5, 5.4, 6.3] as const;
const WALL_PILLARS_X = [-6.4, -3.2, 0.0, 3.2, 6.4] as const;

export const Hybrid3DProofScene: React.FC<Hybrid3DProofSceneProps> = ({
  width,
  height,
  camera,
  kikoTexture,
  kikoRevision,
  kikoTransform,
}) => {
  const barrierZ = HYBRID3D_PROOF_LANDMARKS.boomBarrierArm[2];
  const barrierY = HYBRID3D_PROOF_LANDMARKS.boomBarrierArm[1];
  const conePos = HYBRID3D_PROOF_LANDMARKS.foregroundCone;
  const gallonPos = HYBRID3D_PROOF_LANDMARKS.gallonProp;
  const postPos = HYBRID3D_PROOF_LANDMARKS.guardPostCenter;
  const wallZ = HYBRID3D_PROOF_LANDMARKS.perimeterWall[2];

  return (
    <ThreeCanvas
      width={width}
      height={height}
      shadows
      dpr={THREE_CANVAS_DPR}
      camera={{
        position: [camera.position[0], camera.position[1], camera.position[2]],
        fov: camera.fov,
        near: 0.1,
        far: 90,
      }}
    >
      {/* Warm Pastel Daylight Sky + Subtle Distance Atmospheric Depth */}
      <color attach="background" args={["#A8DAFF"]} />
      <fog attach="fog" args={["#CFEAFF", 16, 42]} />

      <CameraController3D cameraState={camera} />

      {/* Warm-Cool Balanced Stylized Daylight Lighting (Soft Shadows) */}
      <hemisphereLight args={["#E0F2FE", "#C8B8A4", 0.85]} />
      <ambientLight intensity={0.28} />
      <directionalLight
        position={[6.5, 11.2, 7.4]}
        intensity={1.18}
        color="#FFF6DF"
        castShadow
        shadow-mapSize-width={MAX_SHADOW_MAP_SIZE}
        shadow-mapSize-height={MAX_SHADOW_MAP_SIZE}
        shadow-bias={-0.0004}
        shadow-radius={3}
        shadow-camera-near={1}
        shadow-camera-far={30}
        shadow-camera-left={-10}
        shadow-camera-right={10}
        shadow-camera-top={10}
        shadow-camera-bottom={-10}
      />

      {/* === 0. SOFT STYLIZED LOW-POLY CLOUDS (Far Sky Depth) === */}
      <group position={[-3.8, 7.6, -15]}>
        <mesh>
          <dodecahedronGeometry args={[1.4, 0]} />
          <meshStandardMaterial color="#FFFFFF" roughness={1} />
        </mesh>
        <mesh position={[1.2, -0.2, 0.1]}>
          <dodecahedronGeometry args={[1.05, 0]} />
          <meshStandardMaterial color="#FFFFFF" roughness={1} />
        </mesh>
        <mesh position={[-1.1, -0.25, 0.1]}>
          <dodecahedronGeometry args={[0.95, 0]} />
          <meshStandardMaterial color="#FFFFFF" roughness={1} />
        </mesh>
      </group>
      <group position={[4.6, 8.2, -16]}>
        <mesh>
          <dodecahedronGeometry args={[1.3, 0]} />
          <meshStandardMaterial color="#FFFFFF" roughness={1} />
        </mesh>
        <mesh position={[1.15, -0.2, 0.1]}>
          <dodecahedronGeometry args={[0.9, 0]} />
          <meshStandardMaterial color="#FFFFFF" roughness={1} />
        </mesh>
      </group>

      {/* === 1. ROAD, GUTTER, YELLOW-BLACK INDONESIAN CURB & TILED SIDEWALK === */}
      <group name="hybrid3d-ground">
        {/* Main Asphalt Road Plane */}
        <mesh
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, HYBRID3D_GROUND_Y, 1.5]}
          receiveShadow
        >
          <planeGeometry args={[36, 36]} />
          <meshStandardMaterial color="#5C6470" roughness={0.94} />
        </mesh>

        {/* Darker Asphalt Gutter Strip along curb edge */}
        <mesh
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, 0.005, -1.72]}
          receiveShadow
        >
          <planeGeometry args={[20, 0.52]} />
          <meshStandardMaterial color="#47505C" roughness={0.95} />
        </mesh>

        {/* Crisp Road Center Dashed Stripes */}
        {([-1.0, 1.1, 3.2, 5.3] as const).map((z, idx) => (
          <mesh
            key={`dash-${idx}`}
            rotation={[-Math.PI / 2, 0, 0]}
            position={[0, 0.008, z]}
            receiveShadow
          >
            <planeGeometry args={[0.24, 1.18]} />
            <meshStandardMaterial color="#F8FAFC" roughness={0.85} />
          </mesh>
        ))}

        {/* Raised Concrete Sidewalk Platform */}
        <OutlinedBox
          args={[20, 0.18, 4.4]}
          position={[0, 0.09, -4.18]}
          color="#D5DCE4"
          roughness={0.88}
          castShadow={false}
          receiveShadow
        />

        {/* Iconic Indonesian Komplek Yellow-Black Alternating Curb Blocks */}
        {CURB_BLOCKS_X.map((cx, idx) => (
          <OutlinedBox
            key={`curb-${idx}`}
            args={[0.9, 0.2, 0.22]}
            position={[cx, 0.1, -1.96]}
            color={idx % 2 === 0 ? "#FACC15" : "#1F2937"}
            roughness={0.82}
            castShadow
            receiveShadow
          />
        ))}

        {/* Subtle Sidewalk Tile Seam Lines */}
        {([-5.2, -3.4, -1.6, 0.2, 2.0, 3.8, 5.6] as const).map((sx, idx) => (
          <mesh
            key={`seam-${idx}`}
            rotation={[-Math.PI / 2, 0, 0]}
            position={[sx, 0.185, -4.1]}
            receiveShadow
          >
            <planeGeometry args={[0.04, 3.8]} />
            <meshStandardMaterial color="#94A3B8" roughness={0.95} />
          </mesh>
        ))}
      </group>

      {/* === 2. DETAILED 3D POS SATPAM ARCHITECTURE (BEHIND KIKO, z = -3.55) === */}
      <group name="hybrid3d-guard-post" position={[postPos[0], 0.18, postPos[2]]}>
        {/* Concrete Plinth Foundation */}
        <OutlinedBox
          args={[2.76, 0.18, 2.52]}
          position={[0, 0.09, 0]}
          color="#94A3B8"
          roughness={0.9}
        />

        {/* Warm Ivory Stucco Main Booth Body */}
        <OutlinedBox
          args={[2.56, 2.68, 2.32]}
          position={[0, 1.52, 0]}
          color="#F7F3E9"
          roughness={0.86}
        />

        {/* Corner Architectural Pilaster Trims */}
        {([
          [-1.24, -1.12],
          [1.24, -1.12],
          [-1.24, 1.12],
          [1.24, 1.12],
        ] as const).map(([px, pz], idx) => (
          <OutlinedBox
            key={`pilaster-${idx}`}
            args={[0.2, 2.7, 0.2]}
            position={[px, 1.52, pz]}
            color="#E5DDD0"
            roughness={0.86}
          />
        ))}

        {/* Royal Blue Lower Wainscot Band */}
        <OutlinedBox
          args={[2.62, 0.86, 2.38]}
          position={[0, 0.61, 0]}
          color="#1D4ED8"
          roughness={0.82}
        />

        {/* Wooden Service Counter Shelf under Front Window */}
        <OutlinedBox
          args={[1.76, 0.1, 0.38]}
          position={[0, 1.18, 1.24]}
          color="#B45309"
          roughness={0.78}
        />

        {/* Front Recessed Security Window Frame + Dark Glass + White Mullion + Shine */}
        <OutlinedBox
          args={[1.66, 1.04, 0.14]}
          position={[0, 1.74, 1.15]}
          color="#FFFFFF"
          roughness={0.75}
        />
        <OutlinedBox
          args={[1.48, 0.86, 0.16]}
          position={[0, 1.74, 1.16]}
          color="#1E293B"
          roughness={0.45}
          outline={false}
        />
        {/* Vertical center window mullion bar */}
        <OutlinedBox
          args={[0.07, 0.88, 0.18]}
          position={[0, 1.74, 1.17]}
          color="#E2E8F0"
          roughness={0.7}
          outline={false}
        />
        {/* Stylized glass reflection strip */}
        <mesh position={[-0.36, 1.82, 1.25]} rotation={[0, 0, -0.45]}>
          <planeGeometry args={[0.14, 0.62]} />
          <meshBasicMaterial color="#93C5FD" transparent opacity={0.35} />
        </mesh>

        {/* Front Window Blue Awning Overhang */}
        <OutlinedBox
          args={[1.88, 0.08, 0.56]}
          position={[0, 2.34, 1.38]}
          rotation={[0.24, 0, 0]}
          color="#2563EB"
          roughness={0.75}
        />

        {/* Left Side Wooden Door + Brass Doorknob (visible during left 3/4 orbit!) */}
        <OutlinedBox
          args={[0.1, 1.98, 0.92]}
          position={[-1.27, 1.17, 0.05]}
          color="#92400E"
          roughness={0.82}
        />
        <mesh position={[-1.35, 1.12, 0.36]} castShadow>
          <sphereGeometry args={[0.06, 10, 10]} />
          <meshStandardMaterial color="#FACC15" roughness={0.4} metalness={0.3} />
        </mesh>

        {/* Warm Exterior Wall Lamp beside Window */}
        <OutlinedBox
          args={[0.16, 0.22, 0.18]}
          position={[-1.02, 2.02, 1.22]}
          color="#1E293B"
          roughness={0.6}
        />
        <mesh position={[-1.02, 1.96, 1.25]}>
          <sphereGeometry args={[0.08, 10, 10]} />
          <meshStandardMaterial
            color="#FEF08A"
            emissive="#FACC15"
            emissiveIntensity={0.65}
          />
        </mesh>

        {/* Signboard Plate above Awning */}
        <OutlinedBox
          args={[1.82, 0.34, 0.12]}
          position={[0, 2.66, 1.18]}
          color="#1E3A8A"
          roughness={0.7}
        />
        <OutlinedBox
          args={[1.64, 0.12, 0.14]}
          position={[0, 2.66, 1.19]}
          color="#FACC15"
          roughness={0.65}
          outline={false}
        />

        {/* Layered Slanted Blue Security Roof + Dark Navy Fascia */}
        <OutlinedBox
          args={[3.14, 0.18, 2.94]}
          position={[0, 2.98, 0.08]}
          rotation={[0.11, 0, 0]}
          color="#1E3A8A"
          roughness={0.78}
        />
        <OutlinedBox
          args={[3.24, 0.16, 3.02]}
          position={[0, 3.12, 0.08]}
          rotation={[0.11, 0, 0]}
          color="#2563EB"
          roughness={0.74}
        />
      </group>

      {/* === 3. PILLARED COMPLEX WALL, IRON RAIL, DISTANT HOUSE & FOLIAGE === */}
      <group name="hybrid3d-background-complex">
        {/* Base Stucco Perimeter Wall */}
        <OutlinedBox
          args={[18, 1.95, 0.38]}
          position={[0, 1.15, wallZ]}
          color="#E5E0D5"
          roughness={0.9}
        />
        {/* Stone Wall Cap Molding */}
        <OutlinedBox
          args={[18.2, 0.14, 0.48]}
          position={[0, 2.18, wallZ]}
          color="#CBD5E1"
          roughness={0.85}
        />
        {/* Top Iron Fence Rail */}
        <OutlinedBox
          args={[18, 0.08, 0.08]}
          position={[0, 2.52, wallZ]}
          color="#334155"
          roughness={0.6}
          outline={false}
        />
        {/* Structural Wall Pillars */}
        {WALL_PILLARS_X.map((wx, idx) => (
          <OutlinedBox
            key={`wall-pillar-${idx}`}
            args={[0.56, 2.55, 0.56]}
            position={[wx, 1.45, wallZ]}
            color="#D6CFC2"
            roughness={0.88}
          />
        ))}

        {/* Distant Cozy Complex House Peeking Behind Left Wall (Depth Story Cue) */}
        <group position={[-4.2, 0.18, -7.8]}>
          <OutlinedBox
            args={[3.8, 3.2, 3.0]}
            position={[0, 1.6, 0]}
            color="#FEF3C7"
            roughness={0.9}
          />
          <mesh position={[0, 3.85, 0]} rotation={[0, Math.PI / 4, 0]} castShadow>
            <coneGeometry args={[3.1, 1.6, 4]} />
            <meshStandardMaterial color="#C2410C" roughness={0.85} />
          </mesh>
        </group>

        {/* Organic Multi-Cluster Trees & Roadside Shrubs */}
        <StylizedTree3D position={[-2.95, 0.18, -4.35]} scale={1.08} rotationY={0.4} />
        <StylizedTree3D position={[4.45, 0.18, -4.45]} scale={1.16} rotationY={-0.6} />
        <StylizedShrub3D position={[-1.45, 0.18, -4.55]} scale={0.95} />
        <StylizedShrub3D position={[-4.2, 0.18, -4.5]} scale={1.1} />
        <StylizedShrub3D position={[3.6, 0.18, -4.55]} scale={0.9} />
      </group>

      {/* === 4. DETAILED 3D WATER GALLON BESIDE KIKO (z = +0.28) === */}
      <group name="hybrid3d-water-gallon" position={[gallonPos[0], 0, gallonPos[2]]}>
        {/* Ground contact shadow disc */}
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.012, 0]}>
          <circleGeometry args={[0.32, 24]} />
          <meshBasicMaterial color="#0F172A" transparent opacity={0.28} depthWrite={false} />
        </mesh>
        {/* Lower translucent water body */}
        <mesh position={[0, 0.3, 0]} castShadow receiveShadow>
          <cylinderGeometry args={[0.25, 0.26, 0.6, 18]} />
          <meshStandardMaterial color="#38BDF8" roughness={0.38} />
        </mesh>
        {/* Molded grip rings */}
        <mesh position={[0, 0.22, 0]}>
          <torusGeometry args={[0.255, 0.016, 8, 20]} />
          <meshStandardMaterial color="#0284C7" roughness={0.45} />
        </mesh>
        <mesh position={[0, 0.42, 0]}>
          <torusGeometry args={[0.255, 0.016, 8, 20]} />
          <meshStandardMaterial color="#0284C7" roughness={0.45} />
        </mesh>
        {/* Upper clear-blue shoulder */}
        <mesh position={[0, 0.69, 0]} castShadow>
          <cylinderGeometry args={[0.095, 0.25, 0.19, 18]} />
          <meshStandardMaterial color="#BAE6FD" roughness={0.32} />
        </mesh>
        {/* White seal collar + Royal blue cap */}
        <mesh position={[0, 0.8, 0]}>
          <cylinderGeometry args={[0.105, 0.105, 0.04, 16]} />
          <meshStandardMaterial color="#F8FAFC" roughness={0.6} />
        </mesh>
        <mesh position={[0, 0.87, 0]} castShadow>
          <cylinderGeometry args={[0.102, 0.102, 0.1, 16]} />
          <meshStandardMaterial color="#1D4ED8" roughness={0.5} />
        </mesh>
      </group>

      {/* === 5. 2D KIKO RIG INTEGRATED IN 3D WORLD SPACE (z = 0.0) === */}
      <SvgBillboardMesh3D
        texture={kikoTexture}
        revision={kikoRevision}
        transform={kikoTransform}
      />

      {/* === 6. CONSTRUCTED 3D BOOM BARRIER GATE (IN FRONT OF KIKO: z = +1.35) === */}
      <group name="hybrid3d-foreground-barrier" position={[0, 0, barrierZ]}>
        {/* Concrete Mounting Pedestal */}
        <OutlinedBox
          args={[0.76, 0.14, 0.72]}
          position={[-2.28, 0.07, 0]}
          color="#94A3B8"
          roughness={0.9}
        />
        {/* Yellow Mechanical Housing */}
        <OutlinedBox
          args={[0.56, 1.06, 0.52]}
          position={[-2.28, 0.67, 0]}
          color="#EAB308"
          roughness={0.72}
        />
        {/* Dark housing access louver panel */}
        <OutlinedBox
          args={[0.38, 0.42, 0.04]}
          position={[-2.28, 0.54, 0.27]}
          color="#334155"
          roughness={0.7}
          outline={false}
        />
        {/* Top Red Warning Beacon Dome */}
        <mesh position={[-2.28, 1.27, 0]} castShadow>
          <cylinderGeometry args={[0.11, 0.13, 0.14, 12]} />
          <meshStandardMaterial
            color="#EF4444"
            emissive="#DC2626"
            emissiveIntensity={0.35}
            roughness={0.35}
          />
        </mesh>
        {/* Silver Pivot Hub */}
        <mesh position={[-2.0, barrierY, 0.12]} rotation={[Math.PI / 2, 0, 0]} castShadow>
          <cylinderGeometry args={[0.14, 0.14, 0.16, 14]} />
          <meshStandardMaterial color="#CBD5E1" roughness={0.45} metalness={0.3} />
        </mesh>
        {/* Striped Red-and-White Barrier Beam */}
        <group position={[0, barrierY, 0.08]}>
          {BARRIER_SEGMENTS_X.map((bx, idx) => (
            <OutlinedBox
              key={`bar3d-${idx}`}
              args={[0.64, 0.13, 0.09]}
              position={[bx, 0, 0]}
              color={idx % 2 === 0 ? "#DC2626" : "#F8FAFC"}
              roughness={0.68}
            />
          ))}
        </group>
        {/* Right-side Barrier Support Fork Post */}
        <OutlinedBox
          args={[0.12, 0.84, 0.12]}
          position={[1.92, 0.42, 0.08]}
          color="#CBD5E1"
          roughness={0.6}
        />
        <OutlinedBox
          args={[0.26, 0.08, 0.22]}
          position={[1.92, 0.82, 0.08]}
          color="#DC2626"
          roughness={0.7}
        />
      </group>

      {/* === 7. FOREGROUND 3D REFLECTIVE TRAFFIC CONE (z = +2.25) === */}
      <group name="hybrid3d-traffic-cone" position={[conePos[0], 0, conePos[2]]}>
        {/* Heavy dark rubber base */}
        <OutlinedBox
          args={[0.54, 0.07, 0.54]}
          position={[0, 0.035, 0]}
          color="#1E293B"
          roughness={0.9}
        />
        {/* Orange base collar */}
        <OutlinedBox
          args={[0.46, 0.05, 0.46]}
          position={[0, 0.09, 0]}
          color="#EA580C"
          roughness={0.78}
        />
        {/* Tapered cone body */}
        <mesh position={[0, 0.39, 0]} castShadow receiveShadow>
          <coneGeometry args={[0.21, 0.62, 14]} />
          <meshStandardMaterial color="#F97316" roughness={0.7} />
        </mesh>
        {/* Crisp White Reflective Safety Band */}
        <mesh position={[0, 0.43, 0]}>
          <cylinderGeometry args={[0.108, 0.145, 0.12, 14]} />
          <meshStandardMaterial color="#F8FAFC" roughness={0.45} />
        </mesh>
      </group>
    </ThreeCanvas>
  );
};
