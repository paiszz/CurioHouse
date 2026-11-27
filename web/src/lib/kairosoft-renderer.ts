import type { AgentId, AgentState, ChannelSlug } from "@/lib/studio-mock";

export const CANVAS_W = 320;
export const CANVAS_H = 260;

export interface Point2D {
  x: number;
  y: number;
}

export interface DeskAnchor {
  id: AgentId;
  /** Seated character anchor (feet center) */
  seatX: number;
  seatY: number;
  /** Facing direction while seated: 1 = facing right-down, -1 = facing left-down */
  seatFacing: 1 | -1;
  deskType: "boss" | "standard" | "counter";
}

export const DESK_ANCHORS: Record<AgentId, DeskAnchor> = {
  boss: { id: "boss", seatX: 196, seatY: 94, seatFacing: -1, deskType: "boss" },
  nolan: { id: "nolan", seatX: 88, seatY: 128, seatFacing: 1, deskType: "standard" },
  tifa: { id: "tifa", seatX: 126, seatY: 148, seatFacing: -1, deskType: "standard" },
  rohan: { id: "rohan", seatX: 176, seatY: 170, seatFacing: 1, deskType: "standard" },
  marika: { id: "marika", seatX: 214, seatY: 152, seatFacing: -1, deskType: "standard" },
  ekko: { id: "ekko", seatX: 244, seatY: 186, seatFacing: -1, deskType: "standard" },
  evelyn: { id: "evelyn", seatX: 98, seatY: 204, seatFacing: 1, deskType: "counter" },
};

export const ROAM_WAYPOINTS: Record<string, Point2D> = {
  vending: { x: 48, y: 126 },
  aisleCenter: { x: 154, y: 120 },
  lounge: { x: 246, y: 136 },
  entrance: { x: 46, y: 192 },
  bossFront: { x: 172, y: 112 },
  podLeftMid: { x: 112, y: 162 },
  podRightMid: { x: 202, y: 194 },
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
  icon: "idea" | "fire" | "art" | "note" | "render" | "heart";
  age: number; // 0..1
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
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i][0], pts[i][1]);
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

