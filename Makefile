SHELL := /bin/bash
.DEFAULT_GOAL := help

.PHONY: security-plan security-verify security-apply preview-security-check
preview_security_dispatch = env -i HOME="$$HOME" PATH="$$PATH" gh workflow run preview-security.yml --repo cyyapye/keel-fi --ref main
security-plan security-verify security-apply:
	@node --import tsx scripts/cloudflare-security.ts $(@:security-%=%)
	@if [[ "$@" == security-apply && "$$ENV" == preview ]]; then $(preview_security_dispatch); fi

preview-security-check:
	@$(preview_security_dispatch)

.PHONY: ui-review-prepare ui-review-check
ui-review-prepare:
	$(PNPM) exec tsx scripts/ui-design-review.ts prepare "$(BRIEF)" "$(OUT)"

ui-review-check:
	$(PNPM) exec tsx scripts/ui-design-review.ts check "$(PACKET)" "$(REVIEW)"

# Released UI evidence uses the accepted project checkout, never a personal cache.
override UI_EVIDENCE := python3 -I scripts/ui-evidence.py

.PHONY: ui-evidence-source ui-evidence-checks ui-evidence-prepare ui-evidence-check ui-handoff
ui-evidence-source:
	@$(UI_EVIDENCE)

ui-evidence-checks: override MAKEOVERRIDES :=
ui-evidence-checks:
	env -u MAKEOVERRIDES $(UI_EVIDENCE) run-checks --out "$(CHECKS)"

ui-evidence-prepare:
	$(UI_EVIDENCE) prepare --brief "$(BRIEF)" --out "$(OUT)"

ui-evidence-check:
	$(UI_EVIDENCE) check --packet "$(PACKET)" --review "$(REVIEW)"

ui-handoff:
	$(UI_EVIDENCE) handoff --packet "$(PACKET)" --review "$(REVIEW)" --checks "$(CHECKS)" --review-record "$(REVIEW_RECORD)"

npm_config_cache ?= $(CURDIR)/.npm-cache
npm_config_prefer_offline ?= true
npm_config_update_notifier ?= false
# Actions installs the exact pin on PATH before invoking Make.
PNPM ?= $(if $(filter true,$(GITHUB_ACTIONS)),pnpm,npx --yes pnpm@11.9.0)
COMPOSE ?= docker compose
TEST_ARGS ?=
E2E_ARGS ?=
SCENARIO ?= default
override E2E_PERSIST_TO := $(CURDIR)/.keel-local/e2e
WRANGLER_LOG_PATH ?= $(CURDIR)/.wrangler/logs/wrangler.log
AGENT_PLATFORM ?= $(shell uname -s)

export npm_config_cache npm_config_prefer_offline npm_config_update_notifier WRANGLER_LOG_PATH

.PHONY: help bootstrap bootstrap-ci dev dev-up dev-down dev-clean dev-status dev-logs dev-build data-scan format format-check lint lint-typecheck typecheck test build check db-migrate db-seed db-reset db-check db-verify db-scenarios db-reset-e2e db-check-e2e db-verify-e2e local-acceptance-apply local-acceptance-dev local-acceptance-restore local-acceptance-clean provider-agent-setup provider-agent-run e2e verify pdf-sandbox-build pdf-sandbox-verify pilot-validate pilot-verify provider-document-runtime-verify

