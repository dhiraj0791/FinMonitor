import { useState } from "react";
import { NavLink, Navigate, Outlet, useNavigate } from "react-router-dom";
import { AuthCards } from "../components/AuthCards";
import { Avatar } from "../components/Avatar";
import { NotificationsModal, useNotifications } from "../components/Notifications";
import { LoadingState } from "../components/ui";
import { useAuth } from "../hooks/useAuth";

const NAV = [
  ["/dashboard", "Dashboard"],
  ["/budgets", "Budgets"],
  ["/transactions", "Transactions"],
  ["/analytics", "Analytics"],
  ["/predictions", "Predictions"],
] as const;
// Shown only to reviewers. Hiding links is convenience; the server enforces the role (403).
const REVIEW_NAV = [
  ["/review/classification-feedback", "Review feedback"],
] as const;

/** Profile button pinned to the bottom of the sidebar; opens a small menu with Profile and Log out. */
function UserMenu({ name, logout, alerts, onNotifications }: {
  name: string; logout: () => void; alerts: number; onNotifications: () => void;
}) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const item = "block w-full rounded-md px-3 py-2 text-left text-sm text-slate-200 hover:bg-white/10";
  return (
    <div className="relative md:mt-auto md:p-2">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-slate-200 hover:bg-white/10"
      >
        <Avatar />
        <span className="truncate">{name}</span>
      </button>
      {open && (
        <div className="absolute top-full right-0 z-10 mt-1 w-44 rounded-lg border border-white/10 bg-slate-900 p-1 shadow-lg md:top-auto md:right-2 md:bottom-full md:left-2 md:mb-1 md:w-auto">
          <button className={item} onClick={() => { setOpen(false); navigate("/profile"); }}>Profile</button>
          <button className={`${item} flex items-center justify-between`} onClick={() => { setOpen(false); onNotifications(); }}>
            Notifications
            {alerts > 0 && <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-[11px] font-semibold text-white">{alerts > 9 ? "9+" : alerts}</span>}
          </button>
          <button className={item} onClick={logout}>Log out</button>
        </div>
      )}
    </div>
  );
}

/** Shell for authenticated pages; redirects to /login when there is no session. */
export function AppLayout() {
  const { user, loading, logout } = useAuth();
  const { exceeded, reload } = useNotifications();
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  if (loading) return <LoadingState />;
  if (!user) return <Navigate to="/login" replace />;
  const openNotifications = () => { reload(); setNotificationsOpen(true); };

  return (
    <div className="fixed inset-0 flex flex-col overflow-hidden md:flex-row">
      <aside className="flex shrink-0 flex-col bg-slate-950 md:h-full md:w-56">
        <div className="flex items-center gap-2 px-4 py-4 font-semibold tracking-tight text-white">
          <img src="/logo-1.png" alt="" className="h-8 w-8 rounded-md bg-white p-0.5" />
          FinMonitor
        </div>
        <nav className="flex gap-1 overflow-x-auto px-2 pb-2 md:flex-col">
          {[...NAV, ...(user.role === "reviewer" ? REVIEW_NAV : [])].map(([to, label]) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                `whitespace-nowrap rounded-md border-l-2 px-3 py-2 text-sm ${isActive ? "border-white bg-white/10 font-medium text-white" : "border-transparent text-slate-400 hover:bg-white/5 hover:text-white"}`
              }
            >
              {label}
            </NavLink>
          ))}
        </nav>
        <UserMenu name={user.name} logout={logout} alerts={exceeded.length} onNotifications={openNotifications} />
        <NotificationsModal open={notificationsOpen} onClose={() => setNotificationsOpen(false)} exceeded={exceeded} />
      </aside>
      <main className="min-h-0 min-w-0 flex-1 overflow-auto p-4 md:p-8">
        <Outlet />
      </main>
    </div>
  );
}

export function AuthLayout() {
  const { user, loading } = useAuth();
  if (loading) return <LoadingState />;
  if (user) return <Navigate to="/dashboard" replace />;
  return (
    <div className="fixed inset-0 bg-slate-100 p-3 md:p-8">
      <div className="flex h-full flex-col overflow-hidden rounded-3xl bg-white shadow-2xl md:flex-row">
        <section className="relative flex flex-col justify-center gap-6 overflow-hidden bg-slate-950 p-6 text-white md:w-[58%] md:justify-between md:p-12">
          <img
            src="/login.png"
            alt=""
            aria-hidden
            className="pointer-events-none absolute top-1/2 right-0 hidden aspect-square w-[58%] -translate-y-1/2 object-cover opacity-80 mix-blend-screen md:block [mask-image:linear-gradient(to_right,transparent,black_40%),linear-gradient(to_bottom,transparent,black_15%,black_85%,transparent)] [mask-composite:intersect]"
          />
          <AuthCards />
          <div className="relative flex items-center justify-center gap-3 md:justify-start">
            <img src="/logo-1.png" alt="" className="h-12 w-12 rounded-xl bg-white p-1.5" />
            <div>
              <p className="text-2xl font-semibold tracking-tight">FinMonitor</p>
              <p className="hidden text-[10px] tracking-[0.25em] text-slate-400 uppercase md:block">Personal finance monitoring &amp; analysis</p>
            </div>
          </div>
          <div className="relative z-10 hidden max-w-[42%] md:block lg:max-w-[40%]">
            <h2 className="text-3xl leading-tight font-bold xl:text-4xl tracking-tight">
              Smarter Money Decisions <span className="text-slate-400">with AI Insights</span>
            </h2>
            <p className="mt-5 leading-relaxed text-slate-400">
              Track, analyze and predict your spending with the power of Machine Learning.
            </p>
            <div className="mt-8 h-0.5 w-10 bg-white" />
          </div>
          <p className="relative z-10 hidden text-xs tracking-[0.2em] text-slate-400 uppercase md:block">
            Track · Analyze · Predict · Plan · Grow
          </p>
        </section>
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6 md:p-12">
          <div className="w-full max-w-md">
            <Outlet />
          </div>
        </div>
      </div>
    </div>
  );
}

/** Client-side guard for reviewer pages (UX only: the API answers 403 to non-reviewers anyway). */
export function RequireReviewer() {
  const { user } = useAuth();
  if (user?.role !== "reviewer") {
    return <p role="alert" className="text-sm text-slate-950">This page is only available to reviewers.</p>;
  }
  return <Outlet />;
}
