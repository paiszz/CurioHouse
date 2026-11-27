import { CeoPinLogin } from "@/components/CeoPinLogin";

export default function LoginPage() {
  return (
    <main
      data-channel="distriklol"
      className="ch-studio-shell bg-[var(--ch-bg-charcoal)] min-h-dvh flex flex-col items-center justify-center px-4 py-8 pb-[max(2rem,env(safe-area-inset-bottom))]"
    >
      <CeoPinLogin />
    </main>
  );
}
