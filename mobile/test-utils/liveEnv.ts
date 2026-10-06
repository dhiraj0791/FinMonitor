/// <reference types="node" />
import { createHash } from "crypto";
import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";

/**
 * Live tests only: the throwaway backend started by scripts/live-backend.sh (which prints these).
 * The real backend folder is ../backend relative to mobile/.
 */
export const LIVE = {
  api: process.env.LIVE_API_URL,
  secret: process.env.LIVE_JWT_SECRET,
  userModelsDir: process.env.LIVE_USER_MODELS_DIR,
  uploadsDir: process.env.LIVE_UPLOADS_DIR,
  databaseUrl: process.env.LIVE_DATABASE_URL,
  backendDir: process.env.LIVE_BACKEND_DIR ?? path.resolve(__dirname, "../../backend"),
};
export const REAL_MODELS_DIR = path.resolve(__dirname, "../../backend/artifacts/budget_predictor");
const REAL_ARTIFACTS = path.resolve(__dirname, "../../backend/artifacts");

const BACKEND_DIR = path.resolve(__dirname, "../../backend");
export const REAL_DB = path.join(BACKEND_DIR, "finance.db");

const norm = (p: string) => { const r = path.resolve(p); return process.platform === "win32" ? r.toLowerCase() : r; };
const inside = (p: string, dir: string) => norm(p) === norm(dir) || norm(p).startsWith(norm(dir) + path.sep);
const sqlitePath = (url: string) => url.replace(/^sqlite:\/\/\/?/, "");

/** The DATABASE_URL configured in backend/.env, if any (the real app may use a non-default path). */
function configuredDb(): string | null {
  const env = path.join(BACKEND_DIR, ".env");
  if (!fs.existsSync(env)) return null;
  const m = fs.readFileSync(env, "utf8").match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/m);
  return m && m[1].startsWith("sqlite:") ? path.resolve(BACKEND_DIR, sqlitePath(m[1].replace(/^["']|["']$/g, ""))) : null;
}

/**
 * Everything unsafe about a live-test configuration (empty = safe). Tests must fail closed: a throwaway
 * server has to use its OWN database and USER_MODELS_DIR, never the real finance.db or backend/artifacts
 * (Phase 6: test runs wrote per-user models into the real artifacts folder).
 */
export function isolationProblems(env: { userModelsDir?: string; uploadsDir?: string; databaseUrl?: string }): string[] {
  const problems: string[] = [];
  if (!env.userModelsDir) problems.push("LIVE_USER_MODELS_DIR is not set");
  else if (inside(env.userModelsDir, REAL_ARTIFACTS)) problems.push(`LIVE_USER_MODELS_DIR (${env.userModelsDir}) is inside the real backend/artifacts`);
  // Profile photos are saved as <UPLOADS_DIR>/avatars/<user id>.*: a test user 1 would replace the real user 1's
  // photo (Phase 9: a probe did exactly that because the launcher did not isolate UPLOADS_DIR).
  if (!env.uploadsDir) problems.push("LIVE_UPLOADS_DIR is not set");
  else if (inside(path.resolve(BACKEND_DIR, env.uploadsDir), BACKEND_DIR)) problems.push(`LIVE_UPLOADS_DIR (${env.uploadsDir}) is inside backend/`);
  if (!env.databaseUrl) problems.push("LIVE_DATABASE_URL is not set");
  else if (!env.databaseUrl.startsWith("sqlite:///")) problems.push("LIVE_DATABASE_URL must be a throwaway sqlite:/// file");
  else {
    const db = path.resolve(BACKEND_DIR, sqlitePath(env.databaseUrl)); // relative = relative to the server's cwd (backend/)
    const real = configuredDb();
    if (inside(db, BACKEND_DIR)) problems.push(`LIVE_DATABASE_URL (${db}) points inside backend/ (the real finance.db lives there)`);
    if (real && norm(db) === norm(real)) problems.push(`LIVE_DATABASE_URL is the DATABASE_URL configured in backend/.env`);
  }
  return problems;
}

/** Called by every live suite before any request. */
export function assertIsolatedServer() {
  if (!LIVE.api) return;
  const problems = isolationProblems(LIVE);
  if (problems.length) {
    throw new Error(`Refusing to run live tests: ${problems.join("; ")}. Start the server with scripts/live-backend.sh.`);
  }
}

/** name -> sha256 of every file in a folder ({} if it doesn't exist). */
export function snapshot(dir: string): Record<string, string> {
  if (!fs.existsSync(dir)) return {};
  return Object.fromEntries(fs.readdirSync(dir).sort().map((f) =>
    [f, createHash("sha256").update(fs.readFileSync(path.join(dir, f))).digest("hex")]));
}

/** `python -m app.manage <args>` against the THROWAWAY database only (e.g. set-role, audit). */
export function manage(...args: string[]): string {
  if (!LIVE.databaseUrl?.startsWith("sqlite:///") || !LIVE.secret) throw new Error("LIVE_DATABASE_URL / LIVE_JWT_SECRET not set");
  const win = path.join(LIVE.backendDir, ".venv", "Scripts", "python.exe");
  const py = fs.existsSync(win) ? win : path.join(LIVE.backendDir, ".venv", "bin", "python");
  return execFileSync(py, ["-m", "app.manage", ...args], {
    cwd: LIVE.backendDir, encoding: "utf8",
    env: { ...process.env, DATABASE_URL: LIVE.databaseUrl, SECRET_KEY: LIVE.secret, USER_MODELS_DIR: LIVE.userModelsDir ?? "" },
  });
}
