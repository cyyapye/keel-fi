// Full-day closures from the published US equity trading calendars.
// https://www.nyse.com/trade/hours-calendars
// https://www.nasdaq.com/market-activity/stock-market-holiday-schedule
// Early closes count as sessions. Review the range when the exchanges extend it.
const holidays: Record<string, readonly string[]> = {
  "2026": [
    "01-01",
    "01-19",
    "02-16",
    "04-03",
    "05-25",
    "06-19",
    "07-03",
    "09-07",
    "11-26",
    "12-25",
  ],
  "2027": [
    "01-01",
    "01-18",
    "02-15",
    "03-26",
    "05-31",
    "06-18",
    "07-05",
    "09-06",
    "11-25",
    "12-24",
  ],
  "2028": [
    "01-17",
    "02-21",
    "04-14",
    "05-29",
    "06-19",
    "07-04",
    "09-04",
    "11-23",
    "12-25",
  ],
};

export function isUsEquitySession(date: string): boolean | undefined {
  const yearHolidays = holidays[date.slice(0, 4)];
  if (!yearHolidays) return undefined;
  const weekday = new Date(date + "T00:00:00Z").getUTCDay();
  return (
    weekday !== 0 && weekday !== 6 && !yearHolidays.includes(date.slice(5))
  );
}

// The morning collector can use only sessions before today's Eastern date.
export function previousUsEquitySession(
  todayEastern: string,
): string | undefined {
  const cursor = new Date(todayEastern + "T00:00:00Z");
  for (;;) {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
    const date = cursor.toISOString().slice(0, 10);
    const session = isUsEquitySession(date);
    if (session === undefined) return undefined;
    if (session) return date;
  }
}
