import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const configPath = fileURLToPath(
  new URL('../../.oxlintrc.json', import.meta.url),
);
const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
  overrides: Array<{
    files: string[];
    rules: {
      'eslint/no-restricted-imports': [
        string,
        {
          paths: Array<{ name: string }>;
          patterns: Array<{ group: string[] }>;
        },
      ];
    };
  }>;
};

const callLlmOverride = config.overrides.find((override) =>
  override.files.includes('src/lib/call-llm.ts'),
);

const callLlmRestrictions =
  callLlmOverride?.rules['eslint/no-restricted-imports'][1];

describe('call-llm import boundary', () => {
  it('rejects direct and nested ElevenLabs adapter imports', () => {
    expect(
      callLlmRestrictions?.paths.some(
        ({ name }) => name === '@maelstrom-co/realtime-elevenlabs',
      ),
    ).toBe(true);
    expect(
      callLlmRestrictions?.patterns.flatMap(({ group }) => group),
    ).toContain('@maelstrom-co/realtime-elevenlabs/**');
  });

  it('retains the allowed TanStack AI chat import', () => {
    const chatRestriction = callLlmRestrictions?.paths.find(
      ({ name }) => name === '@tanstack/ai',
    );
    expect(chatRestriction).toBeUndefined();
  });
});
