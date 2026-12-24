/**
 * Structured 5-Environment Registry for Distriklol Hybrid 2.5D Engine
 * (Increment 3.6D — Environment Registry & Pak Kumis Character Variants).
 *
 * Centralizes actor anchors, ground heights, facing hints, lighting, color palettes,
 * and landmark props for all 5 Production `DistriklolEnvironmentId` values without
 * duplicating scene logic across the adapter or modifying `prototype/`.
 *
 * Pure TypeScript: returns deep defensive clones so the registry is immutable.
 */

import {
  DEFAULT_DISTRIKLOL_ENVIRONMENT,
  type DistriklolEnvironmentId,
} from "../locationMatcher";
import type { Vec3 } from "../prototype/hybrid3d/hybrid3dMath";
import type { Hybrid25DActorId } from "./types";

export const HYBRID25D_ENVIRONMENT_IDS: readonly DistriklolEnvironmentId[] = [
  "guard_post",
  "house_yard",
  "living_room",
  "shop_warung",
  "sidewalk_street",
] as const;

export type Hybrid25DActorFacingHint = "camera" | "toward_left" | "toward_right";

export type Hybrid25DEnvironmentActorAnchor = {
  actorId: Hybrid25DActorId;
  groundPos: [number, number, number];
  groundY: number;
  worldHeight: number;
  facingHint: Hybrid25DActorFacingHint;
  shadowRadiusX: number;
  shadowRadiusZ: number;
};

export type Hybrid25DEnvironmentLighting = {
  ambientIntensity: number;
  directionalIntensity: number;
  directionalPosition: [number, number, number];
  directionalColor: string;
  hemisphereSkyColor: string;
  hemisphereGroundColor: string;
  hemisphereIntensity: number;
};

export type Hybrid25DEnvironmentPalette = {
  skyColor: string;
  fogColor: string;
  groundColor: string;
  accentColor: string;
  outlineColor: string;
};

export type Hybrid25DEnvironmentPropSpec = {
  propId: string;
  role: "landmark" | "occluder" | "foreground_prop" | "background_prop";
  position: [number, number, number];
};

export type Hybrid25DEnvironmentConfig = {
  id: DistriklolEnvironmentId;
  label: string;
  description: string;
  /** Optional relative path to procedural seamless ambience loop (`null` when environment has no ambience). */
  ambienceAssetPath: string | null;
  actors: Record<Hybrid25DActorId, Hybrid25DEnvironmentActorAnchor>;
  lighting: Hybrid25DEnvironmentLighting;
  palette: Hybrid25DEnvironmentPalette;
  props: Hybrid25DEnvironmentPropSpec[];
};

export type EnvironmentResolutionResult = {
  config: Hybrid25DEnvironmentConfig;
  usedEnvironmentFallback: boolean;
};

const COMIC_OUTLINE = "#1E293B";

const INTERNAL_ENVIRONMENT_REGISTRY: Readonly<
  Record<DistriklolEnvironmentId, Hybrid25DEnvironmentConfig>
