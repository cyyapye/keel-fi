// Each range runs between these two visible elements in one authentic render.
// The optional action opens existing, synthetic UI before taking the crop.
const crop = (first, last = first, action) => ({ first, last, action });
const stat = (text) => `.stat:has-text("${text}")`;
const exact = (text) => `:text-is("${text}")`;
const row = (text) => `.record-row:has-text("${text}")`;
const expand = 'button:has-text("Cedar Robotics"):has-text("positions")';

// The original pinned catalogue still uses the canonical recipes below.
export const performance = {
  "portfolio-performance": crop(
    ".portfolio-snapshot__metrics > :first-child",
    ".portfolio-snapshot__metrics > :nth-child(2)",
  ),
  "net-worth": crop(".wealth-history__plot:has(.recharts-area-curve)"),
};

export const ownership = {
  portfolio: crop(
    ".portfolio-snapshot__top .panel__header",
    '.portfolio-chart__drilldown[aria-label^="View Cedar Systems"]',
  ),
  company: crop(
    ".exposure-group[data-open] .exposure-group__summary",
    ".exposure-group[data-open] .record-row:first-child",
  ),
};

export const history = {
  position: crop(
    ".holding-value-summary .holding-metric-heading",
    ".holding-value-summary .holding-value-amount",
  ),
  activity: crop(
    '.investment-history__record-trigger:has-text("Buy 40 shares")',
  ),
  lots: crop('.investment-history__record-trigger:has-text("40 shares")'),
};

export const baseline = {
  "baseline-refresh": crop(".baseline-example-outcome"),
  "baseline-exceptions": crop(
    'article:has(strong:text-is("Everyday Savings"))',
  ),
};

export const obligations = {
  "obligations-proposal": crop(
    ".obligation-workspace .account .section-heading",
    ".obligation-review__facts",
  ),
  "obligations-review": crop(".obligation-workspace .account .field-group"),
  "obligations-impact": crop(
    ".obligation-workspace .impact .section-heading",
    ".obligation-workspace .impact table",
  ),
};

export const holdingDetail = {
  "holding-detail": crop(".holding-primary .holding-value-metric"),
};

export const reconciliation = {
  "holdings-total-position": crop(".holding-section-heading"),
  "holdings-total-valuation": crop(
    ".holding-valuation-editor > fieldset > .field",
  ),
};

export const runwayPlanning = {
  runway: crop(".runway-chart-heading", ".runway-months"),
  "runway-spending": crop(row("Rent"), row("Groceries")),
  "runway-companies": crop('.runway-company:has-text("Northstar")'),
  "runway-holdings": crop(".runway-narrow .runway-values:first-child"),
};

export const runway = {
  "planning-overview": crop(".hero .runway-comparison"),
  "planning-goal": crop(
    ".goal-preview .runway-comparison__label",
    ".goal-preview .runway-comparison__progress",
  ),
};

export const spending = crop(".cash-flow__comparison > div:first-child");

