import eslint from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import { tseslint } from "./packages/config/legacy-lint.mjs";
import keelUi from "./scripts/eslint-keel-ui.mjs";

export default tseslint.config(
  {
    ignores: [
      "**/coverage/**",
      "**/dist/**",
      "**/node_modules/**",
      "**/playwright-report/**",
      "**/test-results/**",
      "**/.wrangler/**",
      // Frozen review artifact; standalone replay checks live in its README.
      "e2e/carry-proposal/**",
      // These Git-ignored directories can change while independent CI flows run.
      ".tugling/local/**",
      ".tugling/checkouts/**",
      ".keel-local/**",
      ".npm-cache/**",
      ".pnpm-store/**",
      ".corepack/**",
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
      },
      parserOptions: {
        // Keep the project service and its compiler options identical on CI and locally.
        disallowAutomaticSingleRunInference: true,
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/no-unnecessary-condition": "off",
    },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}", "packages/ui/**/*.{ts,tsx}"],
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": [
        "warn",
        { allowConstantExport: true },
      ],
    },
  },
  {
    files: ["apps/web/src/**/*.tsx", "e2e/ui-catalogue/**/*.tsx"],
    plugins: { "keel-ui": keelUi },
    rules: {
      "keel-ui/shared-controls": "error",
      "keel-ui/no-inline-control-restyle": "error",
    },
  },
  {
    files: ["**/*.test.{ts,tsx}", "playwright.config.ts", "e2e/**/*.ts"],
    rules: {
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
    },
  },
  {
    files: ["**/*.{js,mjs,cjs}"],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      ...tseslint.configs.disableTypeChecked.languageOptions,
      globals: globals.node,
    },
  },
);