> = {
  guard_post: {
    id: "guard_post",
    label: "Pos Satpam Komplek",
    description:
      "Pos satpam biru-krem dengan portal palang merah-putih sebagai occluder midground, trotoar kuning-hitam, galon, dan traffic cone.",
    ambienceAssetPath: "assets/distriklol/ambience/guard_post_ambience.mp3",
    actors: {
      kiko: {
        actorId: "kiko",
        groundPos: [-0.88, 0.0, 1.35],
        groundY: 0.0,
        worldHeight: 2.46,
        facingHint: "toward_right",
        shadowRadiusX: 0.44,
        shadowRadiusZ: 0.22,
      },
      pak_kumis: {
        actorId: "pak_kumis",
        groundPos: [0.98, 0.0, -0.35],
        groundY: 0.0,
        worldHeight: 2.54,
        facingHint: "toward_left",
        shadowRadiusX: 0.46,
        shadowRadiusZ: 0.23,
      },
      bara: {
        actorId: "bara",
        groundPos: [0.14, 0.18, -2.05],
        groundY: 0.18,
        worldHeight: 2.46,
        facingHint: "camera",
        shadowRadiusX: 0.42,
        shadowRadiusZ: 0.21,
      },
    },
    lighting: {
      ambientIntensity: 0.28,
      directionalIntensity: 1.18,
      directionalPosition: [6.8, 11.4, 7.6],
      directionalColor: "#FFF6DF",
      hemisphereSkyColor: "#E0F2FE",
      hemisphereGroundColor: "#C8B8A4",
      hemisphereIntensity: 0.86,
    },
    palette: {
      skyColor: "#A8DAFF",
      fogColor: "#CFEAFF",
      groundColor: "#5C6470",
      accentColor: "#2563EB",
      outlineColor: COMIC_OUTLINE,
    },
    props: [
      { propId: "guard_post_building", role: "landmark", position: [-2.2, 0.0, -4.8] },
      { propId: "boom_barrier", role: "occluder", position: [0.4, 1.22, -2.85] },
      { propId: "water_gallon", role: "foreground_prop", position: [-1.08, 0.0, 2.75] },
      { propId: "traffic_cone", role: "foreground_prop", position: [1.12, 0.0, 2.55] },
    ],
  },
  house_yard: {
    id: "house_yard",
    label: "Halaman Rumah Distrik",
    description:
      "Halaman luar rumah komplek dengan pagar rendah, teras atap terakota, rumput hijau, dan ruang interaksi terbuka untuk tiga karakter.",
    ambienceAssetPath: null,
    actors: {
      kiko: {
        actorId: "kiko",
        groundPos: [-0.86, 0.0, 1.28],
        groundY: 0.0,
        worldHeight: 2.46,
        facingHint: "toward_right",
        shadowRadiusX: 0.44,
        shadowRadiusZ: 0.22,
      },
      pak_kumis: {
        actorId: "pak_kumis",
        groundPos: [0.94, 0.0, -0.28],
        groundY: 0.0,
        worldHeight: 2.54,
        facingHint: "toward_left",
        shadowRadiusX: 0.46,
        shadowRadiusZ: 0.23,
      },
      bara: {
        actorId: "bara",
        groundPos: [0.12, 0.14, -1.95],
        groundY: 0.14,
        worldHeight: 2.46,
        facingHint: "camera",
        shadowRadiusX: 0.42,
        shadowRadiusZ: 0.21,
      },
    },
    lighting: {
      ambientIntensity: 0.3,
      directionalIntensity: 1.2,
      directionalPosition: [6.2, 11.8, 7.4],
      directionalColor: "#FFF8E1",
      hemisphereSkyColor: "#DBEAFE",
      hemisphereGroundColor: "#A7C99B",
      hemisphereIntensity: 0.88,
    },
    palette: {
      skyColor: "#CBE8FF",
      fogColor: "#E0F2FE",
      groundColor: "#8FC084",
      accentColor: "#F4C430",
      outlineColor: COMIC_OUTLINE,
    },
    props: [
      { propId: "house_facade", role: "landmark", position: [0.0, 0.14, -4.4] },
      { propId: "yard_low_fence", role: "occluder", position: [0.0, 0.55, 0.48] },
      { propId: "potted_plant_left", role: "foreground_prop", position: [-1.3, 0.0, 1.08] },
      { propId: "mailbox_post", role: "foreground_prop", position: [1.22, 0.0, 1.38] },
    ],
  },
  living_room: {
    id: "living_room",
    label: "Ruang Tamu Rumah",
    description:
      "Ruangan interior hangat berlantai kayu oak dengan dinding ivory, meja tamu rendah yang tidak menghalangi aktor, dan sofa latar.",
    ambienceAssetPath: null,
    actors: {
      kiko: {
        actorId: "kiko",
        groundPos: [-0.84, 0.0, 1.18],
        groundY: 0.0,
        worldHeight: 2.46,
        facingHint: "toward_right",
        shadowRadiusX: 0.44,
        shadowRadiusZ: 0.22,
      },
      pak_kumis: {
        actorId: "pak_kumis",
        groundPos: [0.92, 0.0, -0.32],
        groundY: 0.0,
        worldHeight: 2.54,
        facingHint: "toward_left",
        shadowRadiusX: 0.46,
        shadowRadiusZ: 0.23,
      },
      bara: {
        actorId: "bara",
        groundPos: [0.1, 0.0, -1.85],
        groundY: 0.0,
        worldHeight: 2.46,
        facingHint: "camera",
        shadowRadiusX: 0.42,
        shadowRadiusZ: 0.21,
      },
    },
    lighting: {
      ambientIntensity: 0.42,
      directionalIntensity: 0.92,
      directionalPosition: [4.2, 8.6, 6.4],
      directionalColor: "#FFF3D6",
      hemisphereSkyColor: "#FEF3C7",
      hemisphereGroundColor: "#C8A984",
      hemisphereIntensity: 0.78,
    },
    palette: {
      skyColor: "#F6EFE2",
      fogColor: "#EFE6D5",
      groundColor: "#C8A984",
      accentColor: "#4E7EA8",
      outlineColor: COMIC_OUTLINE,
    },
    props: [
      { propId: "living_room_sofa", role: "background_prop", position: [0.0, 0.0, -3.2] },
      { propId: "low_coffee_table", role: "occluder", position: [0.0, 0.22, 0.35] },
      { propId: "floor_lamp", role: "background_prop", position: [-1.75, 0.0, -2.9] },
      { propId: "wall_window_frame", role: "landmark", position: [1.5, 1.85, -3.9] },
    ],
  },
  shop_warung: {
    id: "shop_warung",
    label: "Warung & Etalase Distrik",
    description:
      "Warung pinggir jalan dengan awning bergaris, etalase counter di midground yang rapi untuk Pak Kumis pedagang, serta ruang pelanggan.",
    ambienceAssetPath: "assets/distriklol/ambience/shop_warung_ambience.mp3",
    actors: {
      kiko: {
        actorId: "kiko",
        groundPos: [-0.88, 0.0, 1.32],
        groundY: 0.0,
        worldHeight: 2.46,
        facingHint: "toward_right",
        shadowRadiusX: 0.44,
        shadowRadiusZ: 0.22,
      },
      pak_kumis: {
        actorId: "pak_kumis",
        groundPos: [0.96, 0.08, -0.38],
        groundY: 0.08,
        worldHeight: 2.54,
        facingHint: "toward_left",
        shadowRadiusX: 0.46,
        shadowRadiusZ: 0.23,
      },
      bara: {
        actorId: "bara",
        groundPos: [0.14, 0.0, -1.98],
        groundY: 0.0,
        worldHeight: 2.46,
        facingHint: "camera",
        shadowRadiusX: 0.42,
        shadowRadiusZ: 0.21,
      },
    },
    lighting: {
      ambientIntensity: 0.32,
      directionalIntensity: 1.12,
      directionalPosition: [6.0, 10.8, 7.2],
      directionalColor: "#FFF5DB",
      hemisphereSkyColor: "#E0F2FE",
      hemisphereGroundColor: "#B8ACA0",
      hemisphereIntensity: 0.84,
    },
    palette: {
      skyColor: "#D8EEFF",
      fogColor: "#E6F4FF",
      groundColor: "#9BA3AE",
      accentColor: "#E06D53",
      outlineColor: COMIC_OUTLINE,
    },
    props: [
      { propId: "warung_stall", role: "landmark", position: [0.0, 0.0, -4.4] },
      { propId: "warung_counter", role: "occluder", position: [0.0, 1.05, -3.62] },
      { propId: "snack_jar_rack", role: "background_prop", position: [0.0, 1.92, -3.82] },
      { propId: "plastic_stool", role: "foreground_prop", position: [-0.92, 0.0, 2.95] },
    ],
  },
  sidewalk_street: {
    id: "sidewalk_street",
    label: "Trotoar & Jalan Distrik",
    description:
      "Jalan aspal dan trotoar komplek dengan marka putih, dinding pembatas, pepohonan latar, dan komposisi terbuka untuk tiga karakter.",
    ambienceAssetPath: null,
    actors: {
      kiko: {
        actorId: "kiko",
        groundPos: [-0.88, 0.0, 1.35],
        groundY: 0.0,
        worldHeight: 2.46,
        facingHint: "toward_right",
        shadowRadiusX: 0.44,
        shadowRadiusZ: 0.22,
      },
      pak_kumis: {
        actorId: "pak_kumis",
        groundPos: [0.98, 0.18, -0.35],
        groundY: 0.18,
        worldHeight: 2.54,
        facingHint: "toward_left",
        shadowRadiusX: 0.46,
        shadowRadiusZ: 0.23,
      },
      bara: {
        actorId: "bara",
        groundPos: [0.14, 0.18, -2.05],
        groundY: 0.18,
        worldHeight: 2.46,
        facingHint: "camera",
        shadowRadiusX: 0.42,
        shadowRadiusZ: 0.21,
      },
    },
    lighting: {
      ambientIntensity: 0.29,
      directionalIntensity: 1.16,
      directionalPosition: [6.6, 11.2, 7.5],
      directionalColor: "#FFF6DF",
      hemisphereSkyColor: "#E0F2FE",
      hemisphereGroundColor: "#C0B6A8",
      hemisphereIntensity: 0.85,
    },
    palette: {
      skyColor: "#D2EBFF",
      fogColor: "#E2F1FF",
      groundColor: "#8C939E",
      accentColor: "#F59E0B",
      outlineColor: COMIC_OUTLINE,
    },
    props: [
      { propId: "perimeter_wall", role: "background_prop", position: [0.0, 0.0, -5.4] },
      { propId: "street_lamp", role: "landmark", position: [2.1, 0.18, -2.8] },
      { propId: "sidewalk_tree_left", role: "background_prop", position: [-3.1, 0.18, -4.5] },
      { propId: "street_bollard", role: "foreground_prop", position: [1.22, 0.0, 1.52] },
    ],
  },
};