/** Draw the zoomed-in edge-to-edge Kairosoft isometric office room */
export function drawOfficeRoom(
  ctx: CanvasRenderingContext2D,
  slug: ChannelSlug,
  tick: number
) {
  const isNoir = slug === "lunavault";

  // 1. Sky + City Skyline backdrop at top corners
  px(ctx, 0, 0, CANVAS_W, 110, isNoir ? "#1c2038" : "#89e0f5");
  // Distant pixel clouds / stars
  if (isNoir) {
    px(ctx, 22, 16, 2, 2, "#f7c948");
    px(ctx, 74, 10, 2, 2, "#fdf3dc");
    px(ctx, 248, 14, 2, 2, "#f7c948");
    px(ctx, 294, 24, 2, 2, "#fdf3dc");
  } else {
    px(ctx, 18, 14, 26, 5, "#d8f8ff");
    px(ctx, 24, 11, 14, 4, "#ffffff");
    px(ctx, 242, 12, 30, 5, "#d8f8ff");
    px(ctx, 250, 9, 16, 4, "#ffffff");
  }

  // City skyline silhouettes behind the walls
  const skyColor = isNoir ? "#2d3254" : "#67c3d8";
  const buildings: [number, number, number, number][] = [
    [4, 40, 16, 42],
    [22, 32, 18, 50],
    [44, 44, 14, 38],
    [62, 26, 20, 56],
    [88, 36, 16, 46],
    [224, 32, 18, 50],
    [246, 24, 22, 58],
    [272, 38, 16, 44],
    [292, 30, 24, 52],
  ];
  for (const [bx, by, bw, bh] of buildings) {
    px(ctx, bx, by, bw, bh, skyColor);
  }

  // 2. Main Carpeted Isometric Floor (fills entire lower viewport edge-to-edge!)
  px(ctx, 0, 88, CANVAS_W, CANVAS_H - 88, isNoir ? "#5a4942" : "#8c694a");

  // Subtle isometric carpet diamond weave & dither dots (warm Game Dev Story floor)
  ctx.strokeStyle = isNoir ? "rgba(42,32,29,0.42)" : "rgba(104,74,48,0.45)";
  ctx.lineWidth = 1;
  for (let i = -8; i <= 14; i++) {
    ctx.beginPath();
    ctx.moveTo(i * 32, 84);
    ctx.lineTo(i * 32 + 240, 204);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(i * 32 + 120, 84);
    ctx.lineTo(i * 32 - 120, 204);
    ctx.stroke();
  }

  // Subtle pixel floor speckle
  const dotColor = isNoir ? "#6c5950" : "#9c7856";
  for (let y = 104; y < CANVAS_H; y += 10) {
    for (let x = (y % 20 === 0 ? 6 : 14); x < CANVAS_W; x += 18) {
      px(ctx, x, y, 1, 1, dotColor);
    }
  }

  // 3. Tiled Entrance Lobby Floor (Bottom-Left, just like Game Dev Story!)
  poly(
    ctx,
    [
      [0, 174],
      [62, 144],
      [112, 170],
      [48, 258],
      [0, 258],
    ],
    "#b8bec4",
    "#6c727a"
  );
  // Checkered lobby tiles
  for (let row = 0; row < 6; row++) {
    for (let col = 0; col < 5; col++) {
      if ((row + col) % 2 === 0) {
        const tx = 8 + col * 16 - row * 6;
        const ty = 176 + row * 12 + col * 6;
        if (tx >= -8 && tx < 94 && ty >= 152 && ty < 252) {
          poly(
            ctx,
            [
              [tx, ty],
              [tx + 12, ty - 6],
              [tx + 24, ty],
              [tx + 12, ty + 6],
            ],
            "#99a0a8"
          );
        }
      }
    }
  }

  // 4. Left & Right Isometric Walls with thick Kairosoft top trim
  // Left wall
  poly(
    ctx,
    [
      [0, 134],
      [158, 56],
      [158, 18],
      [0, 96],
    ],
    isNoir ? "#3a3545" : "#d8ccb8",
    "#2b211a"
  );
  // Left wall top cap
  poly(
    ctx,
    [
      [0, 96],
      [158, 18],
      [158, 12],
      [0, 90],
    ],
    isNoir ? "#524a61" : "#f5ece0",
    "#2b211a"
  );
  // Left wall baseboard
  poly(
    ctx,
    [
      [0, 134],
      [158, 56],
      [158, 49],
      [0, 127],
    ],
    isNoir ? "#231e2b" : "#8b7258"
  );

  // Right wall
  poly(
    ctx,
    [
      [158, 56],
      [320, 136],
      [320, 98],
      [158, 18],
    ],
    isNoir ? "#2d2838" : "#c5b7a0",
    "#2b211a"
  );
  // Right wall top cap
  poly(
    ctx,
    [
      [158, 18],
      [320, 98],
      [320, 92],
      [158, 12],
    ],
    isNoir ? "#463f54" : "#ece0ce",
    "#2b211a"
  );
  // Right wall baseboard
  poly(
    ctx,
    [
      [158, 56],
      [320, 136],
      [320, 129],
      [158, 49],
    ],
    isNoir ? "#1c1824" : "#755f49"
  );

  // 5. Panoramic Pixel Windows along BOTH upper walls!
  const winGlass = isNoir ? "#35446b" : "#99e2f5";
  const winHighlight = isNoir ? "#4b5e8f" : "#d9f7ff";
  // Left wall windows (3 panes)
  for (let i = 0; i < 3; i++) {
    const x1 = 56 + i * 30;
    const y1 = 80 - i * 15;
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
  // Right wall windows (4 panes)
  for (let i = 0; i < 4; i++) {
    const x1 = 172 + i * 32;
    const y1 = 36 + i * 16;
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

  // 6. Strategy Whiteboard behind Boss (just like Game Dev Story!)
  poly(
    ctx,
    [
      [112, 66],
      [158, 43],
      [158, 70],
      [112, 93],
    ],
    "#f8fafc",
    "#334155"
  );
  // Whiteboard stand legs
  px(ctx, 114, 92, 2, 10, "#475569");
  px(ctx, 154, 72, 2, 10, "#475569");
  // Red & blue chart lines on whiteboard
  px(ctx, 120, 72, 14, 2, "#e0533c");
  px(ctx, 126, 76, 18, 2, "#3da5d9");
  px(ctx, 138, 60, 12, 2, "#e0533c");
  px(ctx, 122, 82, 10, 2, "#3fa35b");

  // 7. Red Vending Machine (Far-Left wall, iconic Game Dev Story prop!)
  poly(
    ctx,
    [
      [4, 108],
      [28, 96],
      [28, 128],
      [4, 140],
    ],
    "#e0533c",
    "#2b211a"
  );
  // Vending display window
  poly(
    ctx,
    [
      [8, 112],
      [24, 104],
      [24, 118],
      [8, 126],
    ],
    "#fdf3dc",
    "#2b211a"
  );
  // Tiny colorful drink cans inside vending machine
  px(ctx, 10, 114, 3, 4, "#3da5d9");
  px(ctx, 15, 111, 3, 4, "#f7c948");
  px(ctx, 20, 109, 3, 4, "#3fa35b");
  px(ctx, 10, 120, 3, 3, "#e0533c");
  px(ctx, 15, 118, 3, 3, "#9b6bff");
  // Dispenser slot
  px(ctx, 12, 129, 10, 4, "#2b211a");

  // 8. Twin Potted Pixel Plants beside vending machine
  drawPlant(ctx, 34, 118);
  drawPlant(ctx, 48, 111);

  // 9. Trophy & Bookshelf Cabinet on Far-Right Wall
  poly(
    ctx,
    [
      [272, 112],
      [314, 133],
      [314, 152],
      [272, 131],
    ],
    "#5c4636",
    "#2b211a"
  );
  poly(
    ctx,
    [
      [272, 112],
      [280, 108],
      [320, 128],
      [314, 133],
    ],
    "#7d604b",
    "#2b211a"
  );
  // Books & Golden Trophy on cabinet
  px(ctx, 278, 104, 4, 8, "#3fa35b");
  px(ctx, 283, 106, 4, 7, "#3da5d9");
  // Golden Kairosoft Trophy!
  px(ctx, 294, 104, 8, 9, "#f7c948");
  px(ctx, 296, 102, 4, 3, "#fff3a1");
  px(ctx, 295, 113, 6, 3, "#b47b16");

  // 10. Lounge Sofa + Coffee Table (Right-Center, just like reference!)
  // Back sofa
  poly(
    ctx,
    [
      [226, 118],
      [266, 98],
      [276, 104],
      [236, 124],
    ],
    "#8b6b4d",
    "#2b211a"
  );
  poly(
    ctx,
    [
      [236, 124],
      [276, 104],
      [276, 112],
      [236, 132],
    ],
    "#6b4f37",
    "#2b211a"
  );
  // Coffee table with pale blue cloth
  poly(
    ctx,
    [
      [246, 130],
      [276, 115],
      [296, 125],
      [266, 140],
    ],
    "#cfe8f7",
    "#2b211a"
  );
  poly(
    ctx,
    [
      [246, 130],
      [266, 140],
      [266, 146],
      [246, 136],
    ],
    "#8fb4c9",
    "#2b211a"
  );
  // Front bench
  poly(
    ctx,
    [
      [266, 146],
      [304, 127],
      [314, 132],
      [276, 151],
    ],
    "#8b6b4d",
    "#2b211a"
  );

  // 11. Umbrella Stand at Entrance (Bottom-Left)
  px(ctx, 6, 168, 18, 12, "#d8dee4");
  px(ctx, 5, 167, 20, 2, "#475569");
  px(ctx, 8, 161, 3, 9, "#e0533c");
  px(ctx, 13, 160, 3, 10, "#f7c948");
  px(ctx, 18, 162, 3, 8, "#3da5d9");

  // 12. Bottom-Right Bookshelves (Framing lower-right edge)
  for (let i = 0; i < 3; i++) {
    const bx = 250 + i * 24;
    const by = 236 - i * 12;
    poly(
      ctx,
      [
        [bx, by],
        [bx + 22, by - 11],
        [bx + 22, by + 10],
        [bx, by + 21],
      ],
      "#6b513e",
      "#2b211a"
    );
    poly(
      ctx,
      [
        [bx, by],
        [bx + 8, by - 4],
        [bx + 30, by - 15],
        [bx + 22, by - 11],
      ],
      "#d8cbb8",
      "#2b211a"
    );
    // Colorful binders
    px(ctx, bx + 4, by - 2, 4, 8, "#f5e6c8");
    px(ctx, bx + 10, by - 5, 4, 8, "#3da5d9");
    px(ctx, bx + 16, by - 8, 4, 8, "#e0533c");
  }

  // Animated subtle sunbeam/monitor ambience shimmer
  if (tick % 8 < 4 && !isNoir) {
    px(ctx, 180, 48, 2, 2, "#ffffff");
  }
}

function drawPlant(ctx: CanvasRenderingContext2D, x: number, y: number) {
  px(ctx, x + 2, y + 6, 8, 6, "#b45309");
  px(ctx, x + 1, y + 5, 10, 2, "#d97706");
  px(ctx, x, y - 3, 12, 8, "#2eab57");
  px(ctx, x + 2, y - 6, 8, 5, "#4ade80");
  px(ctx, x + 3, y - 2, 3, 3, "#166534");
}

/** Draw an isometric 2:1 desk with monitor, keyboard, and rolling chair */
export function drawDesk(
  ctx: CanvasRenderingContext2D,
  anchor: DeskAnchor,
  state: AgentState,
  tick: number
) {
  const { seatX: x, seatY: y, deskType, id } = anchor;

  if (deskType === "boss") {
    // Executive Dark Mahogany Isometric Desk (in front of Boss)
    poly(
      ctx,
      [
        [x - 32, y + 2],
        [x - 4, y - 12],
        [x + 18, y - 1],
        [x - 10, y + 13],
      ],
      "#9e6b43",
      "#2b211a"
    );
    // Front face
    poly(
      ctx,
      [
        [x - 32, y + 2],
        [x - 10, y + 13],
        [x - 10, y + 23],
        [x - 32, y + 12],
      ],
      "#6e472b",
      "#2b211a"
    );
    poly(
      ctx,
      [
        [x - 10, y + 13],
        [x + 18, y - 1],
        [x + 18, y + 9],
        [x - 10, y + 23],
      ],
      "#573620",
      "#2b211a"
    );
    // Boss Laptop / Gold Monitor
    px(ctx, x - 16, y - 4, 14, 9, "#1e293b");
    px(ctx, x - 15, y - 3, 12, 7, tick % 4 < 2 ? "#3da5d9" : "#60c3f0");
    px(ctx, x - 13, y - 1, 6, 2, "#f7c948");
    return;
  }

  if (deskType === "counter") {
    // Evelyn's White Reception / Social Command Counter (Bottom-Left)
    poly(
      ctx,
      [
        [x - 36, y + 8],
        [x - 6, y - 7],
        [x + 36, y + 14],
        [x + 6, y + 29],
      ],
      "#f1f5f9",
      "#2b211a"
    );
    poly(
      ctx,
      [
        [x - 36, y + 8],
        [x + 6, y + 29],
        [x + 6, y + 42],
        [x - 36, y + 21],
      ],
      "#cbd5e1",
      "#2b211a"
    );
    poly(
      ctx,
      [
        [x + 6, y + 29],
        [x + 36, y + 14],
        [x + 36, y + 27],
        [x + 6, y + 42],
      ],
      "#94a3b8",
      "#2b211a"
    );
    // 4 Social Platform Mini Screens on Counter (YT, TT, IG, FB)
    px(ctx, x - 22, y + 3, 10, 8, "#1e1b2e");
    px(ctx, x - 21, y + 4, 4, 6, "#ef4444");
    px(ctx, x - 17, y + 4, 4, 6, "#22d3ee");

    px(ctx, x + 8, y + 14, 12, 9, "#1e1b2e");
    px(ctx, x + 9, y + 15, 5, 7, "#ec4899");
    px(ctx, x + 14, y + 15, 5, 7, "#3b82f6");
    return;
  }

  // Standard Isometric Studio Desk (paired cluster style)
  const dx = anchor.seatFacing === 1 ? x + 8 : x - 8;
  const dy = y + 4;

  // Desk top surface (isometric diamond)
  poly(
    ctx,
    [
      [dx - 20, dy],
      [dx + 4, dy - 12],
      [dx + 22, dy - 3],
      [dx - 2, dy + 9],
    ],
    "#c9a278",
    "#2b211a"
  );
  // Left bevel
  poly(
    ctx,
    [
      [dx - 20, dy],
      [dx - 2, dy + 9],
      [dx - 2, dy + 17],
      [dx - 20, dy + 8],
    ],
    "#8b6848",
    "#2b211a"
  );
  // Right bevel
  poly(
    ctx,
    [
      [dx - 2, dy + 9],
      [dx + 22, dy - 3],
      [dx + 22, dy + 5],
      [dx - 2, dy + 17],
    ],
    "#6e5035",
    "#2b211a"
  );

  // Role-specific workstation monitor / equipment
  const activeScreen = state === "working" || state === "on_fire";
  if (id === "marika") {
    // Audio Mixer with animated EQ bars
    px(ctx, dx - 6, dy - 6, 14, 8, "#1e293b");
    const h1 = activeScreen ? 2 + (tick % 4) : 2;
    const h2 = activeScreen ? 2 + ((tick + 2) % 4) : 3;
    px(ctx, dx - 4, dy - h1, 2, h1, "#3fa35b");
    px(ctx, dx - 1, dy - h2, 2, h2, "#f7c948");
    px(ctx, dx + 2, dy - h1, 2, h1, "#3da5d9");
    px(ctx, dx + 5, dy - h2, 2, h2, "#e0533c");
  } else if (id === "ekko") {
    // Dual Timeline Monitors
    px(ctx, dx - 11, dy - 11, 11, 9, "#1e293b");
    px(ctx, dx - 10, dy - 10, 9, 7, "#0f172a");
    px(ctx, dx - 9, dy - 7, activeScreen ? 4 + (tick % 4) : 6, 2, "#e0533c");
    px(ctx, dx + 2, dy - 9, 11, 9, "#1e293b");
    px(ctx, dx + 3, dy - 8, 9, 7, activeScreen ? "#3da5d9" : "#334155");
  } else {
    // Crisp Isometric CRT/LCD Monitor + Keyboard
    px(ctx, dx - 5, dy - 11, 13, 10, "#334155");
    px(ctx, dx - 4, dy - 10, 11, 8, activeScreen ? "#60c3f0" : "#475569");
    if (activeScreen) {
      px(ctx, dx - 3, dy - 8, 5 + (tick % 4), 1, "#ffffff");
      px(ctx, dx - 3, dy - 5, 7, 1, "#f7c948");
    }
    // Keyboard
    px(ctx, dx - 8, dy + 1, 9, 3, "#e2e8f0");
  }
}

/** Draw huge Kairosoft roaring pixel flame aura (wrapping chair & character!) */
function drawBigOnFireAura(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  tick: number
) {
  const f = tick % 2;
  // Outer crimson/orange flames
  const outer: [number, number, number, number][] = [
    [x - 13, y - 24 + f, 5, 18],
    [x - 9, y - 31 - f, 6, 26],
    [x - 3, y - 35 + f, 7, 30],
    [x + 4, y - 30 - f, 6, 25],
    [x + 9, y - 22 + f, 5, 17],
    [x - 11, y - 8, 22, 10],
  ];
  for (const [rx, ry, rw, rh] of outer) {
    px(ctx, rx, ry, rw, rh, "#e03119");
  }
  // Mid bright orange flames
  const mid: [number, number, number, number][] = [
    [x - 10, y - 20 - f, 4, 15],
    [x - 5, y - 29 + f, 10, 24],
    [x + 5, y - 23 - f, 5, 18],
  ];
  for (const [rx, ry, rw, rh] of mid) {
    px(ctx, rx, ry, rw, rh, "#ff7b1a");
  }
  // Inner yellow sparks
  px(ctx, x - 3, y - 24 - f, 6, 12, "#ffd43b");
  px(ctx, x - 8, y - 14 + f, 3, 6, "#fff3a1");
  px(ctx, x + 6, y - 16 - f, 3, 6, "#fff3a1");
}

/** Draw chunky Kairosoft chibi pixel character (approx 16x22 px native) */
export function drawCharacter(
  ctx: CanvasRenderingContext2D,
  actor: LiveActor,
  isSelected: boolean,
  tick: number
) {
  const x = Math.round(actor.x);
  const y = Math.round(actor.y);
  const isWorking = !actor.isWalking && (actor.state === "working" || actor.state === "on_fire");
  const isOnFire = !actor.isWalking && actor.state === "on_fire";

  // Selection golden diamond under feet
  if (isSelected) {
    poly(
      ctx,
      [
        [x, y - 4],
        [x + 14, y + 3],
        [x, y + 10],
        [x - 14, y + 3],
      ],
      "rgba(247,201,72,0.38)",
      "#f7c948"
    );
  }

  // Big roaring Kairosoft flame behind/around character when On Fire!
  if (isOnFire) {
    drawBigOnFireAura(ctx, x, y, tick);
  }

  // Rolling office chair behind seated character
  if (!actor.isWalking) {
    px(ctx, x - 7, y - 11, 14, 11, "#334155");
    px(ctx, x - 6, y - 10, 12, 8, "#475569");
    px(ctx, x - 2, y, 4, 4, "#1e293b");
    px(ctx, x - 6, y + 3, 12, 2, "#1e293b");
  } else {
    // Soft shadow when walking
    px(ctx, x - 6, y + 1, 12, 3, "rgba(25,18,14,0.35)");
  }

  // Vertical bobbing when working or walking
  const bobY = actor.isWalking
    ? tick % 2 === 0
      ? -1
      : 0
    : isWorking
      ? tick % 2 === 0
        ? -1
        : 0
      : 0;

  const by = y + bobY;
  const stride = actor.isWalking ? (tick % 2 === 0 ? 1 : -1) : 0;

  // Palette per character matching docs/PRD.md
  const palettes: Record<
    AgentId,
    {
      hair: string;
      hairAccent?: string;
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
      hairAccent: "#e0533c",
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

  // Legs (animated walk stride!)
  px(ctx, x - 4, by - 3 + (stride > 0 ? -1 : 0), 3, 5, p.pants);
  px(ctx, x + 1, by - 3 + (stride < 0 ? -1 : 0), 3, 5, p.pants);

  // Torso / Outfit + dark pixel outline
  px(ctx, x - 6, by - 11, 12, 9, "#2b211a");
  px(ctx, x - 5, by - 10, 10, 7, p.shirt);
  px(ctx, x - 2, by - 10, 4, 7, p.accent);

  // Arms (animated typing when working!)
  const armOffset = isWorking && tick % 2 === 0 ? -1 : 0;
  px(ctx, x - 7, by - 9 + armOffset, 2, 5, p.shirt);
  px(ctx, x + 5, by - 9 - armOffset, 2, 5, p.shirt);

  // Head + Outline
  px(ctx, x - 6, by - 21, 12, 11, "#2b211a");
  px(ctx, x - 5, by - 20, 10, 9, p.skin);

  // Hair
  px(ctx, x - 6, by - 22, 12, 5, p.hair);
  if (actor.id === "tifa" || actor.id === "evelyn" || actor.id === "marika") {
    // Longer side hair
    px(ctx, x - 6, by - 18, 2, 7, p.hair);
    px(ctx, x + 4, by - 18, 2, 7, p.hair);
  }

  // Eyes (shift slightly toward facing direction!)
  const eyeShift = actor.facing === 1 ? 1 : -1;
  px(ctx, x - 3 + eyeShift, by - 15, 2, 2, "#2b211a");
  px(ctx, x + 1 + eyeShift, by - 15, 2, 2, "#2b211a");

  // Signature Accessories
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

  // Boss blinking yellow ! alert when waiting approval
  if (actor.id === "boss" && actor.state === "waiting_approval") {
    const blinkY = tick % 4 < 2 ? -35 : -33;
    px(ctx, x - 4, by + blinkY, 9, 10, "#2b211a");
    px(ctx, x - 3, by + blinkY + 1, 7, 8, "#f7c948");
    px(ctx, x, by + blinkY + 2, 2, 4, "#2b211a");
    px(ctx, x, by + blinkY + 7, 2, 1, "#2b211a");
  }
}

/** Draw Kairosoft floating stat popup (+2, +3, +7 with tiny pixel icon) */
export function drawFloatingStat(
  ctx: CanvasRenderingContext2D,
  stat: FloatingStat
) {
  const x = Math.round(stat.x);
  const y = Math.round(stat.y - stat.age * 18);
  const alpha = stat.age > 0.75 ? Math.max(0, 1 - (stat.age - 0.75) * 4) : 1;

  ctx.save();
  ctx.globalAlpha = alpha;

  // Tiny pixel badge icon
  px(ctx, x - 11, y - 5, 7, 7, "#2b211a");
  px(ctx, x - 10, y - 4, 5, 5, stat.color);
  px(ctx, x - 9, y - 3, 2, 2, "#ffffff");

  // Crisp pixel number with dark outline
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
