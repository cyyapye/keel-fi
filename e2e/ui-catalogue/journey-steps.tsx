import { TextLink } from "@keel/ui";

export function JourneySteps({
  steps,
  activeId,
  busy = false,
}: {
  steps: readonly { id: string; title: string }[];
  activeId: string;
  busy?: boolean;
}) {
  return (
    <nav aria-label="Journey steps" className="catalogue-journey-navigation">
      <ol>
        {steps.map((item, i) => (
          <li key={item.id}>
            <TextLink
              href={`#journeys/${item.id}`}
              aria-disabled={busy || undefined}
              onClick={busy ? (event) => event.preventDefault() : undefined}
              aria-current={item.id === activeId ? "step" : undefined}
            >
              <span
                className="catalogue-journey-step-number"
                aria-hidden="true"
              >
                {String(i + 1).padStart(2, "0")}
              </span>
              <span>{item.title}</span>
            </TextLink>
          </li>
        ))}
      </ol>
    </nav>
  );
}
