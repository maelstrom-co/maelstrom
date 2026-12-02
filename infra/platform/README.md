# Alchemy infrastructure

This monorepo uses independent Alchemy stacks because the retained platform and
the applications have different deploy and destroy lifecycles.

| Package | Stack | Current role |
| --- | --- | --- |
| `infra/platform` | `MaelstromPlatform` | Owns the Zone identity, rate-limit phase, D1, Email Sending, and Turnstile |
| `apps/www` | `MaelstromWww` | Owns the prebuilt Astro Worker |
| `apps/docs` | `MaelstromDocs` | Owns the prebuilt static Astro Worker |
| `apps/demo` | `MaelstromDemo` | Models the prebuilt hosted Worker and `SessionDO` |
| `apps/agui-demo` | `MaelstromAgui` | Owns the AG-UI demo Worker and `WorkspaceDO` |

Every package has a conventional `alchemy.run.ts` composition root. Resource
configuration lives beside the resource under `src/` or `infra/`. Shared names
and cross-stack references are exported by `@maelstrom-co/platform-infra`.

Alchemy is authoritative for the platform, all four production applications,
and all PR previews. A direct Cloudflare API deletion remains as a safety net
for exact known Worker names.

Four event-specific workflows call `scripts/preview-lifecycle.ts` for preview
policy and mutations:

- `deploy-preview.yml` records a human label approval, builds the approved
  same-repository source without credentials, and deploys the website, documentation, and playground. It also builds, deploys, and links AG-UI when the approved tree contains it. It
  also marks the preview comment when CI on the approved head fails or stops
  without finishing, or when its approval or deploy job ends without success.
- `invalidate-preview-approval.yml` removes an approval after a source push
  only when the recorded approval still belongs to the previous SHA.
- `teardown-preview.yml` handles label removal, closure, and default-branch
  manual reconciliation.
- `reconcile-previews.yml` discovers at most 200 exact Worker-name candidates
  and reconciles them through independent scheduled matrix jobs.

The bot-owned preview comment stores separate hidden `approvedSha` and
`deployedSha` values, and its visible headline is rendered from them. A new
approval changes `approvedSha` and the status line under the headline. The
previous deployed URLs remain until all replacement deployments and legacy
cleanup succeed. The lifecycle also reads the historical visible deployed-SHA
sentence when a comment predates hidden state. A push invalidator checks the
event's before/after edge before every label-removal retry, so a completed later
marker write normally makes a delayed run harmless. GitHub does not offer a
conditional label deletion, so a small race remains between the final marker
read and the REST deletion. Automation does not restore the label because that
could override an intentional unlabel. Re-add the label to recover approval, or
use manual reconciliation to finish cleanup after that provider race.
Approval comment writes also make a final live pull and bot-comment read, but
GitHub offers no conditional comment PATCH. A smaller final-read/write race
therefore remains; retry the label approval for the current head if it occurs.
Unsuccessful-CI and unsuccessful-deploy status writes run in the per-PR queue.
They keep both hidden SHAs and change nothing unless a final live read still
shows an open, labeled PR whose head is the recorded, undeployed approval. The
CI status job checks the live label and head before any checkout, so other CI
runs only start a runner briefly. A CI status also stands down while a
label-triggered deploy of that head is pending or its notice is up, and it never
replaces a deploy outcome shown for that head. A label run counts as a pending
deploy only while its approval job runs or its deploy job has not finished, so
other label events do not hide a CI failure. A deploy outcome drops the hedge
that some apps may already run the new commit when the deploy job never ran or
stopped before its first publishing step.

Cloudflare mutations use one non-cancelling per-PR queue and recheck live pull
request state, label, comment marker, repository, and approved SHA. Queue order
and capacity are not durable correctness mechanisms; the marker and live checks
provide authority. Before each credentialed deployment, fixed workflow shell
commands verify the trusted lifecycle files against the workflow SHA. The
lifecycle also rejects an approved source checkout with tracked or staged
changes and invokes Alchemy through the absolute Bun path captured before source
installation. Credentialed steps recheck that executable's hash and select a
hashed lifecycle Bun config with environment-file loading and auto-install
disabled. These checks preserve reviewed identities; they do not sandbox
approved PR code. Failed replacement deployments leave the last per-application
state intact. Fixed-name stacks have no safe explicit rollback. Remove and
re-add the label to retry, or remove it once to request complete serialized
teardown. A successful replacement retires the three legacy Worker names.
If the approved tree lacks AG-UI, replacement also destroys its prior PR stack in
the isolated store before publishing the three links.