function cloneVec3(v: Vec3): [number, number, number] {
  return [v[0], v[1], v[2]];
}

function cloneAnchor(
  a: Hybrid25DEnvironmentActorAnchor
): Hybrid25DEnvironmentActorAnchor {
  return {
    actorId: a.actorId,
    groundPos: cloneVec3(a.groundPos),
    groundY: a.groundY,
    worldHeight: a.worldHeight,
    facingHint: a.facingHint,
    shadowRadiusX: a.shadowRadiusX,
    shadowRadiusZ: a.shadowRadiusZ,
  };
}

function cloneEnvironmentConfig(
  cfg: Hybrid25DEnvironmentConfig
): Hybrid25DEnvironmentConfig {
  return {
    id: cfg.id,
    label: cfg.label,
    description: cfg.description,
    ambienceAssetPath: cfg.ambienceAssetPath,
    actors: {
      kiko: cloneAnchor(cfg.actors.kiko),
      pak_kumis: cloneAnchor(cfg.actors.pak_kumis),
      bara: cloneAnchor(cfg.actors.bara),
    },
    lighting: {
      ambientIntensity: cfg.lighting.ambientIntensity,
      directionalIntensity: cfg.lighting.directionalIntensity,
      directionalPosition: cloneVec3(cfg.lighting.directionalPosition),
      directionalColor: cfg.lighting.directionalColor,
      hemisphereSkyColor: cfg.lighting.hemisphereSkyColor,
      hemisphereGroundColor: cfg.lighting.hemisphereGroundColor,
      hemisphereIntensity: cfg.lighting.hemisphereIntensity,
    },
    palette: {
      skyColor: cfg.palette.skyColor,
      fogColor: cfg.palette.fogColor,
      groundColor: cfg.palette.groundColor,
      accentColor: cfg.palette.accentColor,
      outlineColor: cfg.palette.outlineColor,
    },
    props: cfg.props.map((p) => ({
      propId: p.propId,
      role: p.role,
      position: cloneVec3(p.position),
    })),
  };
}

