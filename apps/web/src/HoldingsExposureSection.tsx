import type { ReactNode, Ref } from "react";
import {
  Button,
  SectionHeader,
  Stat,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@keel/ui";

export type ExposureTab = "all" | "resolution";
export type ExposureSortDirection = "ascending" | "descending";

export function HoldingsExposureSection({
  value,
  incomplete,
  exposureCount,
  positionCount,
  children,
  ref,
}: {
  value: string | null;
  incomplete: boolean;
  exposureCount: number;
  positionCount: number;
  children: ReactNode;
  ref?: Ref<HTMLElement>;
}) {
  return (
    <section
      ref={ref}
      aria-labelledby="investment-views-title"
      className="investment-views"
    >
      <SectionHeader
        className="investment-views__heading"
        headingProps={{ id: "investment-views-title" }}
        title="Exposures"
        trailingStat={
          <Stat
            as="div"
            className="investment-views__total"
            detail={`${exposureCount} ${exposureCount === 1 ? "exposure" : "exposures"} · ${positionCount} ${positionCount === 1 ? "position" : "positions"}`}
            label={incomplete ? "Known total" : "Total"}
            value={
              value ?? (
                <>
                  <span aria-hidden="true">—</span>
                  <span className="visually-hidden">No amounts included</span>
                </>
              )
            }
          />
        }
      />
      {children}
    </section>
  );
}

export function ExposureValueSort({
  direction: sortDirection,
  onChange,
}: {
  direction: ExposureSortDirection;
  onChange: () => void;
}) {
  return (
    <div className="investment-views__controls">
      <Button
        aria-label={`Sort exposures and positions by value, ${sortDirection === "descending" ? "highest first" : "lowest first"}. Switch to ${sortDirection === "descending" ? "lowest first" : "highest first"}.`}
        className="exposure-sort"
        onClick={onChange}
        title={`Switch to ${sortDirection === "descending" ? "lowest value first" : "highest value first"}`}
        tone="plain"
      >
        Value{" "}
        <span aria-hidden="true">
          {sortDirection === "descending" ? "↓" : "↑"}
        </span>
      </Button>
    </div>
  );
}

export function ExposureTabs({
  value,
  onChange,
  resolutionCount,
  resolution,
  keepResolutionMounted,
  children,
}: {
  value: ExposureTab;
  onChange: (value: ExposureTab) => void;
  resolutionCount: number;
  resolution: ReactNode;
  keepResolutionMounted?: boolean;
  children: ReactNode;
}) {
  return (
    <Tabs
      className="investment-views__tabs"
      value={value}
      onValueChange={(next: unknown) => {
        if (next === "all" || next === "resolution") onChange(next);
      }}
    >
      <TabsList aria-label="Exposure views" variant="line">
        <TabsTrigger value="all">All exposures</TabsTrigger>
        <TabsTrigger value="resolution">
          Needs resolution{resolutionCount > 0 ? ` (${resolutionCount})` : ""}
        </TabsTrigger>
      </TabsList>
      <TabsContent value="all">{children}</TabsContent>
      <TabsContent
        value="resolution"
        keepMounted={keepResolutionMounted ?? false}
      >
        {resolution}
      </TabsContent>
    </Tabs>
  );
}
