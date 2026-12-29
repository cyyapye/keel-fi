import { build } from "esbuild";
import { exportPKCS8, generateKeyPair, jwtVerify } from "jose";
import {
  Miniflare,
  Response as RuntimeResponse,
  type Request as RuntimeRequest,
  Log,
  LogLevel,
  convertV4MiniflareOptions,
} from "miniflare";
import { expect, it } from "vitest";
import { prove } from "../test-support/prove";

it("admits one authenticated dispatch per slot across races and outages", async ({
  task,
}) => {
  const keys = await generateKeyPair("RS256", { extractable: true });
  const code = await build({
    stdin: {
      contents: `
      import clock from "./scripts/verification-clock/worker";
      export {Slots} from "./scripts/verification-clock/worker";
      export default {async fetch(request,env){
        const {cron,scheduledTime,now}=await request.json();
        Date.now=()=>now;
        let stopped=false;
        try{
          await clock.scheduled({cron,scheduledTime,noRetry(){stopped=true}},env);
          return new Response(null,{status:stopped?204:400});
        }catch{return new Response(null,{status:stopped?503:400});}
      }}`,
      resolveDir: process.cwd(),
    },
    write: false,
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    conditions: ["workerd", "worker", "browser"],
    mainFields: ["browser", "module", "main"],
    logLevel: "silent",
  });
  const urls: string[] = [];
  const requests: unknown[] = [];
  let fault = "none";
  let now = 0;
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      compatibilityDate: "2026-07-28",
      compatibilityFlags: ["global_fetch_strictly_public"],
      modules: true,
      script: code.outputFiles[0]!.text,
      log: new Log(LogLevel.NONE),
      durableObjects: { SLOTS: { className: "Slots", useSQLite: true } },
      bindings: {
        APP_ID: "123",
        INSTALLATION_ID: "456",
        APP_PRIVATE_KEY: await exportPKCS8(keys.privateKey),
        START_DATE: "2026-03-07",
        AUDIT_START_DATE: "2026-03-09",
      },
      async outboundService(request: RuntimeRequest) {
        urls.push(request.url);
        requests.push(await request.json());
        if (request.url.endsWith("/access_tokens")) {
          const token = request.headers.get("Authorization")!.slice(7);
          await jwtVerify(token, keys.publicKey, {
            algorithms: ["RS256"],
            issuer: "123",
            currentDate: new Date(now),
          });
          if (fault === "auth")
            return new RuntimeResponse(null, { status: 401 });
          return RuntimeResponse.json(
            {
              token: "synthetic",
              permissions: { actions: "write" },
              repositories: [
                {
                  full_name:
                    fault === "scope" ? "example/other" : "cyyapye/keel-fi",
                },
              ],
            },
            { status: 201 },
          );
        }
        if (request.headers.get("Authorization") !== "Bearer synthetic")
          return new RuntimeResponse(null, { status: 401 });
        if (fault === "timeout")
          return new RuntimeResponse(null, { status: 504 });
        if (fault === "redirect")
          return new RuntimeResponse(null, {
            status: 307,
            headers: { Location: "https://unexpected.example/" },
          });
        return RuntimeResponse.json({ workflow_run_id: 17 });
      },
    }),
  );
  const security = "17 2 * * *",
    review = "23 15 * * *";
  const audit = "17,37 1,15 * * *";
  const day = (date: string, cron = security, delay = 0, time?: string) => {
    const scheduledTime = Date.parse(
      date + "T" + (time ?? (cron === security ? "02:17" : "15:23")) + ":00Z",
    );
    now = scheduledTime + delay;
    return runtime
      .dispatchFetch("https://fixture.invalid/", {
        method: "POST",
        body: JSON.stringify({ scheduledTime, cron, now }),
      })
      .then((r) => r.status);
  };
  try {
    expect(await day("2026-03-06")).toBe(204);
    expect(await day("2026-03-07", security, 600000)).toBe(503);
    expect(await day("2026-03-07", "* * * * *")).toBe(503);
    expect(urls).toHaveLength(0);
    expect(await Promise.all([day("2026-03-07"), day("2026-03-07")])).toEqual([
      204, 204,
    ]);
    expect(await day("2026-03-07", review)).toBe(204);
    const endpoint =
      "https://api.github.com/app/installations/456/access_tokens";
    const prefix =
      "https://api.github.com/repos/cyyapye/keel-fi/actions/workflows/";
    const expected = [
      endpoint,
      prefix + "security.yml/dispatches",
      endpoint,
      prefix + "ci-review.yml/dispatches",
    ];
    prove(
      { task },
      "Concurrent Worker ticks dispatch a second privileged workflow",
      "Drive the scheduled entrypoint through the real SQLite Durable Object and signed token exchange",
      urls,
      [...expected, endpoint, prefix + "security.yml/dispatches"],
      (value) => {
        expect(value).toEqual(expected);
      },
    );
    const grant = {
      repositories: ["keel-fi"],
      permissions: { actions: "write" },
    };
    const input = { ref: "main", inputs: { scheduled_day: "2026-03-07" } };
    expect(requests).toEqual([grant, input, grant, input]);
    for (const [date, mode, calls] of [
      ["2026-03-08", "auth", 1],
      ["2026-03-09", "scope", 1],
      ["2026-03-10", "timeout", 2],
      ["2026-03-11", "redirect", 2],
    ] as const) {
      const before = urls.length;
      fault = mode;
      expect(await day(date)).toBe(503);
      expect(await day(date)).toBe(204);
      expect(urls.length - before).toBe(calls);
    }
    fault = "none";
    expect(await day("2026-03-12")).toBe(204);
    expect(requests.at(-1)).toEqual({
      ref: "main",
      inputs: { scheduled_day: "2026-03-12" },
    });
    const before = urls.length;
    const run = (date: string, time: string, delay = 0) =>
      day(date, audit, delay, time);
    expect(await run("2026-03-08", "01:37")).toBe(204);
    expect(await run("2026-03-09", "01:17")).toBe(204);
    expect(await run("2026-03-09", "15:37")).toBe(204);
    expect(await run("2026-03-09", "02:17")).toBe(503);
    expect(await run("2026-03-09", "01:37", 600000)).toBe(503);
    expect(urls).toHaveLength(before);
    for (const time of ["01:37", "15:17"]) {
      const deliver = () => run("2026-03-09", time);
      expect(await Promise.all([deliver(), deliver()])).toEqual([204, 204]);
    }
    expect(await run("2026-03-10", "15:17")).toBe(204);
    const monday = { ref: "main", inputs: { scheduled_day: "2026-03-09" } };
    expect(requests.slice(before)).toEqual([grant, monday, grant, monday]);
    expect(urls.slice(before)).toEqual([
      endpoint,
      prefix + "full-verification.yml/dispatches",
      endpoint,
      prefix + "tugling.yml/dispatches",
    ]);
    fault = "timeout";
    expect(await run("2026-03-10", "01:37")).toBe(503);
    expect(await run("2026-03-10", "01:37")).toBe(204);
    expect(urls).toHaveLength(before + 6);
  } finally {
    await runtime.dispose();
  }
});
