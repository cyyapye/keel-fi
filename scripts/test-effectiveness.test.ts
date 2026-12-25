import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { verifyControls } from "./test-effectiveness";
import { prove } from "./test-support/prove";

it("rejects a surviving control, a wrong clean result and an unrelated error", ({
  task,
}) => {
  const owner = { task: { meta: {} } };
  const challenge = (check: (v: number) => void) =>
    prove<number>(
      owner,
      "A changed amount loses its sign",
      "The unit calculation owns signed values",
      -5,
      5,
      check,
    );
  expect(() => challenge(() => {})).toThrow("Surviving counterexample");
  expect(() =>
    challenge((v) => {
      expect(v).toBe(5);
    }),
  ).toThrow();
  expect(() =>
    challenge((v) => {
      if (v > 0) throw new Error("unrelated setup error");
    }),
  ).toThrow("unrelated setup error");
  expect(() =>
    challenge((v) => {
      if (v > 0) expect(10).toBe(11);
    }),
  ).toThrow();
  expect(owner.task.meta).toEqual({});
  challenge((v) => {
    expect(v).toBe(-5);
  });
  prove(
    { task },
    "A control is recorded before both outcomes are checked",
    "Only a synchronous assertion on the fault itself may qualify",
    owner.task.meta,
    {},
    (v) => {
      expect(v).toEqual({
        keelControl: JSON.stringify([
          "A changed amount loses its sign",
          "The unit calculation owns signed values",
        ]),
      });
    },
  );
});

it("checks each executing registration on changed lines and each new identity", ({
  task,
}) => {
  const file = import.meta.filename;
  const path = "scripts/test-effectiveness.test.ts";
  const lines = readFileSync(file, "utf8").split("\n");
  const locations = lines.flatMap((line, i) =>
    line.startsWith("it(") ? [i + 1] : [],
  );
  const cases = [
    {
      line: locations[0],
      name: "a",
      control: JSON.stringify([
        "distinct first control",
        "the native runner resolves it",
      ]),
    },
    { line: locations[1], name: "b", control: undefined },
  ];
  const original = process.env.KEEL_TEST_CHANGES;
  const sha = process.env.GITHUB_SHA ?? "local";
  function check(
    edits: number[][],
    ids: string[] = [],
    replacements: string[] = [],
  ) {
    process.env.KEEL_TEST_CHANGES = JSON.stringify({
      sha,
      files: { [path]: edits },
      cases: ids,
      replacements,
    });
    try {
      verifyControls(new Map([[file, cases]]));
      return "accepted";
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes(path + " :: b"))
        throw error;
      return "missing b";
    }
  }
  try {
    const a = locations[0]! + 1,
      b = locations[1]! + 1;
    expect(check([[a, a]])).toBe("accepted");
    const kept = [
      createHash("sha256")
        .update(path + " :: a")
        .digest("hex"),
    ];
    expect(check([[a, a]], kept, kept)).toBe("accepted");
    expect(() => check([[b, b]], kept, kept)).toThrow(
      "Unedited retirement replacement",
    );
    expect(check([[b, b - 1]])).toBe("missing b");
    expect(check([[1, 1]])).toBe("missing b");
    expect(
      check(
        [[a, a]],
        [
          createHash("sha256")
            .update(path + " :: b")
            .digest("hex"),
        ],
      ),
    ).toBe("missing b");
    prove(
      { task },
      "A sibling lends its control to a changed test",
      "Only the runner can distinguish a passing sibling in the same file",
      check([[b, b]]),
      "accepted",
      (v) => {
        expect(v).toBe("missing b");
      },
    );
  } finally {
    if (original === undefined) delete process.env.KEEL_TEST_CHANGES;
    else process.env.KEEL_TEST_CHANGES = original;
  }
});
