import type { AgentId, AgentState } from "@/lib/studio-mock";

interface PixelCharacterProps {
  id: AgentId;
  state: AgentState;
  size?: number;
}

/**
 * Crisp 16x16 high-contrast pixel-art character avatar aligned with
 * creative-character-sprites.ts & Modern Isometric Creative Office tokens.
 */
export function PixelCharacterSprite({
  id,
  state,
  size = 44,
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
      {/* Subtle On-Fire pixel energy aura */}
      {isOnFire ? (
        <svg
          viewBox="0 0 16 16"
          width={size + 8}
          height={size + 8}
          shapeRendering="crispEdges"
          className="pixel-art absolute -top-2.5 left-1/2 -translate-x-1/2 pointer-events-none animate-pixel-fire"
          aria-hidden="true"
        >
          <rect x="3" y="3" width="2" height="3" fill="#C85A53" />
          <rect x="4" y="1" width="1" height="2" fill="#E6B84C" />
          <rect x="11" y="2" width="2" height="4" fill="#C85A53" />
          <rect x="11" y="1" width="1" height="2" fill="#E6B84C" />
          <rect x="7" y="0" width="2" height="3" fill="#E6953E" />
          <rect x="8" y="0" width="1" height="2" fill="#FFF2B2" />
        </svg>
      ) : null}

      {/* Character 16x16 Pixel Sprite */}
      <svg
        viewBox="0 0 16 16"
        width={size}
        height={size}
        shapeRendering="crispEdges"
        className="pixel-art drop-shadow-[0_2px_0_rgba(30,31,36,0.35)]"
        aria-hidden="true"
      >
        <rect x="4" y="14" width="8" height="2" fill="#1E1F24" opacity="0.28" />

        {id === "boss" ? (
          <>
            <rect x="5" y="1" width="1" height="1" fill="#E6B84C" />
            <rect x="7" y="0" width="2" height="2" fill="#E6B84C" />
            <rect x="10" y="1" width="1" height="1" fill="#E6B84C" />
            <rect x="5" y="2" width="6" height="1" fill="#C29B70" />
            <rect x="4" y="3" width="8" height="2" fill="#25262D" />
            <rect x="5" y="5" width="6" height="4" fill="#F7D3B0" />
            <rect x="6" y="6" width="1" height="1" fill="#1E1F24" />
            <rect x="9" y="6" width="1" height="1" fill="#1E1F24" />
            <rect x="4" y="9" width="8" height="4" fill="#2C3E57" />
            <rect x="7" y="9" width="2" height="4" fill="#F6F1E7" />
            <rect x="7" y="10" width="2" height="2" fill="#C85A53" />
            <rect x="5" y="13" width="2" height="2" fill="#1E2838" />
            <rect x="9" y="13" width="2" height="2" fill="#1E2838" />
          </>
        ) : null}

        {id === "nolan" ? (
          <>
            <rect x="4" y="2" width="8" height="3" fill="#EEF2F7" />
            <rect x="3" y="4" width="1" height="2" fill="#CBD4E1" />
            <rect x="12" y="4" width="1" height="2" fill="#CBD4E1" />
            <rect x="5" y="5" width="6" height="4" fill="#F7D3B0" />
            <rect x="5" y="6" width="6" height="1" fill="#4E7EA8" />
            <rect x="6" y="6" width="1" height="1" fill="#1E1F24" />
            <rect x="9" y="6" width="1" height="1" fill="#1E1F24" />
            <rect x="4" y="9" width="8" height="4" fill="#243040" />
            <rect x="7" y="9" width="2" height="4" fill="#4E7EA8" />
            <rect x="4" y="10" width="1" height="2" fill="#4E7EA8" />
            <rect x="11" y="10" width="1" height="2" fill="#4E7EA8" />
            <rect x="5" y="13" width="2" height="2" fill="#18202B" />
            <rect x="9" y="13" width="2" height="2" fill="#18202B" />
          </>
        ) : null}

        {id === "tifa" ? (
          <>
            <rect x="4" y="2" width="8" height="3" fill="#1E1D21" />
            <rect x="3" y="4" width="2" height="7" fill="#1E1D21" />
            <rect x="11" y="4" width="2" height="7" fill="#1E1D21" />
            <rect x="5" y="5" width="6" height="4" fill="#F9D8B8" />
            <rect x="6" y="6" width="1" height="1" fill="#1E1F24" />
            <rect x="9" y="6" width="1" height="1" fill="#1E1F24" />
            <rect x="5" y="9" width="6" height="2" fill="#F6F1E7" />
            <rect x="5" y="11" width="6" height="2" fill="#23252C" />
            <rect x="4" y="10" width="1" height="2" fill="#C85A53" />
            <rect x="11" y="10" width="1" height="2" fill="#C85A53" />
            <rect x="5" y="13" width="2" height="2" fill="#8F3631" />
            <rect x="9" y="13" width="2" height="2" fill="#8F3631" />
          </>
        ) : null}

        {id === "rohan" ? (
          <>
            <rect x="4" y="1" width="8" height="2" fill="#F6F1E7" />
            <rect x="3" y="2" width="2" height="1" fill="#EAE2D3" />
            <rect x="4" y="3" width="8" height="2" fill="#3C9C62" />
            <rect x="3" y="4" width="1" height="2" fill="#287446" />
            <rect x="5" y="5" width="6" height="4" fill="#F7D3B0" />
            <rect x="6" y="6" width="1" height="1" fill="#1E1F24" />
            <rect x="9" y="6" width="1" height="1" fill="#1E1F24" />
            <rect x="4" y="9" width="8" height="4" fill="#F6F1E7" />
            <rect x="6" y="9" width="4" height="2" fill="#4F9A6A" />
            <rect x="11" y="10" width="2" height="3" fill="#E6B84C" />
            <rect x="5" y="13" width="2" height="2" fill="#26533B" />
            <rect x="9" y="13" width="2" height="2" fill="#26533B" />
          </>
        ) : null}

        {id === "marika" ? (
          <>
            <rect x="4" y="2" width="8" height="3" fill="#EBC558" />
            <rect x="3" y="4" width="1" height="5" fill="#C99F36" />
            <rect x="12" y="4" width="1" height="5" fill="#C99F36" />
            <rect x="4" y="1" width="8" height="1" fill="#4E7EA8" />
            <rect x="2" y="5" width="2" height="3" fill="#2B2D34" />
            <rect x="12" y="5" width="2" height="3" fill="#2B2D34" />
            <rect x="3" y="6" width="1" height="1" fill="#4E7EA8" />
            <rect x="12" y="6" width="1" height="1" fill="#4E7EA8" />
            <rect x="5" y="5" width="6" height="4" fill="#F9D8B8" />
            <rect x="6" y="6" width="1" height="1" fill="#1E1F24" />
            <rect x="9" y="6" width="1" height="1" fill="#1E1F24" />
            <rect x="4" y="9" width="8" height="4" fill="#FBF7EE" />
            <rect x="6" y="9" width="4" height="4" fill="#E6B84C" />
            <rect x="5" y="13" width="2" height="2" fill="#8A6D34" />
            <rect x="9" y="13" width="2" height="2" fill="#8A6D34" />
          </>
        ) : null}

        {id === "ekko" ? (
          <>
            <rect x="4" y="2" width="8" height="3" fill="#F1F5F9" />
            <rect x="7" y="1" width="3" height="2" fill="#C85A53" />
            <rect x="5" y="5" width="6" height="4" fill="#D9A06C" />
            <rect x="6" y="6" width="1" height="1" fill="#1E1F24" />
            <rect x="9" y="6" width="1" height="1" fill="#1E1F24" />
            <rect x="4" y="9" width="8" height="1" fill="#C85A53" />
            <rect x="4" y="10" width="8" height="3" fill="#3A424E" />
            <rect x="6" y="10" width="4" height="3" fill="#E2E8F0" />
            <rect x="5" y="13" width="2" height="2" fill="#222730" />
            <rect x="9" y="13" width="2" height="2" fill="#222730" />
          </>
        ) : null}

        {id === "evelyn" ? (
          <>
            <rect x="4" y="2" width="8" height="3" fill="#2D1E32" />
            <rect x="3" y="4" width="2" height="7" fill="#2D1E32" />
            <rect x="11" y="4" width="2" height="7" fill="#2D1E32" />
            <rect x="6" y="2" width="4" height="1" fill="#E6B84C" />
            <rect x="5" y="5" width="6" height="4" fill="#FCE0C6" />
            <rect x="6" y="6" width="1" height="1" fill="#43285C" />
            <rect x="9" y="6" width="1" height="1" fill="#43285C" />
            <rect x="4" y="9" width="8" height="4" fill="#43285C" />
            <rect x="7" y="9" width="2" height="4" fill="#E6B84C" />
            <rect x="5" y="10" width="1" height="2" fill="#9E7BB5" />
            <rect x="10" y="10" width="1" height="2" fill="#9E7BB5" />
            <rect x="5" y="13" width="2" height="2" fill="#271738" />
            <rect x="9" y="13" width="2" height="2" fill="#271738" />
          </>
        ) : null}
      </svg>

      {/* State corner indicator aligned with design tokens */}
      {state === "waiting_approval" ? (
        <span
          className="absolute -top-1.5 -right-1.5 bg-[var(--ch-approval-yellow)] border border-[#1E1F24] px-1 py-0.5 ch-font-display text-[8px] leading-none text-[#1E1F24] animate-pixel-blink"
          aria-label="Menunggu persetujuan CEO"
        >
          !
        </span>
      ) : state === "error" ? (
        <span
          className="absolute -top-1.5 -right-1.5 bg-[var(--ch-error-red)] border border-[#1E1F24] px-1 py-0.5 ch-font-display text-[8px] leading-none text-[#F6F1E7]"
          aria-label="Terjadi error"
        >
          ×
        </span>
      ) : null}
    </div>
  );
}