help:
	@echo "Keel developer commands"
	@echo "  make privacy-hooks Install or refresh the shared Git privacy hooks"
	@echo "  make bootstrap     Install dependencies, bind the PDF runtime, seed D1 and install Chromium"
	@echo "  make bootstrap-cloud  Prepare dependencies, Chromium and synthetic D1 for Codex Cloud"
	@echo "  make dev           Seed default local data and start API + web"
	@echo "  make dev SCENARIO=empty-holdings  Start a named data scenario"
	@echo "  make dev-up        Build and start the Docker development stack"
	@echo "  make dev-down      Stop the Docker development stack (preserves data)"
	@echo "  make dev-clean     Remove the Docker development stack and synthetic data"
	@echo "  make dev-status    Show Docker development service status"
	@echo "  make dev-logs      Follow Docker development service logs"
	@echo "  make dev-build     Rebuild Docker development images"
	@echo "  make verify        Run the complete local verification suite"
	@echo "  make feedback      Check formatting, typed lint and direct tests on mixed changes (partial only)"
	@echo "  make verify-plan     Show local verification scope and expensive checks without running them"
	@echo "  make agent-preflight TASK=docs|mechanical|migration|ui|full|changed  Check local prerequisites only"
	@echo "  make verify-changed  Check reviewed changes vs origin/main (BASE=... to override), otherwise run verify"
	@echo "  make verify-cloud  Run Cloud checks and defer live PDF verification to GitHub Actions"
	@echo "  make pilot-verify  Run the isolated Tugling pilot required gate (TUGLING_PILOT_SOURCE required)"
	@echo "  make pdf-sandbox-build   Build the PDF reader using a provisioned rootless Docker socket"
	@echo "  make pdf-sandbox-register  Share this checkout's existing PDF runtime with future worktrees"
	@echo "  make pdf-sandbox-check   Check PDF bindings, daemon policy and image availability"
	@echo "  make pdf-sandbox-verify  Prove PDF isolation with synthetic adversarial probes"
	@echo "  make check         Run source checks, unit tests, and builds"
	@echo "  make ui-evidence-source   Prepare and validate the pinned local Tugling checkout"
	@echo "  make ui-evidence-checks CHECKS=...   Record current native checks"
	@echo "  make ui-evidence-prepare BRIEF=... OUT=...   Package released UI evidence"
	@echo "  make ui-evidence-check PACKET=... REVIEW=...   Check released review evidence"
	@echo "  make ui-handoff PACKET=... REVIEW=... CHECKS=... REVIEW_RECORD=...   Gate material UI handoff"
	@echo "  make ui-review-prepare BRIEF=... OUT=...   Package current design-review evidence"
	@echo "  make ui-review-check PACKET=... REVIEW=... Validate review coverage and freshness"
	@echo "  make lint          Check UI stylesheets and run type-aware Oxlint"
	@echo "  make typecheck     Run TypeScript checks"
	@echo "  make test          Run unit/API tests (optional TEST_ARGS=...)"
	@echo "  make db-seed       Prepare a named D1 scenario (SCENARIO=default)"
	@echo "  make db-reset      Rebuild a named D1 scenario from scratch"
	@echo "  make db-scenarios  List available local D1 scenarios"
	@echo "  make db-verify     Reset, seed, and check scenario invariants"
	@echo "  make local-acceptance-apply   Apply a runtime-only real-company source profile to local D1"
	@echo "  make local-acceptance-dev     Start the disposable real-company local profile"
	@echo "  make local-acceptance-restore Remove the disposable real-company local state"
	@echo "  make provider-agent-setup PROVIDER=angellist|tokenfolio|sydecar KEEL_URL=https://..."
	@echo "  make provider-agent-run PROVIDER=angellist|tokenfolio|sydecar KEEL_URL=https://..."
	@echo "  make e2e           Run browser tests (optional E2E_ARGS=...)"

.PHONY: privacy-hooks
privacy-hooks:
	node scripts/install-privacy-hooks.mjs

bootstrap:
	node scripts/check-toolchain.mjs
	node scripts/install-privacy-hooks.mjs --ensure
	$(PNPM) install --frozen-lockfile
	$(MAKE) pdf-sandbox-bootstrap
	KEEL_LOCAL_SCENARIO="$(SCENARIO)" $(PNPM) db:reset:local
	$(PNPM) exec playwright install chromium

