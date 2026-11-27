import { defineConfig } from "tsup";
// Dual output: ESM for the Vite app, CJS for the Nest apps (compiled by tsc to CommonJS).
export default defineConfig({ entry: ["src/index.ts"], format: ["esm", "cjs"], dts: true, clean: true, sourcemap: true, target: "node22" });
