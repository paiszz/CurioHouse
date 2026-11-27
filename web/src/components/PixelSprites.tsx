import type { AgentId, AgentState } from "@/lib/studio-mock";

interface PixelCharacterProps {
  id: AgentId;
  state: AgentState;
  size?: number;
}

/**
 * Hand-crafted 16x16 Kairosoft-style pixel-art character sprites
 * matching every character's exact visual identity in docs/PRD.md.
 */
export function PixelCharacterSprite({
  id,
  state,
  size = 48,
}: PixelCharacterProps) {
  const isWorking = state === "working" || state === "on_fire";
  const isOnFire = state === "on_fire";

  return (
    <div
      className={`relative inline-flex items-center justify-center select-none ${
        isWorking ? "animate-pixel-work" : "animate-pixel-idle"
      }`}
      style={{ width: size, height: size }}
    >
      {/* On-Fire Pixel Aura */}
      {isOnFire ? (
        <svg
          viewBox="0 0 16 16"
          width={size + 12}
          height={size + 12}
          shapeRendering="crispEdges"
          className="pixel-art absolute -top-3 left-1/2 -translate-x-1/2 pointer-events-none animate-pixel-fire"
          aria-hidden="true"
        >
          <rect x="3" y="3" width="2" height="3" fill="#ff5a1f" />
          <rect x="4" y="1" width="1" height="2" fill="#ffd43b" />
          <rect x="11" y="2" width="2" height="4" fill="#ff5a1f" />
          <rect x="11" y="1" width="1" height="2" fill="#ffd43b" />
          <rect x="7" y="0" width="2" height="3" fill="#ff8c1a" />
          <rect x="8" y="0" width="1" height="2" fill="#fff3a1" />
        </svg>
      ) : null}

      {/* Character 16x16 Pixel Sprite */}
      <svg
        viewBox="0 0 16 16"
        width={size}
        height={size}
        shapeRendering="crispEdges"
        className="pixel-art drop-shadow-[2px_2px_0_rgba(43,33,26,0.65)]"
        aria-hidden="true"
      >
        {/* Ground shadow */}
        <rect x="4" y="14" width="8" height="2" fill="#2b211a" opacity="0.35" />

        {id === "boss" ? (
          <>
            {/* Gold CEO Crown / Pin */}
            <rect x="5" y="1" width="1" height="1" fill="#f7c948" />
            <rect x="7" y="0" width="2" height="2" fill="#f7c948" />
            <rect x="10" y="1" width="1" height="1" fill="#f7c948" />
            <rect x="5" y="2" width="6" height="1" fill="#d99b1e" />
            {/* Hair */}
            <rect x="4" y="3" width="8" height="2" fill="#2b211a" />
            {/* Face */}
            <rect x="5" y="5" width="6" height="4" fill="#ffdbb5" />
            <rect x="6" y="6" width="1" height="1" fill="#2b211a" />
            <rect x="9" y="6" width="1" height="1" fill="#2b211a" />
            {/* Navy Suit + Red Tie */}
            <rect x="4" y="9" width="8" height="4" fill="#263859" />
            <rect x="7" y="9" width="2" height="4" fill="#fdf3dc" />
            <rect x="7" y="10" width="2" height="2" fill="#e0533c" />
            {/* Legs */}
            <rect x="5" y="13" width="2" height="2" fill="#17223b" />
            <rect x="9" y="13" width="2" height="2" fill="#17223b" />
          </>
        ) : null}

        {id === "nolan" ? (
          <>
            {/* White hair (Kepala Riset & Ide) */}
            <rect x="4" y="2" width="8" height="3" fill="#eef3f8" />
            <rect x="3" y="4" width="1" height="2" fill="#d4dee8" />
            <rect x="12" y="4" width="1" height="2" fill="#d4dee8" />
            {/* Face */}
            <rect x="5" y="5" width="6" height="4" fill="#ffdbb5" />
            <rect x="6" y="6" width="1" height="1" fill="#1f2937" />
            <rect x="9" y="6" width="1" height="1" fill="#1f2937" />
            {/* Dark coat with blue accent */}
            <rect x="4" y="9" width="8" height="4" fill="#1e293b" />
            <rect x="7" y="9" width="2" height="4" fill="#3da5d9" />
            <rect x="4" y="10" width="1" height="2" fill="#3da5d9" />
            <rect x="11" y="10" width="1" height="2" fill="#3da5d9" />
            {/* Legs */}
            <rect x="5" y="13" width="2" height="2" fill="#0f172a" />
            <rect x="9" y="13" width="2" height="2" fill="#0f172a" />
          </>
        ) : null}

        {id === "tifa" ? (
          <>
            {/* Long black hair (Penulis Naskah) */}
            <rect x="4" y="2" width="8" height="3" fill="#1c1917" />
            <rect x="3" y="4" width="2" height="7" fill="#1c1917" />
            <rect x="11" y="4" width="2" height="7" fill="#1c1917" />
            {/* Face */}
            <rect x="5" y="5" width="6" height="4" fill="#ffdbb5" />
            <rect x="6" y="6" width="1" height="1" fill="#7f1d1d" />
            <rect x="9" y="6" width="1" height="1" fill="#7f1d1d" />
            {/* White top + black skirt/suspenders */}
            <rect x="5" y="9" width="6" height="2" fill="#ffffff" />
            <rect x="5" y="11" width="6" height="2" fill="#1c1917" />
            <rect x="4" y="10" width="1" height="2" fill="#b91c1c" />
            <rect x="11" y="10" width="1" height="2" fill="#b91c1c" />
            {/* Boots */}
            <rect x="5" y="13" width="2" height="2" fill="#991b1b" />
            <rect x="9" y="13" width="2" height="2" fill="#991b1b" />
          </>
        ) : null}

        {id === "rohan" ? (
          <>
            {/* Artist beret + Green hair (Sutradara Visual) */}
            <rect x="4" y="1" width="8" height="2" fill="#f5e6c8" />
            <rect x="3" y="2" width="2" height="1" fill="#d6c29f" />
            <rect x="4" y="3" width="8" height="2" fill="#2eab57" />
            <rect x="3" y="4" width="1" height="2" fill="#228642" />
            {/* Face */}
            <rect x="5" y="5" width="6" height="4" fill="#ffdbb5" />
            <rect x="6" y="6" width="1" height="1" fill="#14532d" />
            <rect x="9" y="6" width="1" height="1" fill="#14532d" />
            {/* Rohan-inspired white/green cropped jacket + sketchbook */}
            <rect x="4" y="9" width="8" height="4" fill="#f8fafc" />
            <rect x="6" y="9" width="4" height="2" fill="#2eab57" />
            <rect x="11" y="10" width="2" height="3" fill="#f7c948" />
            {/* Legs */}
            <rect x="5" y="13" width="2" height="2" fill="#166534" />
            <rect x="9" y="13" width="2" height="2" fill="#166534" />
          </>
        ) : null}

        {id === "marika" ? (
          <>
            {/* Large Headphones + Blonde hair (Audio & SFX) */}
            <rect x="4" y="2" width="8" height="3" fill="#f7d154" />
            <rect x="3" y="4" width="1" height="5" fill="#e5b832" />
            <rect x="12" y="4" width="1" height="5" fill="#e5b832" />
            {/* Headphones */}
            <rect x="4" y="1" width="8" height="1" fill="#3da5d9" />
            <rect x="2" y="5" width="2" height="3" fill="#2b211a" />
            <rect x="12" y="5" width="2" height="3" fill="#2b211a" />
            <rect x="3" y="6" width="1" height="1" fill="#3da5d9" />
            <rect x="12" y="6" width="1" height="1" fill="#3da5d9" />
            {/* Face */}
            <rect x="5" y="5" width="6" height="4" fill="#ffdbb5" />
            <rect x="6" y="6" width="1" height="1" fill="#2b211a" />
            <rect x="9" y="6" width="1" height="1" fill="#2b211a" />
            {/* White-Gold outfit */}
            <rect x="4" y="9" width="8" height="4" fill="#fffdf5" />
            <rect x="6" y="9" width="4" height="4" fill="#f7c948" />
            {/* Legs */}
            <rect x="5" y="13" width="2" height="2" fill="#b4831b" />
            <rect x="9" y="13" width="2" height="2" fill="#b4831b" />
          </>
        ) : null}

        {id === "ekko" ? (
          <>
            {/* White hair with red accent (Video Editor & Rendering) */}
            <rect x="4" y="2" width="8" height="3" fill="#f1f5f9" />
            <rect x="7" y="1" width="3" height="2" fill="#e0533c" />
            {/* Face */}
            <rect x="5" y="5" width="6" height="4" fill="#d9a06c" />
            <rect x="6" y="6" width="1" height="1" fill="#1e1b18" />
            <rect x="9" y="6" width="1" height="1" fill="#1e1b18" />
            {/* Streetwear jacket + red scarf */}
            <rect x="4" y="9" width="8" height="1" fill="#e0533c" />
            <rect x="4" y="10" width="8" height="3" fill="#334155" />
            <rect x="6" y="10" width="4" height="3" fill="#e2e8f0" />
            {/* Boots */}
            <rect x="5" y="13" width="2" height="2" fill="#1e293b" />
            <rect x="9" y="13" width="2" height="2" fill="#1e293b" />
          </>
        ) : null}

        {id === "evelyn" ? (
          <>
            {/* Evelyn (Baldur's Gate mod inspired: dark wavy hair, gothic violet/gold outfit) */}
            <rect x="4" y="2" width="8" height="3" fill="#2d1b2e" />
            <rect x="3" y="4" width="2" height="7" fill="#2d1b2e" />
            <rect x="11" y="4" width="2" height="7" fill="#2d1b2e" />
            <rect x="6" y="2" width="4" height="1" fill="#f7c948" />
            {/* Face */}
            <rect x="5" y="5" width="6" height="4" fill="#ffe4cc" />
            <rect x="6" y="6" width="1" height="1" fill="#7c3aed" />
            <rect x="9" y="6" width="1" height="1" fill="#7c3aed" />
            {/* Dark violet & gold bodice */}
            <rect x="4" y="9" width="8" height="4" fill="#3b1d5a" />
            <rect x="7" y="9" width="2" height="4" fill="#f7c948" />
            <rect x="5" y="10" width="1" height="2" fill="#c084fc" />
            <rect x="10" y="10" width="1" height="2" fill="#c084fc" />
            {/* Boots */}
            <rect x="5" y="13" width="2" height="2" fill="#1f102e" />
            <rect x="9" y="13" width="2" height="2" fill="#1f102e" />
          </>
        ) : null}
      </svg>

      {/* Boss yellow blinking ! alert */}
      {id === "boss" && state === "waiting_approval" ? (
        <span
          className="absolute -top-3.5 -right-1 bg-[#f7c948] border-2 border-[#2b211a] px-1.5 py-0.5 font-pixel text-[10px] text-[#2b211a] shadow-[2px_2px_0_#2b211a] animate-pixel-blink"
          aria-label="Menunggu persetujuan CEO"
        >
          !
        </span>
      ) : null}
    </div>
  );
}