# The required migration flow owns reset and readback before CI consumers start.
# Developer bootstrap above still prepares a ready-to-use local database.
.PHONY: bootstrap-workspace-ci bootstrap-shell-ci
# The disposable Linux runners can link the package binaries directly.
# Keep the default launchers in local and managed Cloud installations.
bootstrap-workspace-ci:
	node scripts/check-toolchain.mjs
	$(PNPM) install --frozen-lockfile $(if $(filter true,$(GITHUB_ACTIONS)),--config.prefer-symlinked-executables=true)

# Python API-guard probes and PDF capture use the default headless shell.
# Provider browser restarts in the full UI inventory also need headed Chrome.
bootstrap-shell-ci: bootstrap-workspace-ci
	node node_modules/@playwright/test/cli.js install --only-shell chromium

bootstrap-ci: bootstrap-workspace-ci
	node node_modules/@playwright/test/cli.js install chromium

.PHONY: bootstrap-cloud verify-cloud
# The managed Cloud workspace retains these tool directories between setup and task shells.
bootstrap-cloud verify-cloud: export XDG_DATA_HOME ?= /workspace/keel-tools/data
bootstrap-cloud verify-cloud: export XDG_CACHE_HOME ?= /workspace/keel-tools/cache
bootstrap-cloud verify-cloud: export XDG_CONFIG_HOME ?= /workspace/keel-tools/config
bootstrap-cloud verify-cloud: export PLAYWRIGHT_BROWSERS_PATH ?= /workspace/keel-tools/browsers

bootstrap-cloud: bootstrap-ci
	node scripts/install-privacy-hooks.mjs --ensure
	$(MAKE) db-verify

dev:
	KEEL_LOCAL_SCENARIO="$(SCENARIO)" $(PNPM) dev

dev-up:
	$(COMPOSE) up --detach --build --wait --wait-timeout 120

dev-down:
	$(COMPOSE) down

dev-clean:
	$(COMPOSE) down --volumes --remove-orphans

dev-status:
	$(COMPOSE) ps

dev-logs:
	$(COMPOSE) logs --follow --tail=100

dev-build:
	$(COMPOSE) build

data-scan:
	$(PNPM) data:scan

format:
	$(PNPM) format

format-check:
	$(PNPM) format:check

lint:
	$(PNPM) lint

.PHONY: lint-typecheck-projects
lint-typecheck: lint-typecheck-projects
	$(PNPM) lint:css

lint-typecheck-projects:
	node --v8-pool-size=1 --max-old-space-size=4096 --max-semi-space-size=48 scripts/lint-typecheck.mjs

typecheck:
	$(PNPM) typecheck

test:
	$(PNPM) test $(TEST_ARGS)

build:
	$(PNPM) build

.PHONY: local-source local-units local-guards local-vitest local-pdf verify-plan verify-changed feedback

.PHONY: security-evidence-test
security-evidence-test:
	python3 -I scripts/test_security_review.py
	python3 -I scripts/test_security_images.py
	python3 -I scripts/test_security_release.py

# Reuse the hosted compiler pass, fixture owners and exhaustive case checks.
# Only our recursive make's scheduling flags are internal to these recipes.
local-source:
	$(MAKE) data-scan format-check lint-typecheck d1-migration-check
ifdef KEEL_UI_REPORTS
	@set -C; echo passed > "$(KEEL_UI_REPORTS)/lint"
endif
	$(MAKE) build

# The verifier probes use synthetic temporary projects. They do not read
# the Vitest report or need to delay the first D1 fixture.
local-units: local-guards local-vitest

local-guards:
	python3 -I scripts/test_agent_context.py
	$(MAKE) pdf-sandbox-refresh-test
	$(MAKE) ci-storage-test

local-vitest:
	env -u MAKEFLAGS -u MFLAGS python3 -I scripts/pilot_native.py vitest

check:
	$(MAKE) -j2 local-source local-units

# Standalone package checks. Material evidence uses the full native path below.
.PHONY: source-check
source-check:
	$(PNPM) data:scan
	$(PNPM) format:check
	$(PNPM) lint
	$(PNPM) typecheck
	$(PNPM) test
	$(PNPM) build

