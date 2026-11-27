import type { AgentId, AgentState, ChannelSlug } from "@/lib/studio-mock";

/**
 * CurioHouse — Phase 1.2.2: Modern Isometric Creative Office Renderer (Refined)
 *
 * Isolated, HiDPI (DPR <= 2), offscreen-cached 2:1 isometric pixel-art renderer.
 * Refined room composition, strengthened 5-zone identity, open roaming corridors,
 * enhanced crisp pixel-art furniture/prop details, and distinct Distriklol vs
 * LunaVault atmosphere — prepared for Phase 1.3 character integration.
 */

export const OFFICE_LOGICAL_W = 640;
export const OFFICE_LOGICAL_H = 520;
export const OFFICE_MAX_DPR = 2;

export interface Point2D {
  x: number;
  y: number;
}

export type OfficeZoneId =
  | "ceo_executive"
  | "research_writing"
  | "visual_audio"
  | "editing_publishing"
  | "common_area";

export interface CreativeDeskAnchor {
  id: AgentId;
  zone: OfficeZoneId;
  seatU: number;
  seatV: number;
  deskU: number;
  deskV: number;
  /** Facing direction: 1 = down-right (+u), -1 = down-left (+v) */
  seatFacing: 1 | -1;
  deskType:
    | "ceo"
    | "research"
    | "writing"
    | "visual"
    | "audio"
    | "editing"
    | "publishing";
  shortLabel: string;
}

export interface CreativeOfficePalette {
  backdrop: string;
  skyTop: string;
  skyBottom: string;
  skylineFar: string;
  skylineNear: string;
  floorLight: string;
  floorMid: string;
  floorDeep: string;
  floorPlankLine: string;
  entryTileA: string;
  entryTileB: string;
  wallLeft: string;
  wallRight: string;
  wallTopTrim: string;
  wallBaseboard: string;
  windowGlass: string;
  windowHighlight: string;
  sunlightBeam: string;
  lampGlow: string;
  woodTop: string;
  woodLeft: string;
  woodRight: string;
  woodDarkTop: string;
  woodDarkLeft: string;
  woodDarkRight: string;
  neutralLight: string;
  neutralMid: string;
  neutralDark: string;
  accentBlue: string;
  approvalYellow: string;
  successGreen: string;
  errorRed: string;
  outline: string;
  ambientShadow: string;
  glassFill: string;
  glassStroke: string;
}

export const OFFICE_PALETTES: Record<ChannelSlug, CreativeOfficePalette> = {
  distriklol: {
    backdrop: "#1E1F24",
    skyTop: "#C6E3F4",
    skyBottom: "#ECF6FB",
    skylineFar: "#A7C4D8",
    skylineNear: "#8BACC3",
    floorLight: "#DFC49F",
    floorMid: "#D8BA92",
    floorDeep: "#D3B389",
    floorPlankLine: "rgba(138, 105, 68, 0.32)",
    entryTileA: "#EAE2D3",
    entryTileB: "#DCD3C2",
    wallLeft: "#F6F1E7",
    wallRight: "#EAE2D3",
    wallTopTrim: "#FFFDFA",
    wallBaseboard: "#C29B70",
    windowGlass: "#D5EAF6",
    windowHighlight: "rgba(255, 255, 255, 0.75)",
    sunlightBeam: "rgba(255, 246, 219, 0.24)",
    lampGlow: "rgba(230, 184, 76, 0.22)",
    woodTop: "#C29B70",
    woodLeft: "#AA8258",
    woodRight: "#916D47",
    woodDarkTop: "#9B744C",
    woodDarkLeft: "#7D5B39",
    woodDarkRight: "#63462A",
    neutralLight: "#D7DBE0",
    neutralMid: "#6E747E",
    neutralDark: "#4A4F57",
    accentBlue: "#4E7EA8",
    approvalYellow: "#E6B84C",
    successGreen: "#4F9A6A",
    errorRed: "#C85A53",
    outline: "#2B2D34",
    ambientShadow: "rgba(30, 31, 36, 0.16)",
    glassFill: "rgba(198, 224, 240, 0.28)",
    glassStroke: "rgba(78, 126, 168, 0.68)",
  },
  lunavault: {
    backdrop: "#14151A",
    skyTop: "#131927",
    skyBottom: "#222B3F",
    skylineFar: "#1C2334",
    skylineNear: "#151A28",
    floorLight: "#786451",
    floorMid: "#6D5A48",
    floorDeep: "#625040",
    floorPlankLine: "rgba(22, 18, 15, 0.44)",
    entryTileA: "#2E323C",
    entryTileB: "#252831",
    wallLeft: "#2A2D36",
    wallRight: "#22252C",
    wallTopTrim: "#383C48",
    wallBaseboard: "#4A4F57",
    windowGlass: "#24344D",
    windowHighlight: "rgba(123, 167, 204, 0.28)",
    sunlightBeam: "rgba(92, 140, 186, 0.16)",
    lampGlow: "rgba(230, 184, 76, 0.26)",
    woodTop: "#9A7753",
    woodLeft: "#7D5E3F",
    woodRight: "#644A31",
    woodDarkTop: "#75573B",
    woodDarkLeft: "#5A422B",
    woodDarkRight: "#44311F",
    neutralLight: "#8E94A0",
    neutralMid: "#5B616C",
    neutralDark: "#363A43",
    accentBlue: "#7BA7CC",
    approvalYellow: "#E6B84C",
    successGreen: "#5CB27B",
    errorRed: "#E07A73",
    outline: "#15161B",
    ambientShadow: "rgba(8, 9, 12, 0.36)",
    glassFill: "rgba(123, 167, 204, 0.16)",
    glassStroke: "rgba(123, 167, 204, 0.58)",
  },
};

/**
 * Unified 2:1 isometric projection in logical 640x520 pixel space.
 * Apex (0, 0) sits at (320, 112). +u goes down-right (+32, +16), +v goes down-left (-32, +16).
 */
export function officeIsoToScreen(u: number, v: number): Point2D {
  return {
    x: Math.round(320 + (u - v) * 32),
    y: Math.round(112 + (u + v) * 16),
  };
}