Fallback Worker deletion runs six ordered passes with at most six concurrent
requests per pass. Provider `Retry-After` delays are honored when the next full
pass still fits the hard nine-minute client budget. Otherwise cleanup stops and
defers to the next reconciliation instead of retrying before the provider's
deadline. Only the final completed pass determines success.

## Validate

Run credential-free checks from the workspace root:

```sh
bunx nx run @maelstrom-co/platform-infra:validate
bunx nx run @maelstrom-co/www:infra-typecheck
bunx nx run @maelstrom-co/docs:infra-typecheck
bunx nx run @maelstrom-co/demo:infra-typecheck
```

Application type-check targets depend on their infrastructure type-checks, so
normal workspace validation also detects drift in app-local stacks.

## Platform

Deploy retained shared resources from `infra/platform`:

```sh
bun alchemy deploy --stage prod --profile maelstrom-production-env
```

`MaelstromPlatform/prod` keeps its existing stack name and logical IDs:

- `ProductionZone`: Retained `maelstrom-ai.co` Zone identity.
- `ProductionRateLimit`: Retained owner of the zone `http_ratelimit` phase.
- `WaitlistNext`: retained D1 `maelstrom-waitlist-v2` from the committed
  Drizzle journal. The Alchemy logical ID stays `WaitlistNext` so deploy
  does not create a third database. The Cloudflare name cannot change.
- `NotificationsEmail`: transactional sending subdomain.
- `WaitlistTurnstile`: Managed Turnstile widget.

Do not rename these resources or edit applied migration files. Append new D1
migrations only. All five remaining resources use retention policies.
`test/migrations.test.ts` pins the SHA-256 of every migration that has reached
production, so editing an applied file fails CI instead of silently drifting
from the live schema (D1 skips a re-applied file by name).

The live waitlist D1 applies the committed journal in `drizzle/migrations/`.
The model lives in `src/waitlist-schema.ts`. Generate SQL locally with
`bun run db:generate` and commit the folder. Do not register
`Drizzle.Schema` in the stack — a credentialed deploy must not generate SQL.

Production CI deploys this platform stack at the checked green revision before
any application job. The platform job exposes only the managed widget's public
`turnstileSiteKey`. The credential-free `www` build validates and embeds that
output; Cloudflare account credentials remain confined to deployment steps.

Every credentialed CI step also sets the non-secret repository variable
`EXPECTED_CLOUDFLARE_ACCOUNT_ID` (from `PRODUCTION_ACCOUNT_ID` or
`PREVIEW_ACCOUNT_ID`). Each stack guard compares it with the active
`CLOUDFLARE_ACCOUNT_ID` before declaring resources, so a swapped or misscoped
secret fails fast instead of mutating the wrong account. Keep the two variables
pointing at different accounts.

### Waitlist confirmation rollout

Migration `0004` adds an independent confirmation-attempt ledger without
clearing the legacy subscriber columns. This keeps the old Worker compatible
during the platform-first deployment window. The new Worker accepts only `v1`
tokens, so application activation invalidates every earlier query-string token
without an irreversible migration update. Rolling back after issuing `v1`
links makes those new links unusable until the fixed Worker returns; recover by
rolling forward, not by editing an applied migration.

Confirmation links carry `v1` tokens in URL fragments, which browsers do not
send in HTTP requests. Some mailbox security gateways rewrite complete links
and may copy a fragment into their own request URL. Monitor confirmation rates
and gateway behavior. If that exposure becomes unacceptable, replace clickable
links with a separate code-entry flow; never move the token back to a query.

After deploying the fixed Worker:

