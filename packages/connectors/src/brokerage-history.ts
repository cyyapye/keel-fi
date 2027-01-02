import { z } from "zod";
import {
  NetBenefitsStatement,
  estimateNetBenefits,
} from "@keel/domain/investment-history";
import { parseBoundedCsvRecords } from "./angellist-investments-csv";
import {
  normalizePlaidTaxLot,
  quantityPrecision,
} from "./plaid-investment-history";
import { plaidDecimalToScaledInteger } from "./plaid-investments-holdings";

const key = z.string().min(1).max(256);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
export const BrokerageHistoryJob = z.strictObject({
  type: z.literal("brokerage_history_maintenance"),
  messageId: z.uuid(),
  requestedAt: z.iso.datetime(),
  gitSha: z.string().regex(/^[a-f0-9]{40}$/u),
  connectionId: key,
  parent: key,
  source: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("retained_activity") }),
    z.strictObject({
      kind: z.literal("activity_csv"),
      accountId: key,
      sha256: digest,
    }),
    z.strictObject({
      kind: z.enum(["lots_csv", "netbenefits_csv", "reviewed_basis"]),
      accountId: key,
      positionId: key,
      snapshotId: key,
      sha256: digest,
    }),
  ]),
});
export type BrokerageHistoryJob = z.infer<typeof BrokerageHistoryJob>;
// Operator-confirmed aggregate only. Never publish these as broker lots.
export function parseReviewedBasis(bytes: Uint8Array | ArrayBuffer) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return z
    .strictObject({
      decision: z.literal("accept_investment_basis"),
      ticker: z.string().regex(/^[A-Z0-9.-]{1,32}$/u),
      asOf: z.iso.date(),
      quantityMicros: z.int().positive(),
      amountMinor: z.int().positive(),
      sourceLabel: z.string().trim().min(3).max(200),
    })
    .parse(JSON.parse(text));
}
export function brokerageCsvKey(messageId: string, netBenefits = false) {
  return (
    "brokerage-csv/" +
    z.uuid().parse(messageId) +
    (netBenefits ? ".json" : ".csv")
  );
}

const native =
  "Activity Date,Process Date,Settle Date,Instrument,Description,Trans Code,Quantity,Price,Amount";
const activity =
  "id,posted_on,type,symbol,description,quantity,price_usd,fees_usd,cash_delta_usd";
const report =
  "lot_id,acquired_at,quantity,purchase_price_usd,adjusted_basis_usd";
