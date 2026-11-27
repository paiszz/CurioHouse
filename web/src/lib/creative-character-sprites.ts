import type { AgentId, AgentState, ChannelSlug } from "@/lib/studio-mock";
import { OFFICE_PALETTES } from "@/lib/creative-office-renderer";

/**
 * CurioHouse — Phase 1.3: High-Resolution Pixel-Art Character Sprites & Animations
 *
 * Crisp 2px-snapped high-res pixel-art sprites scaled for the 640x520 logical
 * Modern Isometric Creative Office canvas. Preserves every actor's PRD identity
 * and drives all animations strictly from real application AgentState.
 */

export interface CreativeLiveActor {
  id: AgentId;
  x: number;
  y: number;
  facing: 1 | -1;
  isWalking: boolean;
  state: AgentState;
  carryingIcon?: "idea" | "script" | "video" | null;
}

export interface CreativeFloatingStat {
  id: number;
  x: number;
  y: number;
  text: string;
  color: string;
  age: number; // 0..1
}

interface CharacterStyle {
  hair: string;
  hairShadow: string;
  skin: string;
  skinShadow: string;
  shirt: string;
  shirtAccent: string;
  pants: string;
  shoes: string;
  longHair?: boolean;
  accessory?: "crown" | "glasses" | "beret" | "headphones" | "redStreak" | "circlet";
}

const CHARACTER_STYLES: Record<AgentId, CharacterStyle> = {
  boss: {
    hair: "#25262D",
    hairShadow: "#17181D",
    skin: "#F7D3B0",
    skinShadow: "#DFB28A",
    shirt: "#2C3E57",
    shirtAccent: "#C85A53",
    pants: "#1E2838",
    shoes: "#17181D",
    accessory: "crown",
  },
  nolan: {
    hair: "#EEF2F7",
    hairShadow: "#CBD4E1",
    skin: "#F7D3B0",
    skinShadow: "#DFB28A",
    shirt: "#243040",
    shirtAccent: "#4E7EA8",
    pants: "#18202B",
    shoes: "#15171D",
    accessory: "glasses",
  },
  tifa: {
    hair: "#1E1D21",
    hairShadow: "#111014",
    skin: "#F9D8B8",
    skinShadow: "#E2B790",
    shirt: "#F6F1E7",
    shirtAccent: "#C85A53",
    pants: "#23252C",
    shoes: "#8F3631",
    longHair: true,
  },
  rohan: {
    hair: "#3C9C62",
    hairShadow: "#287446",
    skin: "#F7D3B0",
    skinShadow: "#DFB28A",
    shirt: "#F6F1E7",
    shirtAccent: "#4F9A6A",
    pants: "#26533B",
    shoes: "#1D3B2A",
    accessory: "beret",
  },
  marika: {
    hair: "#EBC558",
    hairShadow: "#C99F36",
    skin: "#F9D8B8",
    skinShadow: "#E2B790",
    shirt: "#FBF7EE",
    shirtAccent: "#E6B84C",
    pants: "#8A6D34",
    shoes: "#5D4821",
    longHair: true,
    accessory: "headphones",
  },
  ekko: {
    hair: "#F1F5F9",
    hairShadow: "#CBD5E1",
    skin: "#D9A06C",
    skinShadow: "#BA804E",
    shirt: "#3A424E",
    shirtAccent: "#C85A53",
    pants: "#222730",
    shoes: "#17181D",
    accessory: "redStreak",
  },
  evelyn: {
    hair: "#2D1E32",
    hairShadow: "#1B1120",
    skin: "#FCE0C6",
    skinShadow: "#E4BC99",
    shirt: "#43285C",
    shirtAccent: "#E6B84C",
    pants: "#271738",
    shoes: "#1A0F26",
    longHair: true,
    accessory: "circlet",
  },
};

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

