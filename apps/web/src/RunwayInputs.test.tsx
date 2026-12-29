import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { prove } from "../../../scripts/test-support/prove";
import { Amount } from "./RunwayInputs";
import * as format from "./format";

it("keeps numeric amount displays intact and removes every formatter currency marker", ({
  task,
}) => {
  const display = (
    value: number | null,
    unit: "$" | "%" | "" = "$",
    optional = false,
  ) => {
    const markup = renderToStaticMarkup(
      <Amount
        label="Synthetic amount"
        value={value}
        unit={unit}
        optional={optional}
        set={() => {}}
      />,
    );
    const match = markup.match(/<input\b[^>]*\bvalue="([^"]*)"/u);
    assert.ok(match, "Amount must render its controlled numeric input");
    return match[1];
  };
  for (const [value, unit, expected] of [
    [123456, "$", "1,234.56"],
    [-123456, "$", "-1,234.56"],
    [100, "$", "1"],
    [0, "$", "0"],
    [1, "$", "0.01"],
    [125000, "%", "12.5"],
    [42, "", "42"],
  ] as const)
    expect(display(value, unit)).toBe(expected);
  expect(display(null, "$", true)).toBe("");
  expect(display(Infinity, "$", true)).toBe("");

  // The current formatter emits one currency marker. This deliberately repeats
  // markers at that boundary to challenge the display cleanup defensively;
  // it does not establish an externally controllable input or exploit.
  const formatter = vi
    .spyOn(format, "formatMoney")
    .mockReturnValue("$$1,234.56$");
  try {
    prove(
      { task },
      "A repeated formatter currency marker leaks into the numeric input",
      "Rendering Amount exercises the real display cleanup at its formatter boundary",
      { value: display(123456) },
      { value: "$1,234.56$" },
      (value) => assert.deepEqual(value, { value: "1,234.56" }),
    );
  } finally {
    formatter.mockRestore();
  }
});
