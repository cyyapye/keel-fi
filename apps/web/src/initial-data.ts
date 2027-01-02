import { requestKeel } from "./api-request";
import { isHoldingsPath, isRunwayLocation } from "./app-navigation";

let alphaPreload: Promise<Response | null> | null = null;
let holdingsPagePreload: Promise<Response> | null = null;

let legalEntitiesPreload: Promise<Response | null> | null = null;

export function holdingsReadHeaders() {
  const overview =
    /^\/holdings\/?$/u.test(window.location.pathname) &&
    !new URLSearchParams(window.location.search).has("position");
  return {
    Accept: "application/json",
    "X-Keel-Holdings-View": overview ? "overview" : "current",
  };
}

export function startInitialDataPreload(): void {
  if (
    isRunwayLocation() ||
    ["/settings", "/oauth/authorize"].includes(window.location.pathname)
  )
    return;
  if (
    isHoldingsPath(window.location.pathname) &&
    new URLSearchParams(window.location.search).get("valuation")
  )
    return;
  if (/^\/holdings\/entities\/?$/u.test(window.location.pathname)) {
    legalEntitiesPreload = preload("/api/legal-entities");
    return;
  }
  if (isHoldingsPath(window.location.pathname)) {
    const headers = holdingsReadHeaders();
    holdingsPagePreload = import("./holdings-budget")
      .then(({ reserveHoldingsRead }) => reserveHoldingsRead("page"))
      .then(() =>
        requestKeel("/api/holdings-page", {
          credentials: "same-origin",
          headers,
        }),
      );
    // Observe early failures while the app is loading. The consumer receives
    // the original rejection and can offer an explicit retry without recharging.
    void holdingsPagePreload.catch(() => undefined);
    return;
  }
  alphaPreload = preload("/api/alpha");
}

function preload(path: string): Promise<Response | null> {
  return requestKeel(path, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  }).catch(() => null);
}

export function takeAlphaPreload(): Promise<Response | null> | null {
  const request = alphaPreload;
  alphaPreload = null;
  return request;
}

export function takeHoldingsPagePreload(): Promise<Response> | null {
  const request = holdingsPagePreload;
  holdingsPagePreload = null;
  return request;
}

export function takeLegalEntitiesPreload(): Promise<Response | null> | null {
  const request = legalEntitiesPreload;
  legalEntitiesPreload = null;
  return request;
}
