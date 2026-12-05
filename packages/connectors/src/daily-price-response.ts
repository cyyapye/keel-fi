type DailyOperation = "TIME_SERIES_DAILY" | "SPLITS";
export class DailyPriceFailure extends Error {
  constructor(
    readonly operation:
      DailyOperation | "DAILY_CLOSE" | "TICKER_IDENTITY" | "DAILY_BARS",
    readonly reason:
      | "transport"
      | "http"
      | "body"
      | "notice"
      | "burst"
      | "quota"
      | "rate_limit_notice"
      | "key"
      | "subscription"
      | "invalid_data"
      | "split_basis"
      | "history_limit"
      | "no_completed_session",
    readonly httpStatus?: number,
    readonly privateNotice?: string,
  ) {
    super(
      reason === "no_completed_session"
        ? "No completed trading date is available."
        : `Daily price request failed (${operation}, ${reason}).`,
    );
  }
}

export async function readDailyPriceResponse(
  response: Response,
  operation: DailyPriceFailure["operation"],
) {
  if (!response.ok)
    throw new DailyPriceFailure(operation, "http", response.status);
  // Enforce the limit on actual bytes, including streamed responses.
  const reader = response.body?.getReader();
  if (!reader) throw new DailyPriceFailure(operation, "body");
  let bytes = 0;
  const decoder = new TextDecoder();
  let body = "";
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    bytes += part.value.byteLength;
    if (bytes > 96 * 1024) {
      await reader.cancel();
      throw new DailyPriceFailure(operation, "body");
    }
    body += decoder.decode(part.value, { stream: true });
  }
  try {
    return {
      data: JSON.parse(body + decoder.decode()) as unknown,
      status: response.status,
    };
  } catch {
    throw new DailyPriceFailure(operation, "body");
  }
}
