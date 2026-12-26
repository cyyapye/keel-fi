// Keep the native API in this workspace while the root linter still
// requires the older compiler as a peer. Do not shadow the root tsc.
export * from "typescript/ast";
export { API, JsxEmit, Symbol } from "typescript/sync";
