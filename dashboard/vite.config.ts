import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const target = "http://localhost:8787";
// Dev proxy: keep in sync with assets.run_worker_first in wrangler.jsonc (every Worker route prefix; the SPA owns the rest).
const paths = ["/automations", "/events", "/chatgpt", "/emails", "/audiences", "/contacts", "/segments", "/topics", "/contact-properties", "/settings", "/logs", "/usage", "/broadcasts", "/templates", "/assets", "/suppressions", "/api-keys", "/webhooks", "/domains", "/stats", "/health", "/t/", "/u/", "/a/"];

export default defineConfig({
  root,
  plugins: [react(), tailwindcss()],
  // "_app" (not Vite's default "assets") so it never collides with the Worker's /assets API route.
  build: { outDir: "dist", emptyOutDir: true, assetsDir: "_app" },
  server: {
    proxy: Object.fromEntries(paths.map((p) => [p, { target, changeOrigin: true }])),
  },
});