/** Convert pointer client coordinates to logical 640x520 coordinates (DPR-independent). */
export function screenToOfficeLogical(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">
): Point2D {
  if (rect.width <= 0 || rect.height <= 0) {
    return { x: 0, y: 0 };
  }
  return {
    x: ((clientX - rect.left) / rect.width) * OFFICE_LOGICAL_W,
    y: ((clientY - rect.top) / rect.height) * OFFICE_LOGICAL_H,
  };
}

/** Convert logical 640x520 coordinates to percentage offsets for DOM speech bubbles. */
export function officeLogicalToPercent(
  x: number,
  y: number
): { xPct: number; yPct: number } {
  return {
    xPct: Math.max(10, Math.min(90, (x / OFFICE_LOGICAL_W) * 100)),
    yPct: Math.max(6, Math.min(88, (y / OFFICE_LOGICAL_H) * 100)),
  };
}

/**
 * Refined 5-zone workstation anchors with generous character headroom,
 * speech bubble clearance, and unobstructed walking corridors.
 */
export const CREATIVE_DESK_ANCHORS: Record<AgentId, CreativeDeskAnchor> = {
  // Zone 1: CEO Executive Area (Top-Center Command Hub)
  boss: {
    id: "boss",
    zone: "ceo_executive",
    seatU: 2.3,
    seatV: 1.8,
    deskU: 2.3,
    deskV: 2.9,
    seatFacing: -1,
    deskType: "ceo",
    shortLabel: "BOS",
  },
  // Zone 2: Research & Writing (Left Wing — separated cleanly from CEO planning board)
  nolan: {
    id: "nolan",
    zone: "research_writing",
    seatU: 1.6,
    seatV: 4.8,
    deskU: 2.5,
    deskV: 4.8,
    seatFacing: 1,
    deskType: "research",
    shortLabel: "Nolan",
  },
  tifa: {
    id: "tifa",
    zone: "research_writing",
    seatU: 2.4,
    seatV: 7.3,
    deskU: 3.4,
    deskV: 7.3,
    seatFacing: 1,
    deskType: "writing",
    shortLabel: "Tifa",
  },
  // Zone 3: Visual & Audio Production (Center-Right Creative Core)
  marika: {
    id: "marika",
    zone: "visual_audio",
    seatU: 5.9,
    seatV: 4.4,
    deskU: 5.9,
    deskV: 5.4,
    seatFacing: -1,
    deskType: "audio",
    shortLabel: "Marika",
  },
  rohan: {
    id: "rohan",
    zone: "visual_audio",
    seatU: 6.3,
    seatV: 7.7,
    deskU: 6.3,
    deskV: 8.7,
    seatFacing: -1,
    deskType: "visual",
    shortLabel: "Rohan",
  },
  // Zone 4: Editing & Publishing (Balanced Lower-Right Editing Bay + Front-Left Publishing)
  ekko: {
    id: "ekko",
    zone: "editing_publishing",
    seatU: 9.3,
    seatV: 8.6,
    deskU: 9.3,
    deskV: 9.6,
    seatFacing: -1,
    deskType: "editing",
    shortLabel: "Ekko",
  },
  evelyn: {
    id: "evelyn",
    zone: "editing_publishing",
    seatU: 5.4,
    seatV: 11.2,
    deskU: 5.4,
    deskV: 12.2,
    seatFacing: -1,
    deskType: "publishing",
    shortLabel: "Evelyn",
  },
};

/** Open-aisle roaming waypoints verified clear of all desks, rugs, glass, and lounge. */
export const CREATIVE_ROAM_WAYPOINTS: Record<string, Point2D> = {
  coffeeCorner: officeIsoToScreen(1.7, 8.6),
  aisleCenter: officeIsoToScreen(4.5, 5.8),
  loungeFront: officeIsoToScreen(7.5, 5.2),
  lobbyCenter: officeIsoToScreen(3.1, 11.2),
  bossFront: officeIsoToScreen(3.9, 2.7),
  lowerAisle: officeIsoToScreen(7.3, 10.6),
};

export interface HiDpiSurface {
  dpr: number;
  backingWidth: number;
  backingHeight: number;
}

/** Configure a <canvas> for HiDPI rendering capped at OFFICE_MAX_DPR (2). */
export function configureHiDpiCanvas(
  canvas: HTMLCanvasElement,
  devicePixelRatio = 1
): HiDpiSurface {
  const dpr = Math.max(1, Math.min(OFFICE_MAX_DPR, devicePixelRatio || 1));
  const backingWidth = Math.round(OFFICE_LOGICAL_W * dpr);
  const backingHeight = Math.round(OFFICE_LOGICAL_H * dpr);

  if (canvas.width !== backingWidth) canvas.width = backingWidth;
  if (canvas.height !== backingHeight) canvas.height = backingHeight;

  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  return { dpr, backingWidth, backingHeight };
}

/* ==========================================================================
   CRISP PIXEL-ART PRIMITIVES (2px snapped grid for high-res pixel craft)
   ========================================================================== */

function snap(v: number): number {
  return Math.round(v / 2) * 2;
}

function px(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string
) {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

function poly(
  ctx: CanvasRenderingContext2D,
  pts: [number, number][],
  fill: string,
  stroke?: string,
  lineWidth = 2
) {
  ctx.beginPath();
  ctx.moveTo(Math.round(pts[0][0]), Math.round(pts[0][1]));
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(Math.round(pts[i][0]), Math.round(pts[i][1]));
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.lineJoin = "miter";
    ctx.stroke();
  }
}

function drawIsoShadow(
  ctx: CanvasRenderingContext2D,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  color: string,
  pad = 0.12
) {
  const p0 = officeIsoToScreen(u0 - pad, v0 - pad);
  const p1 = officeIsoToScreen(u1 + pad, v0 - pad);
  const p2 = officeIsoToScreen(u1 + pad, v1 + pad);
  const p3 = officeIsoToScreen(u0 - pad, v1 + pad);
  poly(
    ctx,
    [
      [p0.x, p0.y + 4],
      [p1.x, p1.y + 4],
      [p2.x, p2.y + 4],
      [p3.x, p3.y + 4],
    ],
    color
  );
}

