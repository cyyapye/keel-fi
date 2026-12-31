# Keel UI library

`@keel/ui` owns reusable control behavior and the current ink/canvas theme. The
executable catalogue imports those same sources; its synthetic state lives only
in `e2e/ui-catalogue`. Open **Reference → UI catalogue** in the desktop sidebar
or mobile menu, or `/ui/` on the local/preview origin. **Back to Keel** returns
to the application. The page is a separate static reference bundle, makes no
portfolio API requests, and uses only synthetic browser fixtures. Preview's
existing access policy still applies. `make ui-catalogue` remains available as a
standalone server; rebuild/restart that server after changing shared sources.

## Agent entry point

Run `make ui-guide` for the searchable index, then
`make ui-guide UI_QUERY=RecordGroup` (or `UI_QUERY='infinite scroll'`) for the
relevant APIs, usage rules, required states, example code and verification
paths. The same index ships at `/ui/agent-index.json`; each entry links to a
focused JSON reference. Compositions such as history, import, progress and
recovery are indexed alongside components and are explicitly marked as
application recipes.

The generator reads current exports and declarations, canonical rules from this
document, and the actual typechecked catalogue examples. JSX fragments include
the owning function location for state/import context; they are not standalone
copy-paste components. Demo state and fixture-only CSS stay in browser tests.
Use the current theme tokens and check the rendered result. Export coverage and
source freshness do not establish visual quality or complete state coverage.

## Maintain the guide with UI changes

The agent changing a shared component, approved composition or usage rule owns
the affected guide inputs in the same change. The generated JSON is build
output; never edit it directly.

| Input                                           | Update when                                                                                       |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `packages/ui/src`                               | The shared API, behavior or theme changes.                                                        |
| This document and `docs/product/ui-and-copy.md` | An approved usage or design rule changes. Keep each rule in its canonical location.               |
| `e2e/ui-catalogue/catalogue-manifest.ts`        | Exports, grouping, catalogue destinations or required states change.                              |
| `e2e/ui-catalogue/agent-guidance.ts`            | When-to-use guidance or rule/example references change.                                           |
| `e2e/ui-catalogue/*.tsx`                        | A component or composition needs a new or corrected rendered example. Synthetic state stays here. |

Renaming or removing a control includes migrating its inventory, guidance and
example references. Read the affected prose against actual behavior: a valid
link does not establish that a recommendation is still correct. Reusing an
existing pattern without changing its contract needs no guide edit.

Query the affected entry with `make ui-guide UI_QUERY=...`, inspect its matching
catalogue example when appearance or behavior changed, and run the relevant
checks below. In particular, `make test TEST_ARGS=scripts/ui-guide.test.ts`
checks export coverage and rule/example references. Keep the UI skill's existing
scope rules for mechanical corrections and material changes. The handoff names
the updated inputs and checks, or explains why no guide update was needed.

## Approved design and scope

The current-theme catalogue revision v2 was approved on 2026-10-23. Its scope
includes disabled controls, tab styling, typography hierarchy, components and
compositions, borderless failures, concise save errors and the two
collection-loading modes. This does not adopt the earlier alternate theme v3.

The corresponding examples are retained in the repository catalogue. Shared
controls include Checkbox, RadioGroup, LoadingStatus, Spinner, CollectionFooter,
Field/FieldGroup, RecordItem and Text. Generic tabs and disabled states now use
the approved styles. Current palette and spacing tokens remain authoritative in
`packages/ui/src/styles.css`.

History/change/citation, import review, measured progress, provider reconnect
and route recovery remain compositions. Their examples use shared controls;
their financial meaning, accepted decisions, provider policies, authentication,
validation and navigation belong to the application. There is no generic Table,
provider controller, financial history model or form state engine in the
library.

## Type and spacing hierarchy

In a journey, let `PageHeader` own the spacing between its eyebrow, title and
description. Catalog layout styles may position the whole header. Its internal
spacing should match the same header in the app.

Use `SectionHeader` for sibling groups with the same visual role; select its
heading level for document structure. Use `Text variant="primary"` for the
principal fact within a group, ordinary `Text` for related values,
`variant="supporting"` for provenance/help and `variant="small"` for compact
secondary tokens. Primary facts are 14px/600, body 14px/400, supporting text
13px/400 and small text 12px. Page/section headings retain the current theme.

Use 8px within related facts, 12px after a compact group heading and 24px
between sibling groups. These roles express relationships, not a rule that every
heading must dominate the primary financial answer. Show each fact once. Omit
labels when the value and surrounding context establish meaning; keep explicit
labels in forms. RecordItem supplies a wrapping title, related detail, optional
source metadata, trailing action and optional expanded content without a card
border.

Use `SectionHeader` with `trailingStat={<Stat ... />}` when a section has a
leading heading and a total that summarizes its content. The total aligns to the
right on wide screens and stacks below the heading on narrow screens. Use
`descriptionPlacement="title-group"` when there is a heading description. Keep
list controls such as sorting below the heading and total.

On Holdings, format totals and row values with `formatHoldingsAmount` from
`@keel/ui/money`. Use whole currency units below one thousand and up to one
decimal with K or M above it. A positive balance below one unit reads `<$1` in
USD, and parentheses indicate a negative sub-unit balance. Sum and sort the
original minor units. Position and full cash-history details show exact amounts.

