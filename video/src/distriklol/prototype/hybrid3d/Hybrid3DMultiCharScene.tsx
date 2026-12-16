/**
 * True 3D Multi-Character Stylized Guard Post Environment (`DistriklolHybrid3DMultiChar` — Increment 3.2/3.3).
 *
 * Extends the Increment 3.1.1 stylized 3D Pos Satpam environment to host ALL THREE
 * 2D cartoon SVG characters inside one shared 3D WebGL world with true depth & occlusion:
 * - Foreground (`z = +1.35`, asphalt `y = 0.00`): Kiko + reactive 3D Water Gallon (`z = +1.05`)
 *   + right-shoulder 3D Traffic Cone (`z = +1.65`, balanced framing clear of subtitles).
 * - Midground Occluder (`z = +0.45`): Constructed 3D Boom Barrier Gate (housing & fork framed
 *   within 9:16 portrait, animatable `portalRattleDeg`). Kiko stands IN FRONT of the portal;
 *   Pak Kumis and Bara stand BEHIND the portal (real bidirectional WebGL occlusion!).
 * - Midground Right (`z = -0.35`, asphalt `y = 0.00`): Pak Kumis (Satpam cap/badge + clipboard).
 * - Background Sidewalk (`z = -2.05`, sidewalk `y = 0.18`): Bara casually observing in clear gap.
 * - Background Architecture (`z = -3.85..-5.45`): Pos Satpam (pilaster z-fighting fixed),
 *   yellow-black komplek curb, pillared perimeter wall, terracotta house, and cartoon-outlined
 *   curved 3D foliage/props (`THREE.BackSide` inverted-hull silhouettes in `#1E293B`).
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
  type Hybrid3DActorWorldTransform,
  type Hybrid3DCameraState,
} from "./hybrid3dMath";
import {
  MULTI3D_STAGE_LANDMARKS,
  SIDEWALK_SURFACE_Y,
} from "./multiChar3dMath";
import { SvgBillboardMesh3D } from "./SvgBillboard3D";

export type Hybrid3DMultiCharSceneProps = {
  width: number;
  height: number;
  camera: Hybrid3DCameraState;
  portalRattleDeg: number;
  gallonTiltRad: number;
  gallonBounceY: number;
  kiko: {
    texture: THREE.CanvasTexture | null;
    revision: number;
    transform: Hybrid3DActorWorldTransform;
  };
  pakKumis: {
    texture: THREE.CanvasTexture | null;
    revision: number;
    transform: Hybrid3DActorWorldTransform;
  };
  bara: {
    texture: THREE.CanvasTexture | null;
    revision: number;
    transform: Hybrid3DActorWorldTransform;
  };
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

/** Stylized low-poly box with crisp `#1E293B` comic edge outlines. */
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

const COMIC_OUTLINE_COLOR = "#1E293B";

