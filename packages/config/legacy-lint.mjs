// Temporary comparator for the native compiler rollout. Keep the old
// parser and its supported peer separate from every workspace tsc.
import { createRequire } from "node:module";
export { default as ts } from "typescript";
export { default as tseslint } from "typescript-eslint";

const local = createRequire(import.meta.url);
export const parser = createRequire(local.resolve("typescript-eslint"))(
  "@typescript-eslint/parser",
);