function drawIsoBox(
  ctx: CanvasRenderingContext2D,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  heightPx: number,
  topColor: string,
  leftColor: string,
  rightColor: string,
  outline: string,
  withShadow?: string
) {
  if (withShadow) {
    drawIsoShadow(ctx, u0, u1, v0, v1, withShadow, 0.11);
  }

  const pTop = officeIsoToScreen(u0, v0);
  const pRight = officeIsoToScreen(u1, v0);
  const pBottom = officeIsoToScreen(u1, v1);
  const pLeft = officeIsoToScreen(u0, v1);

  poly(
    ctx,
    [
      [pTop.x, pTop.y - heightPx],
      [pRight.x, pRight.y - heightPx],
      [pBottom.x, pBottom.y - heightPx],
      [pLeft.x, pLeft.y - heightPx],
    ],
    topColor,
    outline,
    2
  );
  poly(
    ctx,
    [
      [pLeft.x, pLeft.y - heightPx],
      [pBottom.x, pBottom.y - heightPx],
      [pBottom.x, pBottom.y],
      [pLeft.x, pLeft.y],
    ],
    leftColor,
    outline,
    2
  );
  poly(
    ctx,
    [
      [pBottom.x, pBottom.y - heightPx],
      [pRight.x, pRight.y - heightPx],
      [pRight.x, pRight.y],
      [pBottom.x, pBottom.y],
    ],
    rightColor,
    outline,
    2
  );
}

/** Modern minimalist desk with thin tabletop slab & visible matte-metal legs */
function drawModernLeggedDesk(
  ctx: CanvasRenderingContext2D,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  legHeight: number,
  slabThickness: number,
  topColor: string,
  leftColor: string,
  rightColor: string,
  pal: CreativeOfficePalette
) {
  drawIsoShadow(ctx, u0, u1, v0, v1, pal.ambientShadow, 0.1);

  const cTop = officeIsoToScreen(u0 + 0.1, v0 + 0.1);
  const cRight = officeIsoToScreen(u1 - 0.1, v0 + 0.1);
  const cBottom = officeIsoToScreen(u1 - 0.1, v1 - 0.1);
  const cLeft = officeIsoToScreen(u0 + 0.1, v1 - 0.1);

  // 4 matte-charcoal metal legs
  const legColor = pal.neutralDark;
  px(ctx, cTop.x - 2, cTop.y - legHeight, 4, legHeight, legColor);
  px(ctx, cRight.x - 2, cRight.y - legHeight, 4, legHeight, legColor);
  px(ctx, cLeft.x - 2, cLeft.y - legHeight, 4, legHeight, legColor);
  px(ctx, cBottom.x - 2, cBottom.y - legHeight, 4, legHeight, pal.outline);

  // Tabletop slab raised above floor by legHeight
  const totalH = legHeight + slabThickness;
  const pTop = officeIsoToScreen(u0, v0);
  const pRight = officeIsoToScreen(u1, v0);
  const pBottom = officeIsoToScreen(u1, v1);
  const pLeft = officeIsoToScreen(u0, v1);

  poly(
    ctx,
    [
      [pTop.x, pTop.y - totalH],
      [pRight.x, pRight.y - totalH],
      [pBottom.x, pBottom.y - totalH],
      [pLeft.x, pLeft.y - totalH],
    ],
    topColor,
    pal.outline,
    2
  );
  poly(
    ctx,
    [
      [pLeft.x, pLeft.y - totalH],
      [pBottom.x, pBottom.y - totalH],
      [pBottom.x, pBottom.y - legHeight],
      [pLeft.x, pLeft.y - legHeight],
    ],
    leftColor,
    pal.outline,
    2
  );
  poly(
    ctx,
    [
      [pBottom.x, pBottom.y - totalH],
      [pRight.x, pRight.y - totalH],
      [pRight.x, pRight.y - legHeight],
      [pBottom.x, pBottom.y - legHeight],
    ],
    rightColor,
    pal.outline,
    2
  );
}

function drawZoneRug(
  ctx: CanvasRenderingContext2D,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  fill: string,
  border: string
) {
  const r0 = officeIsoToScreen(u0, v0);
  const r1 = officeIsoToScreen(u1, v0);
  const r2 = officeIsoToScreen(u1, v1);
  const r3 = officeIsoToScreen(u0, v1);
  poly(
    ctx,
    [
      [r0.x, r0.y],
      [r1.x, r1.y],
      [r2.x, r2.y],
      [r3.x, r3.y],
    ],
    fill,
    border,
    1.5
  );
}

/* ==========================================================================
   STATIC ENVIRONMENT LAYER (Cached in Offscreen Canvas for Smooth Mobile PWA)
   ========================================================================== */