function isKnownEnvironmentId(value: unknown): value is DistriklolEnvironmentId {
  return (
    typeof value === "string" &&
    (HYBRID25D_ENVIRONMENT_IDS as readonly string[]).includes(value)
  );
}

/**
 * Resolves a structured `Hybrid25DEnvironmentConfig` from `environmentId`.
 * Always returns a deep defensive clone and falls back deterministically to
 * `"sidewalk_street"` (`DEFAULT_DISTRIKLOL_ENVIRONMENT`) for unknown inputs.
 */
export function resolveHybrid25DEnvironment(
  environmentId: unknown
): EnvironmentResolutionResult {
  if (isKnownEnvironmentId(environmentId)) {
    return {
      config: cloneEnvironmentConfig(INTERNAL_ENVIRONMENT_REGISTRY[environmentId]),
      usedEnvironmentFallback: false,
    };
  }
  return {
    config: cloneEnvironmentConfig(
      INTERNAL_ENVIRONMENT_REGISTRY[DEFAULT_DISTRIKLOL_ENVIRONMENT]
    ),
    usedEnvironmentFallback: true,
  };
}

/** Returns defensive clones of all 5 registered environments in canonical order. */
export function listHybrid25DEnvironments(): Hybrid25DEnvironmentConfig[] {
  return HYBRID25D_ENVIRONMENT_IDS.map((id) =>
    cloneEnvironmentConfig(INTERNAL_ENVIRONMENT_REGISTRY[id])
  );
}