.PHONY: d1-migration-check
d1-migration-check:
	node --import tsx scripts/d1-migration-safety.ts check

.PHONY: ci-storage-test
ci-storage-test:
	python3 -I scripts/test_effectiveness.py
	python3 -I scripts/test_ci_diagnostics.py
	python3 -I scripts/test_ci_verification.py

db-migrate:
	KEEL_LOCAL_SCENARIO="$(SCENARIO)" $(PNPM) db:migrate:local

db-seed:
	KEEL_LOCAL_SCENARIO="$(SCENARIO)" $(PNPM) db:seed:local

db-reset:
	KEEL_LOCAL_SCENARIO="$(SCENARIO)" $(PNPM) db:reset:local

db-check:
	KEEL_LOCAL_SCENARIO="$(SCENARIO)" $(PNPM) db:check:local

db-verify:
	$(MAKE) db-reset
	$(MAKE) db-check

db-scenarios:
	$(PNPM) db:scenarios:local

db-reset-e2e:
	node scripts/reset-e2e-state.mjs
	node_modules/.bin/wrangler d1 migrations apply keel-local --env local --local --config apps/api/wrangler.jsonc --persist-to "$(E2E_PERSIST_TO)"
	node_modules/.bin/wrangler d1 execute keel-local --env local --local --config apps/api/wrangler.jsonc --persist-to "$(E2E_PERSIST_TO)" --file packages/database/seed/synthetic.sql

db-check-e2e:
	node_modules/.bin/wrangler d1 execute keel-local --env local --local --config apps/api/wrangler.jsonc --persist-to "$(E2E_PERSIST_TO)" --command "SELECT COUNT(*) AS households FROM households; SELECT COUNT(*) AS snapshots FROM forecast_snapshots; SELECT COUNT(*) AS goals FROM goals; SELECT COUNT(*) AS primary_goals FROM goals WHERE is_primary = 1 AND archived_at IS NULL; SELECT COUNT(*) AS goal_versions_without_snapshot FROM goal_versions version LEFT JOIN goal_forecast_snapshots snapshot ON snapshot.goal_version_id = version.id WHERE snapshot.id IS NULL;"

db-verify-e2e:
	$(MAKE) db-reset-e2e
	$(MAKE) db-check-e2e

local-acceptance-apply:
	$(PNPM) local:acceptance:apply

local-acceptance-dev:
	KEEL_LOCAL_PERSIST_TO=.keel-local/acceptance $(PNPM) dev

local-acceptance-restore:
	$(PNPM) local:acceptance:restore

local-acceptance-clean:
	$(PNPM) local:acceptance:clean

provider-agent-setup:
	@test -n "$(PROVIDER)" || { echo "PROVIDER is required."; exit 2; }
	@test -n "$(KEEL_URL)" || { echo "KEEL_URL is required."; exit 2; }
	@case "$(PROVIDER)" in angellist|tokenfolio|sydecar) ;; *) echo "PROVIDER must be angellist, tokenfolio, or sydecar."; exit 2 ;; esac
	@if [ "$(AGENT_PLATFORM)" = "Linux" ] && [ -z "$${DISPLAY:-}" ]; then \
		$(PNPM) exec tsx scripts/linux-agent-setup-session.ts --provider "$(PROVIDER)" --keel-url "$(KEEL_URL)"; \
	else \
		case "$(PROVIDER)" in \
			angellist) $(PNPM) angellist:setup -- --keel-url "$(KEEL_URL)" ;; \
			tokenfolio|sydecar) $(PNPM) provider:setup -- --provider "$(PROVIDER)" --keel-url "$(KEEL_URL)" ;; \
		esac; \
	fi

