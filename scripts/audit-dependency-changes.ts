import { spawnSync } from 'node:child_process';

type Finding = {
  id: number;
  severity: 'low' | 'moderate' | 'high' | 'critical';
  url: string;
};

type Report = Record<string, Finding[]>;

function audit(cwd: string): Report {
  const result = spawnSync(process.execPath, ['audit', '--json'], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (result.error) throw result.error;
  const report = JSON.parse(result.stdout) as Report;
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw new Error('Expected a Bun audit report keyed by package name');
  }
  for (const findings of Object.values(report)) {
    if (!Array.isArray(findings)) throw new Error('Invalid Bun audit report');
    for (const finding of findings) {
      if (
        !Number.isSafeInteger(finding.id) ||
        !['low', 'moderate', 'high', 'critical'].includes(finding.severity) ||
        typeof finding.url !== 'string'
      ) {
        throw new Error('Unrecognized advisory in Bun audit report');
      }
    }
  }
  const hasFindings = Object.values(report).some((items) => items.length > 0);
  if (result.status !== (hasFindings ? 1 : 0)) {
    throw new Error(`Incomplete Bun audit (exit status ${result.status})`);
  }
  return report;
}

export function compareAuditReports(base: Report, current: Report) {
  const findings = [];
  for (const [name, advisories] of Object.entries(current)) {
    for (const advisory of advisories) {
      const inherited =
        Object.hasOwn(base, name) &&
        base[name]?.some(
          (prior) =>
            prior.id === advisory.id && prior.severity === advisory.severity,
        ) === true;
      findings.push({
        name,
        ...advisory,
        inherited,
        blocking: !inherited && advisory.severity !== 'low',
      });
    }
  }
  return findings;
}

if (import.meta.main) {
  const base = process.argv[2];
  if (!base) throw new Error('Expected a base lockfile directory');
  const findings = compareAuditReports(audit(base), audit(process.cwd()));
  for (const { name, url, severity, inherited } of findings) {
    console.log(
      `${inherited ? 'Inherited' : 'New'}: ${severity} ${name} ${url}`,
    );
  }
  const blocking = findings.filter((finding) => finding.blocking).length;
  console.log(`${blocking} new moderate or higher advisories`);
  process.exitCode = blocking > 0 ? 1 : 0;
}
