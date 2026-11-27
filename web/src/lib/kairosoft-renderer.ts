import type { AgentId, AgentState, ChannelSlug } from "@/lib/studio-mock";

export const CANVAS_W = 320;
export const CANVAS_H = 260;

export interface Point2D {
  x: number;
  y: number;
}

/**
 * Unified 2:1 isometric grid projection.
 * +u moves down-right (+16x, +8y), +v moves down-left (-16x, +8y).
 * (u=0, v=0) is the exact floor apex at (160, 56).
 */
export function isoToScreen(u: number, v: number): Point2D {
  return {
    x: Math.round(160 + (u - v) * 16),
    y: Math.round(56 + (u + v) * 8),
  };
}

export interface DeskAnchor {
  id: AgentId;
  seatU: number;
  seatV: number;
  deskU: number;
  deskV: number;
  /** Facing direction: 1 = down-right (+u), -1 = down-left (+v) */
  seatFacing: 1 | -1;
  deskType: "boss" | "standard" | "counter";
  shortLabel: string;
}

export const DESK_ANCHORS: Record<AgentId, DeskAnchor> = {
  boss: {
    id: "boss",
    seatU: 2.2,
    seatV: 1.7,
    deskU: 2.2,
    deskV: 2.8,
    seatFacing: -1,
    deskType: "boss",
    shortLabel: "BOS",
  },
  nolan: {
    id: "nolan",
    seatU: 1.5,
    seatV: 4.2,
    deskU: 2.4,
    deskV: 4.2,
    seatFacing: 1,
    deskType: "standard",
    shortLabel: "Nolan",
  },
  tifa: {
    id: "tifa",
    seatU: 2.5,
    seatV: 7.0,
    deskU: 3.5,
    deskV: 7.0,
    seatFacing: 1,
    deskType: "standard",
    shortLabel: "Tifa",
  },
  marika: {
    id: "marika",
    seatU: 6.4,
    seatV: 4.2,
    deskU: 6.4,
    deskV: 5.2,
    seatFacing: -1,
    deskType: "standard",
    shortLabel: "Marika",
  },
  rohan: {
    id: "rohan",
    seatU: 6.4,
    seatV: 7.4,
    deskU: 6.4,
    deskV: 8.4,
    seatFacing: -1,
    deskType: "standard",
    shortLabel: "Rohan",
  },
  ekko: {
    id: "ekko",
    seatU: 9.2,
    seatV: 7.8,
    deskU: 9.2,
    deskV: 8.8,
    seatFacing: -1,
    deskType: "standard",
    shortLabel: "Ekko",
  },
  evelyn: {
    id: "evelyn",
    seatU: 5.5,
    seatV: 10.6,
    deskU: 5.5,
    deskV: 11.7,
    seatFacing: -1,
    deskType: "counter",
    shortLabel: "Evelyn",
  },
};

export const ROAM_WAYPOINTS: Record<string, Point2D> = {
  vendingFront: isoToScreen(1.8, 8.2),
  aisleCenter: isoToScreen(4.6, 5.4),
  loungeFront: isoToScreen(7.8, 3.8),
  lobbyCenter: isoToScreen(3.3, 10.8),
  bossFront: isoToScreen(3.8, 2.5),
  podGap: isoToScreen(7.4, 9.6),
};

export interface LiveActor {
  id: AgentId;
  x: number;
  y: number;
  facing: 1 | -1;
  isWalking: boolean;
  state: AgentState;
  carryingIcon?: "idea" | "script" | "video" | null;
}

export interface FloatingStat {
  id: number;
  x: number;
  y: number;
  text: string;
  color: string;
  age: number;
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
  stroke?: string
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
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

/** Draw an isometric box given grid top-face bounds [u0..u1, v0..v1] and height */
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
  outline = "#2b211a"
) {
  const pTop = isoToScreen(u0, v0);
  const pRight = isoToScreen(u1, v0);
  const pBottom = isoToScreen(u1, v1);
  const pLeft = isoToScreen(u0, v1);

  // Top face (raised by heightPx)
  poly(
    ctx,
    [
      [pTop.x, pTop.y - heightPx],
      [pRight.x, pRight.y - heightPx],
      [pBottom.x, pBottom.y - heightPx],
      [pLeft.x, pLeft.y - heightPx],
    ],
    topColor,
    outline
  );
  // Left-front face (v1 edge)
  poly(
    ctx,
    [
      [pLeft.x, pLeft.y - heightPx],
      [pBottom.x, pBottom.y - heightPx],
      [pBottom.x, pBottom.y],
      [pLeft.x, pLeft.y],
    ],
    leftColor,
    outline
  );
  // Right-front face (u1 edge)
  poly(
    ctx,
    [
      [pBottom.x, pBottom.y - heightPx],
      [pRight.x, pRight.y - heightPx],
      [pRight.x, pRight.y],
      [pBottom.x, pBottom.y],
    ],
    rightColor,
    outline
  );
}

