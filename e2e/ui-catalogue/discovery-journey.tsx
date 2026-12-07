import { ActionGroup, Badge, Button, TextLink } from "@keel/ui";
import { useEffect, useId, useRef, useState } from "react";

export type JourneyStep = {
  id: string;
  href: string;
  label: string;
  image: string;
  status?: "Proposal" | "Approved for implementation" | undefined;
  onOpen?: (() => void) | undefined;
  background?: "canvas" | undefined;
};

export function DiscoveryJourney({
  title,
  detail,
  steps,
  alternatives = false,
  proposal = false,
}: {
  title: string;
  alternatives?: boolean;
  proposal?: boolean;
  detail?: string | undefined;
  steps: readonly JourneyStep[];
}) {
  const pathId = useId();
  const path = useRef<HTMLOListElement>(null);
  const [edges, setEdges] = useState({ previous: false, next: false });
  useEffect(() => {
    const list = path.current;
    if (!list) return;
    function update() {
      if (!list) return;
      const previous = list.scrollLeft > 1;
      const next = list.scrollLeft < list.scrollWidth - list.clientWidth - 1;
      setEdges((current) =>
        current.previous === previous && current.next === next
          ? current
          : { previous, next },
      );
    }
    const observer = new ResizeObserver(update);
    observer.observe(list);
    list.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      observer.disconnect();
      list.removeEventListener("scroll", update);
    };
  }, [steps.length]);

  function move(direction: -1 | 1) {
    const list = path.current;
    const first = list?.firstElementChild;
    if (!list || !first) return;
    const gap = Number.parseFloat(getComputedStyle(list).columnGap);
    const stride = first.getBoundingClientRect().width + gap;
    list.scrollBy({ left: direction * stride });
  }

  function revealFocused(link: HTMLAnchorElement) {
    const list = path.current;
    if (!list || !link.matches(":focus-visible")) return;
    const viewport = list.getBoundingClientRect();
    const target = link.getBoundingClientRect();
    const padding = Number.parseFloat(
      getComputedStyle(list).paddingInlineStart,
    );
    const clipStart = target.left - viewport.left - padding;
    const clipEnd = target.right - viewport.right + padding;
    if (clipStart < 0) list.scrollBy({ left: clipStart });
    else if (clipEnd > 0) list.scrollBy({ left: clipEnd });
  }

  return (
    <section className="discovery-group" aria-label={title}>
      <div className="discovery-journey-heading">
        <div>
          <div className="discovery-title">
            <h2>{title}</h2>
            {proposal && <Badge>Proposal</Badge>}
          </div>
          {detail && <p className="discovery-scope">{detail}</p>}
        </div>
        {steps.length > 0 && (edges.previous || edges.next) && (
          <ActionGroup aria-label={title + " scroll controls"} role="group">
            <Button
              size="compact"
              tone="quiet"
              aria-controls={pathId}
              disabled={!edges.previous}
              focusableWhenDisabled
              onClick={() => move(-1)}
            >
              Previous
            </Button>
            <Button
              size="compact"
              tone="quiet"
              aria-controls={pathId}
              disabled={!edges.next}
              focusableWhenDisabled
              onClick={() => move(1)}
            >
              Next
            </Button>
          </ActionGroup>
        )}
      </div>
      {steps.length > 0 && (
        <ol
          id={pathId}
          ref={path}
          className="discovery-path"
          data-alternatives={alternatives || undefined}
          role="list"
        >
          {steps.map((step) => (
            <li key={step.id}>
              <TextLink
                className="discovery-step"
                href={step.href}
                onClick={step.onOpen}
                onFocus={(event) => revealFocused(event.currentTarget)}
              >
                <div
                  className="discovery-preview"
                  data-background={step.background}
                >
                  <img
                    alt=""
                    loading="lazy"
                    decoding="async"
                    src={step.image}
                  />
                </div>
                <span className="discovery-caption">
                  <span className="discovery-caption-label">
                    {step.label}
                    <span aria-hidden="true">&nbsp;›</span>
                  </span>
                  {step.status && <Badge>{step.status}</Badge>}
                </span>
              </TextLink>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