1. Query PostHog for historical `$current_url` values containing
   `/waitlist/confirm/?token=`. Use PostHog's person deletion API with event
   deletion for affected identifiers, then verify its asynchronous deletion
   status. Never export or paste the captured URLs.
2. Record the last matching Cloudflare invocation timestamp. Workers Logs age
   out after three days on Free plans and seven days on Paid plans. Inspect any
   OpenTelemetry or Logpush destination separately because it has independent
   retention.
3. Record the deployment cutoff and completion of both checks in the release
   log. Repository automation cannot perform either account-level deletion.

An email result that cannot be persisted remains `attempting` and conservatively
holds the ten-minute resend cooldown. During a D1 outage, immediate retry and
duplicate-send prevention cannot both be guaranteed; the cooldown favors
preventing a second accepted email while the provider result is unreconciled.
Valid, Turnstile-approved signup requests return the same generic `202` whether
the address is new, terminal, cooling down, or has an ambiguous provider result.
After the durable claim, Email Sending and its state transition run through the
Worker execution context so provider latency does not disclose address state.
Permanent rejections permit a fresh claim; provider quota failures use the
non-confirmable `retryable` state and create a provider-wide backoff without
starting address cooldown; ambiguous results remain confirmable in case Email
Service accepted before losing acknowledgement.

The Discord invitation on `/waitlist/confirmed/` is receipt-gated for discovery
friction, not membership control: confirmation issues a one-hour HttpOnly
receipt cookie (`0005`) that the page validates against D1 before rendering the
invite. Validation matches the receipt hash alone; only the confirmation
transition ever writes one, so no status re-check is needed. Visitors without a
valid receipt get an explicit expired view with a Turnstile-protected resend
form and fire no analytics events. After valid proof, the resend route returns
the same generic `202` for every subscriber, cooldown, backoff, and delivery
outcome. It sends only the existing invitation email and issues no new receipt
or cookie. The invitation email still carries the raw link by design;
forwarding it requires completing the process first.

Immutable migration `0006` adds the dedicated
`waitlist_resend_deliveries` ledger. Its atomic confirmed-subscriber claim
durably suppresses another resend for ten minutes and also observes the global
email-provider backoff.

Deploy `0005` through the platform stack before the application Worker: the
gated page reads the new columns, so an app-first rollout would break
`/waitlist/confirmed/` until the migration lands.

Deploy `0006` and the retained rate-limit rule through the platform stack before
the Worker that queries the resend ledger. For rollback, restore the previous
Worker first and retain the additive migration and the three-path rate-limit
rule. Do not revert the contract while a Worker that serves
`/api/waitlist/resend` is live. Never edit an applied migration.

### Rate-limit ownership migration

The two-revision migration is complete. The bootstrap deployment persisted and
verified the existing `ProductionZone` identity before Ruleset ownership was
introduced. Routine deployments no longer use adoption. `ProductionZone` owns
only type, paused state, and vanity nameservers; it does not own DNS records or
DNSSEC.

`ProductionRateLimit` owns the entire zone `http_ratelimit` phase. Alchemy
beta.73 reconciles that resource with one full-list replacement request, so an
omitted, reordered, or unknown rule field could otherwise be erased. The
privileged platform step therefore fetches the live phase immediately before
`bun alchemy deploy` and fails closed unless it exactly matches the owned
two-rule state. It rejects provider errors, malformed envelopes, changed
ruleset or rule semantics, unknown semantic fields, and rule or characteristic
reordering. It ignores only known
provider-managed `version` and `last_updated` fields on the ruleset result and
top level of each rule; the same names elsewhere are semantic drift. One
dependency-free contract supplies the exact desired values to the Alchemy
resource, API preflight adapter, and persisted-state validator. After deploy,
the workflow verifies every ruleset and ordered rule semantic in both persisted
Alchemy state and a fresh live phase response against that contract.

Until the first production deploy that adds `/api/waitlist/resend`, preflight
also accepts the previous two-path waitlist expression
(`eq "/api/waitlist"` or `eq "/api/waitlist/confirm"`). That exception is
exact: same two-rule envelope, same rule ids and order, only the known
waitlist expression. Post-deploy `verify` and persisted-state checks stay on
the three-path desired contract. Remove the legacy preflight baseline after
that first green verify. Do not leave the exception in later deploys.

