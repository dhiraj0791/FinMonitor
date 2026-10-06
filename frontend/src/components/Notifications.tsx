import { useLocation } from "react-router-dom";
import { useApi } from "../hooks/useApi";
import { api } from "../services/api";
import type { BudgetCategoryStatus } from "../types";
import { formatMoney } from "../utils/format";
import { Modal } from "./ui";

/**
 * Notifications: the categories whose spending this month is over their budget. Re-checked on every page
 * change and whenever `reload` is called (the menu item calls it when opened).
 */
export function useNotifications() {
  const now = new Date();
  const { pathname } = useLocation();
  const { data, reload } = useApi(() => api.budgets.status({ month: now.getMonth() + 1, year: now.getFullYear() }), [pathname]);
  const exceeded: BudgetCategoryStatus[] = (data?.categories ?? []).filter((c) => c.status === "exceeded");
  return { exceeded, reload };
}

/** The popup listing the exceeded budgets. */
export function NotificationsModal({ open, onClose, exceeded }: { open: boolean; onClose: () => void; exceeded: BudgetCategoryStatus[] }) {
  return (
    <Modal open={open} title="Notifications" onClose={onClose}>
      {exceeded.length === 0 ? (
        <p className="text-sm text-slate-500">No notifications. Every category is within its budget this month.</p>
      ) : (
        <ul className="space-y-2">
          {exceeded.map((c) => (
            <li key={c.category} className="rounded-md border border-red-200 bg-red-50 p-3 text-sm">
              <p className="font-medium text-red-800">{c.category} budget exceeded</p>
              <p className="text-red-700">
                Spent {formatMoney(c.spent)} of {formatMoney(c.budget)} ({Math.round(c.utilization_percentage)}% used), over by {formatMoney(c.variance)}.
              </p>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