/** Draw the zoomed-in edge-to-edge Kairosoft isometric office room */
export function drawOfficeRoom(
  ctx: CanvasRenderingContext2D,
  slug: ChannelSlug,
  tick: number
) {
  const isNoir = slug === "lunavault";

  // 1. Sky + City Skyline backdrop above walls
  px(ctx, 0, 0, CANVAS_W, 140, isNoir ? "#1c2038" : "#8ce2f7");
  if (isNoir) {
    px(ctx, 26, 16, 2, 2, "#f7c948");
    px(ctx, 74, 12, 2, 2, "#fdf3dc");
    px(ctx, 248, 14, 2, 2, "#f7c948");
    px(ctx, 294, 24, 2, 2, "#fdf3dc");
  } else {
    px(ctx, 20, 16, 26, 5, "#d8f8ff");
    px(ctx, 26, 13, 14, 4, "#ffffff");
    px(ctx, 246, 14, 30, 5, "#d8f8ff");
    px(ctx, 254, 11, 16, 4, "#ffffff");
  }

  const skyColor = isNoir ? "#2d3254" : "#67c3d8";
  const buildings: [number, number, number, number][] = [
    [4, 42, 16, 58],
    [22, 34, 18, 66],
    [44, 46, 14, 54],
    [62, 28, 20, 72],
    [88, 38, 16, 62],
    [224, 34, 18, 66],
    [246, 26, 22, 74],
    [272, 40, 16, 60],
    [292, 32, 24, 68],
  ];
  for (const [bx, by, bw, bh] of buildings) {
    px(ctx, bx, by, bw, bh, skyColor);
  }

  // 2. Carpeted Floor Polygon — exact match to wall bases (0,136)->(160,56)->(320,136) -> ZERO sky leaks!
  const floorPolygon: [number, number][] = [
    [0, 136],
    [160, 56],
    [320, 136],
    [320, CANVAS_H],
    [0, CANVAS_H],
  ];

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(floorPolygon[0][0], floorPolygon[0][1]);
  for (let i = 1; i < floorPolygon.length; i++) {
    ctx.lineTo(floorPolygon[i][0], floorPolygon[i][1]);
  }
  ctx.closePath();
  ctx.fillStyle = isNoir ? "#5a4942" : "#8c694a";
  ctx.fill();
  ctx.clip();

  // Isometric carpet grid aligned to (u, v)
  ctx.strokeStyle = isNoir ? "rgba(42,32,29,0.45)" : "rgba(104,74,48,0.42)";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 18; i++) {
    const uA = isoToScreen(i, 0);
    const uB = isoToScreen(i, 18);
    ctx.beginPath();
    ctx.moveTo(uA.x, uA.y);
    ctx.lineTo(uB.x, uB.y);
    ctx.stroke();

    const vA = isoToScreen(0, i);
    const vB = isoToScreen(18, i);
    ctx.beginPath();
    ctx.moveTo(vA.x, vA.y);
    ctx.lineTo(vB.x, vB.y);
    ctx.stroke();
  }

  // Subtle floor weave pixels
  const dotColor = isNoir ? "#6c5950" : "#9c7856";
  for (let y = 72; y < CANVAS_H; y += 10) {
    for (let x = y % 20 === 0 ? 6 : 14; x < CANVAS_W; x += 18) {
      px(ctx, x, y, 1, 1, dotColor);
    }
  }

  // 3. Checkered Entrance Lobby Floor (clipped cleanly inside iso bounds!)
  const l0 = isoToScreen(0, 9.0);
  const l1 = isoToScreen(4.3, 9.0);
  const l2 = isoToScreen(4.3, 15.2);
  const l3 = isoToScreen(0, 15.2);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(l0.x, l0.y);
  ctx.lineTo(l1.x, l1.y);
  ctx.lineTo(l2.x, l2.y);
  ctx.lineTo(l3.x, l3.y);
  ctx.closePath();
  ctx.fillStyle = "#bcc2c9";
  ctx.fill();
  ctx.clip();

  for (let u = 0; u < 5; u++) {
    for (let v = 9; v < 16; v++) {
      if ((u + v) % 2 === 0) {
        const t0 = isoToScreen(u, v);
        const t1 = isoToScreen(u + 1, v);
        const t2 = isoToScreen(u + 1, v + 1);
        const t3 = isoToScreen(u, v + 1);
        poly(
          ctx,
          [
            [t0.x, t0.y],
            [t1.x, t1.y],
            [t2.x, t2.y],
            [t3.x, t3.y],
          ],
          "#98a0a8"
        );
      }
    }
  }
  ctx.restore();
  // Crisp lobby border edge
  ctx.strokeStyle = "#5b5146";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(l0.x, l0.y);
  ctx.lineTo(l1.x, l1.y);
  ctx.lineTo(l2.x, l2.y);
  ctx.stroke();

  ctx.restore(); // end floor clip

  // 4. Left & Right Isometric Walls (exact apex at 160,56)
  poly(
    ctx,
    [
      [0, 136],
      [160, 56],
      [160, 18],
      [0, 98],
    ],
    isNoir ? "#3a3545" : "#d8ccb8",
    "#2b211a"
  );
  poly(
    ctx,
    [
      [0, 98],
      [160, 18],
      [160, 12],
      [0, 92],
    ],
    isNoir ? "#524a61" : "#f5ece0",
    "#2b211a"
  );
  poly(
    ctx,
    [
      [0, 136],
      [160, 56],
      [160, 49],
      [0, 129],
    ],
    isNoir ? "#231e2b" : "#8b7258"
  );

  poly(
    ctx,
    [
      [160, 56],
      [320, 136],
      [320, 98],
      [160, 18],
    ],
    isNoir ? "#2d2838" : "#c5b7a0",
    "#2b211a"
  );
  poly(
    ctx,
    [
      [160, 18],
      [320, 98],
      [320, 92],
      [160, 12],
    ],
    isNoir ? "#463f54" : "#ece0ce",
    "#2b211a"
  );
  poly(
    ctx,
    [
      [160, 56],
      [320, 136],
      [320, 129],
      [160, 49],
    ],
    isNoir ? "#1c1824" : "#755f49"
  );

  // 5. Panoramic Pixel Windows along BOTH walls
  const winGlass = isNoir ? "#35446b" : "#99e2f5";
  const winHighlight = isNoir ? "#4b5e8f" : "#d9f7ff";
  for (let i = 0; i < 3; i++) {
    const x1 = 54 + i * 32;
    const y1 = 81 - i * 16;
    poly(
      ctx,
      [
        [x1, y1],
        [x1 + 24, y1 - 12],
        [x1 + 24, y1 + 8],
        [x1, y1 + 20],
      ],
      winGlass,
      "#475569"
    );
    poly(
      ctx,
      [
        [x1 + 2, y1 + 2],
        [x1 + 10, y1 - 2],
        [x1 + 10, y1 + 8],
        [x1 + 2, y1 + 12],
      ],
      winHighlight
    );
  }
  for (let i = 0; i < 4; i++) {
    const x1 = 172 + i * 33;
    const y1 = 36 + i * 16.5;
    poly(
      ctx,
      [
        [x1, y1],
        [x1 + 26, y1 + 13],
        [x1 + 26, y1 + 33],
        [x1, y1 + 20],
      ],
      winGlass,
      "#475569"
    );
    poly(
      ctx,
      [
        [x1 + 3, y1 + 4],
        [x1 + 12, y1 + 8],
        [x1 + 12, y1 + 18],
        [x1 + 3, y1 + 14],
      ],
      winHighlight
    );
  }

  // 6. Strategy Whiteboard (mounted cleanly to the left of Boss!)
  poly(
    ctx,
    [
      [96, 74],
      [142, 51],
      [142, 77],
      [96, 100],
    ],
    "#f8fafc",
    "#334155"
  );
  px(ctx, 98, 99, 2, 9, "#475569");
  px(ctx, 138, 79, 2, 9, "#475569");
  px(ctx, 104, 80, 14, 2, "#e0533c");
  px(ctx, 110, 84, 18, 2, "#3da5d9");
  px(ctx, 122, 68, 12, 2, "#e0533c");
  px(ctx, 106, 90, 10, 2, "#3fa35b");

  // 7. Red Vending Machine (hugging left wall at u=0.2, v=8.0)
  drawIsoBox(ctx, 0.2, 1.0, 7.6, 9.0, 24, "#f26b55", "#e0533c", "#b83823");
  // Vending front glass on right-facing edge (u1)
  const vmTop = isoToScreen(1.0, 7.6);
  poly(
    ctx,
    [
      [vmTop.x + 1, vmTop.y - 20],
      [vmTop.x - 16, vmTop.y - 12],
      [vmTop.x - 16, vmTop.y + 1],
      [vmTop.x + 1, vmTop.y - 7],
    ],
    "#fdf3dc",
    "#2b211a"
  );
  // Drinks inside
  px(ctx, vmTop.x - 13, vmTop.y - 12, 3, 4, "#3da5d9");
  px(ctx, vmTop.x - 8, vmTop.y - 14, 3, 4, "#f7c948");
  px(ctx, vmTop.x - 3, vmTop.y - 16, 3, 4, "#3fa35b");

  // 8. Twin Potted Plants along left wall (u=0.5, v=5.4 & v=6.5)
  const plant1 = isoToScreen(0.6, 6.4);
  const plant2 = isoToScreen(0.6, 5.2);
  drawPlant(ctx, plant1.x - 6, plant1.y - 6);
  drawPlant(ctx, plant2.x - 6, plant2.y - 6);

  // 9. Trophy & Bookshelf Cabinet along right wall (u=5.5..7.5, v=0.2..1.0)
  drawIsoBox(ctx, 5.4, 7.6, 0.2, 1.0, 14, "#856a52", "#69513d", "#523d2d");
  const cabTop = isoToScreen(6.2, 0.6);
  px(ctx, cabTop.x - 10, cabTop.y - 21, 4, 7, "#3fa35b");
  px(ctx, cabTop.x - 5, cabTop.y - 19, 4, 6, "#3da5d9");
  // Golden Kairosoft Trophy!
  px(ctx, cabTop.x + 4, cabTop.y - 22, 8, 8, "#f7c948");
  px(ctx, cabTop.x + 6, cabTop.y - 24, 4, 3, "#fff3a1");
  px(ctx, cabTop.x + 5, cabTop.y - 14, 6, 3, "#b47b16");

  // 10. Lounge Sofa + Coffee Table + Bench (cleanly aligned on grid, no overlap!)
  // Back sofa
  drawIsoBox(ctx, 6.8, 8.6, 1.4, 2.2, 8, "#947456", "#755940", "#5e4631");
  // Coffee table with pale blue cloth
  drawIsoBox(ctx, 7.0, 8.6, 2.5, 3.6, 6, "#d4ecfa", "#9cc0d6", "#7da3ba");
  // Front bench
  drawIsoBox(ctx, 7.2, 9.0, 3.9, 4.6, 6, "#947456", "#755940", "#5e4631");

  // 11. Umbrella Stand inside Tiled Lobby (iso(3.0, 11.8))
  const umb = isoToScreen(3.0, 11.8);
  px(ctx, umb.x - 8, umb.y - 8, 16, 10, "#dce2e8");
  px(ctx, umb.x - 9, umb.y - 9, 18, 2, "#475569");
  px(ctx, umb.x - 6, umb.y - 15, 3, 8, "#e0533c");
  px(ctx, umb.x - 1, umb.y - 16, 3, 9, "#f7c948");
  px(ctx, umb.x + 4, umb.y - 14, 3, 7, "#3da5d9");

  // 12. Bottom-Right Low Bookshelves framing corner
  for (let i = 0; i < 3; i++) {
    const uBase = 10.5 + i * 1.4;
    const vBase = 11.8 - i * 1.4;
    drawIsoBox(
      ctx,
      uBase,
      uBase + 1.3,
      vBase,
      vBase + 0.8,
      14,
      "#e2d5c1",
      "#6b513e",
      "#543e2e"
    );
    const bPos = isoToScreen(uBase + 0.6, vBase + 0.4);
    px(ctx, bPos.x - 6, bPos.y - 11, 3, 7, "#f5e6c8");
    px(ctx, bPos.x - 1, bPos.y - 12, 3, 7, "#3da5d9");
    px(ctx, bPos.x + 4, bPos.y - 13, 3, 7, "#e0533c");
  }

  if (tick % 8 < 4 && !isNoir) {
    px(ctx, 184, 52, 2, 2, "#ffffff");
  }
}

