import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/node_modules/**", "**/.next/**", "**/next-env.d.ts"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", ignoreRestSiblings: true }],
    },
  },
  {
    // Standalone Node scripts (no DOM, no bundler).
    files: ["scripts/**/*.mjs", "scripts/**/*.mts", "apps/web/perf/**/*.mjs"],
    languageOptions: {
      // The benchmark's page.evaluate callbacks run in the browser, hence the DOM names.
      globals: { process: "readonly", console: "readonly", URL: "readonly", Buffer: "readonly", fetch: "readonly", window: "readonly", document: "readonly", performance: "readonly", PerformanceObserver: "readonly", requestAnimationFrame: "readonly" },
    },
  },
  {
    // Raw database connections exist only inside packages/db. Everything else
    // goes through withTenant / withUser / withGlobal.
    files: ["apps/**/*.{ts,tsx}", "packages/core/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [{ name: "pg", message: "Use withTenant/withUser/withGlobal from @wos/db." }],
          patterns: [{ group: ["@wos/db/src/*", "**/db/src/client*"], message: "Use the @wos/db entry point." }],
        },
      ],
    },
  },
);
