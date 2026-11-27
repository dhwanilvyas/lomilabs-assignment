import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/.next/**", "**/node_modules/**", "**/next-env.d.ts", "**/*.config.*"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
  {
    // Nest resolves constructor dependencies from emitted decorator metadata,
    // which needs injected classes imported as values. Converting them to
    // `import type` (this rule's autofix) silently breaks DI at runtime.
    files: ["apps/api/**", "apps/worker/**", "packages/nest-common/**"],
    rules: { "@typescript-eslint/consistent-type-imports": "off" },
  },
);
