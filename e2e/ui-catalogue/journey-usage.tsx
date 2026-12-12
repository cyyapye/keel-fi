import {
  ActionGroup,
  Panel,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DisclosureIndicator,
  TextLink,
} from "@keel/ui";
import {
  componentParts,
  referenceHref,
  stepsUsing,
} from "./component-references";
import { componentPage } from "./journey-spec";
import { journeyScope } from "./journey-scope";
import { groups } from "./catalogue-manifest";

// These parts all lead to their parent control's example. Other groups, such
// as Fields, also contain independent controls with their own examples.
const compoundExamples = [
  groups.Select!.names,
  groups.Tabs!.names,
  groups.Disclosure!.names,
  groups.Chart!.names,
  groups.Carousel!.names,
  ["DataList", "DataItem"],
];

export function ComponentReferences({ route }: { route: string }) {
  const components = new Set(
    componentParts(route).flatMap((part) => part.components),
  );
  if (!components.size) return null;
  for (const [root, ...parts] of compoundExamples) {
    if (root && components.has(root)) {
      for (const part of parts) components.delete(part);
    }
  }
  return (
    <Panel
      title="Components used"
      aria-label="Components used"
      className="catalogue-journey-usage catalogue-components-panel"
    >
      <ActionGroup wrap>
        {[...components].sort().map((name) => (
          <TextLink
            key={name}
            href={`#${componentPage(name)}?component=${name}`}
          >
            {name}
          </TextLink>
        ))}
      </ActionGroup>
    </Panel>
  );
}

export function JourneyUsage({ components }: { components: string[] }) {
  const requested = new URLSearchParams(location.hash.split("?")[1]).get(
    "component",
  );
  const selected =
    requested && components.includes(requested) ? requested : null;
  const steps = stepsUsing(selected ? [selected] : components);
  if (!steps.length) return null;
  return (
    <div className="catalogue-journey-usage">
      <Collapsible key={selected ?? ""} defaultOpen={Boolean(selected)}>
        <CollapsibleTrigger layout="inline">
          Used in Journeys ({steps.length}) <DisclosureIndicator />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="catalogue-scope-list">
            {steps.map((step) => {
              const scope = journeyScope(step.id)!;
              return (
                <li key={step.id}>
                  <TextLink href={referenceHref(step.id)}>
                    {step.title}
                  </TextLink>
                  <p className="catalogue-note">
                    {[
                      step.screens.join(" / "),
                      scope.kind,
                      ...new Set(step.states),
                      ...(!step.screens.includes(scope.screen)
                        ? ["Starts in " + scope.screen]
                        : []),
                    ].join(" · ")}
                  </p>
                </li>
              );
            })}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
