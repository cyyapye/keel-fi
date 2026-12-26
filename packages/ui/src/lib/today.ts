import { useSyncExternalStore } from "react";

// Recheck the calendar when a tab regains focus. No background timer is
// needed. Draft input stays in component state when the date changes.
function subscribe(refresh: () => void) {
  window.addEventListener("focus", refresh);
  return () => window.removeEventListener("focus", refresh);
}
function utcDate() {
  return new Date().toISOString().slice(0, 10);
}
function localMidnight() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}
export function useUtcToday() {
  return useSyncExternalStore(subscribe, utcDate, utcDate);
}
export function useLocalToday() {
  const start = useSyncExternalStore(subscribe, localMidnight, localMidnight);
  return new Date(start);
}
