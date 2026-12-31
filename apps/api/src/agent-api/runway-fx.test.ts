import { expect, it } from "vitest";
import { prove } from "../../../../scripts/test-support/prove";
import { ecbRates } from "./runway-fx";
it("crosses one validated daily euro table into fixed dollar quotes", ({
  task,
}) => {
  const xml =
    "<Cube time='2026-01-02'><Cube currency='USD' rate='1.2'/><Cube currency='JPY' rate='180'/></Cube>";
  const result = ecbRates(xml);
  prove(
    { task },
    "A euro quote is mislabeled as yen per dollar",
    "The public table must divide by the same-day dollar price",
    result.rates.JPY,
    180000000,
    (v) => {
      expect(v).toBe(150000000);
    },
  );
  expect(result.rates.EUR).toBe(833333);
  for (const broken of [
    xml + xml,
    xml.replace("USD", "EUR"),
    xml.replace("1.2", "0"),
    xml.replace("180", "NaN"),
    xml.replace("01-02", "02-31"),
    xml.replace("JPY", "USD"),
  ])
    expect(() => ecbRates(broken)).toThrow();
});