Use natural phrases for simple counts, such as “2 linked sources · 1 reviewed
change”. Reserve DataList label/value rows for relationships that need the
label, such as previous versus accepted names. In a compact identity summary,
keep the name prominent, related company at body size, investor at the
supporting role, and formation date/place with a masked identifier on one small
muted line. Let that line wrap naturally on mobile. Do not repeat “held by”,
“formed” or “ending” when the context and values already establish the meaning.

For a highlighted financial metric, use `Stat variant="financial"` with a 12px
label, a bold responsive 22–24px value and 13px supporting facts. Keep 8px
between label, value and optional detail. Next payment and Latest GP mark use
this same hierarchy. Keep the unit, dated source or comparison with the amount
it qualifies. Omit empty detail. Ordinary labeled facts keep their DataList
treatment. The owner selected A at `905517da` with a larger bold value and
matching payment and GP mark spacing for the local catalogue and shared pattern.

Stat supplies block layout and 8px between value, label and detail; inline stats
keep the same separation horizontally. Existing domain compositions may override
that rhythm. MetricCard eyebrows use the same faint tone as Keel's other
eyebrows. The catalogue reuses the homepage statistic and carousel compositions:
an ink background, padded slides, clear title/detail hierarchy and dot controls.
Swipe and keyboard navigation remain available; this featured-item pattern has
no arrow buttons or automatic rotation. Previous/Next remain optional low-level
exports, not a recommendation to add them to the homepage pattern.

The line-chart example follows Keel's existing chart treatment: 2.5px line,
outlined points, readable ticks and hover/tap/keyboard details. ChartContainer
provides the shared surface and tooltip; chart-specific marks remain composition
properties rather than changing every chart type globally.

## Value changes

Use `ValueChange` for two ordered values of the same fact. The earlier value has
a light neutral fill pointing toward the darker, plain next value. Both amounts
have the same type size and wrap in reading order. Supply formatted values and
accessible terms that describe their state. A pending report compares current
and reported values. An applied report compares previous and applied values.
After Ignore, show the retained value and identify the declined report
separately.

