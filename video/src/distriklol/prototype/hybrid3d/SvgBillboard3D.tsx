/**
 * Deterministic React-SVG-to-Three.js 3D Billboard Texture Hook & Mesh
 * for `DistriklolHybrid3DProof` (Increment 3.1).
 *
 * How it preserves 100% 2D SVG fidelity inside real 3D space:
 * 1. Serializes the live React SVG rig (e.g. `<KikoRigSvg />`) to clean XML markup
 *    via `renderToStaticMarkup` (from already-installed `react-dom/server`).
 * 2. Loads the SVG into ONE reused `HTMLCanvasElement` (`512×768`) + ONE reused
 *    `THREE.CanvasTexture` (zero per-frame GPU texture allocation / zero VRAM leak),
 *    guarded by Remotion's `delayRender` / `continueRender` for 100% deterministic frames.
 * 3. Renders onto a real 3D `<mesh>` plane with `alphaTest={0.08}` and `depthWrite={true}`
 *    so WebGL's hardware depth buffer handles TRUE 3D occlusion behind foreground 3D objects
 *    (like the boom barrier and traffic cone) and in front of background 3D buildings!
 */

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useThree } from "@react-three/fiber";
import { renderToStaticMarkup } from "react-dom/server";
import { continueRender, delayRender } from "remotion";
import * as THREE from "three";
import type { Hybrid3DActorWorldTransform } from "./hybrid3dMath";

export type UseSvgCanvasTextureResult = {
  texture: THREE.CanvasTexture | null;
  revision: number;
};

/**
 * Rasterizes a dynamic React SVG element into a single persistent `THREE.CanvasTexture`,
 * suspending Remotion's frame capture via `delayRender` until the frame's SVG is painted.
 *
 * Call this OUTSIDE `<ThreeCanvas>` so Remotion's React context is cleanly available.
 */
export function useDeterministicSvgTexture(
  svgElement: React.ReactElement,
  width: number = 512,
  height: number = 768,
  label: string = "svg-3d-billboard"
): UseSvgCanvasTextureResult {
  const svgMarkup = useMemo(
    () => renderToStaticMarkup(svgElement),
    [svgElement]
  );

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textureRef = useRef<THREE.CanvasTexture | null>(null);
  const [revision, setRevision] = useState(0);

  if (typeof document !== "undefined" && canvasRef.current === null) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvasRef.current = canvas;

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    textureRef.current = tex;
  }

  // Dispose single persistent texture cleanly on unmount
  useEffect(() => {
    return () => {
      if (textureRef.current) {
        textureRef.current.dispose();
        textureRef.current = null;
      }
      canvasRef.current = null;
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const texture = textureRef.current;
    if (!canvas || !texture) {
      return;
    }

    const handle = delayRender(`Rasterize 3D SVG billboard (${label})`);
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        continueRender(handle);
      }
    };

    const img = new Image();
    img.decoding = "sync";
    img.onload = () => {
      if (settled) return;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        texture.needsUpdate = true;
      }
      setRevision((r) => r + 1);
      finish();
    };
    img.onerror = () => {
      finish();
    };

    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;

    return () => {
      finish();
    };
  }, [svgMarkup, label]);

  return {
    texture: textureRef.current,
    revision,
  };
}

export type SvgBillboardMesh3DProps = {
  texture: THREE.CanvasTexture | null;
  revision: number;
  transform: Hybrid3DActorWorldTransform;
};

/**
 * Real 3D upright cylindrical-billboard plane + grounded 3D contact shadow disc +
 * silhouette-accurate directional cast shadow (`customDepthMaterial` with `alphaTest`).
 *
 * Uses `alphaTest={0.08}` + `depthWrite={true}` so WebGL depth buffer naturally
 * occludes this 2D character behind closer 3D objects while keeping 100% crisp colors
 * (`toneMapped={false}`).
 */
export const SvgBillboardMesh3D: React.FC<SvgBillboardMesh3DProps> = ({
  texture,
  revision,
  transform,
}) => {
  const invalidate = useThree((state) => state.invalidate);

  const depthMaterial = useMemo(() => {
    if (!texture) return null;
    return new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: texture,
      alphaTest: 0.08,
      side: THREE.DoubleSide,
    });
  }, [texture]);

  useEffect(() => {
    return () => {
      depthMaterial?.dispose();
    };
  }, [depthMaterial]);

  useLayoutEffect(() => {
    if (texture) {
      texture.needsUpdate = true;
    }
    invalidate();
  }, [texture, revision, invalidate]);

  return (
    <group name="hybrid3d-svg-actor">
      {/* Grounded 3D Contact Shadow Disc locked flush to ground directly under shoes */}
      <mesh
        position={transform.shadowCenter}
        rotation={[-Math.PI / 2, 0, 0]}
        scale={[transform.shadowRadiusX, transform.shadowRadiusZ, 1]}
      >
        <circleGeometry args={[1, 32]} />
        <meshBasicMaterial
          color="#0F172A"
          transparent
          opacity={0.32}
          depthWrite={false}
        />
      </mesh>

      {/* Upright 2D SVG Character Plane inside 3D World Space */}
      {texture && depthMaterial ? (
        <mesh
          position={transform.planeCenter}
          rotation={[0, transform.billboardYawRad, 0]}
          castShadow
          customDepthMaterial={depthMaterial}
        >
          <planeGeometry
            args={[transform.planeWidth, transform.planeHeight]}
          />
          <meshBasicMaterial
            map={texture}
            transparent
            alphaTest={0.08}
            depthTest
            depthWrite
            side={THREE.DoubleSide}
            toneMapped={false}
          />
        </mesh>
      ) : null}
    </group>
  );
};
