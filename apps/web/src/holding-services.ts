import type { BrokerAnchor } from "./holding-distributions";
import { createContext, useContext } from "react";
import {
  acceptPositionLink,
  loadPositionLinks,
  refreshPortfolioBaseline,
  downloadLegalEntityDocument,
} from "./api";

export const ManualEstimates = createContext<
  readonly {
    label: string;
    positionId: string;
    snapshotId: string;
    identityVersion: number;
    receiptId: string;
  }[]
>([]);
export const BrokerageDestinations = createContext<
  readonly {
    id: string;
    ticker: string;
    label: string;
    anchor: BrokerAnchor | null;
  }[]
>([]);

type HoldingServices = {
  positionHref?: string;
  request: (path: string, init: RequestInit) => Promise<Response>;
  loadPositionLinks: typeof loadPositionLinks;
  acceptPositionLink: typeof acceptPositionLink;
  refreshPortfolioBaseline: typeof refreshPortfolioBaseline;
  downloadLegalEntityDocument: typeof downloadLegalEntityDocument;
};

// Keep requests and copy-link destinations scoped to one holding workspace.
export const HoldingServicesContext = createContext<HoldingServices>({
  // Resolve at use time so each fetch stays visible to the runtime inventory.
  get request() {
    return globalThis.fetch;
  },
  loadPositionLinks,
  acceptPositionLink,
  refreshPortfolioBaseline,
  downloadLegalEntityDocument,
});

export function useHoldingServices() {
  return useContext(HoldingServicesContext);
}
