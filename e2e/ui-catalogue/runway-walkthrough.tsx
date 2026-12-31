import { useState } from "react";
import { ActionGroup, Button } from "@keel/ui";
import { RunwayWorkspace } from "../../apps/web/src/Runway";
import { RunwayRequests } from "../../apps/web/src/runway-request";
import { CaptureControls } from "./capture-controls";
import { createRunwayExample } from "./runway-fixture";
import { runwaySections } from "./runway-sections";

export function RunwayWalkthrough({ stepId }: { stepId: string }) {
  const [example, setExample] = useState(createRunwayExample);
  const [generation, restart] = useState(0);
  const [failSave, setFailSave] = useState(false);
  const section = runwaySections.find(({ id }) => id === stepId)!;
  return (
    <>
      <CaptureControls>
        <p className="catalogue-note">
          Example balances and rates. Saved copies last until you leave or
          restart the walkthrough.
        </p>
        <ActionGroup wrap>
          <Button
            onClick={() => {
              setFailSave(true);
              example.failNextSave(() => setFailSave(false));
            }}
            disabled={failSave}
          >
            {failSave ? "Next save will fail" : "Fail next save"}
          </Button>
          <Button
            tone="quiet"
            onClick={() => {
              setFailSave(false);
              setExample(createRunwayExample());
              restart((n) => n + 1);
            }}
          >
            Restart walkthrough
          </Button>
        </ActionGroup>
      </CaptureControls>
      <section aria-label="Runway capture">
        <RunwayRequests.Provider value={example.requests}>
          {/* @journey-screen runway runway-spending runway-companies runway-holdings | Edit, preview and save a scenario */}
          <RunwayWorkspace
            key={generation}
            initial={example.initial}
            opened={example.opened}
            scenariosHref="#journeys/planning-scenario"
            navigation={{
              value: section.value,
              onValueChange(value) {
                const step = runwaySections.find((s) => s.value === value);
                if (step) location.hash = "journeys/" + step.id;
              },
            }}
          />
        </RunwayRequests.Provider>
      </section>
    </>
  );
}