export function drawStaticCreativeOffice(
  ctx: CanvasRenderingContext2D,
  slug: ChannelSlug
) {
  const pal = OFFICE_PALETTES[slug];
  const isNoir = slug === "lunavault";

  // 1. Charcoal backdrop + Sky + City Skyline
  px(ctx, 0, 0, OFFICE_LOGICAL_W, OFFICE_LOGICAL_H, pal.backdrop);
  px(ctx, 0, 0, OFFICE_LOGICAL_W, 140, pal.skyTop);
  px(ctx, 0, 140, OFFICE_LOGICAL_W, 140, pal.skyBottom);

  const farTowers: [number, number, number, number][] = [
    [12, 82, 36, 120],
    [56, 62, 42, 140],
    [108, 90, 32, 112],
    [148, 52, 44, 150],
    [450, 64, 42, 138],
    [500, 48, 46, 154],
    [556, 78, 36, 124],
    [598, 60, 42, 142],
  ];
  for (const [bx, by, bw, bh] of farTowers) {
    px(ctx, bx, by, bw, bh, pal.skylineFar);
    px(ctx, bx + 6, by + 10, bw - 12, bh - 10, pal.skylineNear);
    // Warm lit city windows in LunaVault noir night mode
    if (isNoir) {
      px(ctx, bx + 10, by + 18, 4, 4, "rgba(230,184,76,0.55)");
      px(ctx, bx + 20, by + 28, 4, 4, "rgba(123,167,204,0.45)");
      px(ctx, bx + 12, by + 42, 4, 4, "rgba(230,184,76,0.4)");
    }
  }

  if (isNoir) {
    px(ctx, 44, 28, 4, 4, pal.approvalYellow);
    px(ctx, 134, 20, 4, 4, "#F6F1E7");
    px(ctx, 250, 14, 4, 4, pal.accentBlue);
    px(ctx, 512, 24, 4, 4, pal.approvalYellow);
    px(ctx, 584, 42, 4, 4, "#F6F1E7");
  } else {
    px(ctx, 36, 30, 56, 10, "rgba(255,255,255,0.75)");
    px(ctx, 48, 22, 30, 8, "#FFFFFF");
    px(ctx, 496, 26, 62, 10, "rgba(255,255,255,0.75)");
    px(ctx, 514, 18, 32, 8, "#FFFFFF");
  }

  // 2. Light Oak Floor Polygon (exact wall-base lock: 0% sky leak)
  const floorPoly: [number, number][] = [
    [0, 272],
    [320, 112],
    [640, 272],
    [640, OFFICE_LOGICAL_H],
    [0, OFFICE_LOGICAL_H],
  ];

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(floorPoly[0][0], floorPoly[0][1]);
  for (let i = 1; i < floorPoly.length; i++) {
    ctx.lineTo(floorPoly[i][0], floorPoly[i][1]);
  }
  ctx.closePath();
  ctx.fillStyle = pal.floorLight;
  ctx.fill();
  ctx.clip();

  // Alternating light oak wood plank bands
  for (let v = 0; v < 19; v++) {
    const shade =
      v % 3 === 0 ? pal.floorLight : v % 3 === 1 ? pal.floorMid : pal.floorDeep;
    const a = officeIsoToScreen(0, v);
    const b = officeIsoToScreen(19, v);
    const c = officeIsoToScreen(19, v + 1);
    const d = officeIsoToScreen(0, v + 1);
    poly(
      ctx,
      [
        [a.x, a.y],
        [b.x, b.y],
        [c.x, c.y],
        [d.x, d.y],
      ],
      shade
    );
  }

  // Subtle wood plank seams
  ctx.strokeStyle = pal.floorPlankLine;
  ctx.lineWidth = 1;
  for (let i = 0; i <= 19; i++) {
    const uA = officeIsoToScreen(i, 0);
    const uB = officeIsoToScreen(i, 19);
    ctx.beginPath();
    ctx.moveTo(uA.x, uA.y);
    ctx.lineTo(uB.x, uB.y);
    ctx.stroke();

    const vA = officeIsoToScreen(0, i);
    const vB = officeIsoToScreen(19, i);
    ctx.beginPath();
    ctx.moveTo(vA.x, vA.y);
    ctx.lineTo(vB.x, vB.y);
    ctx.stroke();
  }

  // --- SUBTLE 5-ZONE FLOOR IDENTITY RUGS ---
  // Zone 1: CEO Executive Rug (muted blue)
  drawZoneRug(
    ctx,
    0.9,
    3.8,
    0.9,
    3.6,
    isNoir ? "rgba(78, 126, 168, 0.28)" : "rgba(78, 126, 168, 0.22)",
    pal.accentBlue
  );

  // Zone 2: Research & Writing subtle warm studio mat
  drawZoneRug(
    ctx,
    1.1,
    4.2,
    4.1,
    8.1,
    isNoir ? "rgba(230, 184, 76, 0.08)" : "rgba(246, 241, 231, 0.34)",
    isNoir ? "rgba(230, 184, 76, 0.28)" : "rgba(194, 155, 112, 0.6)"
  );

  // Zone 3: Visual & Audio Production mat
  drawZoneRug(
    ctx,
    5.0,
    7.2,
    3.6,
    9.4,
    isNoir ? "rgba(92, 178, 123, 0.1)" : "rgba(79, 154, 106, 0.12)",
    isNoir ? "rgba(92, 178, 123, 0.3)" : "rgba(79, 154, 106, 0.42)"
  );

  // Zone 4: Editing Bay charcoal accent mat under Ekko
  drawZoneRug(
    ctx,
    8.2,
    10.6,
    7.6,
    10.5,
    isNoir ? "rgba(123, 167, 204, 0.12)" : "rgba(74, 79, 87, 0.14)",
    isNoir ? "rgba(123, 167, 204, 0.35)" : "rgba(74, 79, 87, 0.4)"
  );

  // Zone 5: Common Area Woven Neutral Lounge Rug
  drawZoneRug(
    ctx,
    7.1,
    9.9,
    1.1,
    4.7,
    isNoir ? "rgba(110, 116, 126, 0.22)" : "rgba(246, 241, 231, 0.54)",
    pal.neutralMid
  );

  // Front-Left Modern Terrazzo Entry Floor (Evelyn's Publishing Zone)
  const e0 = officeIsoToScreen(0, 9.2);
  const e1 = officeIsoToScreen(4.3, 9.2);
  const e2 = officeIsoToScreen(4.3, 15.6);
  const e3 = officeIsoToScreen(0, 15.6);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(e0.x, e0.y);
  ctx.lineTo(e1.x, e1.y);
  ctx.lineTo(e2.x, e2.y);
  ctx.lineTo(e3.x, e3.y);
  ctx.closePath();
  ctx.fillStyle = pal.entryTileA;
  ctx.fill();
  ctx.clip();

  for (let u = 0; u < 5; u++) {
    for (let v = 9; v < 16; v++) {
      if ((u + v) % 2 === 0) {
        const t0 = officeIsoToScreen(u, v);
        const t1 = officeIsoToScreen(u + 1, v);
        const t2 = officeIsoToScreen(u + 1, v + 1);
        const t3 = officeIsoToScreen(u, v + 1);
        poly(
          ctx,
          [
            [t0.x, t0.y],
            [t1.x, t1.y],
            [t2.x, t2.y],
            [t3.x, t3.y],
          ],
          pal.entryTileB
        );
      }
    }
  }
  ctx.restore();
  ctx.strokeStyle = pal.neutralMid;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(e0.x, e0.y);
  ctx.lineTo(e1.x, e1.y);
  ctx.lineTo(e2.x, e2.y);
  ctx.stroke();

  // Natural sunlight / moonlight shafts falling across oak floor
  for (let i = 0; i < 3; i++) {
    const sA = officeIsoToScreen(0, 1.4 + i * 2.2);
    const sB = officeIsoToScreen(0, 2.5 + i * 2.2);
    const sC = officeIsoToScreen(2.7, 2.5 + i * 2.2);
    const sD = officeIsoToScreen(2.7, 1.4 + i * 2.2);
    poly(
      ctx,
      [
        [sA.x, sA.y],
        [sB.x, sB.y],
        [sC.x, sC.y],
        [sD.x, sD.y],
      ],
      pal.sunlightBeam
    );
  }

  ctx.restore(); // end floor clip

  // 3. Warm Ivory Architectural Walls + Charcoal Framing
  poly(
    ctx,
    [
      [0, 272],
      [320, 112],
      [320, 34],
      [0, 194],
    ],
    pal.wallLeft,
    pal.outline,
    2
  );
  poly(
    ctx,
    [
      [0, 194],
      [320, 34],
      [320, 22],
      [0, 182],
    ],
    pal.wallTopTrim,
    pal.outline,
    2
  );
  poly(
    ctx,
    [
      [0, 272],
      [320, 112],
      [320, 102],
      [0, 262],
    ],
    pal.wallBaseboard
  );

  poly(
    ctx,
    [
      [320, 112],
      [640, 272],
      [640, 194],
      [320, 34],
    ],
    pal.wallRight,
    pal.outline,
    2
  );
  poly(
    ctx,
    [
      [320, 34],
      [640, 194],
      [640, 182],
      [320, 22],
    ],
    pal.wallTopTrim,
    pal.outline,
    2
  );
  poly(
    ctx,
    [
      [320, 112],
      [640, 272],
      [640, 262],
      [320, 102],
    ],
    pal.woodLeft
  );

  // 4. Large Panorama Glass Windows with Mullions
  for (let i = 0; i < 3; i++) {
    const x1 = 94 + i * 68;
    const y1 = 162 - i * 34;
    poly(
      ctx,
      [
        [x1, y1],
        [x1 + 54, y1 - 27],
        [x1 + 54, y1 + 19],
        [x1, y1 + 46],
      ],
      pal.windowGlass,
      pal.neutralDark,
      2
    );
    poly(
      ctx,
      [
        [x1 + 6, y1 + 4],
        [x1 + 22, y1 - 4],
        [x1 + 22, y1 + 20],
        [x1 + 6, y1 + 28],
      ],
      pal.windowHighlight
    );
  }
  for (let i = 0; i < 4; i++) {
    const x1 = 342 + i * 68;
    const y1 = 68 + i * 34;
    poly(
      ctx,
      [
        [x1, y1],
        [x1 + 56, y1 + 28],
        [x1 + 56, y1 + 72],
        [x1, y1 + 44],
      ],
      pal.windowGlass,
      pal.neutralDark,
      2
    );
    poly(
      ctx,
      [
        [x1 + 6, y1 + 8],
        [x1 + 22, y1 + 16],
        [x1 + 22, y1 + 38],
        [x1 + 6, y1 + 30],
      ],
      pal.windowHighlight
    );
  }

  // 5. Zone 1 Prop: Executive Glass Planning Whiteboard behind CEO
  poly(
    ctx,
    [
      [194, 144],
      [286, 98],
      [286, 150],
      [194, 196],
    ],
    isNoir ? "#1F232C" : "#FFFDFA",
    pal.neutralDark,
    2
  );
  px(ctx, 198, 194, 4, 16, pal.neutralDark);
  px(ctx, 278, 154, 4, 16, pal.neutralDark);
  // Crisp Kanban / Sprint cards on planning board
  px(ctx, 208, 156, 26, 5, pal.accentBlue);
  px(ctx, 222, 166, 34, 5, pal.approvalYellow);
  px(ctx, 246, 132, 24, 5, pal.successGreen);
  px(ctx, 212, 178, 22, 4, pal.errorRed);

  // 6. Zone 5 Prop: Recognizable Espresso Coffee Corner (Far-Left Wall)
  drawIsoBox(
    ctx,
    0.2,
    1.15,
    7.5,
    9.0,
    24,
    pal.woodTop,
    pal.neutralDark,
    pal.outline,
    pal.outline,
    pal.ambientShadow
  );
  const cm = officeIsoToScreen(0.68, 8.2);
  // Espresso Machine body + bean hopper + steel drip tray + mugs
  px(ctx, cm.x - 12, cm.y - 46, 24, 20, pal.outline);
  px(ctx, cm.x - 10, cm.y - 44, 20, 16, pal.neutralDark);
  px(ctx, cm.x - 8, cm.y - 52, 10, 6, pal.woodDarkTop); // bean hopper
  px(ctx, cm.x - 8, cm.y - 42, 16, 6, pal.neutralLight); // chrome faceplate
  px(ctx, cm.x - 6, cm.y - 34, 6, 4, pal.outline); // group head
  px(ctx, cm.x + 4, cm.y - 40, 3, 3, pal.successGreen); // power LED
  px(ctx, cm.x - 8, cm.y - 28, 16, 2, pal.neutralLight); // drip tray
  px(ctx, cm.x + 14, cm.y - 30, 6, 6, "#FFFDFA"); // ceramic mug 1
  px(ctx, cm.x + 14, cm.y - 36, 6, 5, pal.approvalYellow); // stacked mug 2

  // 7. Zone 2 Prop: Reference Bookshelf & Sticky Idea Board along Left Wall
  drawIsoBox(
    ctx,
    0.2,
    0.92,
    5.1,
    6.4,
    34,
    pal.woodTop,
    pal.woodLeft,
    pal.woodRight,
    pal.outline,
    pal.ambientShadow
  );
  const shelfPos = officeIsoToScreen(0.86, 5.75);
  px(ctx, shelfPos.x - 14, shelfPos.y - 28, 6, 11, pal.accentBlue);
  px(ctx, shelfPos.x - 6, shelfPos.y - 30, 6, 11, pal.approvalYellow);
  px(ctx, shelfPos.x + 2, shelfPos.y - 26, 6, 11, pal.successGreen);
  px(ctx, shelfPos.x + 10, shelfPos.y - 29, 5, 10, pal.errorRed);

  // 8. Designer Indoor Plants (Ceramics + Layered Pixel Monstera)
  drawIndoorPlant(ctx, officeIsoToScreen(0.58, 7.0), pal);
  drawIndoorPlant(ctx, officeIsoToScreen(4.6, 0.52), pal);
  drawIndoorPlant(ctx, officeIsoToScreen(10.7, 8.1), pal);

  // 9. Zone 5 Common Area: Book/Trophy Credenza + Detailed Sofa + Oak Coffee Table
  drawIsoBox(
    ctx,
    5.5,
    7.8,
    0.2,
    1.0,
    24,
    pal.woodTop,
    pal.woodLeft,
    pal.woodRight,
    pal.outline,
    pal.ambientShadow
  );
  const cab = officeIsoToScreen(6.6, 0.6);
  px(ctx, cab.x - 24, cab.y - 38, 8, 14, pal.accentBlue);
  px(ctx, cab.x - 14, cab.y - 36, 8, 12, pal.successGreen);
  px(ctx, cab.x - 4, cab.y - 35, 6, 11, pal.errorRed);
  // Minimalist studio award trophy
  px(ctx, cab.x + 10, cab.y - 40, 14, 14, pal.approvalYellow);
  px(ctx, cab.x + 14, cab.y - 44, 6, 4, "#FFF5CC");
  px(ctx, cab.x + 12, cab.y - 26, 10, 4, pal.woodDarkLeft);

  // Modern Muted-Neutral Sofa with cushion seam & accent throw pillow
  drawIsoBox(
    ctx,
    7.4,
    9.2,
    1.4,
    2.25,
    16,
    pal.neutralMid,
    pal.neutralDark,
    pal.outline,
    pal.outline,
    pal.ambientShadow
  );
  const sofaMid = officeIsoToScreen(8.3, 1.8);
  px(ctx, sofaMid.x - 16, sofaMid.y - 22, 10, 8, pal.accentBlue); // throw pillow
  px(ctx, sofaMid.x + 6, sofaMid.y - 20, 10, 7, pal.approvalYellow); // cushion 2

  // Light Oak Coffee Table with open art book & ceramic cup
  drawIsoBox(
    ctx,
    7.5,
    9.0,
    2.6,
    3.6,
    10,
    pal.woodTop,
    pal.woodLeft,
    pal.woodRight,
    pal.outline,
    pal.ambientShadow
  );
  const ct = officeIsoToScreen(8.25, 3.1);
  px(ctx, ct.x - 14, ct.y - 16, 14, 7, "#FFFDFA"); // open book
  px(ctx, ct.x - 12, ct.y - 15, 4, 5, pal.accentBlue);
  px(ctx, ct.x + 6, ct.y - 15, 6, 5, pal.approvalYellow); // cup

  // Minimalist Lounge Ottoman Bench
  drawIsoBox(
    ctx,
    7.6,
    9.2,
    4.0,
    4.6,
    10,
    pal.neutralLight,
    pal.neutralMid,
    pal.neutralDark,
    pal.outline,
    pal.ambientShadow
  );

  // 10. Zone 3 Acoustic Glass Partition cleanly framing Marika (0 overlap with lounge!)
  drawGlassPartition(ctx, 4.9, 6.7, 3.3, 3.3, 46, pal);

  // 11. Zone 4 Media Archive Credenza tucked along right-lower edge (replaces 3 floating bottom boxes)
  drawIsoBox(
    ctx,
    11.0,
    12.4,
    6.4,
    7.6,
    24,
    pal.woodTop,
    pal.neutralDark,
    pal.outline,
    pal.outline,
    pal.ambientShadow
  );
  const cred = officeIsoToScreen(11.7, 7.0);
  px(ctx, cred.x - 10, cred.y - 32, 12, 8, pal.outline); // NAS / render backup box
  px(ctx, cred.x - 8, cred.y - 30, 3, 2, pal.successGreen);
  px(ctx, cred.x - 3, cred.y - 30, 3, 2, pal.accentBlue);
  px(ctx, cred.x + 6, cred.y - 30, 6, 8, pal.approvalYellow); // archive binder
}

