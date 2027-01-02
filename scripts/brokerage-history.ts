import { createHash, randomUUID } from "node:crypto";
import { realpath, open } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  BrokerageHistoryJob,
  brokerageCsvKey,
  parseBrokerageActivity,
  parseBrokerageLots,
  parseNetBenefits,
  parseReviewedBasis,
} from "../packages/connectors/src/brokerage-history";

// Check the deployed Preview bindings before sending any private data.
export async function previewHistoryTarget(
  read: (path: string) => Promise<unknown>,
  sha: string,
  upload: boolean,
) {
  const { bindings } = z
    .object({ bindings: z.array(z.object({ name: z.string() }).passthrough()) })
    .parse(await read("/workers/scripts/keel-preview-api/settings"));
  function binding(name: string) {
    const matches = bindings.filter((b) => b.name === name);
    if (matches.length !== 1) throw new Error("Ambiguous Preview binding.");
    return matches[0]!;
  }
  const plain = z.object({ type: z.literal("plain_text"), text: z.string() });
  if (
    plain.parse(binding("DEPLOYED_GIT_SHA")).text !== sha ||
    plain.parse(binding("ENVIRONMENT")).text !== "preview"
  )
    throw new Error("Wrong Preview revision.");
  const { queue_name } = z
    .object({
      type: z.literal("queue"),
      queue_name: z.literal("keel-preview-ingestion"),
    })
    .parse(binding("INGESTION_QUEUE"));
  const queues = z
    .array(
      z.object({
        queue_name: z.string(),
        queue_id: z.string().regex(/^[a-f0-9]{32}$/u),
        consumers: z.unknown(),
      }),
    )
    .parse(await read("/queues"));
  const matches = queues.filter((q) => q.queue_name === queue_name);
  if (matches.length !== 1) throw new Error("Wrong queue.");
  const queue = matches[0]!;
  z.tuple([
    z.object({
      type: z.literal("worker"),
      script: z.literal("keel-preview-api"),
    }),
  ]).parse(queue.consumers);
  if (!upload) return { queueId: queue.queue_id };
  const { bucket_name } = z
    .object({
      type: z.literal("r2_bucket"),
      bucket_name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u),
    })
    .parse(binding("DOCUMENTS"));
  const base = "/r2/buckets/" + bucket_name;
  z.object({ enabled: z.literal(false) }).parse(
    await read(base + "/domains/managed"),
  );
  z.object({ domains: z.tuple([]) }).parse(
    await read(base + "/domains/custom"),
  );
  return { queueId: queue.queue_id, bucket: bucket_name };
}

// Read private selectors on stdin. No optional destination or provider credentials.
async function main() {
  const { values } = parseArgs({
    options: {
      file: { type: "string" },
      apply: { type: "boolean" },
      stage: { type: "boolean" },
    },
  });
  let json = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    json += String(chunk);
    if (json.length > 4096) throw new Error();
  }
  const request = z
    .strictObject({
      gitSha: z.string(),
      connectionId: z.string(),
      parent: z.string(),
      source: z.record(z.string(), z.string()),
      statement: z.unknown().optional(),
    })
    .parse(JSON.parse(json));
  const netBenefits = request.source.kind === "netbenefits_csv";
  if (
    netBenefits !== (request.statement !== undefined) ||
    (values.stage && (values.apply || !netBenefits))
  )
    throw new Error();
  let csv: Buffer | undefined;
  let count: number | undefined;
  if (values.file !== undefined) {
    const path = await realpath(values.file);
    const root = await realpath(
      resolve(fileURLToPath(new URL("..", import.meta.url))),
    );
    if (path.startsWith(root + sep)) throw new Error();
    const file = await open(path, "r");
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 1024 * 1024) throw new Error();
      csv = await file.readFile();
      if (csv.length !== info.size) throw new Error();
    } finally {
      await file.close();
    }
    if (request.source.kind === "reviewed_basis") {
      parseReviewedBasis(csv);
      count = 1;
    } else if (netBenefits) {
      csv = Buffer.from(
        JSON.stringify({
          statement: request.statement,
          csv: new TextDecoder("utf-8", {
            fatal: true,
            ignoreBOM: true,
          }).decode(csv),
        }),
      );
      count = parseNetBenefits(csv, "validation", new Date().toISOString())
        .summary.activityCount;
    } else
      count =
        request.source.kind === "lots_csv"
          ? parseBrokerageLots(csv).length
          : parseBrokerageActivity(csv).entries.length;
  }
  if (
    (request.source.kind === "retained_activity") === Boolean(csv) ||
    "sha256" in request.source
  )
    throw new Error();
  const job = BrokerageHistoryJob.parse({
    connectionId: request.connectionId,
    parent: request.parent,
    gitSha: request.gitSha,
    type: "brokerage_history_maintenance",
    messageId: randomUUID(),
    requestedAt: new Date().toISOString(),
    source: {
      ...request.source,
      ...(csv
        ? { sha256: createHash("sha256").update(csv).digest("hex") }
        : {}),
    },
  });
  if (!values.apply && !values.stage) {
    console.log(JSON.stringify({ validated: job.source.kind, rows: count }));
    return;
  }
  const id = z
    .string()
    .regex(/^[a-f0-9]{32}$/u)
    .parse(process.env.CLOUDFLARE_ACCOUNT_ID);
  const token = z.string().min(1).parse(process.env.CLOUDFLARE_API_TOKEN);
  async function call(path: string, init: RequestInit = {}) {
    const res = await fetch(
      "https://api.cloudflare.com/client/v4/accounts/" + id + path,
      {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: { Authorization: "Bearer " + token, ...init.headers },
      },
    );
    if (!res.ok) {
      console.error("Cloudflare HTTP " + res.status);
      throw new Error();
    }
    return z
      .object({ success: z.literal(true), result: z.unknown() })
      .parse(await res.json()).result;
  }
  const target = await previewHistoryTarget(call, job.gitSha, Boolean(csv));
  if (csv) {
    if (!target.bucket) throw new Error();
    const bucket = target.bucket;
    await call(
      "/r2/buckets/" +
        bucket +
        "/objects/" +
        encodeURIComponent(
          brokerageCsvKey(
            job.messageId,
            netBenefits || request.source.kind === "reviewed_basis",
          ),
        ),
      {
        method: "PUT",
        headers: {
          "Content-Type": netBenefits ? "application/json" : "text/csv",
        },
        body: new Uint8Array(csv),
      },
    );
  }
  if (values.stage) {
    // Only for an already authorized operator with separate dashboard delivery.
    // The queue command contains identifiers and a digest, never statement data.
    console.log(JSON.stringify(job));
    return;
  }
  await call("/queues/" + target.queueId + "/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content_type: "json", body: job }),
  });
  console.log(
    JSON.stringify({
      queued: job.source.kind,
      rows: count,
      messageId: job.messageId,
    }),
  );
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main().catch(() => {
    console.error(
      "History request unconfirmed. Check the file, private selectors, Preview access and capture receipt before retrying.",
    );
    process.exitCode = 1;
  });
