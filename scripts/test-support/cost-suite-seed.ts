import { rmSync } from "node:fs";
import { afterAll, beforeAll } from "vitest";
import { allocateCostDirectory, prepareCostDatabaseSeed } from "./d1-cost";

// Hosted and full local runs provide a sealed seed. A focused suite can
// prepare one privately. Never rebuild a missing or invalid supplied seed.
export function costSuiteSeed() {
  const supplied = process.env.KEEL_TEST_D1_SEED;
  let owned: string | undefined;
  beforeAll(async () => {
    if (supplied !== undefined) return;
    owned = allocateCostDirectory().directory;
    await prepareCostDatabaseSeed(owned);
  }, 60_000);
  afterAll(() => {
    if (owned) rmSync(owned, { recursive: true, force: true });
  });
  return () => {
    const seed = supplied ?? owned;
    if (!seed) throw new Error("Missing suite D1 seed");
    return seed;
  };
}
