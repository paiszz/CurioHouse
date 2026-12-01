/**
 * Centralized Layout & Cross-Platform Safe Zone Configuration for Distriklol
 * (Phase 3.9 Step 3 — Approved Option C+ Platform Safe Universal Layout).
 *
 * Single source of truth for 1080×1920 portrait framing across:
 * - `CharacterPuppetLayer.tsx`
 * - `ComedySubtitles.tsx`
 * - `DistriklolTopHud.tsx`
 *
 * Conservative cross-platform safe margins (TikTok, Instagram Reels, YouTube Shorts):
 * - Top danger zone: ~220px
 * - Right engagement rail: ~160–170px
 * - Bottom UI overlay: ~440px
 */

export const DISTRIKLOL_CANVAS_WIDTH = 1080;
export const DISTRIKLOL_CANVAS_HEIGHT = 1920;

// Character (Option C+)
export const CHARACTER_DISPLAY_HEIGHT = 780;
export const CHARACTER_BOTTOM_PX = 595;
export const CHARACTER_TRANSFORM_ORIGIN = "50% 94%";
export const CHARACTER_CONTACT_SHADOW_BOTTOM_PX = 18;
export const CHARACTER_CONTACT_SHADOW_WIDTH_PX = 310;
export const CHARACTER_CONTACT_SHADOW_HEIGHT_PX = 48;

// Subtitle (Option C+ — clear of 440px bottom UI & 170px right rail)
export const SUBTITLE_SAFE_BOTTOM_PX = 450;
export const SUBTITLE_LEFT_PX = 90;
export const SUBTITLE_RIGHT_PX = 170;
export const SUBTITLE_FONT_SIZE = 64;
export const SUBTITLE_MIN_HEIGHT_PX = 86;
export const SUBTITLE_GAP_PX = 12;
export const SUBTITLE_BANNER_FONT_SIZE = 24;

// Top HUD (Option C+ — clear of 220px top UI & 170px right rail)
export const TOP_HUD_TOP_PX = 225;
export const TOP_HUD_LEFT_PX = 64;
export const TOP_HUD_RIGHT_PX = 170;