function drawPlant(ctx: CanvasRenderingContext2D, x: number, y: number) {
  px(ctx, x + 2, y + 4, 8, 6, "#b45309");
  px(ctx, x + 1, y + 3, 10, 2, "#d97706");
  px(ctx, x, y - 4, 12, 8, "#2eab57");
  px(ctx, x + 2, y - 7, 8, 5, "#4ade80");
  px(ctx, x + 3, y - 3, 3, 3, "#166534");
}

/** Draw permanent pixel-art swivel office chair at every workstation */
export function drawOfficeChair(
  ctx: CanvasRenderingContext2D,
  anchor: DeskAnchor
) {
  const seat = isoToScreen(anchor.seatU, anchor.seatV);
  const x = seat.x;
  const y = seat.y;
  const isBoss = anchor.deskType === "boss";

  // Floor shadow + 3-point swivel wheel base
  px(ctx, x - 6, y + 2, 12, 2, "rgba(25,18,14,0.35)");
  px(ctx, x - 5, y + 1, 10, 2, "#1e293b");
  px(ctx, x - 6, y + 2, 2, 2, "#0f172a");
  px(ctx, x + 4, y + 2, 2, 2, "#0f172a");
  px(ctx, x - 1, y - 2, 2, 4, "#334155");

  // Seat cushion
  px(ctx, x - 6, y - 5, 12, 4, "#2b211a");
  px(ctx, x - 5, y - 4, 10, 2, isBoss ? "#7f1d1d" : "#475569");

  // High backrest + side armrests (shifted slightly behind facing direction)
  const backShift = anchor.seatFacing === 1 ? -2 : 2;
  px(ctx, x - 6 + backShift, y - 16, 12, 11, "#2b211a");
  px(
    ctx,
    x - 5 + backShift,
    y - 15,
    10,
    9,
    isBoss ? "#991b1b" : "#334155"
  );
  px(
    ctx,
    x - 4 + backShift,
    y - 14,
    8,
    7,
    isBoss ? "#b91c1c" : "#475569"
  );
  // Armrest accents
  px(ctx, x - 7, y - 8, 2, 4, "#1e293b");
  px(ctx, x + 5, y - 8, 2, 4, "#1e293b");
}

