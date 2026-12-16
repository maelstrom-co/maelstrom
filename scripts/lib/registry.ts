import { execFileSync } from 'node:child_process';

export const DEFAULT_REGISTRY = 'https://registry.npmjs.org';

/** Restricts anonymous checksum verification to public npm and local rehearsals. */
export function assertIntegrityRegistry(registry: string): void {
  let url: URL;
  try {
    url = new URL(registry);
  } catch {
    throw new Error('Invalid checksum verification registry URL');
  }
  const npm =
    url.protocol === 'https:' &&
    url.hostname === 'registry.npmjs.org' &&
    !url.port &&
    url.pathname === '/';
  const local =
    ['http:', 'https:'].includes(url.protocol) &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (!npm && !local) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      'Checksum verification supports public npm and anonymous loopback rehearsal registries only',
    );
}

/** Checks public package identity before a preview can claim a new name. */
export function hasPublishedPackage(name: string, registry: string): boolean {
  try {
    const output = execFileSync(
      'npm',
      [
        'view',
        name,
        'name',
        '--registry',
        registry,
        '--json',
        '--fetch-retries=1',
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, NPM_CONFIG_USERCONFIG: '/dev/null' },
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      },
    );
    if (parseNpmField(String(output)) !== name)
      throw new Error('Unexpected identity');
    return true;
  } catch (error) {
    const stderr = String(
      (error as { stderr?: Buffer | string })?.stderr ?? '',
    );
    if (shouldTreatNotFoundAsUnpublished(stderr, registry)) return false;
    throw new Error(
      `${name}: could not verify public package existence. Refusing to publish a preview.`,
    );
  }
}

export function resolveRegistry(explicit?: string): string {
  return explicit ?? process.env.RELEASE_REGISTRY ?? DEFAULT_REGISTRY;
}

function registryHost(registry: string): string | undefined {
  try {
    return new URL(registry).hostname;
  } catch {
    return undefined;
  }
}

export function shouldTreatNotFoundAsUnpublished(
  stderr: string,
  registry: string,
): boolean {
  const notFound = /E404|404 Not Found|code E404/.test(stderr);
  if (registryHost(registry) !== 'npm.pkg.github.com') return notFound;

  // GitHub masks package authorization failures as generic 404s. Treat only
  // explicit absence messages as unpublished: either the package exists but
  // the exact version does not, or GitHub says the package does not exist for
  // the authenticated owner. A generic 404 remains indeterminate.
  const explicitlyAbsent =
    /404 No match found for version\s/.test(stderr) ||
    /npm package "[^"]+" does not exist under owner "[^"]+"/.test(stderr);
  return notFound && explicitlyAbsent;
}

export function authenticationFailureHint(registry: string): string {
  const host = registryHost(registry);
  if (host === 'npm.pkg.github.com') {
    return (
      'If this was an authentication error, confirm the token has package write ' +
      'access and the package is linked to this repository. See CONTRIBUTING.md.'
    );
  }
  if (host === 'registry.npmjs.org') {
    return 'For authentication failures on registry.npmjs.org in CI, check id-token: write and the package’s trusted publisher workflow, environment and direct publish permission. See CONTRIBUTING.md.';
  }
  return `If this was an authentication error, confirm the configured credentials can publish to ${host ?? 'the configured registry'}.`;
}

