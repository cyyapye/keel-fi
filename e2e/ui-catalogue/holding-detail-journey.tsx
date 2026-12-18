import { useState } from "react";
import { Screen } from "@keel/ui";
import { SpvHoldingDetail } from "../../apps/web/src/SpvHoldingDetail";
import { HoldingServicesContext } from "../../apps/web/src/holding-services";
import { holdingExample } from "./holding-detail-fixture";

export function HoldingDetailJourney() {
  const [example] = useState(holdingExample);
  const [holding, setHolding] = useState(example.read);
  return (
    /* @journey-screen holding-detail | Review the return and edit the holding | ActionGroup Button ChoiceGroup Collapsible CollapsibleContent CollapsibleTrigger DataItem DataList DatePicker DisclosureIndicator Field FormMessage Input LoadingStatus Notice RecordGroup RecordItem Screen SectionHeader Select SelectContent SelectItem SelectTrigger SelectValue Spinner Stat StatGroup Text */
    <Screen
      className="holdings-screen"
      role="region"
      aria-label="SPV holding detail"
    >
      <p className="catalogue-note">
        Edits stay in this example. Reload to reset.
      </p>
      <HoldingServicesContext.Provider value={example.services}>
        <SpvHoldingDetail
          holding={holding}
          valuationRequested={false}
          onValuationRouteClose={() => {}}
          onAccepted={() => {
            setHolding(example.read());
            return Promise.resolve();
          }}
        />
      </HoldingServicesContext.Provider>
    </Screen>
  );
}
