# Contributing to Maelstrom

Thanks for your interest in contributing! Bug reports, feature requests,
documentation fixes, and code contributions are all welcome.

Please note this project follows our [Code of Conduct](./CODE_OF_CONDUCT.md).

Found a bug or have feedback on a preview release? Open a
[GitHub Issue](../../issues) using the provided templates — they apply the
right triage label (`bug` or `preview-feedback`) automatically.

## License of contributions

Maelstrom is released under the [MIT License](./LICENSE). By submitting a
contribution, you agree it is licensed under MIT (inbound = outbound): you keep
copyright to your work and grant the project and its users an MIT license to it.
No CLA or copyright assignment is required.

## Developer Certificate of Origin (DCO)

Every commit must be **signed off** under the
[Developer Certificate of Origin](https://developercertificate.org/), certifying
you have the right to submit it under the project's license:

```bash
git commit -s -m "feat: ..."   # appends a "Signed-off-by" trailer
```

Use your real name and a reachable email. PRs whose commits aren't signed off
will be asked to amend before merge.

<details>
<summary>Developer Certificate of Origin 1.1 (full text)</summary>

```
By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I have the right
    to submit it under the open source license indicated in the file; or

(b) The contribution is based upon previous work that, to the best of my
    knowledge, is covered under an appropriate open source license and I have
    the right under that license to submit that work with modifications,
    whether created in whole or in part by me, under the same open source
    license (unless I am permitted to submit under a different license), as
    indicated in the file; or

(c) The contribution was provided directly to me by some other person who
    certified (a), (b) or (c) and I have not modified it.

(d) I understand and agree that this project and the contribution are public and
    that a record of the contribution (including all personal information I
    submit with it, including my sign-off) is maintained indefinitely and may
    be redistributed consistent with this project or the open source license(s)
    involved.
```

</details>

### Automatic sign-off (optional)

Rather than remembering `-s` on every commit, enable the bundled hook once per
clone:

```bash
git config core.hooksPath .githooks
```

It appends your `Signed-off-by` trailer automatically and does nothing if the
trailer is already present. See [`.githooks/README.md`](./.githooks/README.md)
for details. Requires Git 2.15+.

The hook is a `prepare-commit-msg` hook, so it only fires in tools that run that
hook on commit — plain `git commit`, Graphite, GitKraken, GitHub Desktop, and
VS Code all do. Some tools don't (see below).

#### Using jujutsu

jj never runs git hooks, so the hook above does nothing for `jj` commits. Instead,
enable jj's built-in sign-off trailer once per repo (jj ≥ 0.24):

```bash
jj config set --repo templates.commit_trailers 'format_signed_off_by_trailer(self)'
```

Using another tool that skips `prepare-commit-msg` (JetBrains IDEs, lazygit,
Sourcetree)? See
[`.githooks/SIGN-OFF-TOOLS.md`](./.githooks/SIGN-OFF-TOOLS.md) for each tool's
native sign-off option, or just fall back to `git commit -s`.

### Enforcement

The `dco` check runs on every pull request and is a required check on `main`. If
any commit is missing its sign-off, the check goes red and a bot comment lists
the offending commits with a reason for each.

To fix it, re-sign the branch and force-push, rebasing onto the pull request's
actual base branch — not just any local ref named `main`:

**Working from a fork:**

```bash
git remote add upstream https://github.com/maelstrom-co/maelstrom.git  # once, if not set
git fetch upstream
git rebase --signoff upstream/main   # re-sign every commit on the branch
git push --force-with-lease          # rewriting history requires a force push
```

**Working from a branch in this repository:**

```bash
git fetch origin
git rebase --signoff origin/main     # re-sign every commit on the branch
git push --force-with-lease          # rewriting history requires a force push
```

Single commit, either case: `git commit --amend --signoff --no-edit`.

**What the check compares.** The `Signed-off-by` email must equal either the
commit's **author** email or its **committer** email, compared
case-insensitively. The **name is never compared**, so an ASCII-folded name (or
one missing diacritics) is fine. Merge commits are exempt, as are commits from a
bot account — but the bot exemption applies **only on branches in this
repository**, never on a fork. GitHub resolves a commit's author account from
the email in the commit header alone, so on a fork that classification is
whatever the contributor put in `user.email`; a base-repo branch is one only a
contributor with write access can push to. A pull request from a fork therefore
needs a sign-off on every commit, whatever account its commits appear to be
from.

Either identity counts because `git commit -s` and the bundled hook both sign
with your **committer** identity — so re-signing or rebasing *someone else's*
commits still satisfies the check: you are certifying as the committer.

The attestation lives in the pull request's commit history, which is what the
check audits; GitHub's web-UI squash can drop the trailer from the resulting
`main` commit. That gap is accepted — probot/dco has it too.

**The merge exemption is unconditional, and that is an accepted gap too.** A
merge commit usually certifies nothing of its own, but conflict resolutions and
edits staged before the merge is committed live in the merge commit's own tree,
present in neither parent — so unsigned changes can reach a pull request inside
an unsigned merge commit. Telling that apart from an ordinary merge means
diffing the pull request's content, and the `dco` workflow runs on
`pull_request_target` and deliberately never checks out or executes any
pull-request code. What still catches it: those changes appear in the pull
request diff under a conspicuous `Merge branch …` commit, and the check's
sticky comment always discloses how many commits it exempted and why. probot/dco
and dcoapp/app both exempt merges unconditionally as well. Prefer rebasing onto
the base branch (`upstream/main` on a fork, `origin/main` in this repository —
see above) over `git merge main` on a branch, and the case does not arise.

## Prerequisites

- [Bun](https://bun.sh) (package manager — the repo is a Bun workspace)
- Node.js 24 (matches `.nvmrc` and CI)
- [Vale](https://vale.sh/docs/vale-cli/installation/) 3.18.0 (documentation prose checks)

## Getting started

1. Fork and clone the repository.
2. Add the parent repository as the `upstream` remote — `git rebase`, further
   down in [DCO](#developer-certificate-of-origin-dco), rebases onto it:

   ```bash
   git remote add upstream https://github.com/maelstrom-co/maelstrom.git
   ```

3. Install dependencies: `bun install`.
4. Create a branch for your change.
5. Make your change with tests, then open a pull request.

> The `@maelstrom-co/*` packages resolve as local workspace packages
> (`workspace:*`), so `bun install` works out of the box on a fresh clone —
> no `GITHUB_TOKEN` or other authentication is required.

## Development

```bash
bun install                    # install dependencies
bunx nx dev demo               # run the demo app (see apps/demo/README.md for environment and optional voice setup)
nx run-many -t build           # build all packages
nx run-many -t test            # run all tests
nx run-many -t typecheck       # type-check all packages
bun run check                 # lint and check formatting without writes
bun run format                # apply Oxfmt formatting and import order
bun run docs:lint              # check documentation prose
```

Tests depend on built packages (`dependsOn: ["^build"]`), so build before
testing if you haven't already.

### Documentation prose checks

Run `bun run docs:lint` from the repository root after changing Markdown or
MDX documentation. The command downloads the pinned Vale style packages and
checks public documentation with the Microsoft technical-writing rules and the
project vocabulary. Install Vale from its release archive or a package manager
that provides version 3.18.0. CI fails on error-level findings across the
complete authored corpus, while local runs also report warnings. Run
`vale --version` to confirm it reports `3.18.0`.

For editor feedback, use a [Vale language server integration](https://docs.vale.sh/guides/lsp)
with the repository's Vale version and configuration. Editor settings are
optional; `bun run docs:lint` remains the portable source of truth.

Treat warnings as review prompts, not automatic rewrites. Before enabling a new
rule, sample its findings against Maelstrom's technical audience, resolve valid
findings, and document stable exceptions. Promote a rule to an error only after
the complete authored corpus is clean and authors have a clear fix.

### Public API documentation audits

Build the packages before auditing declarations or packed consumers, and build
the documentation site before auditing generated TypeDoc pages:

```bash
nx run-many -t build
nx build docs
```

Run the declaration and clean packed-consumer checks, the generated TypeDoc
check, and the `stripInternal` comparison from the repository root:

```bash
bun run audit:public-api-docs --declarations --packed-consumer
bun run audit:public-api-docs --typedoc
bun run audit:strip-internal
```

The public API audit prints JSON and succeeds only when both `errors` and
`findings` are empty. The `stripInternal` comparison prints one result per
public package; `identical` and `not-applicable` are acceptable. A
`drift-rejected` result reports declaration drift but deliberately exits zero,
so verification scripts and CI consumers must parse the JSON and treat that
status as a rejection.

#### TypeDoc compatibility patch

The root override pins `minimatch` to 11.0.1 to clear its security advisory.
TypeDoc 0.28.20 still calls the removed private `matchOne` API, so
`patches/typedoc@0.28.20.patch` preserves the existing partial-glob traversal
behavior until upstream TypeDoc supports minimatch 11. The regression cases in
`apps/docs/src/lib/typedoc-glob.test.ts` protect matched-file behavior,
including negation and hidden paths. When a compatible TypeDoc release is
available, upgrade it, remove the patch and its `patchedDependencies` entry,
and keep the regression coverage until equivalent behavior is verified.

### Generated documentation source links

TypeDoc source links use `DOCS_SOURCE_REF` when set, then the GitHub Actions
`GITHUB_SHA`, and otherwise fall back to `main`. Maintainers building outside
GitHub Actions should pin links to the exact build commit:

```bash
DOCS_SOURCE_REF="$(git rev-parse HEAD)" nx build docs
```

The selected value must be one URL-safe path segment; invalid values fail the
build. Both environment variables are Nx build inputs, so changing either one
invalidates the documentation build cache.

See the [README](./README.md) for the package architecture and core concepts.

## Pull requests

- Sign off every commit (`git commit -s`) — see [DCO](#developer-certificate-of-origin-dco).
- Run `bun run check` and `nx run-many -t test build typecheck --skip-nx-cache`
  before pushing. CI selects affected lint, test, build, typecheck, browser, and
  artifact-validation targets, and checks formatting across the workspace.
- PR titles follow [Conventional Commits](https://www.conventionalcommits.org)
  (`type(scope): summary`). Squash-merge lands the PR title verbatim as the
  commit subject, so the title is the permanent changelog entry.
- To publish preview packages for a same-repository PR, add the `publish-preview`
  label. The label job dispatches `publish-pr.yml` on `main` with its run ID,
  the PR number and the head commit. Before building and again before publishing,
  the workflow checks the original label run against the open PR and its current
  head. After a push, review the new commit and reapply the label. A manual
  dispatch must reference a matching label run. CI posts install instructions
  on the PR. Versions use `0.0.0-pr.*` and a `pr-<number>` dist-tag.
  Installation requires no token. Fork PRs cannot publish through this workflow.
  Publishing stays disabled while the repository is private.

### Preview the applications

Add `deploy-preview` to an open PR whose branch is in this repository. The
deployment workflow posts website, documentation, and demo URLs on the PR.

For automatic updates, the PR author, CI actor, and CI rerun actor must have
`maintain` or `admin` access. Later pushes by maintainers keep the opt-in label.
Successful CI for the current head then updates the same preview URLs. The
previous preview stays available while CI is pending or fails.
Each automatic deployment rechecks the CI run and maintainer access before it
changes a preview.
Automatic deployments, preview teardown, and scheduled cleanup use `preview-auto`
without reviewer approval. Manual deployments and paid voice benchmarks keep the
reviewer gate in `preview`.

For other contributors, each push removes the approval label. A maintainer
must add it again to approve that exact commit. Fork branches cannot deploy
previews through this workflow.

Check the deployed commit in the preview comment before reviewing a change.
Remove `deploy-preview` or close the PR to remove its previews. Automatic
updates do not publish npm packages or run paid voice benchmarks.

Repository administrators must configure `preview-auto` before enabling automatic
updates. Allow only the `main` branch through a selected-branch deployment rule,
with no required reviewers. Add `CLOUDFLARE_PREVIEW_API_TOKEN` and
`CLOUDFLARE_PREVIEW_ACCOUNT_ID` as environment secrets, using the preview account.
Set `CLOUDFLARE_PREVIEW_WORKERS_DEV_SUFFIX` as an environment variable. Keep model
and voice provider keys in `preview`. The default-branch workflow checks current
maintainer authority before accessing the automatic deployment environment.

## Releasing

Prepare package versions and release notes in a reviewed release PR. After it
merges, create a GitHub release targeting the merged commit. Publishing that
release triggers
[`.github/workflows/release.yml`](.github/workflows/release.yml), which builds
and publishes every SDK package to **npm** (`registry.npmjs.org`). CI uses npm
trusted publishing through OpenID Connect (OIDC). If npm rejects the workflow
identity, publication fails. There is no stored token fallback.

The workflow runs as **two jobs, and only the second one can publish**:

| Job | Permissions | Does |
| --- | --- | --- |
| `prepare` | `contents: read` | Checks tag ancestry, installs, builds, packs tarballs |
| `publish` | `contents: read`, `id-token: write` | Downloads tarballs, publishes, verifies |

`prepare` is where `bun install` runs dependency lifecycle scripts and the build
executes package code, so it holds no package write permission. `publish` holds
one, but `npm publish` is its only package-write operation. Artifact download
and registry verification are read-only. The publisher installs a pinned npm
CLI with lifecycle scripts disabled. It never installs project dependencies or
builds package code. Keep project installs and builds in `prepare`.

The tarball handoff accepts canonical POSIX USTAR files and directories under
one `package/` root. Paths use ASCII letters, digits, `.`, `_`, `@`, `+`, and `-`
within each segment. PAX and GNU extension records, links, path aliases, and
duplicate paths are rejected because archive parsers can interpret them
differently. Each tarball is limited to 50 MiB compressed and 128 MiB expanded.
The publisher validates the original bytes before any registry request.

Creating the GitHub release needs an authenticated `gh` account with release
permission. Preparing versions needs no npm credentials. CI publishes all
release and PR preview versions.

### Release-boundary prerequisites (once per repository)

Publishing a GitHub release for a `v*` tag starts public npm publication.
Both publishing workflows block publication while the repository is private. Configure these settings
before the first npm release:

1. **Protected main and tags.** Require pull requests, CODEOWNERS review,
   and passing `main` and `dco` checks on `main`, including administrators.
   Release preparation follows the same review process. For tags, use
   Settings → Rules → Rulesets. Target `refs/tags/v*` and restrict creation
   to maintainers. This controls who can select a release
   commit.

2. **`production` environment protection.** Settings → Environments →
   `production`: add required reviewers and, if you want a cancellation window,
   a wait timer. Without this protection, publishing a GitHub release starts
   npm publication without a separate approval. The gate sits on the `publish` job, so approval is requested after the build
   and ancestry check have already passed.

3. **npm access.** Confirm ownership of the npm `@maelstrom-co` organization.
   A maintainer with two-factor authentication (2FA) and package write access
   handles the [first version of a new package](#first-version-of-a-new-package).
   Keep maintainer credentials out of GitHub Actions.

4. **Trusted publishers.** For each package, allow direct `npm publish` from
   GitHub Actions for owner `maelstrom-co`, repository `maelstrom`, environment
   `production` and workflow `release.yml`. Set up a separate connection for
   `publish-pr.yml` before the first preview. Create each connection when
   its workflow is ready to publish. [npm expires unused connections after
   two days](https://docs.npmjs.com/trusted-publishers/#trusted-publisher-configuration-expiry).
   Recreate an expired connection before retrying.
   Keep `repository.url` equal to `https://github.com/maelstrom-co/maelstrom.git`.

Both workflows pin the npm CLI and request OIDC on GitHub-hosted runners.
Release events generate npm provenance. PR previews and manual recovery disable
automatic provenance because the packaged commit can differ from the event
commit. Both still use [trusted publishing](https://docs.npmjs.com/trusted-publishers/).

### First version of a new package

[npm requires an existing package](https://docs.npmjs.com/cli/v12/commands/npm-trust/#prerequisites)
before it accepts a trusted publisher. Publish the new name once with interactive
2FA. Use a separate prerelease version so CI can publish the planned release
with provenance.

1. Start from a disposable checkout of the reviewed commit on `main`. Confirm
   that the package name is new and that its name is in `PACKED_PACKAGE_NAMES`.
   Run `bun install --frozen-lockfile` and `bun scripts/assert-registry-metadata.ts`.
   Set only the new package's local version to `0.0.0-bootstrap.0`. Do not
   commit this change.
2. Build and pack without npm credentials. The packer resolves workspace
   dependencies. Inspect the new entry in `dist/bootstrap/packed.json` and the
   contents of its tarball before publishing.

   ```bash
   bunx nx run-many -t build --projects='packages/*'
   bun scripts/publish-packages.ts --pack-to dist/bootstrap
   ```

3. Copy only the reviewed tarball to a clean directory outside the checkout.
   Replace `TARBALL.tgz` with its filename. Sign in to npm and complete 2FA
   for the public upload.

   ```bash
   npm login --registry=https://registry.npmjs.org
   npm publish ./TARBALL.tgz --ignore-scripts --access public --tag bootstrap --registry=https://registry.npmjs.org
   ```

4. Verify the `bootstrap` tag and version on npm. Configure the release
   connection above before publishing the GitHub release. Let CI publish the
   planned version under its normal tag. After the release, configure
   [preview access](#check-npm-preview-access) before requesting a preview.

### Check npm preview access

Use a trusted checkout of `main` and npm 12.2.0. Sign in with `npm login` as
a maintainer with 2FA and package write access. Run these commands from the
workspace root in an interactive terminal. When npm prompts for 2FA, select
the five-minute window so the script can read the remaining packages.

```bash
bun scripts/npm-preview-trust.ts
# Only when a reviewed PR is ready for a public preview
bun scripts/npm-preview-trust.ts --apply
```

Both commands check the workspace against the full set of packages accepted by
the publisher before querying npm. The first command lists missing preview
publishers and exits with an error if any are missing. The second adds only
missing connections. It grants direct publishing to `maelstrom-co/maelstrom`
through `publish-pr.yml` in `production`.
It leaves release publishers in place. If npm reports a conflict, inspect
the package's trusted publishers before retrying.

The check reads configuration. Only a successful publish proves that npm
accepts the workflow identity. Apply `publish-preview` within two days of
setup. Verify each package's `pr-<number>` tag and confirm `latest` is unchanged.

### npm dist-tag policy

The first public release is stable `0.1.0`. Stable releases publish under `latest`,
so users can install packages without a dist-tag or version suffix. Verify that
every SDK package's `latest` resolves to the intended release before launch.

Before enabling previews, finish and verify the first release for every package.
The preview publisher checks that every package already exists before publishing
any archive. Missing packages and failed lookups stop the entire preview.

1. Verify that the first release publishes version `0.1.0` for every SDK package.
2. Run `npm view PACKAGE dist-tags --json --registry https://registry.npmjs.org`
   for every package, replacing PACKAGE with its name. Each `latest` must resolve
   to `0.1.0` for the first release.
3. Test bare installs in a clean consumer and confirm the installed versions.
   Keep the production launch gate disabled while tags or consumer checks remain
   incomplete.

PR previews use `pr-<number>` tags and must never become `latest`. Any future
prerelease uses its explicit prerelease tag. Do not replace a stable `latest`
with a prerelease. Correcting an unexpected registry tag is a separate maintainer
operation that requires authorized npm account credentials.

The workflow enforces one boundary on its own, independent of the settings
above: `prepare` refuses to continue unless the tagged commit is reachable from
`main`, so a tag pointing at an unmerged tree fails before anything is built.
That check is a backstop, not a replacement for protected tags — it constrains
*what* can be released, while the ruleset constrains *who* can release.

### Release steps

`scripts/release.ts` prepares a fixed version across packages and writes the
SDK release notes to `.github/releases/vVERSION.md`. It does not stage files,
commit, tag, push, create a GitHub release, or publish packages.

Dependency-changing PRs compare the complete workspace lockfile with the PR base.
Only new moderate, high, or critical advisories block the PR. Pushes to `main`
and release builds block on any moderate or higher advisory. The daily audit
reports all severities to the dependency audit owners, including low findings.
[Temporary audit exceptions](docs/dependency-audit-exceptions.md) record the
affected paths and review dates.

1. Start a release branch from current `main` with a clean working tree.
   Install dependencies with `bun install`.

2. Rehearse the automatic release and inspect the generated notes:

   ```bash
   bun run scripts/release.ts --dry-run
   ```

   To rehearse CI, run the **Release** workflow via `workflow_dispatch` with
   no tag and `dry_run` checked. It builds and packs without publishing.

3. Prepare the versions and notes for review:

   ```bash
   bun run scripts/release.ts
   bun install --lockfile-only --ignore-scripts
   bun install --force --ignore-scripts
   bun install --frozen-lockfile --ignore-scripts
   ```

   Nx infers the next version from Conventional Commits since the last release.
   Nx leaves lockfile updates disabled. Refresh the lockfile, then force the
   install to update internal dependency pins in `bun.lock`. Bun 1.4.3's
   lockfile-only mode can retain the previous pins. Check those pins against
   the manifests and confirm that the frozen install passes.

   Use `--version` only when you need to override the inferred version.
   Add `--first-release` only when the repository has no prior `v*` tags.
   Review every changed manifest, `bun.lock`, and the generated notes.
   Edit the notes if needed. Commit with a DCO sign-off and open a release PR titled
   `chore(release): VERSION`. Wait for checks, review, and merge approval.
   Do not create a tag on the release branch.

4. After the release PR merges, sync your checkout to its merged commit.
   Use the commit on `main`, including when the PR was squash-merged.
   Confirm that CI passed for that commit and that all publishable manifests
   carry the intended version:

   ```bash
   bun scripts/assert-manifest-versions.ts --version VERSION
   ```

5. Create the GitHub release using the reviewed notes and the full merged
   commit SHA. Replace `VERSION` and `MERGED_COMMIT_SHA` below with those values:

   ```bash
   gh release create vVERSION --repo maelstrom-co/maelstrom \
     --target MERGED_COMMIT_SHA --title vVERSION \
     --notes-file .github/releases/vVERSION.md
   ```

   The first release uses `VERSION=0.1.0` and no `--prerelease` flag. Add that
   flag only for an explicitly planned future prerelease. This command creates
   the tag on GitHub and publishes the release. It does not push a version commit
   to `main`. A bare tag push
   no longer starts npm publishing. See the
   [GitHub CLI release reference](https://cli.github.com/manual/gh_release_create).

6. Watch the **Release** workflow and approve the protected publish job.
   It checks main ancestry and manifest versions before publishing, then
   verifies every package on the registry. For each version uploaded by a
   release event, check the repository, workflow, tag and commit in its npm
   provenance. For uploads from a manual dispatch, follow the
   [recovery checks](#recovering-a-partial-release). Verify the dist-tags and
   a clean consumer installation before announcing the release.

### Recovering a partial release

Keep the existing tag and version when publication or verification fails.
Download the original tarballs and the `npm-publication-records-N` artifact
from each attempt. Each record contains the package names,
SHA-512 checksums, registry, source commit, workflow identity, and upload states.
Records and tarballs remain available for seven days.

Rerun only the failed release publisher to reuse those artifacts. Matching
`accepted` and `observed` entries suppress uploads while npm processes the versions.
Verification still checks npm independently and requires the original tarball checksums.
A successful upload record does not prove that a version is available to install.

If recovery reports an unconfirmed outcome, wait for npm processing and inspect
the previous logs and registry state. An `in_flight` entry can mean npm accepted
an upload before the connection failed. Missing and `not_attempted` entries cannot
prove absence: cancellation can lose a record before artifact storage finishes.
The automatic rerun stops before uploading absent, unconfirmed versions.

After reconciling the earlier attempt, dispatch **Release** from `main` with the
existing tag and `dry_run` unchecked. This starts a new protected recovery run.
Do not edit records to force a retry. A new run still checks visible versions
against the prepared tarball bytes before publishing missing versions.

A manual dispatch builds the selected tag but runs publisher code from
`main`. It disables provenance to avoid claiming the wrong source commit.

The release maintainer verifies each package before announcing the release.

1. Inspect the records and logs in attempt order. A retry can copy a prior
   `accepted` entry. An `observed` entry only confirms that npm served matching
   bytes. Use the attempt that logged the successful upload for that package
   and version. For a release-event upload, verify provenance as in step 6.
2. For manual recovery, match the uploading attempt's repository, run ID and
   attempt number to its publication record. Verify that `sourceCommit` matches
   the tagged commit. Compare the recorded SHA-512 integrity with
   `npm view PACKAGE@VERSION dist.integrity`.
3. If an upload stayed `in_flight` without a success log or the record is
   missing, use npm's publication notification for that exact package and
   version. Follow its GitHub Actions link to identify the run and attempt.
   Check the repository, workflow and tagged commit against the run's
   preparation logs. Compare the SHA-512 of the original tarball supplied to
   that attempt with npm's `dist.integrity`. A matching checksum alone cannot
   identify the uploader.
4. If the notification lacks the attempt, ask npm support to confirm the
   publishing identity, run and attempt. Record the evidence in the release
   review. If the source, upload or original bytes remain uncertain, or any
   evidence conflicts, stop. Do not retry the upload or announce the release
   until the maintainer resolves the discrepancy.

For preview publication, rerun all jobs in the `workflow_dispatch` run to
prepare the new attempt's unique version.
Do not rerun only the preview publisher against an earlier attempt's tarballs.

Rerunning preparation or dispatching a manual recovery rebuilds the selected tag
and audits its lockfile against current advisories. Rebuilding does not establish
byte identity with expired artifacts.
A previously published tag can therefore fail today's audit, including on newly
disclosed development dependencies. If that happens, stop and review the blocked
dependency paths and a recovery plan. Keep the existing tag unchanged; historical
publication does not grant an audit exception.

### Flags and gotchas

- **The GitHub release exists before npm publication finishes.** A failed
  publish leaves a release with incomplete packages. Follow the
  [partial release recovery](#recovering-a-partial-release) instructions.
  Keep the existing tag and version.
- **Checksum verification supports public npm and local rehearsals.**
  `RELEASE_REGISTRY` defaults to `https://registry.npmjs.org`.
  Verification accepts that HTTPS registry and anonymous HTTP or HTTPS
  endpoints at `localhost`, `127.0.0.1`, or `::1`. Use local Verdaccio
  (`nx local-registry`, `http://localhost:4873`) for verification rehearsals.
  GitHub Packages and authenticated private registries are unsupported.
- **`--dry-run` does not prove package access.** Local preparation checks
  metadata and calculates versions and notes. A CI rehearsal also builds and
  validates tarballs. Neither uploads packages. After the manual repository
  launch, verify the first npm release and a same-repository PR preview before
  claiming publishing works. Packages and preview contents become public when published.
- **A new package needs npm trust.** Follow the [first-version procedure](#first-version-of-a-new-package)
  with interactive 2FA and the `bootstrap` tag. Configure OIDC before the
  release. Never use the planned stable version for the manual upload.
- **`--preid` tells Nx which prerelease identifier to use when calculating a
  bump.** Stable releases, including the first `0.1.0`, omit this flag and
  publish under `latest`. Reserve it for explicitly planned future prereleases;
  their npm dist-tag comes from the resolved version's prerelease identifier.
- **`--version`** overrides the bump inferred from Conventional Commits. It
  accepts an explicit version (`0.1.0`) or a bump (`patch` | `minor` |
  `major` | `prerelease`).
- **`--skip-publish` was removed.** Preparation always stops before VCS or
  remote release operations. Use the reviewed release PR process above.
- The publish step rewrites `workspace:*` and `catalog:` specs to concrete
  versions before packing (npm doesn't do this from a package dir), so those
  protocols stay the source of truth in the repo.

### Production deployment

The production workflow requires a public repository, a successful CI completion
for a push to `main`, and the repository variable `PUBLIC_LAUNCH_READY=true`.
This variable is not an application environment setting or a secret.

Keep it false through the preparation merge and the owner's manual visibility
change. Publish and verify the first complete npm release, inspect every package's
dist-tags, and test installation in a clean consumer without GitHub credentials.
Only then set `PUBLIC_LAUNCH_READY=true` and trigger a fresh successful CI
completion for the latest `main` commit, such as rerunning its CI workflow.
Rerunning a production deployment created while private retains that event's
private flag and remains blocked.

Verify the deployed website, docs, live GitHub star count, and installation paths
before announcing availability. The variable can remain true for normal
deployments; removing the one-time launch gate is separate cleanup.

#### Blog narration

Set the `ELEVENLABS_API_KEY` secret in the GitHub `production` environment.
The publisher uses Eleven v4 with ElevenLabs’ Branok voice (Evil & Villainous,
`Vs5CmVCVJwW4odQS2pVf`). The website build and trusted publishers share the voice
configuration in
[`blog-narration-publication.ts`](apps/www/tools/blog-narration-publication.ts).
To regenerate production narration after a spoken-text edit or a synthesis
change, deploy the change to production. **Recover Production Blog Narration**
runs after a successful website deployment and hourly. Reload the article
after recovery publishes the new recording. A spoken-text edit or an applied
cue change creates a new version for that article. A change to the shared
synthesis settings or voice creates new versions for all articles.

To request a fresh take with the same text and settings, bump
`blogNarrator.voiceRevision` in the shared configuration and deploy it.
Keep previous recordings and attempt records in storage. For a held chunk,
follow the authorization steps below.

Configure `CLOUDFLARE_NARRATION_MANAGEMENT_API_TOKEN` in that same protected
environment. Give it Workers R2 Storage Write on the production and preview
accounts only. On the production account, it also needs the existing Alchemy
state backend permissions. The pinned adapter reads the Workers subdomain and
script metadata, lists Secrets Store stores, and uses a temporary Workers
edge-preview session bound to the existing state bearer. Scope the necessary
Workers and Secrets Store privileges to production. For the delivery Worker,
grant Workers Scripts access in the production account and Workers Routes
read and write access in the production website zone. The backend must already
be available and current. Trusted production administrators and deployment
principals retain access to that backend. Keep its credentials and this
management identity outside the preview deployment environments and PR runners.

On the next eligible main deployment, check the two **Reconcile narration
storage** jobs. They manage the retained private
`maelstrom-blog-narration-cache` bucket in production and the retained public
`maelstrom-blog-narration-preview` delivery bucket in the preview account.
The cache job also reconciles the retained delivery Worker. It serves
`/_blog-narration/*` on `maelstrom-ai.co` and `www.maelstrom-ai.co`.
Keep both hostnames proxied in the production zone. All narration
infrastructure stores its state in production. Preview teardown only handles
per-PR stacks.

After reconciliation, provide bucket-scoped S3 object credentials in
`production`. Set `BLOG_NARRATION_R2_ACCESS_KEY_ID` and
`BLOG_NARRATION_R2_SECRET_ACCESS_KEY` for reads and writes on the private cache.
Set `BLOG_NARRATION_PREVIEW_R2_ACCESS_KEY_ID` and
`BLOG_NARRATION_PREVIEW_R2_SECRET_ACCESS_KEY` for delivery writes on the
preview bucket. Keep `CLOUDFLARE_PREVIEW_WORKERS_DEV_SUFFIX` available in
`production` for preview URL verification. The trusted jobs discover both
bucket names and the public delivery origin from Alchemy state and Cloudflare.
Remove the previous manual bucket and origin variables after moving the
object credentials to the managed buckets.

If reconciliation reports an unmanaged bucket collision or interrupted
creation, inspect the trusted state and physical bucket identity before trying
again. Restore a verified state backup when available. For a conflicting
unowned bucket, choose a distinct managed name in a reviewed change. Keep any
existing recordings until their ownership and migration are resolved. The
workflow leaves existing buckets in place.

##### Approved preview narration

Merge the reader and trusted publisher into the default branch before enabling
narration. Keep deployment approval on `preview` and `preview-auto`. Only the
trusted publisher receives object credentials. The PR build receives the public
locator derived for that exact head. Alchemy enables the managed HTTPS
`r2.dev` development endpoint, anonymous GET and HEAD, CORS for byte ranges,
and 30-day object expiry on the delivery bucket. WAVs are cached in the browser
for up to one day. Manifest uploads specify `no-store` so retries can restore
playback at the same locator.

Preview discovery runs before the website build. Keep the `production`
environment free of required reviewers and wait timers if previews should
discover narration automatically. Before adding either protection, set the
repository variable `BLOG_NARRATION_PREVIEW_DISABLED` to `true`. This skips
discovery before it requests environment access and lets the existing preview
approval and website deployment continue with article text. The variable does
not affect production narration.

The first website deployment can precede narration infrastructure or object
credential setup. It still serves article text. Once reconciliation succeeds and object credentials are configured, production
recovery runs independently after a successful website release and hourly.
Recovery skips checkout and dependency installation while the required
storage credentials or the ElevenLabs API key are missing. Preview and recovery share a narration-only queue. The website
deployment has no narration step or dependency on that queue.

Production recovery reads the published article and checks its release, voice,
and spoken words before synthesis and before commit. Existing matching audio
stays available during a release or a recovery failure. Reload the same
article URL to pick up a recovered recording. An already-open page does not
poll for it. Old committed production audio remains available at its immutable
URL for listeners who started earlier. The bucket has no production expiry.
A verified recording made with the previous paragraph layout can be reused
with offsets adjusted to the current article. The publisher rejects a
recording before paying if its manifest could exceed 25 MiB.

Each run considers up to 40 archive entries, starting with posts changed by the
PR and then the newest remaining posts. Only a verified new post or a change
in the canonical spoken text can use paid preview synthesis. Other articles
can reuse complete recordings. The baseline renders the exact trusted PR
comparison commit. An unavailable or unrecognized baseline allows cache
reuse only. Date, link destination, and formatting-only edits preserve the
spoken text. The publisher applies download, transcript, and new-synthesis budgets. It reports entries skipped by the archive,
download, transcript, or synthesis limits. Production still handles every eligible article.

The preview link arrives before narration. Reload the article when the
**Publish Preview Blog Narration** job succeeds. To recover a failed upload or
synthesis, rerun the failed job while the PR is still approved at the same head.
The retry keeps the delivery path embedded in the deployed preview and can
reuse any completed chunks. A newer head needs its own approval and deploy.
Without the management identity or verified storage, preview and production
deployments continue with static articles.

##### Direct narration for a post

Posts use the narrator’s default delivery unless a reviewed cue applies.
Add cues for meaningful transitions in the
[narration directions](apps/www/src/lib/blog-narration-direction.ts). Use an
exact quote that occurs once in the rendered post at a sentence or section
boundary. The publisher skips cues that no longer match these conditions.
Run the blog playback tests after editing the published articles or their cues.

An LLM can propose cues during editing. Give it the rendered article text and
this prompt, then review each suggestion against the text.

> Choose up to three delivery changes for a natural reading of this article.
> Give a short direction that fits each transition. Quote the exact
> start of a sentence or section for each change. Keep the article's words and
> punctuation intact. Explain why each change helps the listener.

Each cue adds one Eleven v4 audio tag at the start of a passage. The publisher
sends authored square brackets as curly quotation marks to keep article text
separate from delivery instructions. Highlights still use the rendered article.
An applied cue change creates a new recording for that post. The preview paid
synthesis rule still requires a verified change to the spoken text. For cue-only
changes, preview can reuse a completed matching recording.

##### Retry a held narration attempt

If a chunk attempt is held, find its version hash, chunk number, and attempt ID
in the narrator log. The publisher automatically retries up to three attempts
only after a known pre-send failure or ElevenLabs' documented overload
rejection. It persists the next retry time. A confirmed pre-send failure
does not use an available provider send. An uncertain result stays held.
Existing complete audio and privately stored valid responses can be recovered
without another paid request.

To authorize a single additional attempt, run **Recover Production Blog
Narration** on the default branch with the current version, chunk number, and
attempt ID. That dispatch records authorization without contacting ElevenLabs.
The next eligible production or approved preview publisher can consume it
once. Rerun the applicable approved preview publisher for preview-only work.
Never delete attempt objects to retry a recording.

## LLM-readable documentation

The docs build exports each rendered documentation page to a sibling Markdown
URL. For example, `/getting-started/quick-start/` also provides
`/getting-started/quick-start.md`. The page export and Copy for AI use the same
converter. Both include the source revision and core SDK manifest versions.
The development server also serves these Markdown URLs.

`llms-small.txt` contains the complete Getting Started section, including
prerequisites and warnings. The build rejects output above 48,000 UTF-8 bytes.
Curate the included pages before changing that budget. Keep the focused sets,
workflow skills, standalone prompts, and starter discoverable from `llms.txt`.

Run the authored-example consumer check from the repository root:

```sh
bun apps/docs/tools/skills/verify-authored-consumer.ts working-copy
```

The check compiles Quick Start, Vessel, Action, and Engine examples in a fresh
consumer of the exact published versions in
`apps/docs/tools/skills/published-examples/package.json.template`. Its separate
frozen lockfile prevents workspace aliases from hiding release incompatibilities.
The complete Action example checks its literal fields, including each declared `effect`, against the release pinned in `package.json.template`, and its runner omits the handler for the `effect: 'none'` transition. CI audits the frozen consumer when its dependencies change and on pushes to main.
Compilation does not test a live Engine, provider, microphone, or browser.
CI records its docs revision, installed package versions, and compiled files.

Update the consumer manifest and lockfile together when changing the verified
release baseline. If a page requires an unreleased API, label that requirement
and keep its checks against the matching source revision. Do not claim that
a current source manifest proves compatibility with an already published release.

### Released docs in Context7

The [Context7 library](https://context7.com/maelstrom-co/maelstrom) indexes the
frozen release folder under `apps/docs/src/content/docs/` that `context7.json`
selects on `main`. The website and Context7 share these guides and the TypeDoc reference. Keep unreleased examples under `dev/`.

After npm publication and package verification, the release workflow checks
the actual `latest` tag for every public SDK package. If the selected folder
matches the published release line, it requests a refresh. A prerelease, dry
run, older recovery, or inconsistent set of npm tags cannot advance the selector.

For a new release line, download the **context7-selector** artifact from the
release run. Open a PR with its `context7.json` at the repository root. Include
the frozen snapshot and the TypeDoc reference built from the released SDK if
they are missing. Update the published-example fixture and lockfile to the new
SDK line in that PR. Its Quick Start must compile against those packages.
Use the docs workspace's `versions:snapshot` command with the
verified release tag. Review the snapshot before merging. Keep changes for a
new patch of the current release line in the frozen folder only after npm serves
that patch. Backport compatible docs corrections there between releases.

Merging the selector or an edit to released documentation requests a refresh.
To retry it, dispatch **Refresh released Context7 documentation** on `main`.
A successful request starts indexing. The Context7 library page reports completion.
The dedicated `CONTEXT7_API_KEY` repository secret has no teamspace write access.