The owned waitlist rule matches `/api/waitlist`, `/api/waitlist/confirm`, and
`/api/waitlist/resend` through three explicit equality branches. It does not use
prefix matching. The preflight minimizes but cannot remove TOCTOU risk:
Cloudflare does not provide a conditional phase replacement, so the live phase
can still change between the guarded GET and Alchemy's PUT.

The production token needs Zone Read and zone-scoped `Zone WAF Write` for
`maelstrom-ai.co`; older Cloudflare dashboard wording may call the latter
`Zone WAF Edit`. Existing account identity guards remain mandatory. Both the
Zone and Ruleset use `retain(true)`, so removing the stack does not delete the
production zone or rate-limit phase.

## Application Ownership

Build credential-free artifacts before deploying an Alchemy-owned application:

```sh
bunx nx run @maelstrom-co/www:build --skip-nx-cache
bunx nx run @maelstrom-co/docs:build --skip-nx-cache
```

Deploy the prebuilt artifact from its application directory:

```sh
bun alchemy deploy \
  --stage prod \
  --profile maelstrom-production-env
```

Routine deployment must not pass `--adopt` or encode `adopt(true)` on a resource
declaration. The temporary `ProductionZone` bootstrap is complete and its
adoption policy has been removed. Missing or mismatched ownership stops the
deployment for manual review.

Production Workers set `workersDev: false` in their Alchemy declarations.
Production serves only its custom domains; a default-enabled `workers.dev`
route would bypass the zone-scoped WAF and rate limiting. PR previews
intentionally keep `workersDev: true`.

Completed:

1. Adopted `docs` without changing its prebuilt static asset shape.
2. Adopted `www` without changing its prebuilt Worker shape.
3. Adopted `demo` without changing `SESSION_DO` or `SessionDO`.
4. Switched all production application jobs to Alchemy.
5. Migrated docs PR previews and teardown to Alchemy.
6. Migrated `www` PR previews and teardown to Alchemy without production
   waitlist bindings.
7. Migrated demo PR previews and their isolated `SessionDO` namespaces to
   Alchemy.