function drawIndoorPlant(
  ctx: CanvasRenderingContext2D,
  pos: Point2D,
  pal: CreativeOfficePalette
) {
  const { x, y } = pos;
  px(ctx, snap(x - 12), snap(y - 2), 24, 4, pal.ambientShadow);
  // Matte ceramic pot with rim
  px(ctx, snap(x - 8), snap(y - 14), 16, 14, pal.wallTopTrim);
  px(ctx, snap(x - 8), snap(y - 14), 16, 2, pal.outline);
  px(ctx, snap(x - 10), snap(y - 18), 20, 4, pal.neutralLight);
  px(ctx, snap(x - 10), snap(y - 18), 20, 2, pal.outline);
  // Layered pixel monstera leaves
  px(ctx, snap(x - 14), snap(y - 34), 28, 16, pal.successGreen);
  px(ctx, snap(x - 10), snap(y - 42), 20, 12, "#63B37E");
  px(ctx, snap(x - 4), snap(y - 30), 8, 8, "#3B7A52");
  px(ctx, snap(x + 4), snap(y - 38), 6, 4, "#85CFA0");
}

/** Translucent modern glass partition with thin matte-metal frame */
export function drawGlassPartition(
  ctx: CanvasRenderingContext2D,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  heightPx: number,
  pal: CreativeOfficePalette
) {
  const a = officeIsoToScreen(u0, v0);
  const b = officeIsoToScreen(u1, v1);
  poly(
    ctx,
    [
      [a.x, a.y - heightPx],
      [b.x, b.y - heightPx],
      [b.x, b.y],
      [a.x, a.y],
    ],
    pal.glassFill,
    pal.glassStroke,
    2
  );
  // Subtle acoustic stripe across mid-glass
  const midY1 = a.y - Math.round(heightPx * 0.45);
  const midY2 = b.y - Math.round(heightPx * 0.45);
  ctx.strokeStyle = pal.glassStroke;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(a.x, midY1);
  ctx.lineTo(b.x, midY2);
  ctx.stroke();

  // Matte charcoal top & bottom frame bars
  ctx.strokeStyle = pal.neutralDark;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y - heightPx);
  ctx.lineTo(b.x, b.y - heightPx);
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

