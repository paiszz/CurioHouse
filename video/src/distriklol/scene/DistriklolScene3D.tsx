import React, { useLayoutEffect, useMemo } from "react";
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
  puppetMotion?: PuppetMotionState;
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
 * Three.js 3D scene foundation for Distriklol (Milestone 2.3.5 Step 2B + Step 4 polish).
 *
 * Performance guardrails:
 * - `dpr={1}` (native 1080×1920, avoids 4K over-rendering on 11.7 GB RAM)
 * - Single shadow-casting directional light (`1024×1024` shadow map)
 * - Matte procedural low-poly environments (`<= 30` meshes each), zero post-processing
 * - Character ground contact shadow is anchored in `CharacterPuppetLayer` DOM feet space
 *   so it never detaches from the character's shoes across camera dolly presets.
 */
export const DistriklolScene3D: React.FC<DistriklolScene3DProps> = ({
  width,
  height,
  locationMatch,
  cameraTransform,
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
    </ThreeCanvas>
  );
};
