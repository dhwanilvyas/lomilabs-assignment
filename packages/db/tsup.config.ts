import { defineConfig } from "tsup";
export default defineConfig([
  {
    entry: ["src/index.ts"],
    format: ["esm", "cjs"],
    dts: true,
    clean: true,
    sourcemap: true,
    target: "node22",
    external: ["@prisma/client", "@lomi/core"],
  },
  {
    entry: ["src/seed.ts"],
    format: ["esm"],
    sourcemap: true,
    target: "node22",
    external: ["@prisma/client", "@lomi/core"],
  },
]);
