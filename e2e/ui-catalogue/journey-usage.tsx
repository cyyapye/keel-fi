import {
  ActionGroup,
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

export function ComponentReferences({ route }: { route: string }) {
  const parts = componentParts(route).filter((p) => p.components.length);
  if (!parts.length) return null;
  const multipleScreens = parts.some((part) => part.screen);
  return (
    <div className="catalogue-journey-usage">
      <Collapsible>
        <CollapsibleTrigger layout="inline">
          Components used <DisclosureIndicator />
        </CollapsibleTrigger>
        <CollapsibleContent>
          {parts.map(({ state, screen, components }) => (
            <section key={state}>
              {state && (
                <h3>
                  {multipleScreens &&
                    (screen ?? journeyScope(route)!.screen) + " · "}
                  {state}
                </h3>
              )}
              <ActionGroup wrap>
                {components.map((name) => (
                  <TextLink
                    key={name}
                    href={`#${componentPage(name)}?component=${name}`}
                  >
                    {name}
                  </TextLink>
                ))}
              </ActionGroup>
            </section>
          ))}
        </CollapsibleContent>
      </Collapsible>
    </div>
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
