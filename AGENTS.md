# Miniflux Reader

Read Miniflux feeds inside DSH Web. Keep ordinary reading independent of model calls.

## Source and behavior

- `index.js` registers host routes; `src/server/service.js` owns upstream requests and write authorization. Edit `src/client/` and run `npm run build` to regenerate `client.js`.
- `src/client/list-motion.js` and `test/fixtures/list-motion.mjs` are canonical for this and the Hermes port. Change geometry and replay here, not downstream. Keep that module free of DOM, React, timers and network access.
- Keep host input, rendering and mutation policy separate. Sanitize article HTML and keep credentials on the host. Recheck account and selection before writes; read back uncertain results rather than blindly retrying.
- Bulk read must respect feed/category scope. Otherwise use the full, globally visible unread set, not just loaded rows. Refuse incomplete or unsupported snapshots and disable bulk actions during search.
- Summaries require an explicit action. Discuss opens a fresh editable draft, never sends it and never replaces an existing draft. Cancel stale handoffs after navigation or a connection change.

## Changes and documentation

- Target only the latest DSH Web release (currently 0.4). Use its public APIs. Remove old host shims, not saved settings, permission checks or recovery from service failures.
- Reproduce bugs first. For performance changes, compare the published and packed builds on the same workload. Prefer clear, maintainable code over smaller diffs or faster benchmarks. Skip optimizations that require new cache invalidation, private host APIs or extra lifecycle state.
- Use DSH controls and theme tokens. Update Chinese and English UI copy together wherever both are supported. Verify changed controls in a browser in light and dark themes, not just in DOM mocks.
- Keep [Chinese](README.md) and [English](docs/README.en.md) aligned and linked. Write for first use; keep license, attribution and data-sharing notices. Keep the English file under `docs/` to avoid npm auto-packing a second root README. Refresh `docs/images/overview.png` from the real UI with sample data after material visual changes.
- Use synthetic credentials and local fixtures. No real accounts, billed calls or telemetry by default. Only log sanitized failure categories, never content, IDs, raw errors or credentials.

## Verification

- Install with `npm ci --ignore-scripts`. Run `npm test` and `python3 .github/scripts/test_pack_gate.py`. Validate the real archive with `python3 .github/scripts/pack_gate.py --root . --tarball <archive.tgz>`.
- Test the packed `.tgz` on the latest running DSH Web in disposable profiles. Check fresh install, hot update from npm’s previous release, saved settings and a cold restart. Exercise the changed action, not just activation.
- Test read/unread and star readback, main-feed versus scoped bulk changes, and two consecutive Discuss actions producing distinct unsent drafts.

## Releases

- Preparing a runtime change for `main`? Bump `package.json` and `package-lock.json` together with `npm version patch --no-git-tag-version` for fixes, compatibility, tuning and small features. Do not follow DSH version numbers.
- Discuss larger features, major refactors or breaking changes before choosing a larger version bump. No separate release for documentation, tests alone or compatibility checks that change no runtime behavior.
- Never push, tag, publish or change a live installation without explicit approval. A stable `vX.Y.Z` tag on an approved `main` commit triggers npm Trusted Publishing.
- Use the validation-only run of `.github/workflows/publish.yml` on `main` before tagging. Verify `dsh-miniflux-reader` at the exact version and `latest` against the approved tarball. Retry registry reads, not publication.
