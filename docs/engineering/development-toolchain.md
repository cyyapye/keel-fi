# Development toolchain

Keep the Node and pnpm versions declared by the repository toolchain. Upgrade
build, test and deployment dependencies without changing Workers compatibility
dates, verification deadlines or registered behavior coverage.

The isolated Compose image uses Node 22.24.0 and a checksum-verified pnpm
11.29.1 installer for the frozen lockfile. The installer warns on the host pin
and stays on its patched version during the image build. Only the Node binary
and installed workspace cross from the Debian builder into the Wolfi runtime.
Both services invoke their local tools directly. Wolfi supplies the shell used
by the command wrappers and the glibc runtime required by Node and workerd. The
[Wolfi security feed](https://packages.wolfi.dev/os/security.json) records the
fix for CVE-2026-5450 in glibc 2.43-r7. Keep the APK database in the image so
the scanner can identify installed packages.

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

Two dependency exceptions need review when updating tools:

- `@cloudflare/workers-types` stays pinned to the existing `5.20260728.1`
  declarations. Newer declarations introduce untyped global `Buffer` and
  `process` values that obscure Node types in mixed test/compiler contexts. The
  toolchain can bring its own declarations transitively. This direct pin does
  not select the deployed Workers runtime. Remove it after proving precise Node
  and Workers types coexist without suppressing typed lint.
- ESLint and `@eslint/config-array` temporarily select minimatch 11 through
  scoped overrides. Their declared minimatch 10 line has no advisory fix.
  `@typescript-eslint/typescript-estree` now supports minimatch 11 directly.
  Before changing the overrides, compare ESLint's exact source-file inventory,
  configured ignore decisions and partial directory matching. Remove the
  overrides when those parents declare a patched dependency directly. Do not
  replace them with a global override.

Wrangler 4.172.1 and Miniflare 5.20261207.1 share workerd and use the patched ws
line. Later releases can require a higher Node floor. Check the declared engines
against the native toolchain before advancing either pin. The pair needs no
release-age exception.

Run both `pnpm audit --prod` and `pnpm audit` when changing dependencies. A
clean audit covers known version advisories; runtime, migration, native
accounting and browser verification remain separate requirements.
