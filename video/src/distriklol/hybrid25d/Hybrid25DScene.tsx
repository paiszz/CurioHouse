/**
 * Unified 3D Scene for Distriklol Hybrid 2.5D Composition (Increment 3.6F).
 *
 * Driven purely by `Hybrid25DEnvironmentConfig` (3.6D), `Hybrid3DCameraState` (3.6C),
 * and cached `Hybrid25DSvgBillboardMesh` actors (3.6E). Reuses the 5 existing 3D
 * environment geometries (`scene/environments/`) without duplicating 5 separate scenes.
 */

import React, { useLayoutEffect } from "react";
import { ThreeCanvas } from "@remotion/three";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import type { DistriklolEnvironmentId } from "../locationMatcher";
import type {
  Hybrid3DActorWorldTransform,
  Hybrid3DCameraState,
} from "../prototype/hybrid3d/hybrid3dMath";
import { GuardPostEnv } from "../scene/environments/GuardPostEnv";
import { HouseYardEnv } from "../scene/environments/HouseYardEnv";
import { LivingRoomEnv } from "../scene/environments/LivingRoomEnv";
import { ShopWarungEnv } from "../scene/environments/ShopWarungEnv";
import { SidewalkStreetEnv } from "../scene/environments/SidewalkStreetEnv";
import { MAX_SHADOW_MAP_SIZE, THREE_CANVAS_DPR } from "../scene/sceneConfig";
import type { Hybrid25DEnvironmentConfig } from "./environmentRegistry";
import { Hybrid25DSvgBillboardMesh } from "./Hybrid25DSvgBillboard";

export type Hybrid25DSceneActorInput = {
  visible: boolean;
  texture: THREE.CanvasTexture | null;
  revision: number;
  transform: Hybrid3DActorWorldTransform;
};

export type Hybrid25DSceneProps = {
  width: number;
  height: number;
  environment: Hybrid25DEnvironmentConfig;
  camera: Hybrid3DCameraState;
  kiko: Hybrid25DSceneActorInput;
  pakKumis: Hybrid25DSceneActorInput;
  bara: Hybrid25DSceneActorInput;
};

const Hybrid25DCameraController: React.FC<{ cameraState: Hybrid3DCameraState }> = ({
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

const Hybrid25DEnvironmentGeometry: React.FC<{
  environmentId: DistriklolEnvironmentId;
}> = ({ environmentId }) => {
  switch (environmentId) {
    case "guard_post":
      return <GuardPostEnv />;
    case "house_yard":
      return <HouseYardEnv />;
    case "living_room":
      return <LivingRoomEnv />;
    case "shop_warung":
      return <ShopWarungEnv />;
    case "sidewalk_street":
    default:
      return <SidewalkStreetEnv />;
  }
};

export const Hybrid25DScene: React.FC<Hybrid25DSceneProps> = ({
  width,
  height,
  environment,
  camera,
  kiko,
  pakKumis,
  bara,
}) => {
  const { lighting, palette } = environment;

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
      <color attach="background" args={[palette.skyColor]} />
      <fog attach="fog" args={[palette.fogColor, 18, 46]} />

      <Hybrid25DCameraController cameraState={camera} />

      <hemisphereLight
        args={[
          lighting.hemisphereSkyColor,
          lighting.hemisphereGroundColor,
          lighting.hemisphereIntensity,
        ]}
      />
      <ambientLight intensity={lighting.ambientIntensity} />
      <directionalLight
        position={lighting.directionalPosition}
        intensity={lighting.directionalIntensity}
        color={lighting.directionalColor}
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

      {/* 1. Environment 3D Geometry selected via Environment Registry */}
      <Hybrid25DEnvironmentGeometry environmentId={environment.id} />

      {/* 2. Cached 2D SVG Character Billboards anchored in 3D space (depth & occlusion) */}
      <Hybrid25DSvgBillboardMesh
        visible={bara.visible}
        texture={bara.texture}
        revision={bara.revision}
        transform={bara.transform}
      />
      <Hybrid25DSvgBillboardMesh
        visible={pakKumis.visible}
        texture={pakKumis.texture}
        revision={pakKumis.revision}
        transform={pakKumis.transform}
      />
      <Hybrid25DSvgBillboardMesh
        visible={kiko.visible}
        texture={kiko.texture}
        revision={kiko.revision}
        transform={kiko.transform}
      />
    </ThreeCanvas>
  );
};