/* ==========================================================================
   DYNAMIC WORKSTATION LAYER (Depth-Sorted with Characters in Phase 1.3)
   ========================================================================== */

/** Detailed ergonomic modern studio chair with caster base & lumbar cushion */
export function drawCreativeChair(
  ctx: CanvasRenderingContext2D,
  anchor: CreativeDeskAnchor,
  slug: ChannelSlug
) {
  const pal = OFFICE_PALETTES[slug];
  const seat = officeIsoToScreen(anchor.seatU, anchor.seatV);
  const x = seat.x;
  const y = seat.y;
  const isCeo = anchor.deskType === "ceo";

  // Ambient shadow + 5-star metal base + casters
  px(ctx, x - 14, y + 4, 28, 4, pal.ambientShadow);
  px(ctx, x - 12, y + 2, 24, 3, pal.neutralDark);
  px(ctx, x - 13, y + 4, 4, 3, pal.outline);
  px(ctx, x + 9, y + 4, 4, 3, pal.outline);
  px(ctx, x - 2, y - 6, 4, 8, pal.neutralMid);

  // Seat cushion + side armrests
  px(ctx, x - 12, y - 10, 24, 8, pal.outline);
  px(
    ctx,
    x - 10,
    y - 8,
    20,
    4,
    isCeo ? pal.accentBlue : pal.neutralMid
  );
  px(ctx, x - 14, y - 16, 4, 8, pal.outline);
  px(ctx, x + 10, y - 16, 4, 8, pal.outline);

  // Ergonomic contoured backrest
  const shift = anchor.seatFacing === 1 ? -4 : 4;
  px(ctx, x - 12 + shift, y - 32, 24, 22, pal.outline);
  px(
    ctx,
    x - 10 + shift,
    y - 30,
    20,
    18,
    isCeo ? pal.accentBlue : pal.neutralDark
  );
  px(
    ctx,
    x - 8 + shift,
    y - 28,
    16,
    11,
    isCeo ? "#6496C2" : pal.neutralMid
  );
  // Subtle lumbar accent stripe
  px(
    ctx,
    x - 6 + shift,
    y - 16,
    12,
    2,
    isCeo ? pal.approvalYellow : pal.neutralLight
  );
}

