import { useRef, useState } from "react";
import { ActionGroup, Button } from "@keel/ui";
import {
  cashAsset,
  defaultRule,
  planDefaults,
  type RunwaySource,
  type Settings,
} from "../../packages/domain/src/runway";
import type { z } from "zod";
import { RunwayWorkspace } from "../../apps/web/src/Runway";
import { Choice } from "../../apps/web/src/RunwayFields";
import { RunwayRequests } from "../../apps/web/src/runway-request";
import { createRunwayExample } from "./runway-fixture";
import { CaptureControls } from "./capture-controls";

const start = "2031-04-01";
function inventory(
  observed: string,
  value: number,
  conflict = false,
): RunwaySource {
  const shares = {
    ...cashAsset("stock", "Northstar", value),
    account: "Brokerage",
    kind: "taxable" as const,
    company: "northstar",
    positionId: "stock",
    revision: observed,
    observed,
    excluded: conflict ? "snapshot changed" : null,
  };
  return {
    baseline: "00000000-0000-4000-8000-0000" + observed.replaceAll("-", ""),
    observed,
    recorded: null,
    revision: observed,
    annual: 7200000,
    reserve: 3000000,
    planId: null,
    problems: [],
    debts: [],
    assets: [
      {
        ...cashAsset("reserve", "Savings", 9100000),
        observed: "2030-12-15",
        revision: "same",
      },
      shares,
      {
        ...shares,
        id: "pension",
        positionId: "pension",
        account: "Retirement",
        value: 18000000,
        kind: "restricted",
        excluded: null,
        observed: "2030-12-15",
        revision: "same",
      },
    ],
  };
}
const marks = [
  inventory("2030-12-28", 32000000),
  inventory("2031-01-28", 34400000),
  inventory("2031-02-28", 36100000, true),
];
const first = marks[0]!;
const plan: Settings = {
  ...planDefaults(first, start),
  bridge: 120,
  months: 120,
  holdToEnd: true,
  assumeNoDebt: true,
  refill: { policy: "minimum", target: 5000000, monthEnd: true },
  equityRate: 40000,
  rules: [
    {
      ...defaultRule(first.assets[1]!),
      access: start,
      terms: { method: "net", retention: 900000 },
    },
  ],
};

// Exercise the application workspace with a temporary in-memory transport.
export function RunwayVersions() {
  const mode = useRef("normal");
  const [pending, wait] = useState<(() => void) | null>(null);
  const [simulate, choose] = useState("normal");
  const [example] = useState(() => {
    const demo = createRunwayExample({ inventories: marks, plan });
    const send = demo.requests.request;
    async function request<T extends z.ZodType>(
      path: string,
      schema: T,
      body?: unknown,
    ) {
      if (!path && body) {
        if (mode.current === "failure") {
          mode.current = "normal";
          choose("normal");
          throw new Error("Save failed. Retry.");
        }
        if (mode.current === "pause")
          await new Promise<void>((resolve) => wait(() => resolve));
      }
      return send(path, schema, body);
    }
    return { ...demo, requests: { ...demo.requests, request } };
  });
  const [session, reset] = useState(0);
  const opened = example.reopen();
  return (
    <RunwayRequests.Provider value={example.requests}>
      <CaptureControls>
        <p>Scenario versions · Temporary demo</p>
        <ActionGroup wrap>
          <Button
            disabled={!!pending}
            onClick={() => {
              example.empty();
              reset((n) => n + 1);
            }}
          >
            Empty example
          </Button>
          <Button disabled={!!pending} onClick={() => reset((n) => n + 1)}>
            Reopen Runway
          </Button>
          {pending ? (
            <Button
              onClick={() => {
                wait(null);
                mode.current = "normal";
                choose("normal");
                pending();
              }}
            >
              Finish simulated save
            </Button>
          ) : (
            <Choice
              label="Simulate save"
              items={{
                normal: "Success",
                failure: "Connection failure",
                pause: "Pause while saving",
              }}
              value={simulate}
              set={(value) => {
                mode.current = value;
                choose(value);
              }}
            />
          )}
        </ActionGroup>
      </CaptureControls>
      <RunwayWorkspace
        key={session}
        initial={example.list()}
        {...(opened ? { opened } : {})}
        scenariosHref="#journeys/planning-scenario"
      />
    </RunwayRequests.Provider>
  );
}
