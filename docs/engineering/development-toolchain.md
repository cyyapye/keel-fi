# Development toolchain

Keep the Node and pnpm versions declared by the repository toolchain. Upgrade
build, test and deployment dependencies without changing Workers compatibility
dates, verification deadlines or registered behavior coverage.

The isolated Compose image uses Node 26.15.1 and a checksum-verified pnpm
11.29.1 installer for the frozen lockfile. The installer warns on the host pin
and stays on its patched version during the image build. Only the Node binary
and installed workspace cross from the Debian builder into the Wolfi runtime.
Both services invoke their local tools directly. Install signed Wolfi packages
into a fresh root. Dash, coreutils and sed support the command wrappers without
copying the builder's BusyBox into any service layer. Node and workerd require
glibc. The [Wolfi security feed](https://packages.wolfi.dev/os/security.json)
records the fix for CVE-2026-5450 in glibc 2.43-r7. Keep the APK database in the
image so the scanner can identify installed packages.

The final Wolfi build runs `node scripts/check-dev-compiler.mjs`. It checks the
locked and installed compiler versions, loads the native TypeScript API and
verifies that the compiler and type-aware Oxlint accept a valid file. The
compiler must then reject an invalid assignment and Oxlint must report an
unhandled promise. Repeat this check in both running services after a rebuild.

When refreshing the image, verify the pinned manifest and library versions on
both arm64 and amd64. Rebuild the Compose services, check the synthetic seed,
web proxy and catalogue, and scan the final images. Confirm Grype identifies
Wolfi and has current advisory data for it. Host and release toolchains keep
their declared versions.

Wrangler and direct Miniflare use the same vendor runtime version. The direct
test helpers use Miniflare's official v4-options adapter. Their
`resourcePersistencePath` names the resource root; sealed D1 copies remain in
its `d1` child. A changed lockfile invalidates old fixture seeds.

The patched D1 runtime selected the household application index for two
position-scoped lookups. Cash history explicitly selects the existing position
index. Migration `0096_economics_snapshot_lookup.sql` makes the same selection
inside the economics stale-snapshot guard. Its provenance, freshness and chain
predicates remain unchanged. The populated migration proof preserves the OLD
schema's records and all other objects before certifying the replacement;
steady-state cost tests retain their existing limits. No index is added.

Keep `@cloudflare/workers-types` pinned to `5.20260728.1`. Newer declarations
introduce untyped global `Buffer` and `process` values that obscure Node types
in mixed test and compiler contexts. Tools can bring their own declarations
transitively. This direct pin does not select the deployed Workers runtime.
Remove it after proving precise Node and Workers types coexist without
suppressing typed lint.

TypeScript 7 provides the native compiler, syntax trees and symbol checker.
Oxlint checks JavaScript, TypeScript, React and Keel rules with oxlint-tsgolint
providing type information. The local plugins enforce shared control use,
CommonJS parameter and literal safety and review of React Compiler opt-ins.
React Compiler is currently disabled. The developer image also rejects ESLint
packages in the lockfile or installed store and checks that its launcher is
absent. Every warning fails verification. Keep nested configurations and local
Git ignores from changing the source set. When updating a parser, compare source
inventories and ignore decisions, run the synthetic lint and compiler fixtures,
and run both hosted partitions with their CI settings.

Wrangler 4.177.0 and Miniflare 5.20261217.1 share workerd and use the patched ws
line. Later releases can require a higher Node floor. Check the declared engines
against the native toolchain before advancing either pin. The pair needs no
release-age exception.

Run both `pnpm audit --prod` and `pnpm audit` when changing dependencies. A
clean audit covers known version advisories; runtime, migration, native
accounting and browser verification remain separate requirements.

## Lint migration baseline

With TypeScript 6.0.3, ESLint 10.17.0 and typescript-eslint 8.77.0, the
production configuration enabled 44 TypeScript rules, 23 requiring type
information. Test files, Playwright configuration and end-to-end TypeScript
scripts exempted unsafe argument, assignment and member access checks. Keep
those exceptions confined to their original paths. Retain the JavaScript, React
Hooks, Fast Refresh, shared control and CSS checks and reject warnings.

Run `make test TEST_ARGS=scripts/lint-typecheck.test.ts` to check synthetic
faults against their expected rule, location and severity in production and test
sources. The compiler checks also cover ignored files, stale content, invalid
options and isolated browser projects. A clean repository alone cannot
demonstrate continued failure detection.

For a local timing comparison, run `/usr/bin/time -l make lint-typecheck` on
macOS with the pinned toolchain and no other verification running. One arm64
baseline run took 37.78 seconds with a maximum resident set size of
3,753,541,632 bytes. All nine contexts and 776 linted files passed with zero
diagnostics or warnings. Timings are illustrative.