/** Six distinctive creative workstations + CEO executive desk */
export function drawCreativeDesk(
  ctx: CanvasRenderingContext2D,
  anchor: CreativeDeskAnchor,
  slug: ChannelSlug,
  state: AgentState,
  tick: number
) {
  const pal = OFFICE_PALETTES[slug];
  const center = officeIsoToScreen(anchor.deskU, anchor.deskV);
  const active = state === "working" || state === "on_fire";

  if (anchor.deskType === "ceo") {
    drawModernLeggedDesk(
      ctx,
      anchor.deskU - 0.9,
      anchor.deskU + 0.9,
      anchor.deskV - 0.55,
      anchor.deskV + 0.55,
      12,
      7,
      pal.woodDarkTop,
      pal.woodDarkLeft,
      pal.woodDarkRight,
      pal
    );
    // Ultrawide CEO command display + dashboard charts + brass nameplate
    px(ctx, center.x - 18, center.y - 36, 36, 18, pal.outline);
    px(
      ctx,
      center.x - 16,
      center.y - 34,
      32,
      14,
      tick % 4 < 2 ? pal.accentBlue : "#6496C2"
    );
    px(ctx, center.x - 12, center.y - 30, 14, 3, pal.approvalYellow);
    px(ctx, center.x - 12, center.y - 25, 22, 2, "#FFFDFA");
    px(ctx, center.x + 12, center.y - 15, 12, 4, pal.approvalYellow);
    return;
  }

  if (anchor.deskType === "publishing") {
    // Evelyn's modern ivory & vertical oak-slat Social Publishing Counter
    drawIsoBox(
      ctx,
      anchor.deskU - 1.15,
      anchor.deskU + 1.15,
      anchor.deskV - 0.58,
      anchor.deskV + 0.58,
      22,
      pal.wallTopTrim,
      pal.woodTop,
      pal.woodLeft,
      pal.outline,
      pal.ambientShadow
    );
    // 4 Social Platform Analytics Displays (YT, TT, IG, FB)
    px(ctx, center.x - 34, center.y - 36, 22, 14, pal.outline);
    px(ctx, center.x - 32, center.y - 34, 8, 10, pal.errorRed);
    px(ctx, center.x - 22, center.y - 34, 8, 10, "#4ECDC4");

    px(ctx, center.x + 8, center.y - 30, 22, 14, pal.outline);
    px(ctx, center.x + 10, center.y - 28, 8, 10, "#D977A6");
    px(ctx, center.x + 20, center.y - 28, 8, 10, pal.accentBlue);
    // Mini ring-light accent on counter corner
    px(ctx, center.x + 34, center.y - 34, 6, 6, "#FFFDFA");
    px(ctx, center.x + 36, center.y - 28, 2, 8, pal.neutralDark);
    return;
  }

  // Modern minimalist wood desk with matte-charcoal legs
  drawModernLeggedDesk(
    ctx,
    anchor.deskU - 0.68,
    anchor.deskU + 0.68,
    anchor.deskV - 0.55,
    anchor.deskV + 0.55,
    11,
    6,
    pal.woodTop,
    pal.woodLeft,
    pal.woodRight,
    pal
  );

  if (anchor.deskType === "research") {
    // Nolan: Research screen + dossier stack + sticky notes pad
    px(ctx, center.x - 16, center.y - 34, 24, 16, pal.outline);
    px(
      ctx,
      center.x - 14,
      center.y - 32,
      20,
      12,
      active ? pal.accentBlue : pal.neutralDark
    );
    px(ctx, center.x - 12, center.y - 28, 14, 2, "#FFFDFA");
    px(ctx, center.x - 12, center.y - 24, 9, 2, pal.approvalYellow);
    // Stacked dossiers + red tab
    px(ctx, center.x + 10, center.y - 22, 13, 7, pal.wallTopTrim);
    px(ctx, center.x + 12, center.y - 20, 9, 2, pal.errorRed);
    px(ctx, center.x - 22, center.y - 18, 6, 5, pal.approvalYellow); // sticky pad
  } else if (anchor.deskType === "writing") {
    // Tifa: Vertical script monitor + warm brass lamp with glow + notebook & mug
    px(ctx, center.x - 10, center.y - 37, 18, 20, pal.outline);
    px(
      ctx,
      center.x - 8,
      center.y - 35,
      14,
      16,
      active ? "#FFFDFA" : pal.neutralLight
    );
    px(ctx, center.x - 6, center.y - 31, 10, 2, pal.errorRed);
    px(ctx, center.x - 6, center.y - 27, 8, 2, pal.neutralDark);
    px(ctx, center.x - 6, center.y - 23, 10, 2, pal.accentBlue);
    // Warm brass architect lamp + subtle glow
    px(ctx, center.x + 9, center.y - 32, 14, 12, pal.lampGlow);
    px(ctx, center.x + 12, center.y - 31, 8, 6, pal.approvalYellow);
    px(ctx, center.x + 15, center.y - 25, 2, 10, pal.neutralDark);
    // Ceramic mug
    px(ctx, center.x - 20, center.y - 20, 6, 5, "#FFFDFA");
  } else if (anchor.deskType === "visual") {
    // Rohan: Storyboard color monitor + tilted pen-display tablet + marker cup
    px(ctx, center.x - 18, center.y - 34, 24, 16, pal.outline);
    px(ctx, center.x - 16, center.y - 32, 20, 12, pal.wallTopTrim);
    px(ctx, center.x - 14, center.y - 30, 5, 8, pal.successGreen);
    px(ctx, center.x - 7, center.y - 30, 5, 8, pal.approvalYellow);
    px(ctx, center.x, center.y - 30, 4, 8, pal.accentBlue);
    // Tilted pen-display tablet
    px(ctx, center.x + 8, center.y - 21, 16, 8, pal.outline);
    px(ctx, center.x + 10, center.y - 19, 12, 4, pal.accentBlue);
    // Marker cup
    px(ctx, center.x - 24, center.y - 22, 5, 6, pal.neutralLight);
    px(ctx, center.x - 23, center.y - 25, 2, 3, pal.errorRed);
  } else if (anchor.deskType === "audio") {
    // Marika: Audio mixer console with animated EQ + studio monitor + boom mic
    px(ctx, center.x - 16, center.y - 29, 28, 14, pal.outline);
    const h1 = active ? 4 + (tick % 4) * 2 : 4;
    const h2 = active ? 4 + ((tick + 2) % 4) * 2 : 6;
    px(ctx, center.x - 12, center.y - 17 - h1, 4, h1, pal.successGreen);
    px(ctx, center.x - 6, center.y - 17 - h2, 4, h2, pal.approvalYellow);
    px(ctx, center.x, center.y - 17 - h1, 4, h1, pal.accentBlue);
    px(ctx, center.x + 6, center.y - 17 - h2, 4, h2, pal.errorRed);
    // Glowing ON-AIR indicator + condenser boom mic
    px(ctx, center.x - 24, center.y - 26, 6, 10, pal.neutralDark);
    px(ctx, center.x - 22, center.y - 24, 2, 2, pal.errorRed);
    px(ctx, center.x + 16, center.y - 35, 6, 10, pal.neutralDark);
    px(ctx, center.x + 18, center.y - 25, 2, 10, pal.neutralMid);
  } else if (anchor.deskType === "editing") {
    // Ekko: Dual editing monitors (timeline + 9:16 preview) + render tower beside desk
    px(ctx, center.x - 24, center.y - 35, 22, 16, pal.outline);
    px(ctx, center.x - 22, center.y - 33, 18, 12, "#1E1F24");
    px(
      ctx,
      center.x - 20,
      center.y - 27,
      active ? 6 + (tick % 4) * 3 : 10,
      3,
      pal.errorRed
    );
    px(ctx, center.x - 20, center.y - 23, 12, 2, pal.accentBlue);

    px(ctx, center.x + 2, center.y - 33, 20, 16, pal.outline);
    px(
      ctx,
      center.x + 4,
      center.y - 31,
      16,
      12,
      active ? pal.accentBlue : pal.neutralDark
    );
    px(ctx, center.x + 8, center.y - 29, 8, 8, pal.approvalYellow);
    // Matte-black render workstation tower under right side
    px(ctx, center.x + 24, center.y - 14, 10, 14, pal.outline);
    px(ctx, center.x + 26, center.y - 12, 6, 10, pal.neutralDark);
    px(ctx, center.x + 28, center.y - 10, 2, 2, pal.successGreen);
  }
}