const StylizedTree3D: React.FC<{
  position: [number, number, number];
  scale?: number;
  rotationY?: number;
}> = ({ position, scale = 1, rotationY = 0 }) => (
  <group position={position} scale={[scale, scale, scale]} rotation={[0, rotationY, 0]}>
    {/* Trunk + inverted-hull comic outline */}
    <group position={[0, 1.15, 0]}>
      <mesh castShadow receiveShadow>
        <cylinderGeometry args={[0.16, 0.28, 2.3, 7]} />
        <meshStandardMaterial color="#7C5438" roughness={0.92} />
      </mesh>
      <mesh scale={[1.14, 1.02, 1.14]}>
        <cylinderGeometry args={[0.16, 0.28, 2.3, 7]} />
        <meshBasicMaterial color={COMIC_OUTLINE_COLOR} side={THREE.BackSide} />
      </mesh>
    </group>
    {/* Branch + inverted-hull comic outline */}
    <group position={[0.32, 1.75, 0.08]} rotation={[0, 0, -0.58]}>
      <mesh castShadow>
        <cylinderGeometry args={[0.07, 0.12, 0.85, 6]} />
        <meshStandardMaterial color="#7C5438" roughness={0.92} />
      </mesh>
      <mesh scale={[1.18, 1.03, 1.18]}>
        <cylinderGeometry args={[0.07, 0.12, 0.85, 6]} />
        <meshBasicMaterial color={COMIC_OUTLINE_COLOR} side={THREE.BackSide} />
      </mesh>
    </group>
    {/* Multi-cluster foliage canopies + unified comic silhouette shells */}
    <group position={[0, 2.85, 0]}>
      <mesh castShadow receiveShadow>
        <dodecahedronGeometry args={[1.02, 0]} />
        <meshStandardMaterial color="#4F9A6A" roughness={0.86} />
      </mesh>
      <mesh scale={1.05}>
        <dodecahedronGeometry args={[1.02, 0]} />
        <meshBasicMaterial color={COMIC_OUTLINE_COLOR} side={THREE.BackSide} />
      </mesh>
    </group>
    <group position={[-0.68, 2.48, 0.28]}>
      <mesh castShadow receiveShadow>
        <dodecahedronGeometry args={[0.72, 0]} />
        <meshStandardMaterial color="#3E8256" roughness={0.88} />
      </mesh>
      <mesh scale={1.06}>
        <dodecahedronGeometry args={[0.72, 0]} />
        <meshBasicMaterial color={COMIC_OUTLINE_COLOR} side={THREE.BackSide} />
      </mesh>
    </group>
    <group position={[0.66, 2.52, -0.18]}>
      <mesh castShadow receiveShadow>
        <dodecahedronGeometry args={[0.78, 0]} />
        <meshStandardMaterial color="#5EA978" roughness={0.84} />
      </mesh>
      <mesh scale={1.055}>
        <dodecahedronGeometry args={[0.78, 0]} />
        <meshBasicMaterial color={COMIC_OUTLINE_COLOR} side={THREE.BackSide} />
      </mesh>
    </group>
    <group position={[0.12, 3.42, 0.14]}>
      <mesh castShadow>
        <dodecahedronGeometry args={[0.64, 0]} />
        <meshStandardMaterial color="#6BB884" roughness={0.84} />
      </mesh>
      <mesh scale={1.065}>
        <dodecahedronGeometry args={[0.64, 0]} />
        <meshBasicMaterial color={COMIC_OUTLINE_COLOR} side={THREE.BackSide} />
      </mesh>
    </group>
  </group>
);

const StylizedShrub3D: React.FC<{
  position: [number, number, number];
  scale?: number;
}> = ({ position, scale = 1 }) => (
  <group position={position} scale={[scale, scale, scale]}>
    <group position={[0, 0.34, 0]}>
      <mesh castShadow receiveShadow>
        <dodecahedronGeometry args={[0.42, 0]} />
        <meshStandardMaterial color="#3E8256" roughness={0.88} />
      </mesh>
      <mesh scale={1.07}>
        <dodecahedronGeometry args={[0.42, 0]} />
        <meshBasicMaterial color={COMIC_OUTLINE_COLOR} side={THREE.BackSide} />
      </mesh>
    </group>
    <group position={[0.34, 0.26, 0.12]}>
      <mesh castShadow receiveShadow>
        <dodecahedronGeometry args={[0.32, 0]} />
        <meshStandardMaterial color="#4F9A6A" roughness={0.86} />
      </mesh>
      <mesh scale={1.08}>
        <dodecahedronGeometry args={[0.32, 0]} />
        <meshBasicMaterial color={COMIC_OUTLINE_COLOR} side={THREE.BackSide} />
      </mesh>
    </group>
    <group position={[-0.3, 0.25, 0.1]}>
      <mesh castShadow receiveShadow>
        <dodecahedronGeometry args={[0.28, 0]} />
        <meshStandardMaterial color="#5EA978" roughness={0.86} />
      </mesh>
      <mesh scale={1.085}>
        <dodecahedronGeometry args={[0.28, 0]} />
        <meshBasicMaterial color={COMIC_OUTLINE_COLOR} side={THREE.BackSide} />
      </mesh>
    </group>
  </group>
);

