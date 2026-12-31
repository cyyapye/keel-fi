# Journey thumbnail sources

The catalogue imports `routes.json`. Each key is the entire destination after
`#journeys/`, including the selected report or substep. Serve the corresponding
WebP at `/ui/journey-thumbnails/<filename>`. The consumer supplies the step
caption, link and scope. Use a decorative image alt when the linked caption
already names the step.

## Generate the images

Run from a bootstrapped checkout with its Playwright Chromium installed. Each
command requires a new or empty output directory.

```sh
node e2e/ui-catalogue/journey-thumbnails/capture.mjs canonical "$catalogue_html" "$canonical_output" "$discovery_images"
node e2e/ui-catalogue/journey-thumbnails/capture.mjs queued "$queued_html" "$queued_output"
```

- `catalogue_html` is the synthetic `/ui/index.html` from the local, verified
  canonical Watch build at `09ce1f9c`. The later guide-only revision served the
  same document. For the financial metric revision, use the standalone catalogue
  built with the f116 app return URL (`http://127.0.0.1:45271/`). Its pinned
  document reproduces the revised source, payment, runway and burn crops.
  `queued_html` is the corresponding local queued build from `5a2a2619`. The
  generator checks the full HTML checksum before rendering.
- `discovery_images` is the `discovery-images/` directory from the verified
  Discovery strip build at `51fab37f`. Cash and the Alder Watch family reuse the
  five reviewed crops with input checksum verification. The other Watch family
  uses the Horizon SPV capture, its three real evidence-event states, the
  unavailable notice and the separate Northstar proposal.
- Each catalogue route gets a fresh local browser context. Only the pinned HTML
  navigation is fulfilled, all subrequests are rejected, and the final hash is
  checked. The capture recipes use visible product elements and existing local
  disclosure actions. Screens without a prior decision show their real
  direct-entry state. The Legal entities route note shows its text.
- For future fixture revisions, review the changed synthetic source and its
  route mapping before updating the input checksums. Inspect the generated
  images at the actual index size. Keep Chromium and system fonts consistent for
  byte-for-byte comparison.

Install the canonical output's `routes.json` and its referenced WebPs. For a
combined catalogue, merge the disjoint `queued-routes.json` entries into that
map and add their WebPs. Keep each output's `capture-receipt.json` with the
local evidence. It records the source checksum, browser version, anchors and
asset digests.

The `performance` capture uses the standalone `buildUiCatalogue("/")` document.
Run
`node e2e/ui-catalogue/journey-thumbnails/capture.mjs performance <html> <output>`
to render the portfolio value and return pair and the All range of the net worth
chart. Install `portfolio-performance.webp` and `net-worth.webp` from that run.

The updated ownership steps have a two-image capture. Build the standalone
document with `buildUiCatalogue("/")` and run
`node e2e/ui-catalogue/journey-thumbnails/capture.mjs ownership <html> <output>`.
Install the two WebPs under their existing names. Its receipt records the
document hash and the rendered anchors. The original canonical and queued
capture commands continue to reproduce their respective historical documents.

The `history` capture uses the same command with `history` in place of
`ownership`. Install its three WebPs for the position, Activity and Tax lots
steps from the reviewed brokerage workspace.

The `exposures` capture refreshes the reconciliation, IPO, and four GP Holdings
entries using their original anchors in the shared Exposures section.

The `reconciliation` capture uses `buildUiCatalogue("/")` and the same command
with `reconciliation` in place of `ownership`. Its two direct-entry crops show
the position’s Add valuation action and the editor’s Source field.

The `baseline` capture refreshes the routine financial independence update and
the savings account review row from the current planning walkthrough.

The `scenarios` capture uses `buildUiCatalogue("/")` for the saved and draft
runway comparisons, base case, Forecast History, observed spending and direct
Evidence entry. The latter has no selected report. Check the receipt and install
only changed WebPs under their existing names.

The `holdingDetail` capture uses `buildUiCatalogue("/")` and the two headline
figures from the SPV holding detail. Install only `holding-detail.webp` from
that run. The walkthrough opens the reviewed synthetic example directly.

The `obligations` capture uses `buildUiCatalogue("/")` with the approved v2
single statement, payment choices and saved comparison. Keep the existing three
route IDs when installing the resulting WebPs.

The `runwayPlanning` capture uses `buildUiCatalogue("/")` with the Runway
workspace in Journeys. Install the four Runway crops and the updated Evidence
Scenarios excerpt with its shared Runway link.

```sh
node e2e/ui-catalogue/journey-thumbnails/capture.mjs runwayPlanning "$runway_html" "$runway_output"
```

## Check coverage

Export an independent JSON array of IDs from the consuming catalogue's index,
including alternative views. Run the following against the installed assets.

```sh
node e2e/ui-catalogue/journey-thumbnails/verify.mjs e2e/ui-catalogue/journey-thumbnails "$expected_ids_json"
```

The verifier checks exact key and file coverage, complete WebP containers and
allowed aliases. The renderer deduplicates only byte-identical crops. Across the
GP scenarios the unchanged Grove report, the unchanged Summit report and the
same initial Summit source picker account for the shared files. The followed and
one-time proxy position bases, separate GP marks, reference-only IPO close and
Vale's missing value have their own images.
