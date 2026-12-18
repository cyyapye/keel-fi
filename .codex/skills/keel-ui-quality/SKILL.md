---
name: keel-ui-quality
description:
  Implement, diagnose or review user-visible Keel UI, copy, accessibility,
  shared controls and visual tests. Skip backend-only and contributor
  documentation tasks.
---

# Keel UI quality

The [product contract](../../../docs/product/ui-and-copy.md) owns acceptance.
Choose the applicable scope before editing.

- **Mechanical spelling or punctuation.** Check affected source, copy rules and
  focused assertions. Skip app startup, catalogue, reference comparison and new
  visual coverage unless needed. If an existing snapshot changes,
  [inspect and replay it](references/visual-verification.md).
- **Diagnosis or review.** Inspect relevant contract sections and current screen
  evidence. For rendered design review use the
  [independent review procedure](references/design-review.md). Report findings.
  Implementation and completion checks apply only to authorized changes.
- **Material work.** Meaningful copy, styling, structure, accessibility,
  interaction, responsive and transient states all qualify. Start with
  `make ui-evidence-source`. Read the product contract and
  [implementation guide](references/implementation.md). Inspect the running
  screen, closest Keel reference and approved controls before coding. **Check
  sibling screens for regressions whenever a shared control or pattern
  changes.** Reuse approved patterns within existing authorization. New concepts
  or changed information architecture require meaning review first and exact
  proposal approval before product implementation.

## Material evidence

Apply [visual verification](references/visual-verification.md),
[design review](references/design-review.md) and the
[released handoff procedure](../../../docs/engineering/ui-design-workflow.md#released-project-native-handoff)
with `.tugling/ui.json`. Iterate with focused checks. **Inspect changed
screenshots and replay affected canonical Linux baselines without update mode.**
Preserve desktop and mobile behavior, rejected drafts and real API/D1 readback
for financial edits. Collect one full `make verify` through
`make ui-evidence-checks`. Require actual receipts, fresh independent first-look
review and `make ui-handoff` before showing any material rendered proposal or
completing the task. Report exact blockers, functional results and canonical
pixel coverage separately.

## Follow the affected boundary

- When changing collection loading, request behavior, or a read model, trace the
  initial request and apply the root `AGENTS.md` read-path requirements. Initial
  content must not wait for sync, reconciliation, backfill, provider, or
  object-storage work; rendered collections must keep the DOM bounded. A
  copy-only correction does not itself require a backend scale investigation.
- For source-update or review disclosures, read the
  [source-update policy](../../../docs/architecture/source-update-policy.md).
  Describe the applicable automatic decision or human-review exception without
  changing acceptance policy as part of a copy edit.