/** Draw an isometric 2:1 desk aligned cleanly on (deskU, deskV) */
export function drawDesk(
  ctx: CanvasRenderingContext2D,
  anchor: DeskAnchor,
  state: AgentState,
  tick: number
) {
  const { deskU, deskV, deskType, id } = anchor;
  const center = isoToScreen(deskU, deskV);
  const activeScreen = state === "working" || state === "on_fire";

  if (deskType === "boss") {
    drawIsoBox(
      ctx,
      deskU - 0.85,
      deskU + 0.85,
      deskV - 0.55,
      deskV + 0.55,
      9,
      "#a67046",
      "#73492c",
      "#59361f"
    );
    // Boss laptop / gold-trimmed display
    px(ctx, center.x - 6, center.y - 16, 13, 8, "#1e293b");
    px(
      ctx,
      center.x - 5,
      center.y - 15,
      11,
      6,
      tick % 4 < 2 ? "#3da5d9" : "#60c3f0"
    );
    px(ctx, center.x - 3, center.y - 13, 6, 2, "#f7c948");
    return;
  }

  if (deskType === "counter") {
    // Evelyn's White Social Command Counter
    drawIsoBox(
      ctx,
      deskU - 1.15,
      deskU + 1.15,
      deskV - 0.6,
      deskV + 0.6,
      11,
      "#f1f5f9",
      "#cbd5e1",
      "#94a3b8"
    );
    // 4 Social Screens on counter (YT, TT, IG, FB)
    px(ctx, center.x - 16, center.y - 18, 10, 7, "#1e1b2e");
    px(ctx, center.x - 15, center.y - 17, 4, 5, "#ef4444");
    px(ctx, center.x - 11, center.y - 17, 4, 5, "#22d3ee");

    px(ctx, center.x + 6, center.y - 15, 10, 7, "#1e1b2e");
    px(ctx, center.x + 7, center.y - 14, 4, 5, "#ec4899");
    px(ctx, center.x + 11, center.y - 14, 4, 5, "#3b82f6");
    return;
  }

  // Standard Studio Desk (sized to cluster tightly into pods!)
  drawIsoBox(
    ctx,
    deskU - 0.65,
    deskU + 0.65,
    deskV - 0.55,
    deskV + 0.55,
    8,
    "#cfa77c",
    "#8e6a49",
    "#705136"
  );

  // Monitor / Equipment placed cleanly on desk top
  if (id === "marika") {
    px(ctx, center.x - 7, center.y - 14, 14, 7, "#1e293b");
    const h1 = activeScreen ? 2 + (tick % 4) : 2;
    const h2 = activeScreen ? 2 + ((tick + 2) % 4) : 3;
    px(ctx, center.x - 5, center.y - 8 - h1, 2, h1, "#3fa35b");
    px(ctx, center.x - 2, center.y - 8 - h2, 2, h2, "#f7c948");
    px(ctx, center.x + 1, center.y - 8 - h1, 2, h1, "#3da5d9");
    px(ctx, center.x + 4, center.y - 8 - h2, 2, h2, "#e0533c");
  } else if (id === "ekko") {
    px(ctx, center.x - 11, center.y - 16, 10, 8, "#1e293b");
    px(ctx, center.x - 10, center.y - 15, 8, 6, "#0f172a");
    px(
      ctx,
      center.x - 9,
      center.y - 12,
      activeScreen ? 3 + (tick % 4) : 5,
      2,
      "#e0533c"
    );
    px(ctx, center.x + 1, center.y - 15, 10, 8, "#1e293b");
    px(
      ctx,
      center.x + 2,
      center.y - 14,
      8,
      6,
      activeScreen ? "#3da5d9" : "#334155"
    );
  } else {
    px(ctx, center.x - 5, center.y - 16, 11, 8, "#334155");
    px(
      ctx,
      center.x - 4,
      center.y - 15,
      9,
      6,
      activeScreen ? "#60c3f0" : "#475569"
    );
    if (activeScreen) {
      px(ctx, center.x - 3, center.y - 13, 4 + (tick % 4), 1, "#ffffff");
      px(ctx, center.x - 3, center.y - 11, 6, 1, "#f7c948");
    }
    px(ctx, center.x - 6, center.y - 7, 8, 2, "#e2e8f0");
  }
}

