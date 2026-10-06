import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

// Security headers for the built app (`npm run preview`, and the reference for any production
// web server). Recharts sets inline style attributes, hence style-src 'unsafe-inline'; scripts
// are only ever loaded from our own origin.
function securityHeaders(apiUrl: string) {
  return {
    "Content-Security-Policy": [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      `connect-src 'self' ${apiUrl}`,
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "VITE_");
  const apiUrl = env.VITE_API_URL ?? "http://localhost:8000";
  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      // The dev server must never hand out secrets, databases or model files, even by /@fs paths.
      fs: { deny: [".env", ".env.*", "*.{crt,pem,key}", "**/*.db", "**/*.db-*", "**/*.sqlite", "**/*.joblib"] },
    },
    preview: { port: 4173, headers: securityHeaders(apiUrl) },
    build: { sourcemap: false },
  };
});