export const canonical = {
  portfolio: crop(".catalogue-drill-in-row"),
  company: crop(row("Brokerage A")),
  position: crop(".holding-metric-heading", ".holding-value-amount"),
  activity: crop(
    'h3:text-is("Buy · Northstar Robotics")',
    'p:text-is("10 shares · $1,800 paid")',
  ),
  lots: crop(
    'h3:text-is("Remaining lot · 100 shares")',
    'p:text-is("$15,000 reported basis")',
  ),
  "holdings-total": crop(stat("Known total")),
  "holdings-total-position": crop(
    ".holding-section-heading",
    'p:text-is("Value unavailable")',
  ),
  "holdings-total-valuation": crop(
    exact("GP statement"),
    'p:has-text("The GP reports $25,000")',
  ),
  "closing-price": crop(".catalogue-valuation-prompt"),
  "closing-price-watch": crop(".watch-news-meta", ".watch-news-content h3"),
  "closing-price-watch-decisions": crop(
    ".watch-news-meta",
    ".watch-news-summary",
  ),
  "closing-price-watch-all": crop(".watch-updates-heading"),
  "closing-price-review": crop(
    ".valuation-comparison__source",
    ".valuation-comparison__quote",
  ),
  "closing-price-watch-review": crop(
    'a:text-is("Back to Decisions")',
    'h2:text-is("Valuation source")',
  ),
  "gp-refresh": crop(row("Summit SPV"), undefined, expand),
  "gp-separate": crop(row("Summit SPV"), undefined, expand),
  "gp-choice": crop(".catalogue-valuation-prompt"),
  "gp-once": crop(row("Summit SPV"), undefined, expand),
  "gp-choice-vale": crop(
    'p:text-is("Value unavailable")',
    'p:has-text("Vale has 20 reviewed")',
  ),
  "gp-choice-review": crop(
    'p.eyebrow:has-text("Vale SPV")',
    'p:has-text("Only Vale SPV")',
  ),
  "gp-refresh-review": crop(".purchase-proxy-confirmation"),
  "gp-once-review": crop(".purchase-proxy-confirmation"),
  "baseline-refresh": crop('p:has-text("Capture result · The plan now uses")'),
  "baseline-exceptions": crop(
    'article:has(strong:text-is("Synthetic reserve cash"))',
  ),
  "observed-burn": crop(stat("Reviewed proposal")),
  "planning-overview": crop(
    'p.eyebrow:has-text("Primary goal")',
    "p.hero__copy",
  ),
  "planning-goal": crop(".goal-preview .eyebrow", ".goal-preview h2"),
  "planning-scenario": crop(stat("Conditional value")),
  "planning-history": crop(".history-content h2", ".history-content p"),
  "evidence-watch": crop(
    'article:has(h3:has-text("Horizon SPV")) .watch-news-meta',
    'article:has(h3:has-text("Horizon SPV")) h3',
  ),
  "evidence-review": crop(
    ".evidence-screen .page-intro h1",
    ".evidence-screen .page-intro p:not(.eyebrow)",
  ),
  "evidence-review/unavailable-report": crop(
    '.evidence-screen .notice:text-is("This update is no longer available in the inbox.")',
  ),
  "evidence-review/evt_watch_harbor_series_c": crop(
    'article:has(h2:text-is("Synthetic Series C financing announcement")) header .eyebrow',
    'article:has(h2:text-is("Synthetic Series C financing announcement")) header h2',
  ),
  "evidence-review/synthetic-news-event": crop(
    'article:has(h2:has-text("Harbor opens")) header h2',
  ),
  "evidence-review/evt_harbor_statement_mark": crop(
    'article:has(h2:has-text("Horizon SPV")) header',
    'article:has(h2:has-text("Horizon SPV")) .value-change',
  ),
  "evidence-review/proposals/apply-ignore": crop(
    'article:has(h2:has-text("Northstar Robotics")) header',
    'article:has(h2:has-text("Northstar Robotics")) .value-change',
  ),
  // Direct entry carries no decision or scenario. Do not imply a prior save.
  "evidence-scenario": crop(
    '[aria-label="Scenario workspace excerpt"] h1',
    'p:text-is("Open a report and choose Scenario only to see its context here.")',
  ),
  "obligations-proposal": crop(
    ".obligations-card .section-heading",
    ".obligations-card .obligations-pair",
  ),
  "obligations-review": crop(
    ".proposal-reserve-impact .section-heading",
    ".proposal-reserve-impact .stat-group",
  ),
  "obligations-impact": crop(".empty-state h2"),
  "source-updates-sources": crop(
    'article:has(h3:text-is("Demo Cedar Fund")) h3',
    'p:has-text("Observation date: 15 November")',
  ),
  "source-updates-outcome": crop(stat("Value Keel uses")),
  "source-updates-entities": crop(
    'article h3:text-is("Legal entity context")',
    'p:text-is("Product route: /holdings/entities")',
  ),
  "app-access-settings": crop('h2:text-is("App access")', ".tabs-list"),
  "app-access-consent": crop(
    'h2:text-is("Demo analysis app")',
    'p:has-text("Incoming request")',
  ),
  "app-access-lifecycle": crop(
    '.record-item:has(h3:text-is("Demo analysis app"))',
  ),
};

for (const scenario of [
  "closing-price",
  "gp-refresh",
  "gp-separate",
  "gp-choice",
  "gp-once",
]) {
  for (const position of ["grove", "summit"]) {
    const basis = ".holding-value-metric p.holding-metadata";
    canonical[scenario + "-" + position] = crop(
      ".holding-metric-heading",
      basis,
    );
  }
}

// The IPO has a second, reference-only public price. Its two position crops
// show that reference alongside each vehicle's independent GP mark/estimate.
for (const position of ["grove", "summit"]) {
  canonical["closing-price-" + position] = crop(".holding-price-sources");
}

// Preserve the reviewed Discovery crops for the matching synthetic account states.
// The separate Anthropic example has different report identities from canonical Watch.
export const approvedCash = {
  "cash-history": "accounts",
  "cash-history/recent": "recent",
  "cash-history/full": "full",
};
export const approvedDiscoveryWatch = {
  "watch/anthropic-alder-spv-i-quarterly-statement": "watch",
  "watch/anthropic-alder-spv-i-quarterly-statement/review": "review",
};
