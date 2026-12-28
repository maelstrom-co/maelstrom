# Dependency security constraints

Run `bun audit` against the final lockfile before a release. The native audit
still reports findings; do not suppress them globally or label the audit clean.

## Reviewed updates

The launch preparation updates the affected transport, serialization, YAML,
HTTP, and image dependencies. The LiveKit worker uses the aligned 1.9.3 package
family and its required RTC peer. Additional overrides select these versions:

| Dependency | Version | Purpose |
| --- | --- | --- |
| `file-type` | 21.3.4 | Includes the upstream ASF parser and ZIP decompression fixes. Compiler download helpers retain the buffer-detection API. |
| `katex` | 0.18.2 | Prevents inherited settings from enabling trusted math output. |
| `qs` | 6.16.1 | Preserves array limits for bracketed comma lists and prevents parsed `isBuffer` keys from crashing serialization. |
| `valibot` | 1.4.2 | Formats validation errors for inherited Object property names without throwing. |
| `http-cache-semantics` | 4.3.0 | Removes the older transitive 4.2.0 copies. Keep the reviewed Got callers' caching disabled; the advisory remains disputed in the [upstream discussion](https://github.com/kornelski/http-cache-semantics/issues/56). |

The security regression suite resolves dependencies through their actual parent
packages. It covers the query-parser failures, validation error formatting,
math trust boundary, bounded malformed-file detection, and selector complexity.
Package-manager installs keep lifecycle scripts disabled during this review.

## Native audit status

The scheduled audit of `main` on 2026-12-27, before the parser remediation was
merged, reported 10 findings: three high, six moderate, and one low. Eight were
parser advisories: six for `domutils`, one for `parse5`, and one for
`postcss-selector-parser`. The remaining findings were the semver moderate
advisory and a low Hono advisory.

[PR #608](https://github.com/maelstrom-co/maelstrom/pull/608) later merged the
same day. It resolves `domutils` to 4.1.0, `parse5` to 8.1.1, and
`postcss-nested>postcss-selector-parser` to 7.1.8; it also updates Hono to
4.13.26. The PR's validation reports only the semver advisory
([GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)) in
the unfiltered audit. Its blocking command,
`bun audit --audit-level=moderate --ignore=GHSA-rfgr-cjwv-66j6`, exits
successfully. The most recent scheduled audit comment predates the merge, so
rerun the audit against the final release lockfile. See
[dependency-audit-exceptions.md](dependency-audit-exceptions.md) for the semver
assessment, narrow CI/release exception, and retirement criteria.

## Bundled source-map assessment

Magicast 0.5.5 embeds source-map-js 1.2.1. Updating the separate source-map-js
dependency does not replace that bundle. The
[indexed source-map advisory](https://github.com/advisories/GHSA-68fv-2mgg-jv7q)
affects reconstruction and indexed-source enumeration paths.

No path to these affected methods was found through the reviewed Magicast 0.5.5
public API flows. Public source-map composition queries the supplied map with
`originalPositionFor` and takes
generated positions from printed output. An independent source review and
bounded child-process probes completed with large section offsets and nested
indexed maps. This assessment excludes custom parser objects and manipulated
internal AST state. The bundled implementation remains unpatched. Keep it confined
to build/configuration tooling, and repeat this assessment when Magicast or its
source-map input paths change.

The source-map assessment's listed review date, 2026-10-28, has passed.
Revalidate the bounded Magicast assessment and set a new review date; the parser
remediation above does not update this assessment. Live provider calls remain
separate credential-dependent checks. These results do not establish live
publication or provider behavior.
