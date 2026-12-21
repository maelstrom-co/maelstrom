# Dependency audit exceptions

Dependency-changing pull requests compare the base and proposed audit reports, and block only on new moderate-or-higher advisories. Pushes to `main` and release builds audit the full lockfile with `bun audit --audit-level=moderate --ignore=GHSA-rfgr-cjwv-66j6` for the reviewed semver exception. The daily audit runs plain `bun audit` with no severity threshold or ignore, then reports failures to the configured dependency-audit owners.

## Workspace exceptions

### semver range parsing

The push-to-`main` audit in `ci.yml` and the release audit in `release.yml`
pass `--ignore=GHSA-rfgr-cjwv-66j6`.

| Advisory | Blocked by | Workspace assessment |
| --- | --- | --- |
| [semver ReDoS](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) | `nx` 24.0.2 and `verdaccio` 6 pin semver 7.8.5. `@microsoft/api-extractor` and `@rushstack/node-core-library` pin `~7.7.4`. | A hostile version range can stall parsing. These dev tools parse ranges from the workspace's own manifests and lockfile, not from untrusted input. |

Fixed releases: `nx` 24.1.1 and `verdaccio` 7 allow semver 7.8.6. No
`api-extractor` release does yet. The workspace does not force semver with
overrides, to avoid pinning packages it does not use directly.

Retire the exception when plain `bun audit` no longer reports it, then remove
both `--ignore` flags. Tracked in [MAE-1084](https://app.clickup.com/t/123nktk32fp).

Owner: Chris. Review by: 2027-01-31.

## Retired exceptions


The [deepmerge exception](https://github.com/advisories/GHSA-gcqx-w48m-w2h4) was retired after removing unused Nx/Jest scaffolding and its dependency chain.
Any future exception needs a documented reachability assessment, an owner, and a review date.

Historical tags also face current advisories when rebuilt for manual release recovery.
See [partial release recovery](../CONTRIBUTING.md#recovering-a-partial-release) before rebuilding a blocked tag.

## SDK consumer dependencies

`@maelstrom-co/realtime-livekit-agent` pins `@livekit/agents` 1.9.3.
That package installs `@livekit/throws-transformer` 0.1.8, whose separate
`throws-check` command depends on glob 13 and minimatch 10.

| Advisory | Trigger | Voice worker assessment |
| --- | --- | --- |
| [Glob cancellation](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) | An asynchronous filesystem walk continues after its abort signal. | The worker imports promise and type helpers. The separate CLI uses synchronous globbing without an abort signal. |
| [Minimatch amplification](https://github.com/advisories/GHSA-g3hv-75wg-m249) | A hostile glob pattern expands during level-two optimization. | The worker does not run the CLI. A caller invoking `throws-check` with a hostile pattern can reach this path. |

The workspace resolves patched glob and minimatch versions. Its compatibility
patches preserve documentation discovery, project selection, and local-registry
package rules. npm does not inherit overrides from an installed dependency,
so an SDK consumer can still report these two moderate advisories.

The follow-up is a compatible LiveKit family release that updates or removes
the CLI dependency chain. Version 1.9.5 retains the same transformer dependency.
Verify the packed SDK in a fresh consumer without workspace overrides when
reviewing a replacement.

Owner: Nacho. Review by: 2026-11-07.