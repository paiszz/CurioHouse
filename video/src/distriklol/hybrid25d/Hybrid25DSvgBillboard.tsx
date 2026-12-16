/**
 * Optimized Cached SVG-to-Three.js 3D Billboard Hook & Mesh for Distriklol Hybrid 2.5D
 * (Increment 3.6E — SVG Texture Optimization & Render Performance).
 *
 * Key optimizations over `prototype/hybrid3d/SvgBillboard3D.tsx` (without modifying `prototype/`):
 * 1. Exact-state cache lookup BEFORE calling `renderToStaticMarkup()`:
 *    on cache hit, zero SVG serialization, zero Image decode, zero Canvas draw, zero `delayRender`.
 * 2. Skips serialization & rasterization completely when `visible === false`.
 * 3. Bounded reference-counted LRU `SvgTextureCache` (`maxEntries = 24`) with safe disposal.
 * 4. Preserves full `512×768` resolution, `THREE.SRGBColorSpace`, `LinearFilter`,
 *    `generateMipmaps = false`, `alphaTest = 0.08`, `depthWrite = true`, `toneMapped = false`,
 *    and silhouette cast shadow (`THREE.MeshDepthMaterial`).
 * 5. Error-safe `delayRender` / `continueRender` lifecycle (`try / finally`) so errors never hang render.
 */

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useThree } from "@react-three/fiber";
import { renderToStaticMarkup } from "react-dom/server";
import { continueRender, delayRender } from "remotion";
import * as THREE from "three";
import type { Hybrid3DActorWorldTransform } from "../prototype/hybrid3d/hybrid3dMath";
import {
  SvgTextureCache,
  type Hybrid25DActorVisualKeyInput,
  buildHybrid25DActorVisualKey,
} from "./svgTextureCache";

export type UseHybrid25DSvgTextureParams = {
  visible: boolean;
  visualState: Hybrid25DActorVisualKeyInput;
  renderSvgElement: () => React.ReactElement;
  cache: SvgTextureCache<THREE.CanvasTexture>;
  label?: string;
};

export type UseHybrid25DSvgTextureResult = {
  texture: THREE.CanvasTexture | null;
  visualKey: string;
  revision: number;
};

/**
 * Deterministic cached SVG texture hook for Hybrid 2.5D actors.
 * Call OUTSIDE `<ThreeCanvas>` so Remotion's `delayRender` context is available.
 */
export function useHybrid25DSvgTexture(
  params: UseHybrid25DSvgTextureParams
): UseHybrid25DSvgTextureResult {
  const { visible, visualState, renderSvgElement, cache, label = "hybrid25d-svg" } = params;
  const width = Math.max(1, Math.floor(visualState.width));
  const height = Math.max(1, Math.floor(visualState.height));

  const visualKey = useMemo(
    () => buildHybrid25DActorVisualKey(visualState),
    [visualState]
  );

  const activeKeyRef = useRef<string | null>(null);
  const textureRef = useRef<THREE.CanvasTexture | null>(null);
  const [revision, setRevision] = useState(0);

  // Release any pinned key cleanly on unmount
  useEffect(() => {
    return () => {
      if (activeKeyRef.current !== null) {
        cache.release(activeKeyRef.current);
        activeKeyRef.current = null;
        textureRef.current = null;
      }
    };
  }, [cache]);

  useEffect(() => {
    if (!visible || typeof document === "undefined") {
      if (activeKeyRef.current !== null) {
        cache.release(activeKeyRef.current);
        activeKeyRef.current = null;
        textureRef.current = null;
      }
      return;
    }

    // Already holding this exact visualKey -> zero work
    if (activeKeyRef.current === visualKey && textureRef.current !== null) {
      return;
    }

    // Fast path: exact-state cache HIT -> zero renderToStaticMarkup(), zero Image decode!
    const cached = cache.acquire(visualKey);
    if (cached !== null) {
      const prevKey = activeKeyRef.current;
      activeKeyRef.current = visualKey;
      textureRef.current = cached.texture;
      if (prevKey !== null && prevKey !== visualKey) {
        cache.release(prevKey);
      }
      setRevision((r) => r + 1);
      return;
    }

    // Cache MISS: serialize & rasterize inside error-safe delayRender guard
    const handle = delayRender(`Rasterize Hybrid25D SVG (${label})`);
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        continueRender(handle);
      }
    };

    try {
      const svgMarkup = renderToStaticMarkup(renderSvgElement());
      const img = new Image();
      img.decoding = "sync";

      img.onload = () => {
        if (settled) return;
        try {
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.clearRect(0, 0, width, height);
            ctx.drawImage(img, 0, 0, width, height);
          }

          const tex = new THREE.CanvasTexture(canvas);
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.minFilter = THREE.LinearFilter;
          tex.magFilter = THREE.LinearFilter;
          tex.generateMipmaps = false;
          tex.needsUpdate = true;

          const stored = cache.storeAndAcquire({
            key: visualKey,
            texture: tex,
            svgMarkup,
            onDispose: (t) => t.dispose(),
          });

          const prevKey = activeKeyRef.current;
          activeKeyRef.current = visualKey;
          textureRef.current = stored.texture;
          if (prevKey !== null && prevKey !== visualKey) {
            cache.release(prevKey);
          }
          setRevision((r) => r + 1);
        } finally {
          finish();
        }
      };

      img.onerror = () => {
        finish();
      };

      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
    } catch {
      finish();
    }

    return () => {
      finish();
    };
  }, [visible, visualKey, width, height, cache, label, renderSvgElement]);

  return {
    texture: visible ? textureRef.current : null,
    visualKey,
    revision,
  };
}

export type Hybrid25DSvgBillboardMeshProps = {
  visible: boolean;
  texture: THREE.CanvasTexture | null;
  revision: number;
  transform: Hybrid3DActorWorldTransform;
};

/**
 * 3D upright billboard plane + grounded contact shadow + silhouette cast shadow.
 * Skips rendering entirely when `visible === false`.
 */
export const Hybrid25DSvgBillboardMesh: React.FC<Hybrid25DSvgBillboardMeshProps> = ({
  visible,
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
    if (visible && texture) {
      invalidate();
    }
  }, [visible, texture, revision, invalidate]);

  if (!visible) {
    return null;
  }

  return (
    <group name="hybrid25d-svg-actor">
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

      {texture && depthMaterial ? (
        <mesh
          position={transform.planeCenter}
          rotation={[0, transform.billboardYawRad, 0]}
          castShadow
          customDepthMaterial={depthMaterial}
        >
          <planeGeometry args={[transform.planeWidth, transform.planeHeight]} />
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