function drawSelectionDiamond(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  accentColor: string
) {
  ctx.beginPath();
  ctx.moveTo(x, y - 6);
  ctx.lineTo(x + 24, y + 6);
  ctx.lineTo(x, y + 18);
  ctx.lineTo(x - 24, y + 6);
  ctx.closePath();
  ctx.fillStyle = "rgba(230, 184, 76, 0.28)";
  ctx.fill();
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 2;
  ctx.stroke();
}

/** Crisp layered high-res pixel energy aura for `on_fire` state */
function drawOnFireAura(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  tick: number
) {
  const f = (tick % 2) * 2;
  // Outer warm ember silhouette
  px(ctx, x - 22, y - 46 + f, 8, 34, "rgba(200, 90, 83, 0.85)");
  px(ctx, x - 14, y - 58 - f, 10, 46, "rgba(217, 110, 62, 0.88)");
  px(ctx, x - 4, y - 64 + f, 10, 52, "rgba(217, 110, 62, 0.9)");
  px(ctx, x + 6, y - 56 - f, 10, 44, "rgba(200, 90, 83, 0.85)");
  px(ctx, x + 14, y - 42 + f, 8, 32, "rgba(200, 90, 83, 0.82)");

  // Inner bright amber glow
  px(ctx, x - 14, y - 38 - f, 6, 26, "#E6953E");
  px(ctx, x - 6, y - 52 + f, 12, 38, "#E6B84C");
  px(ctx, x + 8, y - 40 - f, 6, 26, "#E6953E");
  px(ctx, x - 4, y - 44 - f, 8, 16, "#FFF2B2");
}

/** Draw role-specific working animation props in hands/near head */
function drawRoleWorkingOverlay(
  ctx: CanvasRenderingContext2D,
  actor: CreativeLiveActor,
  by: number,
  tick: number,
  outline: string,
  accentBlue: string,
  approvalYellow: string
) {
  const x = Math.round(actor.x);
  const f = actor.facing;
  const phase = tick % 4;

  if (actor.id === "nolan") {
    // Holding & scanning research dossier/tablet
    const tilt = phase < 2 ? 0 : -2;
    px(ctx, x + f * 10 - 6, by - 22 + tilt, 12, 10, outline);
    px(ctx, x + f * 10 - 4, by - 20 + tilt, 8, 6, "#F6F1E7");
    px(ctx, x + f * 10 - 2, by - 18 + tilt, 4, 2, accentBlue);
  } else if (actor.id === "rohan") {
    // Sketchpad + rhythmic drawing stylus stroke
    const strokeX = phase % 2 === 0 ? 0 : 2;
    px(ctx, x + f * 10 - 6, by - 20, 12, 10, outline);
    px(ctx, x + f * 10 - 4, by - 18, 8, 6, "#FFFDFA");
    px(ctx, x + f * 10 - 2 + strokeX, by - 16, 4, 2, "#4F9A6A");
    px(ctx, x + f * 6 + strokeX, by - 22, 2, 6, approvalYellow);
  } else if (actor.id === "marika") {
    // Subtle floating pixel music note above headphones while mixing audio
    const noteY = by - 54 - (phase % 2) * 2;
    px(ctx, x + 12, noteY, 6, 2, accentBlue);
    px(ctx, x + 12, noteY + 2, 2, 6, accentBlue);
    px(ctx, x + 16, noteY + 2, 2, 5, accentBlue);
    px(ctx, x + 10, noteY + 6, 4, 4, approvalYellow);
  } else if (actor.id === "evelyn") {
    // Subtle multi-platform pulse indicator when scheduling posts
    const pulseColor = phase < 2 ? accentBlue : approvalYellow;
    px(ctx, x + f * 12 - 3, by - 22, 6, 6, outline);
    px(ctx, x + f * 12 - 1, by - 20, 2, 2, pulseColor);
  }
}

