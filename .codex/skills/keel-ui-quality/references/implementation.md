# Material UI implementation

For new concepts or structural redesigns, use Tugling's `$ui-design` when
available for user priorities, complete interactions and the independent design
challenge. This skill remains Keel's adapter: use the product contract for
financial meaning, approval and native verification. An unavailable generic
skill is not a completed design review; preserve the local requirements below
and report that adoption boundary. Routine approved repairs do not need a new
design phase.

Before application edits, classify whether the task introduces a new UI concept
under the product contract's **Design before implementation** section. New
concepts or changed information architecture first require its **Resolve meaning
before layout** review: establish the ordinary user task and domain hierarchy
from user evidence first; map related facts, terms and calculations. Keep the
ordinary scenario distinct from exception fixtures, and challenge section
boundaries with combined and incomplete cases before drawing. A field ownership
list or existing database split is insufficient. New concepts then need a
scenario-complete clickable proposal and the user's approval of its exact
version. Plan approval alone does not approve a later mockup. Reuse of an
approved pattern and routine fixes stay within existing authorization. For a new
flow, record the task's information/editing owners and effort budget; identify
which regression assertions must reject the old behavior. Do not substitute
baseline updates or an agent-written approval flag for those gates.

For holding metrics, apply the contract's value/return groupings and cost-label
rules. Challenge what the rendered grouping implies about each return's value,
denominator and exclusions; correct arithmetic alone does not pass that review.

## Find approved controls before coding

Read `.tugling/ui.json` and use its `agentGuide` entry. Start with
`make ui-guide` when the component is unknown; then query the relevant component
or task, for example `make ui-guide UI_QUERY=RecordGroup` or
`make ui-guide UI_QUERY='infinite scroll'`. Read the returned usage rules,
current API declarations, required states and example source before designing or
implementing. JSX fragments depend on their linked owner function; do not copy
fixture data, state controls or catalogue-only styles into the application.

Inspect the matching `/ui/#...` page on the running app for visual context. The
guide is generated from the same catalogue, production exports and canonical
rules; its coverage is not proof of design quality. Keep native browser checks
and the independent rendered review required above. If the guide fails because
an API, rule or example moved, repair its reference rather than inventing an
API.

Before handoff, maintain the affected design-system inputs in the same change.
Follow
[the guide upkeep map](../../../../docs/product/ui-library.md#maintain-the-guide-with-ui-changes)
for canonical rules, inventory, when-to-use guidance and live examples. Check
that prose still matches behavior even when links and types pass. Regenerate
through the guide command; never hand-edit its JSON. Re-query the affected entry
and run the checks required by the change's scope. Existing-pattern reuse needs
no guide edit when its contract is unchanged. Report the updated inputs, or why
no update was needed. Backend-only work does not acquire this requirement.
