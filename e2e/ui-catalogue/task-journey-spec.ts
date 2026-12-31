/** Read-only walkthrough evidence. No product routes are followed by the catalogue. */
export const taskSourceRevision = "06e63a7ea70873dfecf1f4d701163dae3bd49b9c";
export type TaskStep = {
  id: string;
  title: string;
  route: string;
  source: string;
  owner: string;
  action: string;
  result: string;
  context: string;
  alternate: string;
};
export type TaskJourney = {
  id: string;
  title: string;
  areas: string[];
  steps: TaskStep[];
};
export const taskJourneys: TaskJourney[] = [
  {
    id: "portfolio-changes",
    title: "How has my portfolio changed?",
    areas: ["overview"],
    steps: [
      {
        id: "portfolio-performance",
        title: "Review performance",
        route: "/",
        source: "apps/web/src/PortfolioSnapshot.tsx",
        owner: "Overview summarizes current investments and cash.",
        action:
          "Open Performance basis to compare the headline and strict returns.",
        result:
          "Inspect cost basis, eligible holdings, private TVPI and DPI and the inputs behind each return.",
        context:
          "Returns cover open investments since purchase. Portfolio value includes cash.",
        alternate:
          "A private holding valued at cost contributes to the estimate. Its reported funding alone cannot establish DPI.",
      },
      {
        id: "net-worth",
        title: "Explore net worth",
        route: "/",
        source: "apps/web/src/WealthChart.tsx",
        owner: "Overview owns the time range and the selected observation.",
        action:
          "Choose a timeframe and hover, tap or use the arrow keys to inspect a point.",
        result:
          "The headline follows the selected balance. The dollar and percentage changes use the opening balance for that range.",
        context:
          "Net worth includes debt. Changes can include transfers and changes in coverage.",
        alternate:
          "Leave the plot, tap outside it or press Escape to restore the latest total.",
      },
    ],
  },
  {
    id: "cash",
    title: "How has my cash balance changed?",
    areas: ["holdings"],
    steps: [
      {
        id: "cash-history",
        title: "Recent and full account history",
        route: "/holdings",
        source: "apps/web/src/CashHoldings.tsx",
        owner:
          "The Cash section in Holdings owns the selected account, history pages and return focus.",
        action:
          "Expand an account and open its full history to inspect older balance changes.",
        result:
          "Recent history shows up to five changes. Full history shows exact amounts in pages of ten.",
        context:
          "History is read-only and scoped to the selected account and revision. Opening it stays within Holdings.",
        alternate:
          "A failed page keeps the last loaded entries. Try again loads the requested page. An empty history has its own state.",
      },
    ],
  },
  {
    id: "baseline",
    title: "What counts toward my financial independence target?",
    areas: ["holdings"],
    steps: [
      {
        id: "baseline-refresh",
        title: "Routine refresh",
        route: "/holdings",
        source: "apps/web/src/App.tsx",
        owner:
          "Holdings loads the baseline and refreshes eligible accepted source changes.",
        action:
          "Open Holdings after a routine change to an established planning baseline.",
        result:
          "The update runs automatically. The baseline panel closes when no source needs review.",
        context:
          "This capture starts on the main Holdings view with a previously confirmed baseline.",
        alternate:
          "Retry automatic update rereads the baseline after a refresh failure.",
      },
      {
        id: "baseline-exceptions",
        title: "Review one source",
        route: "/holdings",
        source: "apps/web/src/PortfolioBaselineReconciliation.tsx",
        owner:
          "The Holdings planning baseline owns the source queue and selected decision.",
        action:
          "Review a possible overlap, compare its effect on the plan, then decide or defer.",
        result:
          "A saved decision applies to the selected source. Holdings rereads the outstanding sources.",
        context: "Unresolved sources keep their previous planning treatment.",
        alternate:
          "A changed source rejects the stale decision. Reload Holdings and review the latest values before confirming.",
      },
    ],
  },
  {
    id: "observed-burn",
    title: "How does observed spending affect my runway plan?",
    areas: ["scenarios", "overview"],
    steps: [
      {
        id: "observed-burn",
        title: "Review spending, save a plan, and check later drift",
        route: "/scenarios",
        source: "apps/web/src/ObservedCashFlow.tsx",
        owner:
          "Scenarios owns burn treatment, the unsaved runway draft, and the explicit plan save. Overview monitors later reviewed actuals.",
        action:
          "Review the three-month spending categories, prepare a draft, and save the plan. In a later Overview, open Details and review the burn decision.",
        result:
          "Saving creates a new plan and forecast version. A separate reviewed observation can flag drift and lead back to Scenarios.",
        context:
          "Monitoring compares against the saved plan. Opening or deferring its decision preserves that plan.",
        alternate:
          "Changing a treatment updates the draft comparison. The current saved forecast remains in use until Save plan succeeds.",
      },
    ],
  },
  {
    id: "runway",
    title: "How long is my runway if I sell investments?",
    areas: ["scenarios"],
    steps: [
      {
        id: "runway",
        title: "Set a cash policy",
        route: "/scenarios?view=runway",
        source: "apps/web/src/Runway.tsx",
        owner:
          "Scenarios models cash after bills and sales from eligible investments.",
        action:
          "Change the minimum and refill target, then preview runway and inspect the month-end cash chart.",
        result:
          "The first sale and monthly ledger show when the plan needs cash and which investments cover it.",
        context:
          "This saved example uses hypothetical balances. Sales are simulated and leave holdings unchanged.",
        alternate:
          "Choose Warn only to compare immediate spending with reserve replenishment.",
      },
      {
        id: "runway-spending",
        title: "Edit recurring spending",
        route: "/scenarios?view=runway",
        source: "apps/web/src/RunwaySpending.tsx",
        owner:
          "Runway records each cost, payment currency and annual inflation rate.",
        action:
          "Edit rent or another expense. Choose a currency and review its dollar equivalent before previewing.",
        result:
          "The preview recalculates spending and sales using one rate per currency.",
        context:
          "The walkthrough uses example rates. Saved scenarios retain their assumptions.",
        alternate:
          "Supply a manual rate if the example has no quote for a currency.",
      },
      {
        id: "runway-companies",
        title: "Adjust growth and access",
        route: "/scenarios?view=runway",
        source: "apps/web/src/RunwayInputs.tsx",
        owner:
          "Runway keeps each company's growth assumption separate from the date its shares can be sold.",
        action:
          "Change annual growth, inspect the sale order and review the two Cedar distributions.",
        result:
          "Preview runway to see how prices and access dates affect the sales needed for bills.",
        context:
          "Unsold shares continue to change in value, including restricted holdings.",
        alternate: "Keep a holding unavailable to exclude it from sales.",
      },
      {
        id: "runway-holdings",
        title: "Check holdings left",
        route: "/scenarios?view=runway",
        source: "apps/web/src/RunwayProjection.tsx",
        owner:
          "Runway reports remaining shares and market values by company at each available checkpoint.",
        action:
          "Switch on Exact figures, compare years, then name and save a copy of the scenario.",
        result:
          "A saved copy reopens with its assumptions and can be compared with the original.",
        context:
          "Examples stay in this walkthrough. The active plan and portfolio stay unchanged.",
        alternate:
          "Use Fail next save to retry a draft, or restart to return to the original example.",
      },
    ],
  },
  {
    id: "planning",
    title: "How does a goal become a saved plan?",
    areas: ["overview", "goals", "scenarios", "forecasts"],
    steps: [
      {
        id: "planning-overview",
        title: "Overview",
        route: "/",
        source: "apps/web/src/App.tsx",
        owner:
          "Overview and Goals navigation; selectedGoalId / requestedGoalId are React state.",
        action:
          "Open a goal from Overview, or choose Goals from main navigation.",
        result:
          "The Goals workspace opens; choosing a saved goal loads its current form. Choosing a template starts a draft.",
        context:
          "The goal selection is in memory, not a goal ID URL or a guaranteed reload-restored selection.",
        alternate:
          "A new template is not an accepted goal. Missing goals require creating a draft; do not invent a saved version.",
      },
      {
        id: "planning-goal",
        title: "Goals",
        route: "/goals",
        source: "apps/web/src/App.tsx",
        owner: "Goals chooseGoal, chooseTemplate, previewInput and submit.",
        action:
          "Review the synthetic goal draft and its forecast preview; provide a change note, then Save new version.",
        result:
          "Successful save records a goal version and matching forecast snapshot. This walkthrough does not save anything.",
        context:
          "Draft and preview belong to the selected goal form. A preview is not a saved version; the change note is required.",
        alternate:
          "Invalid fields or an empty note block save. A failed save shows an error rather than claiming a new version.",
      },
      {
        id: "planning-scenario",
        title: "Scenarios",
        route: "/scenarios",
        source: "apps/web/src/App.tsx",
        owner: "Scenarios draft, hasDraftChanges and save state.",
        action:
          "Manually choose Scenarios in main navigation. Edit assumptions, compare the draft, then Save scenario.",
        result:
          "The scenario is saved separately from the goal. Editing a draft alone does not replace accepted planning state.",
        context:
          "This is a manual route change, not a redirect after goal save. No goal-draft transfer or restored selection is asserted.",
        alternate:
          "Unsaved draft and saved scenario remain distinct. A failed scenario save retains an error; no successful version is implied.",
      },
      {
        id: "planning-history",
        title: "Forecast History",
        route: "/history",
        source: "apps/web/src/App.tsx",
        owner: "ForecastHistory saved version/trigger forecast list.",
        action:
          "Manually choose Forecast History in main navigation; inspect recorded versions and their forecasts.",
        result:
          "Read-only historical comparison of saved decisions. There is no restore or overwrite action in this walkthrough.",
        context:
          "History is a separate route, not an automatic redirect after saving a scenario. Saved snapshots are not live draft previews.",
        alternate:
          "If no snapshots exist, there is nothing to compare. Exact cross-route scroll and selection restoration are not verified.",
      },
    ],
  },
  {
    id: "evidence",
    title: "What can I decide about this Watch report?",
    areas: ["watch", "evidence", "scenarios"],
    steps: [
      {
        id: "evidence-watch",
        title: "Portfolio Watch",
        route: "/watch",
        source: "apps/web/src/App.tsx",
        owner:
          "PortfolioWatch joins the observation to its evidence event. WatchNewsRow opens that event.",
        action:
          "Choose Review decision on a financing report or mapped statement. Open a sourced headline to inspect its document.",
        result:
          "The full Evidence Inbox opens and focuses the selected event, including after reloading its URL.",
        context:
          "The event ID identifies the report. The observation ID identifies the separate personal read receipt.",
        alternate:
          "Read news remains in All updates. An ordinary company update can be viewed without appearing in Decisions.",
      },
      {
        id: "evidence-review",
        title: "Selected report",
        route: "/evidence?event=evt_watch_harbor_series_c",
        source: "apps/web/src/App.tsx",
        owner:
          "EvidenceInbox focuses the matching card. EvidenceCard chooses actions from its claim and current status.",
        action:
          "Inspect the source and reported terms. Reject, choose Scenario only, or open Accept evidence to preview and confirm.",
        result:
          "Accepting the financing records reviewed company terms. A separate mapped financial report can also be applied to its named target.",
        context:
          "A company valuation has no holding impact calculation. Reviewing either report preserves the other report's status.",
        alternate:
          "Cancel closes the preview. Failed review stays in Evidence. An unavailable selected ID shows a notice alongside the remaining inbox.",
      },
      {
        id: "evidence-scenario",
        title: "Scenario context",
        route: "/scenarios",
        source: "apps/web/src/App.tsx",
        owner:
          "App records the scenario-only review, reloads data and passes the selected item to Scenarios.",
        action:
          "Choose Scenario only on the report, then inspect or dismiss its context in Scenarios.",
        result:
          "The evidence has a scenario-only review decision. Saving a scenario version requires a separate action.",
        context:
          "The banner belongs to the current app session. Reloading clears that context while the recorded review remains.",
        alternate:
          "A failed review stays in Evidence. Returning through normal navigation opens the inbox without an event selection.",
      },
    ],
  },
  {
    id: "obligations",
    title: "How should this obligation affect my runway?",
    areas: ["obligations"],
    steps: [
      {
        id: "obligations-proposal",
        title: "Next payment",
        route: "/obligations",
        source: "apps/web/src/ObligationReview.tsx",
        owner:
          "Pending statement, payment choice and combined plan comparison.",
        action: "Open To review and compare the next payment with the balance.",
        result: "The plan preview updates when the payment treatment changes.",
        context:
          "Reserve only the next card payment. Already included avoids counting it twice.",
        alternate:
          "An unknown payment requires a choice. Exclude the account or pause if unsure.",
      },
      {
        id: "obligations-review",
        title: "Review treatment",
        route: "/obligations",
        source: "apps/web/src/ObligationReview.tsx",
        owner: "Payment decisions, editable review note and Apply review.",
        action:
          "Choose how to count each payment. Check the combined plan impact and apply once.",
        result:
          "Applying records all decisions together. Review later pauses the draft during this visit.",
        context:
          "A loan payment can change monthly spending. Unsupported accounts stay excluded.",
        alternate:
          "An empty note blocks Apply. A failed save keeps the draft for retry.",
      },
      {
        id: "obligations-impact",
        title: "Saved review",
        route: "/obligations",
        source: "apps/web/src/ObligationReview.tsx",
        owner: "Reviewed statements, saved treatments and review notes.",
        action: "Inspect the reviewed statement, payment decision and note.",
        result:
          "The saved comparison shows the effect on cash and protected runway. No payment is sent.",
        context:
          "The comparison is available during this visit. Recent decisions and notes also appear after reloading the app.",
        alternate:
          "Keeping a previous review excludes the new report without replacing the accepted values.",
      },
    ],
  },
  {
    id: "source-updates",
    title: "What needs attention after a source update?",
    areas: ["holdings"],
    steps: [
      {
        id: "source-updates-sources",
        title: "Holding sources",
        route: "/holdings/sources",
        source: "apps/web/src/App.tsx",
        owner:
          "Holdings source/import route wiring and provider upload requestPreview.",
        action: "Inspect a source update and its routed import outcome.",
        result:
          "The outcome is addressed by /holdings/imports/:id. Eligible source rows can already have recorded deterministic policy decisions.",
        context:
          "The provider import flow is not the separate manual checkbox composition. Reference links do not upload or fetch any file.",
        alternate:
          "A failed preview is not an accepted update. Missing values remain unknown; absence from a partial private template is not a sale.",
      },
      {
        id: "source-updates-outcome",
        title: "Policy outcome & exceptions",
        route: "/holdings/imports/demo-import",
        source: "apps/web/src/HoldingImportOutcome.tsx",
        owner:
          "decisionSource, autoAppliedCount, ignoredCount and exception-only resolve.",
        action:
          "Read automatic/unchanged/older-skipped results. Review only rows without a policy decision; confirm legal position and owner before accepting an exception.",
        result:
          "Already-applied rows need no second Apply. Apply selected exceptions and dismiss the rest, or Dismiss exceptions, preserves prior holdings for dismissed rows.",
        context:
          "Routine source policy is documented in docs/architecture/source-update-policy.md. Identity cannot be established by ticker, name or equal value alone.",
        alternate:
          "Review later leaves exceptions unresolved. A resolution failure shows an error; the source policy has idempotent retries. No separate Check status control is claimed for this product screen.",
      },
      {
        id: "source-updates-entities",
        title: "Legal entity context",
        route: "/holdings/entities",
        source: "apps/web/src/LegalEntities.tsx",
        owner:
          "SavedEntityProfile, legal entity workspace; holdings subnavigation in app-navigation.ts.",
        action:
          "In Holdings, open Legal entities to check who owns a position.",
        result:
          "Different funds can hold the same company and still have separate ownership profiles.",
        context:
          "After an import, Back to holdings returns to the list. Choose the entity you want to inspect.",
        alternate:
          "Identity details stay masked. To fix invalid rows, correct the import.",
      },
    ],
  },
  {
    id: "app-access",
    title: "What can a connected app access?",
    areas: ["settings"],
    steps: [
      {
        id: "app-access-settings",
        title: "App access",
        route: "/settings",
        source: "apps/web/src/AppAccess.tsx",
        owner: "Connected apps / API keys tabs and grant list.",
        action:
          "Inspect connected apps or API-key access in Settings. For OAuth, connection starts from the requesting app.",
        result:
          "Existing grants show permissions and access lifetime. A new request arrives at /oauth/authorize; switching models does not require a new connection.",
        context:
          "This reference is a read-only walkthrough. It never starts OAuth, opens an external app, generates a credential or copies anything.",
        alternate:
          "Loading or failed access data is not an empty grant list. Expired and revoked access are distinct from active access.",
      },
      {
        id: "app-access-consent",
        title: "Requested scope & expiry",
        route: "/oauth/authorize",
        source: "apps/web/src/AppAccess.tsx",
        owner:
          "incoming context, requestedPermissions maximum, durationDays and authorization receipt.",
        action:
          "In the product, inspect the requesting app, choose permitted areas and lifetime, then authorize only the intended scope.",
        result:
          "Successful authorization creates the scoped grant and redirects to the requesting app. This walkthrough neither authorizes nor redirects.",
        context:
          "The authorization request is external route context, not a Settings tab. At least one area is required, within requested maximum permissions.",
        alternate:
          "Invalid or failed requests do not grant access. No realistic request token, callback URL, secret or credential is shown here.",
      },
      {
        id: "app-access-lifecycle",
        title: "Grant & key lifecycle",
        route: "/settings",
        source: "apps/web/src/AppAccess.tsx",
        owner:
          "Grant permissions/expiry, rename, revoke confirmation and key rotation.",
        action:
          "Manually return to Settings to inspect, change or revoke access. Key creation/rotation is a separate product lifecycle, not an OAuth step.",
        result:
          "Revocation ends the chosen grant. Key rotation preserves permissions and access expiry; it does not silently broaden scope.",
        context:
          "The catalogue describes the lifecycle only. There is no functional grant/revoke button, clipboard operation or generated key, even a realistic fake one.",
        alternate:
          "A failed mutation is not a successful revoke. Product key receipts are one-time disclosures; this reference never renders their values.",
      },
    ],
  },
];
