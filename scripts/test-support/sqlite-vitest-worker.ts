import { inject } from "vitest";
import type { SqliteFixtureSnapshot } from "./sqlite-snapshot";

declare module "vitest" {
  interface ProvidedContext {
    keelSqliteFixtureSnapshot: SqliteFixtureSnapshot | null;
  }
}

// Provisioning validates the snapshot once. Each reader validates its own
// copy before use. Unrelated test isolates need no SQLite or schema imports.
const snapshot = inject("keelSqliteFixtureSnapshot");
if (snapshot !== null) {
  Object.freeze(snapshot.keys);
  Object.freeze(snapshot);
}
Object.defineProperty(globalThis, "keelSqliteFixtureSnapshot", {
  value: snapshot,
  configurable: true,
});
