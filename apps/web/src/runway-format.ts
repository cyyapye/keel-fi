export function decimal(value: number, digits: number): string {
  if (!Number.isSafeInteger(value)) return "";
  if (value < 0) return "-" + decimal(-value, digits);
  const unit = 10n ** BigInt(digits);
  const number = BigInt(value);
  const fraction = (number % unit)
    .toString()
    .padStart(digits, "0")
    .replace(/0+$/, "");
  return (
    (number / unit).toLocaleString("en-US") + (fraction ? "." + fraction : "")
  );
}