/** State indicator badges strictly bound to AgentState (approval / done / error) */
function drawStateBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  by: number,
  state: AgentState,
  tick: number,
  outline: string,
  approvalYellow: string,
  successGreen: string,
  errorRed: string
) {
  if (state === "waiting_approval") {
    // Blinking yellow `!` indicator (design token #E6B84C)
    const bob = tick % 4 < 2 ? -68 : -64;
    px(ctx, x - 8, by + bob, 16, 18, outline);
    px(ctx, x - 6, by + bob + 2, 12, 14, approvalYellow);
    px(ctx, x - 2, by + bob + 4, 4, 6, outline);
    px(ctx, x - 2, by + bob + 12, 4, 2, outline);
    return;
  }

  if (state === "done") {
    // Subtle success checkmark pill (#4F9A6A)
    const bob = tick % 8 < 4 ? -58 : -56;
    px(ctx, x + 10, by + bob, 14, 14, outline);
    px(ctx, x + 12, by + bob + 2, 10, 10, successGreen);
    px(ctx, x + 14, by + bob + 7, 2, 2, "#F6F1E7");
    px(ctx, x + 16, by + bob + 9, 2, 2, "#F6F1E7");
    px(ctx, x + 18, by + bob + 5, 2, 4, "#F6F1E7");
    return;
  }

  if (state === "error") {
    // Muted red error badge (#C85A53)
    const bob = tick % 4 < 2 ? -64 : -62;
    px(ctx, x - 8, by + bob, 16, 16, outline);
    px(ctx, x - 6, by + bob + 2, 12, 12, errorRed);
    px(ctx, x - 4, by + bob + 4, 2, 2, "#F6F1E7");
    px(ctx, x + 2, by + bob + 4, 2, 2, "#F6F1E7");
    px(ctx, x - 2, by + bob + 6, 4, 4, "#F6F1E7");
    px(ctx, x - 4, by + bob + 10, 2, 2, "#F6F1E7");
    px(ctx, x + 2, by + bob + 10, 2, 2, "#F6F1E7");
  }
}

/**
 * Draw a high-resolution pixel-art actor at logical 640x520 coordinates.
 * Consistent head/body/leg proportions (~30x46 logical px) across all 7 actors.
 */
