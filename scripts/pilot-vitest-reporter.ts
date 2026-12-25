import type { Reporter, TestModule } from "vitest/node";

import { type Case, verifyControls } from "./test-effectiveness";

// JSON's final status alone labels expected failures and retry successes as
// passed. Read native task metadata before accepting a required execution.
export default class PilotVitestReporter implements Reporter {
  onTestRunEnd(modules: readonly TestModule[]) {
    const invalid: string[] = [];
    const files = new Map<string, Case[]>();
    for (const module of modules) {
      const cases = [];
      for (const test of module.children.allTests()) {
        const diagnostic = test.diagnostic();
        if (test.result().state === "passed")
          cases.push({
            name: test.fullName,
            line: test.location?.line,
            duration: diagnostic?.duration,
            control: Reflect.get(test.meta(), "keelControl") as unknown,
          });
        if (
          test.options.fails ||
          diagnostic?.retryCount ||
          diagnostic?.repeatCount ||
          diagnostic?.flaky
        ) {
          invalid.push(`${module.moduleId} :: ${test.fullName}`);
        }
      }
      files.set(module.moduleId, cases);
    }
    if (invalid.length) {
      throw new Error(
        `Required native cases cannot use expected failures, retries or repeats:\n${invalid.join("\n")}`,
      );
    }
    verifyControls(files);
  }
}