Use the prominent size for a focal comparison and `size="row"` for a ledger or
compact list. Balance History compares previous and new recorded balances,
independently of any accepted override. A first observation stands alone.
Distinguish an unavailable observation from zero. Recent history shows one
amount when both values round to the same compact text. Full history keeps both
exact values in the account currency. See the live examples under
[Data & layout](/ui/#display) and
[Cash account history](/ui/#journeys/cash-history).

## Alternating record rows

`RecordGroup` distinguishes related records with alternating row backgrounds;
`RecordRow` supplies title, related detail, value, metadata and action slots.
Odd rows use the light ink wash and even rows show the canvas, without
additional row dividers. Each row has 16px inner padding. The title is 14px/600,
value 16px/650, and supporting text 13px/400. A narrow row keeps the value
beside its identity and the action beside its supporting facts. At 600px of
available group width, the action occupies a trailing column. In Holdings, a
position name and its amount are paired primary facts. Both use 14px/600 and
share a first baseline even when the supporting details wrap. The detail chevron
stays in a trailing column on narrow screens.

Use this composition inside an expanded disclosure when its records belong to
one parent, including a single record. Keep parent-level copy, sharing,
pagination and other sections outside the group. A single record uses the first
shaded row; each group starts its alternation again. Do not apply this treatment
to every disclosure. Use the existing `RecordItem` for standalone records with
richer expanded content.

Use `RecordGroup layout="value-changes"` with `RecordRow` and
`ValueChange size="row"` for dated comparisons. Each group shares content-sized
previous and next columns. Right-align tabular amounts so the digits and the
pointed fills line up across entries. Center the dates and comparisons in each
wide row. Move the date above both amounts when the group is narrow. Place a
single recorded amount in the next column and put any first-recorded note with
the date. Use the same alternating wash inside an account disclosure. Its
transparency lets the wash add contrast on both the canvas and a shaded parent.
See [Cash account history](/ui/#journeys/cash-history).

Use `RecordGroup layout="disclosures"` for a list of comparable disclosure
summaries, such as company exposures. Give each `Collapsible` a list item role.
The odd summaries are shaded when there is more than one result. Expanded
content has its own surface. Keep headings, controls and pagination outside the
group.

In Holdings journeys, Cash and Exposures share the shipped section-heading
hierarchy. Render the Exposures heading and summary with
`HoldingsExposureSection`. Count each legal position once and exclude cash. Use
**Known total** when some positions lack a value. A reported zero counts as a
valued position. Use `ExposureTabs` for **All exposures** and **Needs
resolution**. With multiple exposures, use `ExposureValueSort` to sort both the
companies and their positions. Its accessible name announces the current order
and what the next click will do.

Within a public exposure, promote the account name and show a shared dated price
once. Keep legal vehicles distinct in private or combined exposures. Label an
estimate by basis and a partial total as known value. When an exposure has no
supported amount, use supporting text to show it is excluded from the total. The
application owns arithmetic, source dates, allocation meaning, navigation and
collection limits. The catalogue covers multiple rows, a single row, long names,
unavailable values and empty state.

## Controls and form feedback

Choose the field surface by editing context, consistently within a form. Line
fields suit compact inline edits to short record values. Quiet filled fields
suit dedicated forms and longer entry. Textareas always use the filled surface
and 12px inner padding so their editable area is visible. Surface treatment does
not encode editable versus read-only state; present non-editable facts as text.

Quiet buttons are low-emphasis, link-like actions with the same horizontal
padding as other buttons of their size. Use TextLink when the action belongs
inline with prose; do not shrink a button's padding to imitate a text link.
Plain buttons inherit surrounding typography and preserve any assigned type size
and weight on hover.

EmptyState children are the inline description rendered as a paragraph, with
inline links when they form part of that prose. Put standalone controls and
ActionGroup in its `actions` prop. The separate slot keeps block controls
outside the paragraph and retains the shared text sizing and spacing.

Use Switch for a preference that takes effect immediately, such as **Exact
figures**. Keep the label stable. The label and track share one 44px keyboard
and touch target. The light track has no border. Thumb position and the
accessible checked state identify the current value. Keep the keyboard focus
outline on the whole control. Disable both parts together when unavailable. Use
Checkbox for a choice submitted with a form.

Checkbox carries its own visible label, optional description and disabled/mixed
states. Use `accessibleLabel` when a short visible label needs record context
for assistive technology. Keep the domain's actual boolean decision in the
caller. RadioGroup is for compact exclusive choices; ChoiceGroup remains the
larger comparison pattern. Both keep disabled options and keyboard operation
explicit.

Field's existing children API remains valid. Use its render function to
associate a control with its label, description and error without including
helper text in the accessible name:

```tsx
<Field
  label="Source name"
  description="Use the name on the document."
  error={error}
>
  {(control) => <Input {...control} value={draft} onChange={updateDraft} />}
</Field>
```

Spread these props onto the actual control, including SelectTrigger when using a
select. FieldGroup supplies a fieldset and legend for related controls. Field
validation is presentation; the owning form and server remain authoritative.

Use DatePicker for date selection in application forms. Input with `type="date"`
uses the browser's native calendar and bypasses the shared calendar behavior.
Compose DatePicker with Field's render function so the trigger retains the
visible label, description and error associations:

```tsx
<Field
  label="Investment date"
  description="Leave blank if unknown."
  error={error}
>
  {(control) => (
    <DatePicker
      {...control}
      aria-label="Investment date"
      value={date}
      onValueChange={setDate}
      max={latestDate}
      disabled={saving}
    />
  )}
</Field>
```

The form owns date requirements and validation. DatePicker's `required` option
also removes the clear action. Keep optional dates clearable, including when a
related amount requires a date before saving. Preserve the task's bounds and
disabled state when replacing a native date field. For paired dates in a form,
use `anchorToField` to keep the visible field label clear of the open calendar.

Show a Spinner with meaningful pending text on the action being performed.
LoadingStatus supplies one polite status announcement. Disable duplicate
submission, keep the draft after a failed save and disable unchanged
resubmission. Routine failures use body-size text at weight 500 beside the
action, without a surrounding box. State the failure and provide a retry when
useful; omit “your edit is still here” when the retained draft is already
visible. Do not add a success banner that duplicates the visible result.

## Selection and responsive navigation

Selected, unselected, disabled and focused are distinct states. A selected tab
identifies the visible panel; a disabled tab cannot be selected. The keyboard
focus outline identifies where the next key press goes and can coexist with
either selected or unselected styling. An ordinary primary action's dark fill
indicates importance, not selection. Only toggle actions have a persistent
pressed state. The catalogue's foundation demo uses manual tab activation so
focus movement and selection can be inspected separately; see the
[WAI-ARIA tabs pattern](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/).

The shared keyboard-focus fallback uses a crisp outline, without a blurred
shadow. It does not decorate headings or other non-interactive navigation
targets with `tabindex="-1"`. Interactive controls retain their visible
keyboard-focus treatment, including controls using roving tab order.

Use tabs for related alternate views with one panel visible. Keep a short tab
set only while full labels and usable touch targets fit without wrapping,
truncation or horizontal scrolling. For crowded section navigation, use the
existing SectionNavigation dropdown. Its default presentation switches at 700px
or less of viewport or container width, preserving the chosen section. The
explicit mobile-tabs variant remains available for existing task-specific
layouts; verify its labels and targets at the narrowest supported width.

Use visible sections when information is needed together for comparison, and
disclosures for optional supporting detail. A screen being mobile does not by
itself require tabs to become disclosures.

Use **DropdownNavigation** to switch between a short list of destinations. Show
the current destination and chevron on a transparent trigger with no underline.
Keep the label and keyboard focus outline visible. For route changes, browser
Back returns to the previous view. A picker that switches examples in place
keeps the current journey and its existing reset behavior.

Catalogue examples live in their permanent categories: choice and form controls
under Forms & actions, responsive navigation under Interactions, and both
collection modes under Collection loading. The former additions URL opens Forms
& actions for compatibility.

Separate application reference links from core task navigation with a labeled
Reference group, including in the mobile menu. Keep them reachable by keyboard
and allow the menu/sidebar to scroll on short screens.

The Component index is permanent navigation and export coverage, not a claim
that every state has been verified. Keep its links and documented states
current. The [initial adoption audit](ui-adoption-audit.md) is historical
documentation; it no longer appears in the catalogue. Its old URL opens the
component index.

## Collection loading

CollectionFooter is one count/loading/retry/end presentation with two modes:

- **Automatic:** the collection is the main page content and no meaningful
  section or page footer follows it. Load near the end of the visible rows.
- **Manual:** another section/footer follows or the task needs an explicit
  stopping point. Keep that content reachable with Load more.

Both modes retain a keyboard-accessible button, support unknown totals and stop
on a failure until explicit retry. Automatic appends must not move focus or
reset scroll. A manual request should focus the first new record once it is
rendered. The catalogue demonstrates that focus policy in the owning collection.

Supply `shown`, optional `total`, `hasMore`, `busy`, optional `error`, and a
stable `onLoadMore(source)` callback. `source` distinguishes automatic from
manual activation. Automatic observation disconnects after one activation; the
owner updates the count/pending/error state. Always set `busy` synchronously
when starting asynchronous work and guard duplicate requests in the data owner.

The application owns cursors, cancellation, filtering, scroll restoration,
request budgets and bounded DOM/windowing. Infinite loading is not permission
for unbounded rows or requests. Numbered pages are appropriate only when a task
needs addressable pages or direct jumps. The catalogue is capped at 15 synthetic
rows; it is not a production-scale proof.

## Verification and enforcement

Use the UI catalogue as the source of truth for journey styling and for
implementing those journeys in the app. When two journeys show the same product
screen, carry its documented components, heading roles, spacing and control
placement across both. Record an approved variation here and in the affected
catalogue examples before using it in the app.

Every journey that opens Portfolio Watch shows the full Watch header. The
reference is `/ui/#journeys/evidence-watch`. Start with “Portfolio Watch” and
“Public news and updates for your private holdings.” Follow with the heading for
the active list and its Unread, Decisions and All updates filters. Use this same
composition for the closing-price journey and each of its filter routes. Keep
the journey's own task title outside the Watch screen. Each report supplies its
own facts and applicable actions.

Watch news, filings and closing prices share the Evidence Watch row layout.
Place the company and available source above the headline, show the relevant
dates below it, and align actions in the same place. Use the reference headline
size at each breakpoint (19px on desktop, 18px on phone). News can include the
reported event and its publication and discovery dates. A filing links to the
document and identifies the filing type and share class when known. A closing
price shows its price per share and trading date, with a valuation review action
when a decision is due.

Use the same outlined action in the Watch row to open a review. “Review
decision” opens the selected report in Evidence. “Review valuation” opens the
closing-price comparison for the eligible positions. Preserve the link or button
semantics appropriate to each destination. A review action already communicates
that a decision is needed. Omit the redundant “Decision needed” label beside it.
Keep substantive statuses, Evidence badges, counts and decision outcomes.
Separate multiline Watch reports with a quiet, thin divider so each headline,
source, date and action read together. Use alternating fills for dense Cash
history rows where the eye tracks a date across aligned amount columns.

In catalogue Watch captures, keep every pending decision in Unread and
Decisions, even when an older personal read receipt exists. Its review action is
available in all three filters. Omit both per-row read actions until the
decision resolves. Then use its existing personal read status. Opening a source
or visiting review preserves both the decision and the personal receipt. Link a
sourced headline directly to its matching document in a new tab. For a mapped
statement use the same destination as its Evidence citation. Keep a headline
plain when that source has no available document.

In Unread, offer the quiet “Mark N updates read” action when at least two
ordinary or resolved unread items are eligible. Place it immediately after the
three filters in the section header, outside the named filter group. Keep it
with the filters when the header wraps above the updates. Count only eligible
items and update their personal read state together. Keep Unread selected and
return keyboard focus to its button. Keep the selected filter and read receipts
on reload. Use `watchTriage`, `WatchReadAction` and the `PortfolioWatchScreen`
bulk action across the catalogue journeys. The shipped Watch application keeps
its existing read behavior pending a separate rollout.

When the Watch Unread filter reaches zero, use the Evidence Watch empty state in
every journey. Show its icon and “No unread updates” heading, followed by “Read
news is available in All updates.” The Decisions filter has its own outcomes and
actions, including a return to Holdings when applicable.

The
[Apply / Ignore proposal](/ui/#journeys/evidence-review/proposals/apply-ignore)
uses the Evidence Inbox header and standard Evidence report card for one mapped
position. In both mapped Evidence catalogue examples, lead with the named legal
position and its value change. Place the supporting statement directly beneath
the comparison, before decision actions. Use `StatementCitation` for a single
readable statement title and its effective date. A title with an accessible
source document is a native `TextLink` opening that specific document in a new
tab, so the review and its outcome stay in place. If no document is available,
show the citation as text. Keep retrieval metadata secondary. Preserve this
citation in pending, applied and ignored states. A statement shows its own
position, date and reported value. Keel’s prior or retained value belongs in the
review.

Use the lead type role for the position and the same 22–24px value role on both
sides of the comparison. The current amount sits on a muted grey shape pointing
toward the darker, plain reported amount. Both are borderless and undecorated,
with screen-reader labels appropriate to the decision state. Use body text for
the source and effective date and supporting text for retrieval. The retained
current amount after Ignore uses the same value size. The two-action example
offers Apply and Ignore. Omit numerical confidence, forecast impact, snapshot
guidance and the review-policy paragraph. A failed decision keeps the report
pending and allows a retry. Each outcome shows the resulting position value. On
Ignore, show the retained current value first and label the declined report
separately. The owner approved the mapped card and lighter comparison at
`fcb8b08b`. Apply and Ignore remain catalogue-only for this scoped case. The
[shipped report review](/ui/#journeys/evidence-review) continues to show the
actions applicable to each report.

Show example pickers, simulated events, failure switches and resets in one
`CaptureControls` group immediately above the captured screen, after journey
navigation. Preserve that order in the DOM, keyboard sequence and both viewport
layouts. Give the group an accessible name and show its controls directly. Omit
duplicate journey titles, group headings and implementation notes. Use
**DropdownNavigation** for switching examples, with a short label such as
**History example**. Place any preview or failure buttons and quiet reset
actions beneath it. A single divider spans the content below the group. Keep
keyboard focus on the action when Preview and Restart replace one another. If
restarting leaves only the scenario picker, focus the picker. Omit the group in
a state with no demo action. Keep product inputs, review actions and navigation
inside their screen. When a reset opens the initial screen, keep keyboard focus
on its reset action.

When a journey opens a holding position, use the standard position screen with
its position title, return link to the originating view and shared value
summary. A valuation journey lands at the valuation section of that screen. The
closing-price and GP journeys use the same position presentation. Show the
selected valuation basis and its supporting source, date and shares when known.
An observed close can appear alongside a selected GP estimate. Keep the
distinction visible. Use the same position header and return behavior for
journeys that open linked records, investment terms or fees on that position.

Both `make lint` and CI's `make lint-typecheck` run `pnpm lint:css` over CSS
files in the web app, shared UI and executable catalogue. Use the theme's
`--space-*` and `--text-*` tokens. Matching px values and rem equivalents at the
16px design reference are accepted, as are zero spacing and auto margins. Checks
cover gap, margin and padding (including logical sides), font size, weight,
family, the font shorthand and local overrides of the theme tokens. The
catalogue uses 400 for regular text, 600 for emphasis and 800 for field labels.
Explicit Text variants and the catalogue's three named grouping examples also
have role-specific checks. Rendered review still determines whether each screen
chose the appropriate role and grouping.

The [existing stylesheet inventory](../engineering/ui-style-debt.md) groups
off-scale declarations by screen or shared component area. Some older display
and control treatments need design review before changing them. Run
`pnpm lint:css --report "Cash accounts"` for matching live file and line
locations. New occurrences, changed values and moves to a different selector or
breakpoint fail lint. Use `pnpm lint:css --prune` after a fix to remove resolved
entries. Add a new shared treatment through the theme and its documented
catalogue role.

`make lint` enforces `keel-ui/shared-controls` and
`keel-ui/no-inline-control-restyle` in `apps/web/src/**/*.tsx` and
`e2e/ui-catalogue/**/*.tsx`, including journey and prototype consumers. Native
links, buttons, inputs, selects, textareas and disclosures belong in `@keel/ui`.
Named, aliased and namespace imports from that library use its documented
variants for appearance. Consumer inline styles may set explicit margins,
grid/flex placement and widths; `ChartContainer` also accepts runtime height
dimensions. Visual properties, opaque style objects and spreads inside the style
object are rejected. Shared implementations retain their styling ownership. This
is JSX enforcement: CSS selectors, forwarded prop spreads and app-local
compositions still require the existing browser checks and rendered review.

The review profile tracks lint, dependency, bundler and browser configuration.
Source roots include all regular files, including image/font assets and expected
browser images; symlinks and nonregular entries fail closed. A source or asset
change after capture invalidates its review packet.

The setup assessment retained the current controls, tokens and catalogue. The
approved source-update flow composes those controls with app-local policy and
decision ownership; it does not need a new public provider component. Broader
extraction candidates remain in `ui-refactor-targets.md` and are not
prerequisites for this workflow.

`e2e/ui-catalogue.visual.spec.ts` exercises the production controls at desktop
and mobile sizes: keyboard selection, disabled styles, help/error associations,
failed-save draft preservation, retry/end states, automatic loading failure
suspension, focus preservation and reduced motion. The catalogue fails on an
uncatalogued export. API requests in this test use the existing fail-closed
mocked fixture; the catalogue itself makes none.

`make typecheck` includes the catalogue's strict TypeScript project. Existing
shared-usage guards and app-specific browser tests remain required. Run focused
catalogue tests through `make e2e`, inspect changed PNGs, replay without
snapshot updates and finish with `make verify`. Do not treat catalogue
screenshots as proof of backend persistence or of an application flow not
exercised by them.

## Brokerage update composition

The application-local `PublicSourceUpdate` composes `Button`, `TextLink`,
`SearchSelect`, `RecordGroup`, `RecordRow`, `Collapsible` and `FormMessage`. It
owns the source comparison, exact accepted-total effects, report-scoped ignores,
saved decision history and bounded activity. Verified inventories reuse the same
rows for closures, share changes, returns and reported cash. Pagination renders
at most 20 activity records, and one earlier report at a time; historical rows
use immutable reported values and have no financial actions. Keep those
financial and acceptance rules in the application and source-update policy.
Existing control variants, placement, keyboard behavior and catalogue states
apply; no new provider abstraction or shared control API is introduced. The real
API/D1 browser flow covers automatic matching, selected corrections, failed
saves and status checks on desktop/mobile. Generated component guidance stays
unchanged because the reused control contracts are unchanged.

## Journey screen scope

Use the discovery title in the journey breadcrumb. **Journeys** returns to the
index. Keep the current step in the step strip when the journey has one. A
**Shipped ↗** pill opens the available Keel screen in a new tab. Keep the pill
unadorned on hover and show the standard focus outline for keyboard navigation.
Name its real destination in the accessible link label. A step that requires a
specific request and has no reusable URL shows its status as text. Proposals and
approved designs also show their status without a product link. Discovery and
component reverse references retain each example’s screen and scope.

## Journey discovery thumbnails

The owner approved catalogue-wide journey and step search with clickable
thumbnails, following the verified Cash and Watch → Evidence prototype at
`51fab37f6ffaff2022ccaa0916b469e04547c999`. Capture each linked state with
synthetic data. Link its thumbnail and caption together to that exact state.
Caption the thumbnail with the step action. Keep the screen, example scope and
product status searchable and available in the step and machine index. Find
component references in the step details and the Component index. Show Proposal
once beside the title of a journey made entirely of proposed steps. In mixed
journeys label the proposed steps beside their captions. Determine the journey’s
status from all its steps and alternate branches before applying search. Keep
Approved for implementation visible on the specific approved step. Keep
alternate states and branches distinct from the ordered path.

Use search and thumbnail strips as the journey index. Include product area names
and familiar task names as search terms so people can find a journey by either.
Keep existing step addresses valid for bookmarks and return links.

The IPO listing’s “Review valuation” and “Review from Watch” thumbnails open the
Valuation source example at the first $50/share close. Each link carries its
example context through decisions, navigation and reload. The sequential Watch
walkthrough keeps its own closing price, read state and source decision. Its
review requires a closing price and its Decisions entry requires a pending
decision.

Show the whole sequence when it fits. When it overflows, scroll horizontally
within the journey row and show the leading edge of the next thumbnail. Support
pointer, touch and keyboard navigation through the row so the final thumbnail
can come fully into view.

## Journey component references

Show **Components used** in a muted panel at the end of the journey step. Use a
single alphabetical list of distinct links in a lighter weight than the heading.
Link a compound control such as Select once through its main example. Keep
wrapped links close together and retain 44px-high touch targets. Keep the
individual parts and state descriptions in the component index and the reverse
**Used in Journeys** references.

Generate both directions of each component reference from the named product
screen and its rendered example. Identify the shared components used by the
task, including controls that appear only for a particular decision, draft,
error or result. Keep catalogue navigation and fixture controls outside the
screen’s usage. A note, excerpt or proposal keeps its own scope when it links to
a component. Check every registered route for a screen owner, and check required
controls against their actual render. The Source selector in the GP price-source
review links to Select and back to that review. In Holdings reconciliation, link
Select and DatePicker to the open `HoldingValuationEditor`. The closed position
and the fund statement example do not use those editor controls.

In a journey fixture, place an `@journey-screen <step IDs> | <description>`
comment immediately before the JSX for that screen or state. The catalogue build
follows the real component calls and local JSX expressions from that point to
`@keel/ui`. Use `@journey <step IDs> | <state>` for a conditional action or
state. Nested state markers have their own entries. Valuation routes share named
families where they render the same composition. Use a separate marker for a
control limited to one action or branch.

## Journey references

The synthetic `/ui/#journeys` reference surface sits alongside the existing
component examples. `e2e/ui-catalogue/journey-spec.ts` owns versioned stable
step IDs, action edges and source references, separate from the shared component
catalogue manifest.

[How has my portfolio changed?](/ui/#journeys/portfolio-performance) uses the
Overview performance summary. Open **Performance basis** to compare the
estimated open holdings return with the strict return and inspect the private
TVPI and DPI inputs. [Explore net worth](/ui/#journeys/net-worth) uses the
Overview chart with one synthetic history for 1D, 1W, 1M, 3M, YTD and All.
Hover, tap or use the arrow keys to inspect a balance and its change since the
start of that range. Leaving the chart, tapping elsewhere or pressing Escape
restores the latest balance. The history includes cash and deducts debt.

The ownership journey starts at Overview’s native **Top 10 holdings** chart.
Selecting a company bar opens its expanded group in Holdings. **View holdings**
opens the general list. The catalogue reuses both product components with
synthetic positions. Reserve one trailing action column across a group when only
some positions link to detail. The walkthrough continues through Brokerage A to
the shipped brokerage position workspace. The Position step opens its summary
with Activity selected. Activity and Tax lots focus the corresponding tabs
inside that same position. Mount all three in the product’s Holdings screen so
the back link spacing, section rules and tab styling match. Use the shared
investment history for trade filters, account scope, source disclosures, lot
sorting and coverage. The missing-lots example keeps the reported position
quantity and basis. The catalogue supplies synthetic history reads in memory.
Adjacent product areas are orientation-only, not audited cross-area workflows.

The heading on each journey step reports the status of the **product behavior
shown**. `e2e/ui-catalogue/journey-status.ts` binds the step to its scope and
the source used to check it. **Shipped** describes behavior in the merged app at
the inspected revision. **Proposal** identifies a design that differs from the
app. A mixed step names both the proposed treatment and the available behavior.
Use **Approved for implementation** only with the user's approval of the exact
product design and its recorded artifact hash. Approval to build a catalogue
fixture applies only to that fixture. The initial assessment uses app revision
`33ad9f3b`; it does not certify live account data or deployment.

The planning baseline walkthrough shows the active example and its selector
above the review. Holdings shows the liquid assets counted toward the household
financial independence target. A source decision previews the change to those
assets. Use the plan's actual target in the shared review. After saving, show
the result in place of the example question. Group the restart action and link
to the other baseline journey with the example picker.

The Holdings total journey at `/ui/#journeys/holdings-total` counts each valued
legal position once. It demonstrates a fund with undisclosed, partially
disclosed and fully disclosed weights, a confirmed single-company SPV, and
resolution from a GP mark, verified net invested after fees and refunds, or an
explicit zero. The [position summary](/ui/#journeys/holdings-total-position) and
[valuation editor](/ui/#journeys/holdings-total-valuation) share
`HoldingPositionFrame` and the net invested amount. Use `HoldingValuationEditor`
as in `SpvHoldingDetail`. Open on Source, keep a missing GP amount blank and let
the editor derive **At cost · Net invested** from reviewed capital. Keep the
valuation date beside the position total and the share price date beside the
quote. Group share class and split basis with the quote. Source details hold the
supporting link and, for a GP source, an explicit **Rename source** action. A
reported $0 resolves the position without increasing the total. Cancel and save
return to the position. Preserve the selected fund statement on return to
Holdings. Keep the failed-save switch above the editor. The catalogue supplies
synthetic evidence and keeps the validated receipt in memory for this
walkthrough. It makes no portfolio requests.

The [SPV holding detail](/ui/#journeys/holding-detail) opens the approved
`SpvHoldingDetail` with a synthetic, reviewed remaining value. Read the
after-carry estimate and return, expand Calculation and compare Return Story
with the dated cash receipt. Changing the valuation classification to Unknown
keeps the hurdle and prior carry visible without estimating another deduction.
The editors and history share an in-memory receipt history for this visit.
Linked investment records opens with no other eligible investment. Reload to
reset the example. The Shipped link opens Holdings. The original desktop
approval hash `44578a343127874d386aa7c3ae6803f45335a050ea0f49688c545a8fd5839eb7`
identifies the reviewed layout. It does not attest to deployment.

Holdings counts each valued noncash legal position once per currency. It keeps
the undisclosed remainder at the vehicle and shows positions awaiting a
valuation in both views. Add valuation and Change valuation open the editor on
the legal position’s detail page. Its chevron opens the position summary.

Journey examples import `@keel/ui`; they do not call portfolio APIs or edit
application state. Current ownership, source-reported activity and remaining
lots remain distinct. Unknown lots are not zero holdings. The reference's hash
routes are not promises of production tab deep links or scroll restoration.

When a PR changes an affected screen/action boundary, update the step's status,
source reference and its trigger/result/context together, or explain why the
reference is unchanged. Component references must resolve to existing example
cards and have reverse journey links. Keep the reference-contract test and the
lean catalogue round-trip regression current; reuse product journey tests for
financial semantics rather than duplicating them in the catalogue.

The owner approved the exact synthetic Journeys v1 proposal on 2026-11-14,
SHA-256 `2f8bf2dcf1620fc6fb3e36463f3890fc08912e5e631a3bfced2b607c4a341e9a`, for
implementation with existing Keel components and principles. This approval
covers the reference-only journey and its reviewed scenarios, not product
navigation, financial semantics, publication or deployment. Material departures
require renewed design review under the interface contract.

## Row navigation and actions

Follow the canonical row-navigation rule in
[Interface and copy contract](ui-and-copy.md#row-navigation-and-actions). The
**Drill into details** composition demonstrates it with `RecordItem`, `TextLink`
and the existing `DisclosureIndicator` rotated right, not a new shared
component. The catalogue-local helper provides a descriptive accessible name and
44 × 44px focusable target. Right chevrons navigate into an unambiguous row's
details; in-place expansion remains a disclosure, and distinct actions keep
meaningful text. Do not append decorative → suffixes to link/button labels;
meaningful transitions in flow diagrams retain arrows.

## Manual import reference approval

The owner approved synthetic Import v2, SHA-256
`5a6ae46f36a03309e890fa6220c8c5521c6ef2a3a51a42ba3818b612af7b861e`, for
catalogue-only implementation. Eligible ready rows start included, with opt-out
and one explicit batch Apply. Identity exceptions remain excluded until source
review confirms the match; invalid and unchanged rows are not applied. Known
failures retain choices. An unknown outcome locks editing, reset and repreview
until status is resolved, preventing duplicate attempts. This manual reference
does not require a second Apply for policy-accepted provider updates. The
example reads no file contents and makes no writes or network calls. This
approval does not authorize product import changes or deployment.

## Obligations review

The [single payment](/ui/#journeys/obligations-proposal),
[multiple accounts](/ui/#journeys/obligations-review) and
[saved decision](/ui/#journeys/obligations-impact) walkthroughs use the
application’s `ObligationReview` with synthetic inputs. The approved v2 proposal
has SHA-256 `a5c2e4292474b28018c4df1d72cee30d4d71fa89cc2227fcddc8edf073bf6429`.

Use line tabs for To review and Reviewed. Open a pending payment directly. Pair
its amount and due date with the distinct balance. Use RadioGroup for a cash
reserve or monthly spending, already included, or exclusion. An unknown amount
needs an explicit choice. An unsupported account stays excluded. One comparison
covers the whole report. Show liquidity and full months of runway, plus
household burn for scheduled payments. The required note is editable. Apply a
supported default in one action or change one decision and apply in two. Review
later keeps the draft until the user leaves Obligations or reloads.

Keep the confirmation next to the review note. The app reads the latest ten
reports from recorded decisions. Show a saved before-and-after comparison only
when captured during this visit. The current plan is separate. Never reconstruct
past runway with today’s assumptions. The catalogue simulates saving in memory
and resets when switching examples. The app owns institution management and
manual entry outside this composition.

## Current-state task walkthroughs

`task-journey-spec.ts` records independent paths for planning, Runway, observed
spending, Watch/evidence, obligations, source exceptions, portfolio changes,
cash, baselines and app access, alongside the detailed Holdings fixture. Each
step names its product route, source owner, inspected revision, action, result,
carried context and alternate boundary. Manual main-navigation transitions are
explicitly distinguished from product redirects and in-memory selections. These
paths cover the nine major areas, not every possible product edge case.

`task-journeys.tsx` reuses the approved task cards, ordered step navigation,
inline source treatment and shared reference controls. Some walkthroughs
simulate decisions in memory. Source reports, access grants and financial values
are synthetic. Their links move between catalogue reference screens. There are
no network requests, file-content reads, external links, writes, credentials or
clipboard actions. Further interactive scenarios or redesigned flows still
require exact-version design review. This reference expansion does not change
production behavior or the separately approved manual-import example.

For a source citation inside an expanded history entry, keep the citation inline
with a differentiated Source heading and supporting evidence. The Collapsible
reference uses one outer Sources & history disclosure, not a nested Source
details toggle. Do not copy a nested disclosure merely to hide a short citation.

The owner approved the full-row detail target proposal, SHA-256
`98c450945b8be7df68d4f63dc95b406bf4e8bc2dfbba7e290452bae2ffd47412`. In
Alternating record rows, the existing native detail button covers its actionable
position row, with one keyboard stop and an aria-hidden chevron. The action and
synthetic selection are unchanged. This approval does not cover the separate
landing-hierarchy proposal. Planning has its own exact approval below.

For an unambiguous record with exactly one detail destination, make its existing
native link/button cover the row: one action and one keyboard stop, with an
aria-hidden trailing chevron. Keep real destinations as links and local demo
actions as buttons. The catalogue demonstrates this in Brokerage A, Drill into
details, and Alternating record rows. Do not extend this treatment to
context-only records, inline expansion, multiple independent actions, or
distinct Review sources and Activity/Tax lots controls.

### Scenarios and Overview in Journeys

The Planning, observed spending and Evidence walkthroughs use the app’s
`ScenariosHeader` and `Screen`. Each opens at the relevant part of Scenarios.
The base case illustrates fixed results. Compare burn leads to Plan inputs. A
report supplies context that can be dismissed without changing a forecast. Show
a draft or saved scenario badge only when the screen has that state.

In Compare burn, use two `ValueChange` comparisons for monthly burn and
protected runway. Show equal monthly outflows once with their date range. When
the amounts differ, show each month with enough precision to distinguish its
total. Keep posted outflows, reviewed institutions and applicable exclusions
together. Explain loan payments included from Obligations. Space category rows
apart and pair each monthly average with a full-size select. Use filled fields
for those selects and the review note. Preparing a draft records the choices and
shows them as text. Plan inputs shows unsaved edits and their effect on runway.
Only Save plan changes the saved amounts and creates a forecast version. Keep a
conflicting draft visible, disable saving and explain that Reset to latest plan
discards the draft before reloading the saved values. Prevent a spending
suggestion from replacing a conflicting draft. Label comparisons from a previous
plan and disable loading them once the saved version has moved on.

Use one ordered navigation row in Planning. Keep the save failure control with
the goal editor. Show the observation date and period outside the captured
screen. The later Overview opens at the same Plan vs actual monitoring section
used in the app. It keeps the review and return actions separate from the
walkthrough’s change of date.

### Runway in Journeys

The owner approved Runway v7, SHA-256
`ad6a2abeef5668e333ed8f2a2218cad9fadeca9613df918bb497325ae15ea9ef`. **Plan
long-term runway** in the Scenarios excerpts opens the same `RunwayWorkspace`
used at `/scenarios?view=runway`. The journey starts with an open synthetic
scenario. The app's own section navigation moves between `#journeys/runway`,
`#journeys/runway-spending`, `#journeys/runway-companies` and
`#journeys/runway-holdings` without discarding the draft. Each URL also opens
its section directly.

The catalogue runs the domain engine on hypothetical additions. It supplies
example rates and saves versions in memory. **Fail next save** exercises retry
with the current draft. Leaving Runway or restarting clears the example copies.
The normal application still obtains rates and saved scenarios from its API. The
[Runway guide](runway.md) covers the cash policy and projection assumptions.

### Approved Planning screen walkthrough

The owner approved polished Planning, SHA-256
`0669c4ab3aa530ae5d898d973de19a2c842703bdc09240b00c89757fe6284f67`. The revised
Scenarios excerpt ends at its two metrics. Forecast History uses the shared
`ForecastHistoryEntry`. Its marker identifies the saved version within a
scenario. The heading names the scenario or goal, followed by the saved change.
Show the median once, with the previous amount and difference when it changed.
Keep the saved runway and target together in the walkthrough.
`planning-walkthrough.tsx` uses Keel's goal hero, goal-edit grid, preview,
scenario metrics and history rail within the journey-first catalogue shell. The
local synthetic editor supports name, measure label, optional nonnegative
safe-integer target in months, and required change note. It deliberately saves a
new version on each successful edit. Retain earlier versions in Forecast History
and keep the draft for retry after a failure. Lock the goal and plan editors
during their respective saves. The example keeps measured runway at 9 months. In
the app and the walkthrough, use `GoalHeroContent` and `RunwayComparison` for
the saved goal in Overview. Keep the metric and any target date visible. Goals
uses the same comparison for the live draft, including on mobile. Pair Current
and Target with an accessible, noninteractive meter. Below target, leave the
remaining track muted. At the target, fill the whole track. Above target, size
the track to the current months, mark the target with a vertical tick and stripe
the extra months. Keep completion capped at 100% and show the exact number of
months above or below target, or “Target met” at equality. Omit the meter and
gap when current is unavailable or the target is blank, invalid or zero. Keep
available values visible. Show corrections beside the affected inputs. Enable
saving only for complete, valid drafts with a change note. Saving stays in
Goals. Scenarios and History require explicit navigation. Scenario outputs
remain fixed, timing-adjusted liquidity is not cash in hand, and no forecast
calculation, scenario editor, restore or product write is added. State lives
only in the mounted fixture; cold deep links start at baseline. No APIs, storage
or credentials are involved. Shared controls are reused unchanged. Other
journeys, full-row links and inline Source treatments remain.