provider-agent-run:
	@test -n "$(PROVIDER)" || { echo "PROVIDER is required."; exit 2; }
	@test -n "$(KEEL_URL)" || { echo "KEEL_URL is required."; exit 2; }
	@case "$(PROVIDER)" in \
		angellist) $(PNPM) angellist:run -- --keel-url "$(KEEL_URL)" ;; \
		tokenfolio|sydecar) $(PNPM) provider:run -- --provider "$(PROVIDER)" --keel-url "$(KEEL_URL)" ;; \
		*) echo "PROVIDER must be angellist, tokenfolio, or sydecar."; exit 2 ;; \
	esac
e2e:
	$(MAKE) db-verify-e2e
	KEEL_E2E_ISOLATED=1 KEEL_LOCAL_PERSIST_TO="$(E2E_PERSIST_TO)" $(PNPM) test:e2e $(E2E_ARGS)

.PHONY: pdf-sandbox-bootstrap pdf-sandbox-register pdf-sandbox-check
pdf-sandbox-bootstrap:
	node --import tsx scripts/pdf-sandbox-setup.ts bootstrap

pdf-sandbox-register:
	node --import tsx scripts/pdf-sandbox-setup.ts register

pdf-sandbox-check:
	node --import tsx scripts/pdf-sandbox-setup.ts check

.PHONY: pdf-sandbox-refresh pdf-sandbox-refresh-test
pdf-sandbox-refresh-test:
	python3 -I scripts/pdf-sandbox-refresh.test.py
	python3 -I scripts/pdf-sandbox-publication-lock.test.py

.PHONY: pdf-sandbox-refresh-status pdf-sandbox-refresh-reconcile
pdf-sandbox-refresh-status:
	node --import tsx scripts/pdf-scanner-maintenance-status.ts

pdf-sandbox-refresh-reconcile:
	node --import tsx scripts/pdf-scanner-maintenance-status.ts --reconcile

pdf-sandbox-refresh:
	python3 scripts/pdf-sandbox-refresh.py

pdf-sandbox-build:
	$(PNPM) exec tsx scripts/pdf-sandbox-build.ts

provider-document-runtime-verify:
	node --import tsx scripts/provider-document-runtime-verify.ts

pdf-sandbox-verify:
	node --import tsx scripts/pdf-sandbox-verify.ts

.PHONY: verify-unfiltered
verify verify-cloud: verify-unfiltered
verify-unfiltered:
	@$(if $(strip $(TEST_ARGS) $(E2E_ARGS) $(KEEL_BROWSER_LANE)),echo "Full verification rejects test filters. Use make test or make e2e for focused runs." >&2; exit 2,true)

local-pdf:
	$(MAKE) pdf-sandbox-check
	$(MAKE) provider-document-runtime-verify
	$(MAKE) pdf-sandbox-verify

verify:
	python3 -I scripts/pilot_native.py local-verify

feedback verify-plan verify-changed: export BASE ?= origin/main
feedback:
	python3 -I scripts/ci-draft-checks.py --feedback

.PHONY: agent-preflight
agent-preflight:
	@python3 -I scripts/agent-preflight.py --from-make

verify-plan:
	@python3 -I scripts/ci-draft-checks.py --explain

verify-changed:
	python3 -I scripts/ci-draft-checks.py --local

verify-cloud:
	$(MAKE) check
	python3 -I scripts/pilot_native.py playwright
	@echo "Cloud checks passed. Live PDF capture and sandbox isolation are deferred to the GitHub Actions Complete native gate for the tested revision."

pilot-validate:
	@python3 -I scripts/tugling-pilot.py validate

pilot-verify:
	@python3 -I scripts/tugling-pilot.py required

.PHONY: pilot-clean
pilot-clean:
	@python3 -I scripts/tugling-pilot.py cleanup

.PHONY: ui-catalogue ui-guide
export UI_QUERY
ui-guide:
	$(PNPM) exec tsx scripts/ui-guide.ts

ui-catalogue:
	$(PNPM) exec tsx scripts/ui-catalogue.ts