const kind = z.enum(["buy", "sell", "cash", "fee", "transfer", "cancel"]);
const nativeTypes = new Map<string, z.infer<typeof kind>>([
  ["BUY", "buy"],
  ["SELL", "sell"],
  ["CDIV", "cash"],
  ["DIV", "cash"],
  ["INT", "cash"],
  ["ACH", "transfer"],
  ["ACAT", "transfer"],
  ["GOLD", "fee"],
  ["GOLD FEE", "fee"],
  ["AFEE", "fee"],
  ["FEE", "fee"],
  ["MINT", "fee"],
  ["DTAX", "fee"],
  ["SLIP", "cash"],
  ["RTP", "transfer"],
  ["WIRE", "transfer"],
  ["BTO", "buy"],
  ["STO", "sell"],
  ["BTC", "buy"],
  ["STC", "sell"],
]);
function decimal(s: string, scale: number) {
  if (!s) return null;
  const parens = s.startsWith("(") && s.endsWith(")");
  const v = parens ? s.slice(1, -1) : s;
  if (
    !/^-?\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/u.test(v) ||
    v.length > 64 ||
    (parens && v.startsWith("-"))
  )
    throw new Error("Invalid amount.");
  const raw = (parens ? "-" : "") + v.replace(/[$,]/gu, "");
  if ((raw.split(".")[1]?.slice(scale) ?? "").match(/[1-9]/u))
    throw new Error("Unsupported precision.");
  // Canonical decimal spelling keeps re-exports stable without rounding away
  // a fractional difference smaller than one millionth of a share.
  const [whole, fraction = ""] = raw.replace(/^-/u, "").split(".");
  const integer = BigInt(whole!).toString();
  const digits = fraction.replace(/0+$/u, "");
  return (
    (raw.startsWith("-") && (integer !== "0" || digits) ? "-" : "") +
    integer +
    (digits ? "." + digits : "")
  );
}
function scaled(s: string, scale: number, signed = false) {
  const v = decimal(s, signed && scale === 6 ? 24 : scale);
  if (v === null) return null;
  const n = plaidDecimalToScaledInteger(v, scale);
  return (signed ? z.int() : z.int().nonnegative()).parse(n);
}
function date(raw: string) {
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u.exec(raw);
  return z.iso
    .date()
    .parse(
      parts
        ? parts[3] +
            "-" +
            parts[1]!.padStart(2, "0") +
            "-" +
            parts[2]!.padStart(2, "0")
        : raw,
    );
}
function rows(bytes: Uint8Array, headers: string[]) {
  if (!bytes.length || bytes.length > 1024 * 1024)
    throw new Error("Invalid CSV size.");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (text.includes("\0")) throw new Error("Invalid CSV.");
  const [h, ...rest] = parseBoundedCsvRecords(text);
  const header = headers.find(
    (x) => JSON.stringify(x.split(",")) === JSON.stringify(h?.fields),
  );
  if (!header || rest.length < 1 || rest.length > 500)
    throw new Error("Check CSV header and row count.");
  const data = rest
    .filter((r) => r.fields.some((x) => x.trim()))
    .map((r) => {
      if (r.fields.length !== h!.fields.length)
        throw new Error("Invalid CSV width.");
      return r.fields.map((x) => x.trim());
    });
  if (!data.length) throw new Error("Empty CSV.");
  return { header, data };
}
export function parseBrokerageActivity(bytes: Uint8Array) {
  const { header, data } = rows(bytes, [native, activity]);
  const robinhood = header === native;
  const ids = new Set<string>();
  const occurrences = new Map<string, number>();
  const entries = data.map((row) => {
    const [id, day, code, symbol, description, quantity, price, fees, amount] =
      z
        .tuple([
          z.string(),
          z.string(),
          z.string(),
          z.string().max(32),
          z.string().max(1000),
          z.string(),
          z.string(),
          z.string(),
          z.string(),
        ])
        .parse(
          robinhood
            ? ["", row[0], row[5], row[3], row[4], row[6], row[7], "", row[8]]
            : row,
        );
    const type = kind.parse(
      robinhood ? nativeTypes.get(code.toUpperCase()) : code,
    );
    const postedOn = date(day);
    const sourceQuantityDecimal = decimal(quantity, 24),
      quantityMicros = scaled(quantity, 6, true),
      unitPriceMicros = scaled(price, 6),
      feesMinor = scaled(fees, 2),
      cashDeltaMinor = scaled(amount, 2, true);
    if (cashDeltaMinor === null && quantityMicros === null)
      throw new Error("Empty activity.");
    const financial = {
      type,
      subtype: "csv:" + (robinhood ? code.toUpperCase() : code),
      postedOn,
      initiatedAt: null,
      initiationPrecision: "provider_supplied_unknown" as const,
      quantityMicros,
      sourceQuantityDecimal,
      quantityPrecision: quantityPrecision(sourceQuantityDecimal),
      unitPriceMicros,
      feesMinor,
      cashDeltaMinor,
      currency: "USD" as const,
      ticker: symbol || null,
      securityName: description || null,
      securityId: null,
      positionId: null,
    };
    // Broker exports have no immutable transaction IDs. Preserve the multiplicity
    // of identical same-day fills without binding identity to file or row order.
    const basis = JSON.stringify(financial);
    const index = occurrences.get(basis) ?? 0;
    occurrences.set(basis, index + 1);
    if (!robinhood && ids.has(id)) throw new Error("Repeated CSV ID.");
    ids.add(id);
    return {
      identity: robinhood
        ? ["robinhood", basis, index]
        : ["activity", key.parse(id)],
      financial,
    };
  });
  return { robinhood, entries };
}
export function parseBrokerageLots(bytes: Uint8Array) {
  const { data } = rows(bytes, [report]);
  const ids = new Set<string>();
  return data.map(([id, acquired, quantity, price, basis]) => {
    const lotId = key.parse(id);
    if (ids.has(lotId) || !quantity || !scaled(quantity, 6))
      throw new Error("Invalid remaining lot.");
    ids.add(lotId);
    return normalizePlaidTaxLot({
      institution_lot_id: lotId,
      original_purchase_datetime: acquired || null,
      quantity: decimal(quantity, 6),
      purchase_price: decimal(price!, 6),
      cost_basis: decimal(basis!, 2),
      current_value: null,
      position_type: "LONG",
    });
  });
}

// NetBenefits date shifts are export-specific. Correct only the selected
// fund after verifying the exact plan and independent statement controls.
const netBenefitsHeader =
  "Date,Plan name,Plan number,Transaction type,Transaction description,Investment,Source,Contributed by,Shares/units,Amount";
export function parseNetBenefits(
  bytes: Uint8Array,
  evidenceId: string,
  importedAt: string,
) {
  if (bytes.byteLength > 1024 * 1024)
    throw new Error("Oversized private evidence.");
  const { statement, csv } = z
    .strictObject({ statement: NetBenefitsStatement, csv: z.string() })
    .parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  const { data } = rows(new TextEncoder().encode(csv), [netBenefitsHeader]);
  if (
    new Set(data.map((r) => r[1])).size !== 1 ||
    data.some((r) => !r[1] || r[2] !== statement.planNumber || !r[5])
  )
    throw new Error("Unexpected plan scope.");
  const selected = data.filter((r) => r[5] === statement.fund);
  const activity = selected.map((r) => {
    const on = new Date(date(r[0]!) + "T00:00:00Z");
    on.setUTCDate(on.getUTCDate() + statement.dateOffsetDays);
    const quantity = decimal(r[8]!, 6);
    if (!quantity) throw new Error("Missing share quantity.");
    return {
      on: on.toISOString().slice(0, 10),
      type: r[3],
      quantityMicros: z.int().parse(scaled(quantity, 6, true)),
      amountMinor: z.int().parse(scaled(r[9]!, 2, true)),
    };
  });
  return estimateNetBenefits(statement, activity, evidenceId, importedAt);
}
