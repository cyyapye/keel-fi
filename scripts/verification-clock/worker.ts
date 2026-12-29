import { importPKCS8, SignJWT } from "jose";
import { z } from "zod";

// Use one additional trigger. Two of its four ticks are deliberately idle.
const audits = "17,37 1,15 * * *";
const tick = z.object({
  cron: z.enum(["17 2 * * *", "23 15 * * *", audits]),
  scheduledTime: z.number().int().positive(),
});
function target(cron: z.infer<typeof tick>["cron"], when: Date) {
  const minute = when.getUTCHours() * 60 + when.getUTCMinutes();
  if (cron === "17 2 * * *" && minute === 137) return "security.yml";
  if (cron === "23 15 * * *" && minute === 923) return "ci-review.yml";
  if (cron === audits) {
    if (minute === 97) return "full-verification.yml";
    if (minute === 917) return when.getUTCDay() === 1 ? "tugling.yml" : null;
    if (minute === 77 || minute === 937) return null;
  }
  throw new Error("Unexpected trigger");
}
const id = z.string().regex(/^[1-9][0-9]{0,18}$/u);
const settings = z.object({
  APP_ID: id,
  INSTALLATION_ID: id,
  APP_PRIVATE_KEY: z.string().min(1).max(8192),
  START_DATE: z.iso.date(),
});
const repo = "cyyapye/keel-fi";
const installation = z.object({
  token: z.string().min(1).max(4096),
  permissions: z.strictObject({
    actions: z.literal("write"),
    metadata: z.literal("read").optional(),
  }),
  repositories: z.tuple([z.object({ full_name: z.literal(repo) })]),
});
const receipt = z.object({ workflow_run_id: z.number().int().positive() });

async function post(
  path: string,
  bearer: string,
  data: unknown,
  status: number,
) {
  const response = await fetch("https://api.github.com" + path, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
    headers: {
      "User-Agent": "keel-verification-clock",
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + bearer,
      "X-GitHub-Api-Version": "2026-03-10",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });
  if (response.status !== status) throw new Error("GitHub request failed");
  return response.json();
}

async function dispatch(
  config: z.infer<typeof settings>,
  workflow: string,
  day: string,
) {
  const now = Math.floor(Date.now() / 1000);
  const key = await importPKCS8(config.APP_PRIVATE_KEY, "RS256");
  const assertion = await new SignJWT({})
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer(config.APP_ID)
    .setIssuedAt(now - 60)
    .setExpirationTime(now + 120)
    .sign(key);
  const grant = installation.parse(
    await post(
      "/app/installations/" + config.INSTALLATION_ID + "/access_tokens",
      assertion,
      { repositories: ["keel-fi"], permissions: { actions: "write" } },
      201,
    ),
  );
  return receipt.parse(
    await post(
      "/repos/" + repo + "/actions/workflows/" + workflow + "/dispatches",
      grant.token,
      { ref: "main", inputs: { scheduled_day: day } },
      200,
    ),
  );
}

// Only the scheduled handler has a binding to this object. A claim survives
// ambiguous delivery, process termination, and failure to receive a response.
export class Slots {
  constructor(
    private readonly context: DurableObjectState,
    private readonly env: unknown,
  ) {}

  async fetch(request: Request): Promise<Response> {
    try {
      const { cron, scheduledTime } = tick.parse(await request.json());
      const when = new Date(scheduledTime);
      const day = when.toISOString().slice(0, 10);
      const age = Date.now() - scheduledTime;
      if (age < 0 || age >= 10 * 60_000) throw new Error("Unexpected trigger");
      const workflow = target(cron, when);
      if (!workflow) return new Response(null, { status: 204 });
      if (cron === audits) {
        // Invalid audit configuration must not interrupt the two daily reviews.
        const { AUDIT_START_DATE: start } = z
          .object({ AUDIT_START_DATE: z.iso.date().optional() })
          .parse(this.env);
        if (!start || day < start) return new Response(null, { status: 204 });
      }
      const config = settings.parse(this.env);
      if (day < config.START_DATE) return new Response(null, { status: 204 });
      const { storage } = this.context;
      const claimed = storage.transactionSync(() => {
        storage.sql.exec(
          "CREATE TABLE IF NOT EXISTS slots (workflow TEXT PRIMARY KEY, day TEXT NOT NULL)",
        );
        return (
          storage.sql
            .exec(
              "INSERT INTO slots VALUES (?, ?) ON CONFLICT(workflow) DO UPDATE SET day=excluded.day WHERE slots.day < excluded.day RETURNING day",
              workflow,
              day,
            )
            .toArray().length === 1
        );
      });
      if (claimed) {
        await storage.sync();
        const run = await dispatch(config, workflow, day);
        console.info(
          "Accepted verification dispatch",
          workflow,
          day,
          run.workflow_run_id,
        );
      }
      return new Response(null, { status: 204 });
    } catch {
      // Never emit a token, private key, request body or GitHub error payload.
      return new Response(null, { status: 503 });
    }
  }
}

export default {
  async scheduled(
    event: ScheduledController,
    env: { SLOTS: DurableObjectNamespace },
  ) {
    event.noRetry();
    const stub = env.SLOTS.get(env.SLOTS.idFromName("daily"));
    const response = await stub.fetch("https://clock.invalid/", {
      method: "POST",
      body: JSON.stringify(tick.parse(event)),
    });
    if (response.status !== 204)
      throw new Error(
        "Verification dispatch failed. Check the daily slot before recovery.",
      );
  },
};
