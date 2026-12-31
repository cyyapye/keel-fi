export const runwaySections = [
  { id: "runway", value: "cash" },
  { id: "runway-spending", value: "spending" },
  { id: "runway-companies", value: "growth" },
  { id: "runway-holdings", value: "left" },
];

export function isRunwayHash(url: string) {
  const hash = new URL(url).hash;
  return runwaySections.some(({ id }) => hash === "#journeys/" + id);
}