export function drawCreativeCharacter(
  ctx: CanvasRenderingContext2D,
  actor: CreativeLiveActor,
  slug: ChannelSlug,
  isSelected: boolean,
  tick: number
) {
  const pal = OFFICE_PALETTES[slug];
  const s = CHARACTER_STYLES[actor.id];
  const x = Math.round(actor.x);
  const y = Math.round(actor.y);
  const isWorking =
    !actor.isWalking &&
    (actor.state === "working" || actor.state === "on_fire");
  const isOnFire = !actor.isWalking && actor.state === "on_fire";

  // Selection indicator diamond under feet
  if (isSelected) {
    drawSelectionDiamond(ctx, x, y, pal.approvalYellow);
  }

  // On Fire energy aura strictly when state === "on_fire"
  if (isOnFire) {
    drawOnFireAura(ctx, x, y, tick);
  }

  // Soft contact shadow when walking (seated actors sit inside drawCreativeChair)
  if (actor.isWalking) {
    px(ctx, x - 10, y + 2, 20, 6, pal.ambientShadow);
  }

  // Gentle animation cadence strictly bound to state
  let bobY = 0;
  if (actor.isWalking) {
    bobY = tick % 2 === 0 ? -2 : 0;
  } else if (isWorking) {
    bobY = tick % 2 === 0 ? -2 : 0;
  } else if (actor.state === "idle") {
    bobY = tick % 12 < 6 ? 0 : -1;
  }

  const by = y + bobY;
  const stride = actor.isWalking ? (tick % 2 === 0 ? 2 : -2) : 0;

  // 1. Legs & Shoes (animated walk-cycle when moving along waypoints)
  const leftLegY = by - 6 + (stride > 0 ? -2 : 0);
  const rightLegY = by - 6 + (stride < 0 ? -2 : 0);
  px(ctx, x - 8, leftLegY, 6, 8, pal.outline);
  px(ctx, x - 6, leftLegY, 4, 6, s.pants);
  px(ctx, x - 8, leftLegY + 6, 6, 3, s.shoes);

  px(ctx, x + 2, rightLegY, 6, 8, pal.outline);
  px(ctx, x + 2, rightLegY, 4, 6, s.pants);
  px(ctx, x + 2, rightLegY + 6, 6, 3, s.shoes);

  // 2. Torso & Role-Distinctive Outfit
  px(ctx, x - 12, by - 22, 24, 18, pal.outline);
  px(ctx, x - 10, by - 20, 20, 14, s.shirt);
  // Center accent (tie, jacket trim, corset/collar)
  px(ctx, x - 4, by - 20, 8, 14, s.shirtAccent);
  // Crisp collar highlight
  px(ctx, x - 4, by - 20, 8, 2, "#F6F1E7");

  // 3. Arms (role-specific working motion or walking swing)
  const armDelta = actor.isWalking
    ? stride
    : isWorking
      ? tick % 2 === 0
        ? -2
        : 2
      : 0;
  px(ctx, x - 16, by - 19 + armDelta, 5, 11, pal.outline);
  px(ctx, x - 14, by - 17 + armDelta, 3, 7, s.shirt);
  px(ctx, x - 14, by - 10 + armDelta, 3, 2, s.skin);

  px(ctx, x + 11, by - 19 - armDelta, 5, 11, pal.outline);
  px(ctx, x + 11, by - 17 - armDelta, 3, 7, s.shirt);
  px(ctx, x + 11, by - 10 - armDelta, 3, 2, s.skin);

  // 4. Head + Face Shading
  px(ctx, x - 12, by - 42, 24, 22, pal.outline);
  px(ctx, x - 10, by - 40, 20, 18, s.skin);
  px(ctx, x - 10, by - 25, 20, 3, s.skinShadow);

  // 5. Hair Silhouette
  px(ctx, x - 12, by - 44, 24, 10, s.hair);
  px(ctx, x - 12, by - 36, 24, 2, s.hairShadow);
  if (s.longHair) {
    px(ctx, x - 13, by - 36, 5, 16, s.hair);
    px(ctx, x + 8, by - 36, 5, 16, s.hair);
  } else {
    px(ctx, x - 12, by - 36, 3, 6, s.hair);
    px(ctx, x + 9, by - 36, 3, 6, s.hair);
  }

  // 6. Eyes oriented toward facing direction
  const eyeShift = actor.facing === 1 ? 2 : -2;
  px(ctx, x - 6 + eyeShift, by - 31, 4, 4, pal.outline);
  px(ctx, x + 2 + eyeShift, by - 31, 4, 4, pal.outline);
  // Crisp 2px pixel eye sparkle
  px(ctx, x - 6 + eyeShift, by - 31, 2, 2, "#FFFFFF");
  px(ctx, x + 2 + eyeShift, by - 31, 2, 2, "#FFFFFF");

  // 7. Signature Character Accessories
  if (s.accessory === "crown") {
    px(ctx, x - 8, by - 50, 16, 6, pal.outline);
    px(ctx, x - 6, by - 48, 12, 4, pal.approvalYellow);
    px(ctx, x - 2, by - 52, 4, 4, "#FFF5CC");
  } else if (s.accessory === "glasses") {
    px(ctx, x - 8 + eyeShift, by - 32, 16, 2, pal.accentBlue);
    px(ctx, x - 8 + eyeShift, by - 30, 2, 4, pal.accentBlue);
    px(ctx, x + 6 + eyeShift, by - 30, 2, 4, pal.accentBlue);
  } else if (s.accessory === "beret") {
    px(ctx, x - 14, by - 48, 26, 6, pal.outline);
    px(ctx, x - 12, by - 47, 22, 4, "#F6F1E7");
    px(ctx, x - 8, by - 50, 14, 3, "#EAE2D3");
  } else if (s.accessory === "headphones") {
    px(ctx, x - 12, by - 46, 24, 4, pal.accentBlue);
    px(ctx, x - 15, by - 36, 4, 10, pal.outline);
    px(ctx, x + 11, by - 36, 4, 10, pal.outline);
    px(ctx, x - 14, by - 34, 2, 6, pal.accentBlue);
    px(ctx, x + 12, by - 34, 2, 6, pal.accentBlue);
  } else if (s.accessory === "redStreak") {
    px(ctx, x, by - 46, 8, 6, pal.errorRed);
  } else if (s.accessory === "circlet") {
    px(ctx, x - 6, by - 45, 12, 3, pal.approvalYellow);
    px(ctx, x - 2, by - 47, 4, 2, "#FFF5CC");
  }

  // 8. Role-specific working action overlay
  if (isWorking) {
    drawRoleWorkingOverlay(
      ctx,
      actor,
      by,
      tick,
      pal.outline,
      pal.accentBlue,
      pal.approvalYellow
    );
  }

  // 9. Carrying handoff item while walking between stations
  if (actor.isWalking && actor.carryingIcon) {
    const ic =
      actor.carryingIcon === "idea"
        ? pal.approvalYellow
        : actor.carryingIcon === "script"
          ? "#F6F1E7"
          : pal.accentBlue;
    const cx = x + actor.facing * 14 - 5;
    px(ctx, cx, by - 24, 10, 12, pal.outline);
    px(ctx, cx + 2, by - 22, 6, 8, ic);
  }

  // 10. State Indicator Badges (Approval `!`, Done `✓`, Error `×`)
  drawStateBadge(
    ctx,
    x,
    by,
    actor.state,
    tick,
    pal.outline,
    pal.approvalYellow,
    pal.successGreen,
    pal.errorRed
  );
}

