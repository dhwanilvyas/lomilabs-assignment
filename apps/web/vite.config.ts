import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  server: {
    port: 5173,
    // dev: same-origin /api like production nginx, so the app never needs CORS locally
    proxy: { "/api": { target: process.env.API_PROXY_TARGET ?? "http://localhost:3000", rewrite: (p) => p.replace(/^\/api/, "") } },
  },
  build: {
    rollupOptions: {
      output: {
        // pdf.js ships its worker as .mjs; many static hosts serve .mjs with a
        // non-JS MIME type, which browsers refuse for module workers.
        assetFileNames: (info) =>
          info.names?.some((n) => n.endsWith(".mjs")) ? "assets/[name]-[hash].js" : "assets/[name]-[hash][extname]",
      },
    },
  },
  test: { environment: "jsdom" },
});
