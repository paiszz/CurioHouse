import { LogoutButton } from "@/components/LogoutButton";

const ROSTER = [
  { id: 1, name: "Nolan", role: "Kepala Riset & Ide", badge: "#3da5d9" },
  { id: 2, name: "Tifa", role: "Penulis Naskah (3 Hook)", badge: "#e0533c" },
  { id: 3, name: "Rohan", role: "Sutradara Visual", badge: "#3fa35b" },
  { id: 4, name: "Marika", role: "Audio & SFX", badge: "#f7c948" },
  { id: 5, name: "Ekko", role: "Video Editor & Render", badge: "#d95b43" },
  { id: 6, name: "Evelyn", role: "Manajer Sosmed", badge: "#8b5cf6" },
];

export default function HomePage() {
  return (
    <main className="pixel-grid-bg min-h-dvh px-4 py-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] flex flex-col items-center justify-center">
      <section className="w-full max-w-2xl pixel-panel p-5 sm:p-6">
        <header className="pixel-panel-dark px-4 py-3 mb-5 flex flex-wrap items-center justify-between gap-3 text-[#fdf3dc]">
          <div>
            <p className="font-pixel text-xs text-[#f7c948]">
              CURIOHOUSE · LOBI CEO
            </p>
            <p className="text-xs text-[#f5e6c8]/85 mt-1">
              Gerbang PIN CEO aktif · Siap lanjut ke Langkah 1C (Kantor Pixel-Art)
            </p>
          </div>
          <LogoutButton />
        </header>

        <div className="mb-5 bg-[#f5e6c8] border-2 border-[#2b211a] p-3.5 text-sm text-[#2b211a]">
          <p className="font-semibold">
            Selamat datang kembali, Bos!
          </p>
          <p className="text-xs text-[#5b4636] mt-1 leading-relaxed">
            Sesi CEO kamu terlindungi cookie{" "}
            <code className="font-mono bg-[#fdf3dc] px-1 border border-[#2b211a]">
              HttpOnly
            </code>
            . Kanal aktif studio: <strong>Distriklol</strong> (Hybrid 2.5D) &amp;{" "}
            <strong>LunaVault</strong> (Documentary Collage).
          </p>
        </div>

        <h2 className="font-pixel text-[10px] text-[#2b211a] mb-3">
          ROSTER 6 KARYAWAN AI (SIAGA)
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {ROSTER.map((member) => (
            <div
              key={member.id}
              className="bg-[#fffaf0] border-2 border-[#2b211a] px-3 py-2.5 flex items-center gap-3 shadow-[2px_2px_0_#2b211a]"
            >
              <span
                className="w-7 h-7 border-2 border-[#2b211a] flex items-center justify-center font-pixel text-[10px] text-[#2b211a] shrink-0"
                style={{ backgroundColor: member.badge }}
              >
                {member.id}
              </span>
              <div className="min-w-0">
                <p className="font-pixel text-[10px] text-[#2b211a] truncate">
                  {member.name}
                </p>
                <p className="text-xs text-[#5b4636] truncate">{member.role}</p>
              </div>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
