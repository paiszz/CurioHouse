/**
 * Deterministic Location Matcher for Distriklol 2.5D/3D procedural environments.
 *
 * Maps free-form Indonesian/English `timeline[i].location` strings produced by Rohan
 * to canonical procedural environment IDs aligned with `docs/PRD.md` (§2 Distriklol:
 * rumah, halaman, trotoar, toko/warung, ruang tamu, pos satpam).
 *
 * Security & contract rules:
 * - Never invents or returns asset file paths not defined in `assets/manifest.json`.
 * - Uses tiered longest word-boundary matching to avoid ambiguous mismatches.
 * - Falls back safely to `"sidewalk_street"` (`isFallback: true`) for unknown/empty inputs.
 */

export type DistriklolEnvironmentId =
  | "house_yard"
  | "living_room"
  | "shop_warung"
  | "guard_post"
  | "sidewalk_street";

export type DistriklolEnvironmentTheme = {
  skyColor: string;
  groundColor: string;
  accentColor: string;
  ambientIntensity: number;
};

export type DistriklolLocationMatch = {
  environmentId: DistriklolEnvironmentId;
  normalizedLocation: string;
  matchedKeyword: string | null;
  isFallback: boolean;
  theme: DistriklolEnvironmentTheme;
};

type LocationRule = {
  environmentId: DistriklolEnvironmentId;
  priorityTier: 1 | 2;
  keywords: readonly string[];
};

const ENVIRONMENT_THEMES: Record<
  DistriklolEnvironmentId,
  DistriklolEnvironmentTheme
> = {
  house_yard: {
    skyColor: "#CBE8FF",
    groundColor: "#8FC084",
    accentColor: "#F4C430",
    ambientIntensity: 0.72,
  },
  living_room: {
    skyColor: "#F6EFE2",
    groundColor: "#C8A984",
    accentColor: "#4E7EA8",
    ambientIntensity: 0.78,
  },
  shop_warung: {
    skyColor: "#D8EEFF",
    groundColor: "#9BA3AE",
    accentColor: "#E06D53",
    ambientIntensity: 0.74,
  },
  guard_post: {
    skyColor: "#C7E2FA",
    groundColor: "#7E8794",
    accentColor: "#2563EB",
    ambientIntensity: 0.7,
  },
  sidewalk_street: {
    skyColor: "#D2EBFF",
    groundColor: "#8C939E",
    accentColor: "#F59E0B",
    ambientIntensity: 0.72,
  },
};

/**
 * Tier 1: specific venues & rooms that must win over generic backdrop words
 *         (e.g. "Warung Pak Kumis di pinggir jalan" -> shop_warung, not sidewalk_street;
 *          "Halaman depan rumah Kiko" -> house_yard, not living_room).
 * Tier 2: broad/generic location words.
 */
const LOCATION_RULES: readonly LocationRule[] = [
  {
    environmentId: "guard_post",
    priorityTier: 1,
    keywords: [
      "pos penjagaan",
      "pos keamanan",
      "pos satpam",
      "pos ronda",
      "gerbang komplek",
      "portal gang",
      "gerbang",
      "parkiran",
      "satpam",
      "portal",
    ],
  },
  {
    environmentId: "shop_warung",
    priorityTier: 1,
    keywords: [
      "warung kopi",
      "minimarket",
      "supermarket",
      "meja kasir",
      "warung",
      "toko",
      "kedai",
      "kantin",
      "kios",
      "kasir",
    ],
  },
  {
    environmentId: "house_yard",
    priorityTier: 1,
    keywords: [
      "halaman depan",
      "halaman rumah",
      "depan rumah",
      "pekarangan",
      "halaman",
      "teras",
    ],
  },
  {
    environmentId: "living_room",
    priorityTier: 1,
    keywords: [
      "ruang keluarga",
      "ruang tamu",
      "dalam rumah",
      "kamar tidur",
      "kamar kiko",
      "ruang makan",
      "dapur",
      "kamar",
    ],
  },
  {
    environmentId: "sidewalk_street",
    priorityTier: 2,
    keywords: [
      "trotoar distrik",
      "pinggir jalan",
      "gang sempit",
      "jalan raya",
      "trotoar",
      "distrik",
      "komplek",
      "jalanan",
      "jalan",
      "gang",
    ],
  },
  {
    environmentId: "living_room",
    priorityTier: 2,
    keywords: ["rumah kiko", "rumah"],
  },
];

