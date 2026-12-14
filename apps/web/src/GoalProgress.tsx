import { Stat, StatGroup, TextLink } from "@keel/ui";
import type { ReactNode } from "react";
import { runwayProgressPercent } from "./format";

export function GoalHeroContent({
  eyebrow,
  name,
  description,
  onEdit,
  isActive = true,
  children,
}: {
  eyebrow: string;
  name: string;
  description: ReactNode;
  onEdit: () => void;
  isActive?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h1>{name}</h1>
        <p className="hero__copy">{description}</p>
        <TextLink
          className="hero__action"
          onClick={onEdit}
          tabIndex={isActive ? 0 : -1}
          tone="inverse"
        >
          Edit this goal
        </TextLink>
      </div>
      {children}
    </>
  );
}

const count = new Intl.NumberFormat("en-US");
const unit = (months: number) => (months === 1 ? "month" : "months");

function differenceLabel(current: number, target: number) {
  if (current === target) return "Target met";
  const gap = Math.abs(current - target);
  return `${count.format(gap)} ${unit(gap)} ${current > target ? "above" : "below"} target`;
}

export function RunwayComparison({
  current,
  target,
  label,
  note,
  inverse = false,
}: {
  current: number | null;
  target: number | null | undefined;
  label: string;
  note?: string;
  inverse?: boolean;
}) {
  const hasTarget = current !== null && target != null && target > 0;
  const percent = hasTarget
    ? runwayProgressPercent(current, target)
    : undefined;
  // Above target, the track represents all measured months, including the surplus.
  const aboveTarget = hasTarget && current > target;
  const solidPercent = aboveTarget ? (target / current) * 100 : percent;
  return (
    <div
      className={
        inverse
          ? "runway-comparison runway-comparison--inverse"
          : "runway-comparison"
      }
    >
      {!inverse && <p className="runway-comparison__label">{label}</p>}
      <StatGroup>
        <Stat
          variant="financial"
          label="Current"
          value={current === null ? "Not available" : count.format(current)}
          detail={current === null ? undefined : unit(current)}
        />
        <Stat
          variant="financial"
          label="Target"
          value={
            target === undefined
              ? "Invalid"
              : target === null
                ? "Not set"
                : count.format(target)
          }
          detail={target == null ? undefined : unit(target)}
        />
      </StatGroup>
      {hasTarget && (
        <div className="runway-comparison__progress">
          <div
            role="meter"
            aria-label={`${label} progress`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-valuetext={`${count.format(current)} of ${count.format(target)} ${unit(target)}`}
            className="runway-meter"
          >
            <span
              className="runway-meter__fill"
              style={{ width: `${solidPercent}%` }}
            />
            {aboveTarget && <span className="runway-meter__surplus" />}
          </div>
          <p>{differenceLabel(current, target)}</p>
        </div>
      )}
      {note && current !== null && target !== undefined && (
        <p className="runway-comparison__note">{note}</p>
      )}
    </div>
  );
}
