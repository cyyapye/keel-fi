import eslint from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import parser from "@babel/eslint-parser";
import keelUi from "./scripts/eslint-keel-ui.mjs";

export default [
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
  // TypeScript enforces these core diagnostics. Oxlint owns the TypeScript
  // variant of no-unused-vars and the other syntax and typed rules.
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    languageOptions: {
      parser,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: {
          babelrc: false,
          configFile: false,
          parserOpts: { plugins: ["typescript"] },
        },
      },
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      "constructor-super": "off",
      "getter-return": "off",
      "no-class-assign": "off",
      "no-const-assign": "off",
      "no-dupe-args": "off",
      "no-dupe-class-members": "off",
      "no-dupe-keys": "off",
      "no-func-assign": "off",
      "no-import-assign": "off",
      "no-new-native-nonconstructor": "off",
      "no-obj-calls": "off",
      "no-redeclare": "off",
      "no-setter-return": "off",
      "no-this-before-super": "off",
      "no-undef": "off",
      "no-unreachable": "off",
      "no-unsafe-negation": "off",
      "no-unused-vars": "off",
      "no-with": "off",
      "no-var": "error",
      "prefer-const": "error",
      "prefer-rest-params": "error",
      "prefer-spread": "error",
    },
  },
  {
    files: ["**/*.tsx"],
    languageOptions: {
      parserOptions: {
        babelOptions: { parserOpts: { plugins: ["typescript", "jsx"] } },
      },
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
    files: ["**/*.{js,mjs,cjs}"],
    languageOptions: { globals: globals.node },
    rules: { "no-unused-vars": "off" },
  },
];
