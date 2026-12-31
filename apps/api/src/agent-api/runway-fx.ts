import { z } from "zod";
import { runwayRates } from "@keel/domain/runway";

const perEuro = z
  .string()
  .regex(/^\d{1,7}(?:\.\d{1,6})?$/)
  .transform((text) => {
    const [whole, part = ""] = text.split(".");
    return BigInt(whole + part.padEnd(6, "0"));
  })
  .refine((n) => n > 0n);

// Accept just the daily Cube table. No external entities, redirects, user
// parameters or account-specific requests. The owner pins a quote on save.
export function ecbRates(xml: string) {
  const tables = [
    ...z
      .string()
      .max(32768)
      .parse(xml)
      .matchAll(/<Cube\s+time=['"]([^'"]+)['"]\s*>([\s\S]*?)<\/Cube>/g),
  ];
  if (tables.length !== 1) throw new RangeError("Expected one daily table.");
  const [, date, body] = tables[0]!;
  const entries = new Map([["EUR", 1_000_000n]]);
  const rest = body!.replace(
    /<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([^'"]+)['"]\s*\/>/g,
    (_, code: string, rate: string) => {
      if (entries.has(code)) throw new RangeError("Duplicate rate.");
      entries.set(code, perEuro.parse(rate));
      return "";
    },
  );
  const usd = entries.get("USD");
  if (!usd || rest.trim()) throw new RangeError("Invalid daily table.");
  const rates = Object.fromEntries(
    Array.from(entries, ([code, rate]) => [
      code,
      Number((rate * 1_000_000n + usd / 2n) / usd),
    ]),
  );
  return runwayRates.parse({ date, rates });
}

export async function fetchRunwayRates() {
  const response = await fetch(
    "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml",
    {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    },
  );
  if (!response.ok || !response.body) throw new RangeError("No daily table.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "",
    size = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    const chunk = z.instanceof(Uint8Array).parse(part.value);
    size += chunk.byteLength;
    if (size > 32768) {
      await reader.cancel();
      throw new RangeError("Daily table too large.");
    }
    text += decoder.decode(chunk, { stream: true });
  }
  return ecbRates(text + decoder.decode());
}
