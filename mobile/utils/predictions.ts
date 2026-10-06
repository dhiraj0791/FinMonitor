import { TOTAL_CATEGORY, type Prediction } from "@/types/api";

/** One stored generation run: its rows share created_at. Every amount is a stored server value. */
export interface Run {
  createdAt: string; month: number; year: number; modelName: string; modelVersion: string;
  categories: Prediction[]; total: number | null;
}

/** The newest run from GET /api/predictions?limit=22 (newest run first; a run has at most 11 rows). */
export function latestRun(rows: Prediction[]): Run | null {
  if (!rows.length) return null;
  const createdAt = rows[0].created_at;
  const run = rows.filter((r) => r.created_at === createdAt);
  return {
    createdAt, month: rows[0].prediction_month, year: rows[0].prediction_year,
    modelName: rows[0].model_name, modelVersion: rows[0].model_version,
    categories: run.filter((r) => r.category !== TOTAL_CATEGORY),
    total: run.find((r) => r.category === TOTAL_CATEGORY)?.predicted_amount ?? null,
  };
}