/** Big Kairosoft roaring pixel flame aura */
function drawBigOnFireAura(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  tick: number
) {
  const f = tick % 2;
  const outer: [number, number, number, number][] = [
    [x - 12, y - 24 + f, 4, 18],
    [x - 8, y - 30 - f, 5, 25],
    [x - 3, y - 34 + f, 6, 29],
    [x + 3, y - 29 - f, 5, 24],
    [x + 8, y - 22 + f, 4, 17],
    [x - 10, y - 8, 20, 9],
  ];
  for (const [rx, ry, rw, rh] of outer) {
    px(ctx, rx, ry, rw, rh, "#e03119");
  }
  const mid: [number, number, number, number][] = [
    [x - 9, y - 20 - f, 4, 14],
    [x - 4, y - 28 + f, 9, 23],
    [x + 4, y - 23 - f, 4, 17],
  ];
  for (const [rx, ry, rw, rh] of mid) {
    px(ctx, rx, ry, rw, rh, "#ff7b1a");
  }
  px(ctx, x - 3, y - 23 - f, 6, 11, "#ffd43b");
  px(ctx, x - 7, y - 14 + f, 3, 5, "#fff3a1");
  px(ctx, x + 5, y - 16 - f, 3, 5, "#fff3a1");
}

/** Draw chunky Kairosoft chibi pixel character + crisp mini nameplate */
export function drawCharacter(
  ctx: CanvasRenderingContext2D,
  actor: LiveActor,
  isSelected: boolean,
  tick: number
) {
  const x = Math.round(actor.x);
  const y = Math.round(actor.y);
  const isWorking =
    !actor.isWalking &&
    (actor.state === "working" || actor.state === "on_fire");
  const isOnFire = !actor.isWalking && actor.state === "on_fire";

  if (isSelected) {
    poly(
      ctx,
      [
        [x, y - 3],
        [x + 12, y + 3],
        [x, y + 9],
        [x - 12, y + 3],
      ],
      "rgba(247,201,72,0.42)",
      "#f7c948"
    );
  }

  if (isOnFire) {
    drawBigOnFireAura(ctx, x, y, tick);
  }

  // Soft shadow under feet when walking (seated chair is rendered permanently at desk)
  if (actor.isWalking) {
    px(ctx, x - 5, y + 1, 10, 3, "rgba(25,18,14,0.35)");
  }

  const bobY =
    actor.isWalking || isWorking ? (tick % 2 === 0 ? -1 : 0) : 0;
  const by = y + bobY;
  const stride = actor.isWalking ? (tick % 2 === 0 ? 1 : -1) : 0;

  const palettes: Record<
    AgentId,
    {
      hair: string;
      skin: string;
      shirt: string;
      accent: string;
      pants: string;
      accessory?: "crown" | "beret" | "headphones" | "redStreak" | "gothic";
    }
  > = {
    boss: {
      hair: "#2b211a",
      skin: "#ffdbb5",
      shirt: "#263859",
      accent: "#e0533c",
      pants: "#17223b",
      accessory: "crown",
    },
    nolan: {
      hair: "#eef3f8",
      skin: "#ffdbb5",
      shirt: "#1e293b",
      accent: "#3da5d9",
      pants: "#0f172a",
    },
    tifa: {
      hair: "#1c1917",
      skin: "#ffdbb5",
      shirt: "#ffffff",
      accent: "#b91c1c",
      pants: "#1c1917",
    },
    rohan: {
      hair: "#2eab57",
      skin: "#ffdbb5",
      shirt: "#f8fafc",
      accent: "#2eab57",
      pants: "#166534",
      accessory: "beret",
    },
    marika: {
      hair: "#f7d154",
      skin: "#ffdbb5",
      shirt: "#fffdf5",
      accent: "#f7c948",
      pants: "#b4831b",
      accessory: "headphones",
    },
    ekko: {
      hair: "#f1f5f9",
      skin: "#d9a06c",
      shirt: "#334155",
      accent: "#e0533c",
      pants: "#1e293b",
      accessory: "redStreak",
    },
    evelyn: {
      hair: "#2d1b2e",
      skin: "#ffe4cc",
      shirt: "#3b1d5a",
      accent: "#f7c948",
      pants: "#1f102e",
      accessory: "gothic",
    },
  };

  const p = palettes[actor.id];

  // Legs
  px(ctx, x - 4, by - 3 + (stride > 0 ? -1 : 0), 3, 5, p.pants);
  px(ctx, x + 1, by - 3 + (stride < 0 ? -1 : 0), 3, 5, p.pants);

  // Torso
  px(ctx, x - 6, by - 11, 12, 9, "#2b211a");
  px(ctx, x - 5, by - 10, 10, 7, p.shirt);
  px(ctx, x - 2, by - 10, 4, 7, p.accent);

  // Arms
  const armOffset = isWorking && tick % 2 === 0 ? -1 : 0;
  px(ctx, x - 7, by - 9 + armOffset, 2, 5, p.shirt);
  px(ctx, x + 5, by - 9 - armOffset, 2, 5, p.shirt);

  // Head
  px(ctx, x - 6, by - 21, 12, 11, "#2b211a");
  px(ctx, x - 5, by - 20, 10, 9, p.skin);

  // Hair
  px(ctx, x - 6, by - 22, 12, 5, p.hair);
  if (actor.id === "tifa" || actor.id === "evelyn" || actor.id === "marika") {
    px(ctx, x - 6, by - 18, 2, 7, p.hair);
    px(ctx, x + 4, by - 18, 2, 7, p.hair);
  }

  // Eyes
  const eyeShift = actor.facing === 1 ? 1 : -1;
  px(ctx, x - 3 + eyeShift, by - 15, 2, 2, "#2b211a");
  px(ctx, x + 1 + eyeShift, by - 15, 2, 2, "#2b211a");

  // Accessories
  if (p.accessory === "crown") {
    px(ctx, x - 4, by - 25, 8, 3, "#f7c948");
    px(ctx, x - 1, by - 26, 2, 2, "#fff3a1");
  } else if (p.accessory === "beret") {
    px(ctx, x - 7, by - 24, 13, 3, "#f5e6c8");
    px(ctx, x - 5, by - 25, 9, 2, "#fdf3dc");
  } else if (p.accessory === "headphones") {
    px(ctx, x - 6, by - 23, 12, 2, "#3da5d9");
    px(ctx, x - 7, by - 18, 2, 5, "#2b211a");
    px(ctx, x + 5, by - 18, 2, 5, "#2b211a");
  } else if (p.accessory === "redStreak") {
    px(ctx, x, by - 23, 4, 3, "#e0533c");
  } else if (p.accessory === "gothic") {
    px(ctx, x - 3, by - 23, 6, 2, "#f7c948");
  }

  // Carrying handoff icon when walking with a task
  if (actor.isWalking && actor.carryingIcon) {
    const ic =
      actor.carryingIcon === "idea"
        ? "#f7c948"
        : actor.carryingIcon === "script"
          ? "#fdf3dc"
          : "#3da5d9";
    px(ctx, x + actor.facing * 7 - 2, by - 12, 5, 6, "#2b211a");
    px(ctx, x + actor.facing * 7 - 1, by - 11, 3, 4, ic);
  }

  // Boss blinking yellow ! alert
  if (actor.id === "boss" && actor.state === "waiting_approval") {
    const blinkY = tick % 4 < 2 ? -35 : -33;
    px(ctx, x - 4, by + blinkY, 9, 10, "#2b211a");
    px(ctx, x - 3, by + blinkY + 1, 7, 8, "#f7c948");
    px(ctx, x, by + blinkY + 2, 2, 4, "#2b211a");
    px(ctx, x, by + blinkY + 7, 2, 1, "#2b211a");
  }
}

