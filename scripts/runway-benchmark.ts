import {
  calendar,
  examplePlan,
  market,
  runwaySource,
} from "../packages/domain/src/runway";
import assert from "node:assert/strict";
const empty = runwaySource.parse({
  baseline: null,
  observed: null,
  recorded: null,
  revision: null,
  annual: null,
  planId: null,
  reserve: null,
  assets: [],
  debts: [],
  problems: [],
});
const p = examplePlan(empty),
  paths = 300000;
const { start, at90, at95, rankInterval } = market(
  p,
  calendar(empty, p).months,
  paths,
  false,
);
const inceptionBand = rankInterval("start"),
  transitionBand = rankInterval("remaining");
console.log({
  paths,
  seed: p.seed,
  start,
  at90,
  at95,
  inceptionBand,
  transitionBand,
});
for (const v of inceptionBand) assert.ok(Math.abs(v - 295000000) < 1500000);
for (const v of transitionBand) assert.ok(Math.abs(v - 289000000) < 1500000);
assert.ok(
  Math.abs(start - 295000000) < 1500000 && Math.abs(at95 - 289000000) < 1500000,
);