const BARRIER_SEGMENTS_X = [-1.25, -0.71, -0.17, 0.37, 0.91, 1.38] as const;
const CURB_BLOCKS_X = [-6.3, -5.4, -4.5, -3.6, -2.7, -1.8, -0.9, 0, 0.9, 1.8, 2.7, 3.6, 4.5, 5.4, 6.3] as const;
const WALL_PILLARS_X = [-6.4, -3.2, 0.0, 3.2, 6.4] as const;

export const Hybrid3DMultiCharScene: React.FC<Hybrid3DMultiCharSceneProps> = ({
  width,
  height,
  camera,
  portalRattleDeg,
  gallonTiltRad,
  gallonBounceY,
  kiko,
  pakKumis,
  bara,
}) => {
  const barrierZ = MULTI3D_STAGE_LANDMARKS.boomBarrierArm[2];
  const barrierY = MULTI3D_STAGE_LANDMARKS.boomBarrierArm[1];
  const conePos = MULTI3D_STAGE_LANDMARKS.foregroundCone;
  const gallonPos = MULTI3D_STAGE_LANDMARKS.gallonProp;
  const postPos = MULTI3D_STAGE_LANDMARKS.guardPostCenter;
  const wallZ = MULTI3D_STAGE_LANDMARKS.perimeterWall[2];
  const barrierRattleRad = (portalRattleDeg * Math.PI) / 180;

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
        far: 95,
      }}
    >
      <color attach="background" args={["#A8DAFF"]} />
      <fog attach="fog" args={["#CFEAFF", 18, 46]} />

      <CameraController3D cameraState={camera} />

      {/* Warm-Cool Balanced Stylized Daylight Lighting */}
      <hemisphereLight args={["#E0F2FE", "#C8B8A4", 0.86]} />
      <ambientLight intensity={0.28} />
      <directionalLight
        position={[6.8, 11.4, 7.6]}
        intensity={1.18}
        color="#FFF6DF"
        castShadow
        shadow-mapSize-width={MAX_SHADOW_MAP_SIZE}
        shadow-mapSize-height={MAX_SHADOW_MAP_SIZE}
        shadow-bias={-0.0004}
        shadow-radius={3}
        shadow-camera-near={1}
        shadow-camera-far={34}
        shadow-camera-left={-11}
        shadow-camera-right={11}
        shadow-camera-top={11}
        shadow-camera-bottom={-11}
      />

      {/* === 0. SOFT STYLIZED CLOUDS === */}
      <group position={[-4.2, 8.2, -16]}>
        <mesh>
          <dodecahedronGeometry args={[1.45, 0]} />
          <meshStandardMaterial color="#FFFFFF" roughness={1} />
        </mesh>
        <mesh position={[1.25, -0.2, 0.1]}>
          <dodecahedronGeometry args={[1.05, 0]} />
          <meshStandardMaterial color="#FFFFFF" roughness={1} />
        </mesh>
      </group>
      <group position={[4.8, 8.8, -17]}>
        <mesh>
          <dodecahedronGeometry args={[1.35, 0]} />
          <meshStandardMaterial color="#FFFFFF" roughness={1} />
        </mesh>
        <mesh position={[-1.1, -0.2, 0.1]}>
          <dodecahedronGeometry args={[0.92, 0]} />
          <meshStandardMaterial color="#FFFFFF" roughness={1} />
        </mesh>
      </group>

      {/* === 1. ROAD, GUTTER, YELLOW-BLACK INDONESIAN CURB & TILED SIDEWALK === */}
      <group name="multi3d-ground">
        <mesh
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, HYBRID3D_GROUND_Y, 1.5]}
          receiveShadow
        >
          <planeGeometry args={[38, 38]} />
          <meshStandardMaterial color="#5C6470" roughness={0.94} />
        </mesh>

        {/* Gutter strip along raised sidewalk */}
        <mesh
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, 0.005, -1.24]}
          receiveShadow
        >
          <planeGeometry args={[22, 0.52]} />
          <meshStandardMaterial color="#47505C" roughness={0.95} />
        </mesh>

        {/* Road center dashed stripes */}
        {([-0.55, 1.55, 3.65, 5.75] as const).map((z, idx) => (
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

        {/* Raised Concrete Sidewalk (`y = 0.18` — supports Bara & Pos Satpam) */}
        <OutlinedBox
          args={[22, SIDEWALK_SURFACE_Y, 4.8]}
          position={[0, SIDEWALK_SURFACE_Y / 2, -3.95]}
          color="#D5DCE4"
          roughness={0.88}
          castShadow={false}
          receiveShadow
        />

        {/* Yellow-Black Alternating Komplek Curb Blocks (`z = -1.55`) */}
        {CURB_BLOCKS_X.map((cx, idx) => (
          <OutlinedBox
            key={`curb-${idx}`}
            args={[0.9, 0.2, 0.22]}
            position={[cx, 0.1, -1.55]}
            color={idx % 2 === 0 ? "#FACC15" : "#1F2937"}
            roughness={0.82}
            castShadow
            receiveShadow
          />
        ))}

        {/* Concrete sidewalk tile seams */}
        {([-5.4, -3.6, -1.8, 0.0, 1.8, 3.6, 5.4] as const).map((sx, idx) => (
          <mesh
            key={`seam-${idx}`}
            rotation={[-Math.PI / 2, 0, 0]}
            position={[sx, SIDEWALK_SURFACE_Y + 0.005, -3.8]}
            receiveShadow
          >
            <planeGeometry args={[0.04, 4.2]} />
            <meshStandardMaterial color="#94A3B8" roughness={0.95} />
          </mesh>
        ))}
      </group>

      {/* === 2. DETAILED 3D POS SATPAM (z = -3.85, pilaster offset fixes z-fighting) === */}
      <group name="multi3d-guard-post" position={[postPos[0], SIDEWALK_SURFACE_Y, postPos[2]]}>
        <OutlinedBox
          args={[2.76, 0.18, 2.52]}
          position={[0, 0.09, 0]}
          color="#94A3B8"
          roughness={0.9}
        />
        <OutlinedBox
          args={[2.56, 2.68, 2.32]}
          position={[0, 1.52, 0]}
          color="#F7F3E9"
          roughness={0.86}
        />
        {/* Corner pilasters proud by +0.02 so zero coplanar edge z-fighting */}
        {([
          [-1.26, -1.14],
          [1.26, -1.14],
          [-1.26, 1.14],
          [1.26, 1.14],
        ] as const).map(([px, pz], idx) => (
          <OutlinedBox
            key={`pilaster-${idx}`}
            args={[0.2, 2.68, 0.2]}
            position={[px, 1.52, pz]}
            color="#E5DDD0"
            roughness={0.86}
          />
        ))}
        {/* Lower blue wainscot */}
        <OutlinedBox
          args={[2.62, 0.86, 2.38]}
          position={[0, 0.61, 0]}
          color="#1D4ED8"
          roughness={0.82}
        />
        {/* Wooden counter shelf */}
        <OutlinedBox
          args={[1.76, 0.1, 0.38]}
          position={[0, 1.18, 1.24]}
          color="#B45309"
          roughness={0.78}
        />
        {/* Recessed security window */}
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
        <OutlinedBox
          args={[0.07, 0.88, 0.18]}
          position={[0, 1.74, 1.17]}
          color="#E2E8F0"
          roughness={0.7}
          outline={false}
        />
        <mesh position={[-0.36, 1.82, 1.25]} rotation={[0, 0, -0.45]}>
          <planeGeometry args={[0.14, 0.62]} />
          <meshBasicMaterial color="#93C5FD" transparent opacity={0.35} />
        </mesh>
        {/* Window blue awning */}
        <OutlinedBox
          args={[1.88, 0.08, 0.56]}
          position={[0, 2.34, 1.38]}
          rotation={[0.24, 0, 0]}
          color="#2563EB"
          roughness={0.75}
        />
        {/* Side wooden guard door + brass knob */}
        <OutlinedBox
          args={[0.1, 1.98, 0.92]}
          position={[-1.29, 1.17, 0.05]}
          color="#92400E"
          roughness={0.82}
        />
        <mesh position={[-1.37, 1.12, 0.36]} castShadow>
          <sphereGeometry args={[0.06, 10, 10]} />
          <meshStandardMaterial color="#FACC15" roughness={0.4} metalness={0.3} />
        </mesh>
        {/* Warm exterior wall lamp */}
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
        {/* Signboard plate */}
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
        {/* Layered blue security roof */}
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

      {/* === 3. COMPLEX WALL, DISTANT HOUSE & ORGANIC TREES/SHRUBS === */}
      <group name="multi3d-background-complex">
        <OutlinedBox
          args={[20, 1.95, 0.38]}
          position={[0, 1.15, wallZ]}
          color="#E5E0D5"
          roughness={0.9}
        />
        <OutlinedBox
          args={[20.2, 0.14, 0.48]}
          position={[0, 2.18, wallZ]}
          color="#CBD5E1"
          roughness={0.85}
        />
        <OutlinedBox
          args={[20, 0.08, 0.08]}
          position={[0, 2.52, wallZ]}
          color="#334155"
          roughness={0.6}
          outline={false}
        />
        {WALL_PILLARS_X.map((wx, idx) => (
          <OutlinedBox
            key={`wall-pillar-${idx}`}
            args={[0.56, 2.55, 0.56]}
            position={[wx, 1.45, wallZ]}
            color="#D6CFC2"
            roughness={0.88}
          />
        ))}
        {/* Cozy complex house behind left wall */}
        <group position={[-4.0, SIDEWALK_SURFACE_Y, -8.2]}>
          <OutlinedBox
            args={[3.8, 3.2, 3.0]}
            position={[0, 1.6, 0]}
            color="#FEF3C7"
            roughness={0.9}
          />
          <group position={[0, 3.85, 0]} rotation={[0, Math.PI / 4, 0]}>
            <mesh castShadow>
              <coneGeometry args={[3.1, 1.6, 4]} />
              <meshStandardMaterial color="#C2410C" roughness={0.85} />
            </mesh>
            <mesh scale={[1.03, 1.04, 1.03]}>
              <coneGeometry args={[3.1, 1.6, 4]} />
              <meshBasicMaterial color={COMIC_OUTLINE_COLOR} side={THREE.BackSide} />
            </mesh>
          </group>
        </group>

        <StylizedTree3D position={[-3.15, SIDEWALK_SURFACE_Y, -4.6]} scale={1.12} rotationY={0.4} />
        <StylizedTree3D position={[4.55, SIDEWALK_SURFACE_Y, -4.65]} scale={1.18} rotationY={-0.6} />
        <StylizedShrub3D position={[-1.65, SIDEWALK_SURFACE_Y, -4.75]} scale={0.95} />
        <StylizedShrub3D position={[-4.2, SIDEWALK_SURFACE_Y, -4.65]} scale={1.1} />
        <StylizedShrub3D position={[3.6, SIDEWALK_SURFACE_Y, -4.7]} scale={0.9} />
      </group>

      {/* === 4. BACKGROUND 2D CHARACTER: BARA ON SIDEWALK (`z = -2.05, y = 0.18`) === */}
      <SvgBillboardMesh3D
        texture={bara.texture}
        revision={bara.revision}
        transform={bara.transform}
      />

      {/* === 5. MIDGROUND 2D CHARACTER: PAK KUMIS + CLIPBOARD (`z = -0.35, y = 0`) === */}
      <SvgBillboardMesh3D
        texture={pakKumis.texture}
        revision={pakKumis.revision}
        transform={pakKumis.transform}
      />

      {/* === 6. CONSTRUCTED 3D BOOM BARRIER BETWEEN KIKO AND PAK KUMIS (`z = +0.45`) === */}
      <group name="multi3d-boom-barrier" position={[0, 0, barrierZ]}>
        {/* Left concrete pedestal + yellow housing (framed inside 9:16 portrait!) */}
        <OutlinedBox
          args={[0.66, 0.14, 0.62]}
          position={[-1.78, 0.07, 0]}
          color="#94A3B8"
          roughness={0.9}
        />
        <OutlinedBox
          args={[0.5, 1.04, 0.48]}
          position={[-1.78, 0.66, 0]}
          color="#EAB308"
          roughness={0.72}
        />
        <OutlinedBox
          args={[0.34, 0.4, 0.04]}
          position={[-1.78, 0.54, 0.25]}
          color="#334155"
          roughness={0.7}
          outline={false}
        />
        <group position={[-1.78, 1.25, 0]}>
          <mesh castShadow>
            <cylinderGeometry args={[0.1, 0.12, 0.14, 12]} />
            <meshStandardMaterial
              color="#EF4444"
              emissive="#DC2626"
              emissiveIntensity={0.35}
              roughness={0.35}
            />
          </mesh>
          <mesh scale={[1.14, 1.12, 1.14]}>
            <cylinderGeometry args={[0.1, 0.12, 0.14, 12]} />
            <meshBasicMaterial color={COMIC_OUTLINE_COLOR} side={THREE.BackSide} />
          </mesh>
        </group>
        <group position={[-1.52, barrierY, 0.1]} rotation={[Math.PI / 2, 0, 0]}>
          <mesh castShadow>
            <cylinderGeometry args={[0.13, 0.13, 0.14, 14]} />
            <meshStandardMaterial color="#CBD5E1" roughness={0.45} metalness={0.3} />
          </mesh>
          <mesh scale={[1.12, 1.12, 1.12]}>
            <cylinderGeometry args={[0.13, 0.13, 0.14, 14]} />
            <meshBasicMaterial color={COMIC_OUTLINE_COLOR} side={THREE.BackSide} />
          </mesh>
        </group>

        {/* Animatable Striped Red-and-White Barrier Beam */}
        <group position={[-1.52, barrierY, 0.08]} rotation={[0, 0, barrierRattleRad]}>
          {BARRIER_SEGMENTS_X.map((bx, idx) => (
            <OutlinedBox
              key={`bar3d-${idx}`}
              args={[0.54, 0.13, 0.09]}
              position={[bx + 1.52, 0, 0]}
              color={idx % 2 === 0 ? "#DC2626" : "#F8FAFC"}
              roughness={0.68}
            />
          ))}
        </group>

        {/* Right-side Barrier Support Fork Post (`x = +1.64`, leaves pedestrian gap on right!) */}
        <OutlinedBox
          args={[0.12, 0.84, 0.12]}
          position={[1.64, 0.42, 0.08]}
          color="#CBD5E1"
          roughness={0.6}
        />
        <OutlinedBox
          args={[0.24, 0.08, 0.2]}
          position={[1.64, 0.82, 0.08]}
          color="#DC2626"
          roughness={0.7}
        />
      </group>

      {/* === 7. FOREGROUND 2D CHARACTER: KIKO (`z = +1.35, y = 0`) === */}
      <SvgBillboardMesh3D
        texture={kiko.texture}
        revision={kiko.revision}
        transform={kiko.transform}
      />

      {/* === 8. FOREGROUND REACTIVE 3D WATER GALLON BESIDE KIKO (`z = +1.05`) === */}
      <group
        name="multi3d-water-gallon"
        position={[gallonPos[0], 0, gallonPos[2]]}
      >
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.012, 0]}>
          <circleGeometry args={[0.31, 24]} />
          <meshBasicMaterial color="#0F172A" transparent opacity={0.28} depthWrite={false} />
        </mesh>
        <group position={[0, gallonBounceY, 0]} rotation={[0, 0, gallonTiltRad]}>
          <group position={[0, 0.29, 0]}>
            <mesh castShadow receiveShadow>
              <cylinderGeometry args={[0.24, 0.25, 0.58, 18]} />
              <meshStandardMaterial color="#38BDF8" roughness={0.38} />
            </mesh>
            <mesh scale={[1.075, 1.025, 1.075]}>
              <cylinderGeometry args={[0.24, 0.25, 0.58, 18]} />
              <meshBasicMaterial color={COMIC_OUTLINE_COLOR} side={THREE.BackSide} />
            </mesh>
          </group>
          <mesh position={[0, 0.21, 0]}>
            <torusGeometry args={[0.248, 0.018, 8, 20]} />
            <meshStandardMaterial color="#0284C7" roughness={0.45} />
          </mesh>
          <mesh position={[0, 0.4, 0]}>
            <torusGeometry args={[0.248, 0.018, 8, 20]} />
            <meshStandardMaterial color="#0284C7" roughness={0.45} />
          </mesh>
          <group position={[0, 0.67, 0]}>
            <mesh castShadow>
              <cylinderGeometry args={[0.09, 0.24, 0.18, 18]} />
              <meshStandardMaterial color="#BAE6FD" roughness={0.32} />
            </mesh>
            <mesh scale={[1.08, 1.05, 1.08]}>
              <cylinderGeometry args={[0.09, 0.24, 0.18, 18]} />
              <meshBasicMaterial color={COMIC_OUTLINE_COLOR} side={THREE.BackSide} />
            </mesh>
          </group>
          <mesh position={[0, 0.77, 0]}>
            <cylinderGeometry args={[0.1, 0.1, 0.04, 16]} />
            <meshStandardMaterial color="#F8FAFC" roughness={0.6} />
          </mesh>
          <group position={[0, 0.84, 0]}>
            <mesh castShadow>
              <cylinderGeometry args={[0.098, 0.098, 0.1, 16]} />
              <meshStandardMaterial color="#1D4ED8" roughness={0.5} />
            </mesh>
            <mesh scale={[1.14, 1.12, 1.14]}>
              <cylinderGeometry args={[0.098, 0.098, 0.1, 16]} />
              <meshBasicMaterial color={COMIC_OUTLINE_COLOR} side={THREE.BackSide} />
            </mesh>
          </group>
        </group>
      </group>

      {/* === 9. FOREGROUND REFLECTIVE TRAFFIC CONE (Right Shoulder, Balanced & Clear of Subtitles) === */}
      <group name="multi3d-traffic-cone" position={[conePos[0], 0, conePos[2]]}>
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 0]}>
          <circleGeometry args={[0.36, 20]} />
          <meshBasicMaterial color="#0F172A" transparent opacity={0.22} depthWrite={false} />
        </mesh>
        <OutlinedBox
          args={[0.52, 0.07, 0.52]}
          position={[0, 0.035, 0]}
          color="#1E293B"
          roughness={0.9}
        />
        <OutlinedBox
          args={[0.44, 0.05, 0.44]}
          position={[0, 0.09, 0]}
          color="#EA580C"
          roughness={0.78}
        />
        <group position={[0, 0.38, 0]}>
          <mesh castShadow receiveShadow>
            <coneGeometry args={[0.2, 0.6, 14]} />
            <meshStandardMaterial color="#F97316" roughness={0.7} />
          </mesh>
          <mesh scale={[1.09, 1.04, 1.09]}>
            <coneGeometry args={[0.2, 0.6, 14]} />
            <meshBasicMaterial color={COMIC_OUTLINE_COLOR} side={THREE.BackSide} />
          </mesh>
        </group>
        <mesh position={[0, 0.42, 0]}>
          <cylinderGeometry args={[0.104, 0.14, 0.12, 14]} />
          <meshStandardMaterial color="#F8FAFC" roughness={0.45} />
        </mesh>
      </group>
    </ThreeCanvas>
  );
};