/** Compact pixel nameplate drawn cleanly under feet without overlapping neighbors */
export function drawNameplate(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  label: string,
  isSelected: boolean
) {
  ctx.font = "bold 6px monospace";
  const textW = ctx.measureText(label).width;
  const boxW = Math.ceil(textW) + 4;
  const bx = Math.round(x - boxW / 2);
  const by = Math.round(y + 6);

  px(ctx, bx - 1, by - 1, boxW + 2, 8, "#2b211a");
  px(ctx, bx, by, boxW, 6, isSelected ? "#f7c948" : "rgba(43,33,26,0.92)");
  ctx.fillStyle = isSelected ? "#2b211a" : "#fdf3dc";
  ctx.fillText(label, bx + 2, by + 5);
}

/** Draw Kairosoft floating stat popup (+2, +3, +7 with tiny pixel icon) */
export function drawFloatingStat(
  ctx: CanvasRenderingContext2D,
  stat: FloatingStat
) {
  const x = Math.round(stat.x);
  const y = Math.round(stat.y - stat.age * 16);
  const alpha = stat.age > 0.75 ? Math.max(0, 1 - (stat.age - 0.75) * 4) : 1;

  ctx.save();
  ctx.globalAlpha = alpha;

  px(ctx, x - 11, y - 5, 7, 7, "#2b211a");
  px(ctx, x - 10, y - 4, 5, 5, stat.color);
  px(ctx, x - 9, y - 3, 2, 2, "#ffffff");

  ctx.font = "bold 8px monospace";
  ctx.fillStyle = "#2b211a";
  ctx.fillText(stat.text, x - 1, y + 2);
  ctx.fillText(stat.text, x + 1, y + 2);
  ctx.fillText(stat.text, x, y + 1);
  ctx.fillText(stat.text, x, y + 3);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(stat.text, x, y + 2);

  ctx.restore();
}
