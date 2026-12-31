import { createContext } from "react";
import { z } from "zod";
import { runwayRates } from "@keel/domain/runway";
import { requestKeel } from "./api-request";

const root = "/api/v1/runway";
async function request<T extends z.ZodType>(
  path: string,
  schema: T,
  body?: unknown,
) {
  const res = await requestKeel(
    root + path,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : { cache: "no-store" },
  ).catch((error: unknown) => {
    if (path === "/preview")
      throw new Error(
        "Preview failed. Check your connection and try again. Your draft is unchanged.",
      );
    throw error;
  });
  const raw: unknown = await res.json();
  if (!res.ok)
    throw new Error(z.object({ error: z.string() }).parse(raw).error);
  return schema.parse(raw);
}
async function loadRates() {
  const res = await requestKeel("/api/v1/runway/rates", { method: "POST" });
  if (!res.ok) throw new Error("No public rates");
  return runwayRates.parse(await res.json());
}
export const RunwayRequests = createContext({
  request,
  loadRates,
  rateLabel: "ECB reference",
});
