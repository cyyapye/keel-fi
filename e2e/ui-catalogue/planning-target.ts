export function parsePlanningTarget(target: string) {
  return target.trim() === ""
    ? null
    : /^\d+$/.test(target.trim()) && Number.isSafeInteger(Number(target))
      ? Number(target)
      : undefined;
}
