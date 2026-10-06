import type { ReactNode } from "react";

/** Four floating glass cards laid over the login image. Decorative only; sized to the image box. */
const tilt = "[transform:perspective(900px)_rotateX(10deg)_rotateY(-16deg)_rotateZ(2deg)]";

function Card({ className, delay, children }: { className: string; delay: string; children: ReactNode }) {
  return (
    <div className={`animate-float absolute ${className}`} style={{ animationDelay: delay }}>
      <div className={`${tilt} rounded-2xl border border-white/15 bg-slate-900/60 p-[6%] text-[0.7rem] shadow-2xl backdrop-blur-md`}>{children}</div>
    </div>
  );
}

const Tile = ({ children }: { children: ReactNode }) => (
  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-white/15 text-white">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">{children}</svg>
  </span>
);

const SEGMENTS = [
  { label: "Needs", pct: 50, color: "#fff" },
  { label: "Wants", pct: 30, color: "#94a3b8" },
  { label: "Savings", pct: 20, color: "#475569" },
];

export function AuthCards() {
  let offset = 0;
  return (
    <div aria-hidden className="pointer-events-none absolute top-1/2 right-0 hidden aspect-square w-[58%] -translate-y-1/2 md:block">
      <Card className="top-[14%] left-[12%] w-[34%]" delay="0s">
        <div className="flex items-start justify-between gap-1">
          <p className="text-slate-300">Total Spending</p>
          <Tile><path d="M6 20v-6M12 20V6M18 20v-10" /></Tile>
        </div>
        <p className="mt-1 text-lg font-semibold text-white">₹24,560</p>
        <p className="text-emerald-300">↑ 12%</p>
      </Card>

      <Card className="top-[24%] right-[4%] w-[42%]" delay="-2s">
        <div className="flex items-center justify-between">
          <p className="font-semibold text-white">Budget</p>
          <span className="rounded bg-white/15 px-1.5 text-white">···</span>
        </div>
        <div className="mt-2 flex items-center gap-2">
          <svg viewBox="0 0 36 36" className="h-12 w-12 shrink-0 -rotate-90">
            {SEGMENTS.map((s) => {
              const len = (s.pct / 100) * 87.96;
              const el = <circle key={s.label} cx="18" cy="18" r="14" fill="none" stroke={s.color} strokeWidth="6" strokeDasharray={`${len} 87.96`} strokeDashoffset={-offset} />;
              offset += len;
              return el;
            })}
          </svg>
          <ul className="flex-1 space-y-0.5 text-slate-200">
            {SEGMENTS.map((s) => (
              <li key={s.label} className="flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: s.color }} />
                <span className="flex-1">{s.label}</span>
                <span>{s.pct}%</span>
              </li>
            ))}
          </ul>
        </div>
      </Card>

      <Card className="top-[56%] left-[4%] w-[30%]" delay="-4s">
        <div className="flex items-start justify-between gap-1">
          <p className="text-slate-300">Savings</p>
          <Tile><ellipse cx="12" cy="6" rx="7" ry="3" /><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" /></Tile>
        </div>
        <p className="mt-1 text-lg font-semibold text-white">₹8,320</p>
        <p className="text-emerald-300">↑ 18%</p>
      </Card>

      <Card className="top-[62%] right-[6%] w-[40%]" delay="-1s">
        <div className="flex items-center justify-between">
          <p className="font-semibold text-white">Prediction</p>
          <Tile><path d="m3 17 6-6 4 4 8-8M15 7h6v6" /></Tile>
        </div>
        <div className="mt-2 flex h-10 items-end gap-1.5">
          {[40, 58, 78, 52, 92].map((h, i) => (
            <span key={i} className="animate-grow w-full origin-bottom rounded-sm bg-white/60" style={{ height: `${h}%`, animationDelay: `${i * 0.15}s` }} />
          ))}
        </div>
      </Card>
    </div>
  );
}