// A version already on the registry is immutable, so re-publishing it is a
// hard error rather than a no-op. Treating "already there" as success is what
// makes a re-run after a partial publish able to finish the remaining
// packages instead of dying on the first one that succeeded last time.
//
// Only a genuine "not found" answers the question. Any other failure — DNS,
// a proxy, a bad registry URL — means we do not know, and guessing "not
// published" would turn a network blip into a spurious publish attempt that
// then fails on immutability, which is precisely the resilience
// `--skip-published` exists to provide.
export function isAlreadyPublished(
  name: string,
  version: string,
  registry: string,
  timeoutMs?: number,
): boolean {
  try {
    // execFileSync, never a shell string: `version` derives from a git tag or
    // a workflow_dispatch input, so interpolating it into a command line would
    // let anyone who can push a tag run arbitrary code in the release job —
    // which holds permission to publish packages.
    const output = execFileSync(
      'npm',
      [
        'view',
        `${name}@${version}`,
        'version',
        '--registry',
        registry,
        '--json',
        // One retry, not npm's default three. The default backoff costs ~70s
        // per unreachable lookup, which across every package outruns the job
        // timeout — turning a dead registry into a build that hangs rather
        // than one that reports. A single retry still absorbs a blip.
        '--fetch-retries=1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs },
    );
    return parsePublishedVersion(String(output), name, version, registry);
  } catch (err) {
    const stderr = String((err as { stderr?: Buffer | string })?.stderr ?? '');
    if (shouldTreatNotFoundAsUnpublished(stderr, registry)) return false;
    throw new Error(
      `${name}: could not determine whether ${version} is already published on ${registry}. ` +
        `Refusing to guess.\n${stderr.trim()}`,
    );
  }
}

/** Checks visibility and byte identity without treating an accepted upload as available. */
export function hasPublishedIntegrity(
  name: string,
  version: string,
  registry: string,
  integrity: string,
  timeoutMs = 30_000,
): boolean {
  assertIntegrityRegistry(registry);
  const scope = name.match(/^(@[^/]+)\//)?.[1];
  let output: string;
  if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity))
    throw new Error('Invalid expected tarball checksum');
  try {
    output = String(
      execFileSync(
        'npm',
        [
          'view',
          `${name}@${version}`,
          'version',
          'dist.integrity',
          '--registry',
          registry,
          // npm otherwise prefers a configured scope registry over --registry.
          ...(scope ? [`--${scope}:registry=${registry}`] : []),
          '--json',
          '--fetch-retries=1',
        ],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: timeoutMs,
          env: { ...process.env, NPM_CONFIG_USERCONFIG: '/dev/null' },
        },
      ),
    );
  } catch (error) {
    const stderr = String((error as { stderr?: Buffer | string }).stderr ?? '');
    const reason = /\bE401\b|\bE403\b/.test(stderr)
      ? 'authentication failed'
      : 'registry request failed';
    if (
      reason !== 'authentication failed' &&
      shouldTreatNotFoundAsUnpublished(stderr, registry)
    )
      return false;
    throw new Error(
      `${name}: could not determine published tarball integrity (${reason}). Refusing to guess.`,
    );
  }
  if (!output.trim())
    throw new Error(
      `${name}: registry returned no version or integrity metadata`,
    );
  let published: unknown;
  try {
    published = parseNpmField(output);
  } catch {
    throw new Error(
      `${name}: registry returned invalid tarball integrity metadata`,
    );
  }
  if (
    typeof published !== 'object' ||
    published === null ||
    Array.isArray(published)
  )
    throw new Error(
      `${name}: registry returned invalid tarball integrity metadata`,
    );
  const metadata = published as Record<string, unknown>;
  if (metadata.version !== version)
    throw new Error(`${name}: registry returned another version`);
  const actualIntegrity = metadata['dist.integrity'];
  if (
    typeof actualIntegrity !== 'string' ||
    !/^sha512-[A-Za-z0-9+/]{86}==$/.test(actualIntegrity)
  )
    throw new Error(
      `${name}@${version}: published version has missing or invalid integrity`,
    );
  if (actualIntegrity !== integrity)
    throw new Error(
      `${name}@${version}: published bytes differ from the validated release tarball`,
    );
  return true;
}

export function parsePublishedVersion(
  output: string,
  name: string,
  version: string,
  registry: string,
): boolean {
  const value = output.trim();
  // GitHub Packages returns a successful response with no body when an exact
  // version is absent. Exit status alone would incorrectly skip the publish.
  if (!value) return false;

  let published: unknown;
  try {
    published = parseNpmField(value);
  } catch {
    throw new Error(
      `${name}: registry returned invalid JSON while checking ${version} on ${registry}.`,
    );
  }

  if (published === version) return true;
  throw new Error(
    `${name}: registry returned ${JSON.stringify(published)} while checking ${version} on ${registry}. Refusing to guess.`,
  );
}

function parseNpmField(output: string): unknown {
  const value: unknown = JSON.parse(output);
  // npm CLI versions differ in whether a single field is wrapped in an array.
  return Array.isArray(value) && value.length === 1 ? value[0] : value;
}