/** Compact high-contrast pixel nameplate with real-time state indicator dot */
export function drawCreativeNameplate(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  label: string,
  state: AgentState,
  slug: ChannelSlug,
  isSelected: boolean
) {
  const pal = OFFICE_PALETTES[slug];
  ctx.font = "bold 11px monospace";
  const textW = ctx.measureText(label).width;
  const dotSpace = 10;
  const boxW = Math.ceil(textW) + dotSpace + 10;
  const bx = Math.round(x - boxW / 2);
  const by = Math.round(y + 10);

  const dotColor =
    state === "waiting_approval"
      ? pal.approvalYellow
      : state === "on_fire" || state === "error"
        ? pal.errorRed
        : state === "working"
          ? pal.accentBlue
          : state === "done"
            ? pal.successGreen
            : pal.neutralMid;

  px(ctx, bx - 1, by - 1, boxW + 2, 16, pal.outline);
  px(
    ctx,
    bx,
    by,
    boxW,
    14,
    isSelected ? pal.approvalYellow : "rgba(30, 31, 36, 0.9)"
  );
  px(ctx, bx + 4, by + 4, 6, 6, dotColor);

  ctx.fillStyle = isSelected ? "#1E1F24" : "#F6F1E7";
  ctx.fillText(label, bx + dotSpace + 4, by + 11);
}

/** Crisp floating work stat popup for active `working` / `on_fire` actors */
export function drawCreativeFloatingStat(
  ctx: CanvasRenderingContext2D,
  stat: CreativeFloatingStat
) {
  const x = Math.round(stat.x);
  const y = Math.round(stat.y - stat.age * 28);
  const alpha = stat.age > 0.72 ? Math.max(0, 1 - (stat.age - 0.72) * 3.6) : 1;

  ctx.save();
  ctx.globalAlpha = alpha;

  px(ctx, x - 18, y - 9, 12, 12, "#1E1F24");
  px(ctx, x - 16, y - 7, 8, 8, stat.color);
  px(ctx, x - 14, y - 5, 3, 3, "#FFFFFF");

  ctx.font = "bold 13px monospace";
  ctx.fillStyle = "#1E1F24";
  ctx.fillText(stat.text, x - 3, y + 2);
  ctx.fillText(stat.text, x + 1, y + 2);
  ctx.fillText(stat.text, x - 1, y);
  ctx.fillText(stat.text, x - 1, y + 4);
  ctx.fillStyle = "#F6F1E7";
  ctx.fillText(stat.text, x - 1, y + 2);

  ctx.restore();
}