Alchemy beta.85 includes upstream ownership admission, replacement, and incomplete
checkpoint fixes, including [#2620](https://github.com/alchemy-run/alchemy/pull/2620).
Providers now ship separately. Deployment code imports Cloudflare from
`@alchemy.run/cloudflare`; offline AWS fixtures use `@alchemy.run/aws`. Keep all
three packages on beta.85 and the direct Distilled SDK dependencies on rc.18.

Keep the three local package patches. They retain behavior that beta.85 does
not provide:

| Package | Retained behavior |
| --- | --- |
| `alchemy` | Account isolation, legacy Worker checkpoint provenance, replacement cleanup metadata, and read-only `state get` / `state stacks` commands. |
| `@alchemy.run/cloudflare` | Fail closed on unreadable ownership and unresolved precreate names, while preserving delegated version and preview Workers. |
| `@alchemy.run/aws` | Recover a uniquely owned REST API after interruption and refuse changes to recorded stable IDs. |

The core patch also carries [#2732](https://github.com/alchemy-run/alchemy/pull/2732).
Partial `observe` results prove ownership but cannot identify a physical resource
for reconciliation, retry, or deletion. Unadmitted cycle stubs remain provisional.
Full reads and admitted physical precreation retain their complete attributes.
Apply checkpoints resolved replacement props and read attributes before
reconciliation. Delete-first cleanup clears persisted attributes before precreation.
Create checkpoints retain evaluated props before and after physical precreation.
This prevents new incomplete checkpoints; existing damaged state needs explicit repair.

Ownership-aware providers must explicitly classify changing in-place inputs as
`update` or `noop` when those inputs resolve after planning or change during
cyclic convergence. Missing or inconclusive `diff` decisions fail closed.
An immutable identity change requires a new plan; convergence cannot force it
through reconciliation. Resolve identity from stable inputs outside the cycle.
Providers can normalize Effect-valued runtime wiring in their `diff` when that
wiring does not identify the physical resource. Binding-only changes remain supported.

A resumed delete-first replacement in a cycle needs an explicit in-place decision
before changed inputs can trigger deletion. This includes fully resolved inputs
when bindings create the cycle. An inconclusive decision preserves the replacement
checkpoint and old generation for operator recovery.

Generic retries cannot make unresolved peer inputs safe to mutate. Resolve the
necessary inputs outside the cycle, or use a provider that proves unchanged
identity from the known inputs. Otherwise the retry remains refused. Do not clear
state or weaken the guard to force progress. Delaying deletion or exposing recorded
attributes before admission requires a separate recovery design.


Live Worker checkpoints record the Cloudflare account before mutation. Planning,
apply, and cleanup reject a missing or changed account across all generations.
Legacy rows may use an account recorded in complete attributes. An attribute-free
row without an account needs manual identity recovery. Worker recovery also
requires matching resolved props and an explicit complete-identity marker.
Cleanup does not infer identities from unmarked or incomplete checkpoints.
Cyclic convergence preserves identity metadata and any pending generation cleanup.

Delete-first replacements admit their target before deleting the old generation.
Cleanup clears attributes that the deletion may invalidate. Account checks apply
only to live Workers. Generic ownership admission follows the provider contract.
Version and preview Workers retain their separate upstream lifecycle.

REST API recovery matches name, ownership tags, and creation instance across all
result pages. It refuses ambiguous matches. Legacy APIs without an
`alchemy::instance` tag are not recovery candidates. A missing recorded API fails
instead of changing IDs used by child resources. Recovery needs collection GET
access to `/restapis`; the lookup is not an atomic create-if-absent operation.

Legacy state commands preserve the arguments and output required by deployment
workflows and the operator runbook. Diagnostics, including newer-version notices,
use `stderr`. Successful reads
write only the requested state output to `stdout`. Migrate callers before
removing those compatibility commands.
The JSON log-format flag also applies to these diagnostics. The patched account
helper includes declarations for typed imports as well as both runtime builds.

`test/alchemy-adoption.test.ts` exercises the engine with offline providers.
It checks ownership refusal through all four Worker create producers, including
recreation after interrupted deletion.
`test/alchemy-worker-ownership.test.ts` exercises the real Worker provider with
mocked HTTP, including an unmodified acyclic provider path that must refuse
before any mutation request. `test/alchemy-worker-account.test.ts` checks
serialized checkpoints, changed accounts, stale plans, and replacement cleanup.
`test/alchemy-generation-draining.test.ts` checks cyclic convergence with deferred
and completed cleanup, including a later retry of the draining generation.
`test/alchemy-rest-api.test.ts` checks REST API creation recovery and generation
isolation with mocked AWS requests. `test/alchemy-cli-state.test.ts` runs the
published CLI against offline stores. It verifies argument compatibility, read-only access,
output channels, and local commands that must not initialize the configured store.
`test/alchemy-observation-attributes.test.ts` covers partial evidence, retry,
replacement, and cleanup in cyclic and acyclic deployments.
These tests do not prove live account compatibility.
A dry-run cannot verify deferred apply checks. Run the credentialed CI verification
before merging, and follow the preview-first
[state-store verification procedure](#state-store-bootstrap-rules) for the upgrade.

Alchemy beta.85 deploys Durable Objects with declarative `exports`. After that
deployment, Alchemy versions before beta.82 cannot redeploy the same Worker.
Pin beta.85 on every machine and CI job before deploying the demo's `SessionDO`.
The first deployment must send 100% of traffic to the new version. Follow the
[upstream upgrade notes](https://github.com/alchemy-run/alchemy/blob/v2.0.0-beta.83/website/src/content/docs/blog/2026-10-12-beta-83.md#durable-objects-deploy-with-exports)
and do not roll back to beta.81 after that deployment.

`Cloudflare.Website.Astro` is deferred. In beta.73 it runs the Astro build in
the credentialed deployment process and cannot scrub Cloudflare credentials or
hash `DOCS_SOURCE_REF`. Docs therefore keeps its credential-free Nx build and
lets Alchemy upload only the resulting `dist` artifact.

Alchemy, Effect, and the Cloudflare toolchain are one compatibility unit.
The root catalog pins `effect`, `@effect/platform-node`,
`@effect/platform-bun`, and `@effect/sql-d1` to `4.1.0`, satisfying Alchemy's
stable `^4.1.0` peers. App and infra packages take those through `catalog:`. Do not add
`@effect/language-service` until a `tsconfig` plugin actually loads it.
The root override keeps `@effect/platform-node-shared` on the catalog version.
The regression tests check the installed version and its Effect peer requirement.

Review Alchemy upgrades monthly. Upgrade sooner for relevant security fixes or
blocking correctness fixes. Keep the compatibility, uncached project verification,
credentialed CI verification, and preview-first state-store verification gates
for every upgrade.

Worker runtime packages compile against `@cloudflare/workers-types@5.20260722.1`,
matching their `2026-07-22` compatibility date.
Binding contracts come from `Cloudflare.InferEnv` on the Alchemy Worker
declarations rather than a compatibility-date-generated snapshot. This
combines date-aligned runtime APIs with the deployed binding source of truth.

The root manifest has no direct Wrangler dependency and no repository command
or configuration uses it. `@astrojs/cloudflare` still requires Wrangler as a
peer, so it remains transitive in `bun.lock`; full package removal waits for the
separate `Cloudflare.Website.Astro` conversion.

The unchanged `@astrojs/cloudflare` adapter still generates
`apps/www/.wrangler/deploy`, so Nx tracks that ignored adapter output. It is not
a direct CLI or configuration surface.

Next:

1. Convert `www` to `Cloudflare.Website.Astro` in a separate deployment.
2. Convert `demo` to `Cloudflare.Website.Vite` in a separate deployment.
3. ~~Convert `SessionDO` to the Effect-native implementation separately~~
   Done: `SessionDO` now composes Effect services/layers
   (`apps/demo/src/worker/session/`), with its hibernation contract verified
   by the deployed `verify:hibernation` gate.

Do not combine stack ownership transfer with a framework or Durable Object
runtime migration.

## Credentials

Set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in CI. Scope the token to
the production account and `maelstrom-ai.co` zone. Remote-state bootstrap also
requires Secrets Store access. Alchemy profiles and state credentials stay
outside the repository.

### State-store bootstrap rules

For beta.83 to beta.85, follow [the protocol-8 maintenance procedure](state-store-upgrade.md).
Copy OSS preview records into `alchemy-state-store-maelstrom-oss-preview` before
running the preview canary. The Cloud project's default `alchemy-state-store`
in that account stays on protocol 7. Production keeps its default Worker in a
separate account and upgrades through a separate maintenance dispatch.

Keep callers of each backend on one compatible Alchemy version. A named store
has its own Worker, secrets, and credentials. Sharing an account does not require
sharing a backend. Keep `ALCHEMY_PREVIEW_STATE_STORE_WORKER` and
`ALCHEMY_REQUIRED_VERSION` after cutover so old PR revisions fail admission.

Verify the exact named endpoint's `/version` before credentialed commands.
Even `deploy --dry-run --yes` can bootstrap or upgrade a backend during
initialization. PR deployment queues cannot replace the controlled copy and
maintenance window. No `state-store-bootstrap.sh` wrapper is supplied here.
Use the manual workflows on `main`; they pin the reviewed candidate, account,
caller pause, and receipt provenance.

The preview account token also needs Secrets Store access so ephemeral CI
runners can derive the Alchemy state-store credentials used by preview stacks.
Set the repository variable `CLOUDFLARE_PREVIEW_WORKERS_DEV_SUFFIX` to the exact
preview account suffix, such as `maelstrom-preview.workers.dev`. Deployment
rejects every state-derived URL that is not the expected per-PR Worker at that
suffix, including URLs with credentials, ports, paths, queries, or fragments.

The adopted `www` Worker binding reads `TURNSTILE_SECRET_KEY` directly from the
referenced `WaitlistTurnstile` resource.

`@maelstrom-co/platform-infra/waitlist-contract` is dependency-free and owns the
production origin, hostnames, sender identity, Discord invitation, Turnstile
action, and Cloudflare public test site key. The production widget permits only the two production
hostnames. Local and preview website builds use Cloudflare's public test widget,
while a production build fails unless CI supplies a managed `0x` site key.
The public `PUBLIC_TURNSTILE_ENVIRONMENT` build input selects that fail-closed
production path and is tracked by Nx together with the site key.

The waitlist API and confirmation-email builder import this shared contract.
Siteverify failures log only a sanitized category and allowlisted provider
codes, never tokens, IP addresses, email addresses, hostnames, or response
bodies.

## Preview Reconciliation

The teardown workflow accepts a trusted `workflow_dispatch` pull request number.
The separate scheduled workflow lists preview-account Workers and accepts only
exact current or legacy names before extracting positive PR numbers. Every
candidate then enters the same per-PR queue and rechecks the live PR state,
label, and approval marker. A current open, labeled approval receives legacy
cleanup only. A stale approval, closed PR, or unlabeled PR receives full known
cleanup. A delayed event or manual request skips a current active approval.

Cloudflare's Worker list cannot reveal PR-only resources, detached Alchemy state
without a remaining Worker script, or resources whose names do not match the
strict allowlist. Scheduled reconciliation is only a bounded backstop for
discoverable exact Workers. A targeted manual dispatch can reconcile a known PR
number. Full teardown attempts all four trusted default-branch Alchemy stacks
before direct exact-name Worker cleanup, and continues independent cleanup after
an individual failure.

Trusted teardown intentionally runs only fixed default-branch Alchemy entrypoints
and exact Worker-name cleanup. It cannot enumerate or claim deletion of an
additional resource declared only by approved PR code. Approved internal PR
Alchemy configuration executes with the isolated preview token; it is not a
sandbox. The reviewed token scope and maintainer label gate remain the
preventive controls.

## Safety

Production application resources activate before their domain smoke tests.
A failed smoke test therefore stops CI but does not restore the previous Worker
version. Versioned deployment plus explicit promotion is a separate
architecture change; until then, recover a failed smoke test by rolling forward
the previous known-good revision.

All deployable stacks reject every stage other than `prod`. Use the dedicated
resource-free entrypoint for state inspection because beta.73 evaluates a stack
under its internal `placeholder` stage:

```sh
bun alchemy state stacks state.run.ts --profile maelstrom-production-env
```

Preview Workers remain isolated in the preview account. Do not point preview
stages at production state or resources.

DNSSEC activation still requires the registrar DS record. `ProductionZone` does
not manage DNSSEC or DNS records; keep those out of application adoption until
the out-of-band step is complete.


## Production narration delivery

The production narration storage job reconciles the retained delivery Worker
after it verifies the private cache bucket. The Worker uses a reference to
that bucket and has no separate storage lifecycle. The website deployment
can complete with the delivery Worker offline or absent.

The optional production environment secret
`CLOUDFLARE_NARRATION_MANAGEMENT_API_TOKEN` needs production Workers Scripts
and zone Workers Routes read and write access in addition to the existing
narration storage and state access. The Worker serves only
`/_blog-narration/*` on `maelstrom-ai.co` and `www.maelstrom-ai.co`. Both
hosts must stay proxied in the production zone. Its `workers.dev` endpoint
and preview URLs are disabled.

Reconciliation compares the live Worker, binding, and routes with retained
Alchemy state before applying and checks them again after applying. A rerun can
resume a matching creation checkpoint with no recorded Worker attributes.
Cloudflare must confirm that the script is absent and both narration routes are
clear. If a name or route is already in use, inspect the production Worker,
route attachments, and deployment state before retrying. Use the original
resource identities to restore known state. A recording stays available by its
versioned URL after the article or voice changes. Keep all committed objects and manifests under
`production-delivery/`. The Worker exposes only manifest and media URL shapes
from that namespace.