/* ==========================================================================
   OFFSCREEN STATIC CACHE CONTROLLER
   ========================================================================== */

export interface StaticOfficeCache {
  drawCachedRoom: (
    targetCtx: CanvasRenderingContext2D,
    slug: ChannelSlug,
    dpr: number
  ) => void;
  invalidate: () => void;
}

export function createStaticOfficeCache(): StaticOfficeCache {
  let cachedCanvas: HTMLCanvasElement | null = null;
  let cachedSlug: ChannelSlug | null = null;
  let cachedDpr = 0;

  return {
    drawCachedRoom(targetCtx, slug, dpr) {
      const clampedDpr = Math.max(1, Math.min(OFFICE_MAX_DPR, dpr || 1));

      if (typeof document === "undefined") {
        drawStaticCreativeOffice(targetCtx, slug);
        return;
      }

      if (
        !cachedCanvas ||
        cachedSlug !== slug ||
        cachedDpr !== clampedDpr
      ) {
        if (!cachedCanvas) {
          cachedCanvas = document.createElement("canvas");
        }
        configureHiDpiCanvas(cachedCanvas, clampedDpr);
        const offCtx = cachedCanvas.getContext("2d");
        if (offCtx) {
          offCtx.imageSmoothingEnabled = false;
          drawStaticCreativeOffice(offCtx, slug);
        }
        cachedSlug = slug;
        cachedDpr = clampedDpr;
      }

      targetCtx.drawImage(
        cachedCanvas,
        0,
        0,
        cachedCanvas.width,
        cachedCanvas.height,
        0,
        0,
        OFFICE_LOGICAL_W,
        OFFICE_LOGICAL_H
      );
    },
    invalidate() {
      cachedSlug = null;
      cachedDpr = 0;
    },
  };
}

export interface DepthSortableItem {
  y: number;
  draw: () => void;
}

export function renderDepthSortedScene(items: DepthSortableItem[]): void {
  items.sort((a, b) => a.y - b.y);
  for (const item of items) {
    item.draw();
  }
}
