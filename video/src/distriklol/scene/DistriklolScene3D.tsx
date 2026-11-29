import React, { useEffect, useLayoutEffect, useMemo } from "react";
import { ThreeCanvas } from "@remotion/three";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import type { CameraTransformState } from "../../shared/camera";
import type {
  DistriklolEnvironmentId,
  DistriklolLocationMatch,
} from "../locationMatcher";
import type { PuppetMotionState } from "../puppetMotion";
import { GuardPostEnv } from "./environments/GuardPostEnv";
import { HouseYardEnv } from "./environments/HouseYardEnv";
import { LivingRoomEnv } from "./environments/LivingRoomEnv";
import { ShopWarungEnv } from "./environments/ShopWarungEnv";
import { SidewalkStreetEnv } from "./environments/SidewalkStreetEnv";
import {
  BASE_CAMERA_FOV,
  BASE_CAMERA_POSITION,
  CONTACT_SHADOW_POSITION,
  MAX_SHADOW_MAP_SIZE,
  THREE_CANVAS_DPR,
  computeDistriklolCameraRig,
  resolveSafeEnvironmentId,
} from "./sceneConfig";

export type DistriklolScene3DProps = {
  width: number;
  height: number;
  locationMatch: DistriklolLocationMatch;
  cameraTransform: CameraTransformState;
  puppetMotion: PuppetMotionState;
};

type CameraRigControllerProps = {
  cameraTransform: CameraTransformState;
};

/**
 * Deterministic frame-driven camera controller.
 * Applies `computeDistriklolCameraRig()` synchronously without `useFrame()` delta time.
 */
const CameraRigController: React.FC<CameraRigControllerProps> = ({
  cameraTransform,
}) => {
  const camera = useThree((state) => state.camera);
  const rig = useMemo(
    () => computeDistriklolCameraRig(cameraTransform),
    [cameraTransform]
  );

  useLayoutEffect(() => {
    camera.position.set(rig.position[0], rig.position[1], rig.position[2]);
    camera.lookAt(rig.lookAt[0], rig.lookAt[1], rig.lookAt[2]);
    if (camera instanceof THREE.PerspectiveCamera && camera.fov !== rig.fov) {
      camera.fov = rig.fov;
      camera.updateProjectionMatrix();
    }
  }, [camera, rig]);

  return null;
};

type ContactShadowProps = {
  shadowScaleX: number;
  shadowOpacity: number;
};

/**
 * 3D ground contact shadow synced with `puppetMotion` so the 2D character cutout
 * stays visually grounded on the 3D floor plane (`y = 0.025, z = 1.35`).
 */
const GroundContactShadow: React.FC<ContactShadowProps> = ({
  shadowScaleX,
  shadowOpacity,
}) => {
  const geometry = useMemo(() => new THREE.CircleGeometry(0.95, 24), []);
  const material = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: "#0F172A",
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
      }),
    []
  );

  useEffect(() => {
    return () => {
      geometry.dispose();
      material.dispose();
    };
  }, [geometry, material]);

  useLayoutEffect(() => {
    material.opacity = Number.isFinite(shadowOpacity) ? shadowOpacity : 0.28;
  }, [material, shadowOpacity]);

  const safeScaleX =
    Number.isFinite(shadowScaleX) && shadowScaleX > 0 ? shadowScaleX : 1;

  return (
    <mesh
      name="character-ground-contact-shadow"
      geometry={geometry}
      material={material}
      rotation={[-Math.PI / 2, 0, 0]}
      position={[
        CONTACT_SHADOW_POSITION[0],
        CONTACT_SHADOW_POSITION[1],
        CONTACT_SHADOW_POSITION[2],
      ]}
      scale={[safeScaleX, 0.42, 1]}
    />
  );
};

const EnvironmentSwitch: React.FC<{
  environmentId: DistriklolEnvironmentId;
}> = ({ environmentId }) => {
  switch (resolveSafeEnvironmentId(environmentId)) {
    case "house_yard":
      return <HouseYardEnv />;
    case "living_room":
      return <LivingRoomEnv />;
    case "shop_warung":
      return <ShopWarungEnv />;
    case "guard_post":
      return <GuardPostEnv />;
    case "sidewalk_street":
    default:
      return <SidewalkStreetEnv />;
  }
};

/**
 * Three.js 3D scene foundation for Distriklol (Milestone 2.3.5 Step 2B).
 *
 * Performance guardrails:
 * - `dpr={1}` (native 1080×1920, avoids 4K over-rendering on 11.7 GB RAM)
 * - Single shadow-casting directional light (`1024×1024` shadow map)
 * - Matte procedural low-poly environments (`<= 30` meshes each), zero post-processing
 */
export const DistriklolScene3D: React.FC<DistriklolScene3DProps> = ({
  width,
  height,
  locationMatch,
  cameraTransform,
  puppetMotion,
}) => {
  const safeEnvId = resolveSafeEnvironmentId(locationMatch?.environmentId);
  const skyColor = locationMatch?.theme?.skyColor ?? "#D2EBFF";
  const ambientIntensity =
    typeof locationMatch?.theme?.ambientIntensity === "number" &&
    Number.isFinite(locationMatch.theme.ambientIntensity)
      ? locationMatch.theme.ambientIntensity
      : 0.72;

  return (
    <ThreeCanvas
      width={width}
      height={height}
      shadows
      dpr={THREE_CANVAS_DPR}
      camera={{
        position: [
          BASE_CAMERA_POSITION[0],
          BASE_CAMERA_POSITION[1],
          BASE_CAMERA_POSITION[2],
        ],
        fov: BASE_CAMERA_FOV,
        near: 0.1,
        far: 80,
      }}
    >
      <color attach="background" args={[skyColor]} />
      <fog attach="fog" args={[skyColor, 14, 34]} />

      <CameraRigController cameraTransform={cameraTransform} />

      {/* Lighting: 1 ambient + 1 shadow-casting directional light */}
      <ambientLight intensity={ambientIntensity} />
      <directionalLight
        position={[5.5, 9.5, 6.0]}
        intensity={1.25}
        color="#FFF8E7"
        castShadow
        shadow-mapSize-width={MAX_SHADOW_MAP_SIZE}
        shadow-mapSize-height={MAX_SHADOW_MAP_SIZE}
        shadow-camera-near={1}
        shadow-camera-far={30}
        shadow-camera-left={-10}
        shadow-camera-right={10}
        shadow-camera-top={10}
        shadow-camera-bottom={-10}
      />

      <EnvironmentSwitch environmentId={safeEnvId} />

      <GroundContactShadow
        shadowScaleX={puppetMotion.shadowScaleX}
        shadowOpacity={puppetMotion.shadowOpacity}
      />
    </ThreeCanvas>
  );
};