export const DEFAULT_DISTRIKLOL_ENVIRONMENT: DistriklolEnvironmentId =
  "sidewalk_street";

export function normalizeLocationToken(raw: unknown): string {
  if (typeof raw !== "string") {
    return "";
  }
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Matches a storyboard `location` string to a canonical `DistriklolEnvironmentId`.
 *
 * Resolution priority:
 * 1. Priority Tier 1 (specific venues/rooms) before Tier 2 (generic outdoor/house words).
 * 2. Longest word-boundary phrase match within the winning tier.
 * 3. If two or more distinct environments tie at the highest priority and phrase length,
 *    falls back safely to `"sidewalk_street"` (`isFallback: true`) instead of picking
 *    an arbitrary alphabetical winner.
 * 4. Unknown/empty inputs also fall back safely to `"sidewalk_street"` (`isFallback: true`).
 */
export function matchDistriklolLocation(
  rawLocation: unknown
): DistriklolLocationMatch {
  const normalized = normalizeLocationToken(rawLocation);
  if (!normalized) {
    return {
      environmentId: DEFAULT_DISTRIKLOL_ENVIRONMENT,
      normalizedLocation: "",
      matchedKeyword: null,
      isFallback: true,
      theme: ENVIRONMENT_THEMES[DEFAULT_DISTRIKLOL_ENVIRONMENT],
    };
  }

  const padded = ` ${normalized} `;

  for (const tier of [1, 2] as const) {
    const bestByEnv = new Map<
      DistriklolEnvironmentId,
      { keyword: string; length: number }
    >();

    for (const rule of LOCATION_RULES) {
      if (rule.priorityTier !== tier) {
        continue;
      }
      for (const kw of rule.keywords) {
        if (padded.includes(` ${kw} `)) {
          const score = kw.length;
          const existing = bestByEnv.get(rule.environmentId);
          if (!existing || score > existing.length) {
            bestByEnv.set(rule.environmentId, { keyword: kw, length: score });
          }
        }
      }
    }

    if (bestByEnv.size > 0) {
      let maxLength = 0;
      for (const match of bestByEnv.values()) {
        if (match.length > maxLength) {
          maxLength = match.length;
        }
      }

      const topCandidates: Array<{
        environmentId: DistriklolEnvironmentId;
        keyword: string;
      }> = [];
      for (const [environmentId, match] of bestByEnv.entries()) {
        if (match.length === maxLength) {
          topCandidates.push({ environmentId, keyword: match.keyword });
        }
      }

      if (topCandidates.length === 1) {
        const winner = topCandidates[0];
        return {
          environmentId: winner.environmentId,
          normalizedLocation: normalized,
          matchedKeyword: winner.keyword,
          isFallback: false,
          theme: ENVIRONMENT_THEMES[winner.environmentId],
        };
      }

      // Ambiguous equal-priority tie across distinct environments -> safe fallback
      return {
        environmentId: DEFAULT_DISTRIKLOL_ENVIRONMENT,
        normalizedLocation: normalized,
        matchedKeyword: null,
        isFallback: true,
        theme: ENVIRONMENT_THEMES[DEFAULT_DISTRIKLOL_ENVIRONMENT],
      };
    }
  }

  return {
    environmentId: DEFAULT_DISTRIKLOL_ENVIRONMENT,
    normalizedLocation: normalized,
    matchedKeyword: null,
    isFallback: true,
    theme: ENVIRONMENT_THEMES[DEFAULT_DISTRIKLOL_ENVIRONMENT],
  };
}
