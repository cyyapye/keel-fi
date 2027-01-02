import { HoldingsBudgetSchema } from "@keel/domain/holdings-budget";

// Local to this browser and origin. Reserve separate readbacks so reaching
// the collection limit doesn't prevent confirmation of a saved investment.
const key = "keel.holdings.reads.v1";
const limits = { page: 60, position: 400, visibility: 12 };

export async function reserveHoldingsRead(
  kind: keyof typeof limits,
): Promise<void> {
  let admitted: boolean;
  try {
    admitted = await navigator.locks.request(key, () => {
      const day = Math.floor(Date.now() / 86_400_000);
      const stored = localStorage.getItem(key);
      const previous =
        stored === null ? null : HoldingsBudgetSchema.parse(JSON.parse(stored));
      if (previous && previous.day > day) return false;
      const ledger =
        previous?.day === day
          ? previous
          : { day, page: 0, position: 0, visibility: 0 };
      if (ledger[kind] >= limits[kind]) return false;
      ledger[kind]++;
      // Charge before dispatch and never refund a cancelled or lost response.
      localStorage.setItem(key, JSON.stringify(ledger));
      return true;
    });
  } catch {
    throw new Error(
      "Keel couldn’t check this browser’s daily Holdings limit. Allow site storage and try again.",
    );
  }
  if (!admitted)
    throw new Error(
      "This browser reached its daily Holdings refresh limit. Try again after midnight UTC.",
    );
}
