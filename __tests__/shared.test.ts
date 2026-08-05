import {
  normalizePath,
  configDependencies,
  displayResultSummary,
  IPromptFooOutput,
} from '../src/shared';
import {expect, test, describe, beforeAll, afterAll} from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

describe('normalizePath', () => {
  test('strips leading ./ and trims', () => {
    expect(normalizePath('./tests/vars/a.yaml')).toBe('tests/vars/a.yaml');
    expect(normalizePath('  prompts-output/x.json  ')).toBe(
      'prompts-output/x.json',
    );
  });
});

describe('displayResultSummary', () => {
  const build = (
    results: IPromptFooOutput['results']['results'],
  ): IPromptFooOutput => ({
    results: {results, stats: {successes: 0, failures: results.length}},
  });

  test('names the provider and the test case on each failure', () => {
    const text = displayResultSummary(
      build([
        {
          success: false,
          error: 'Schema validation failed',
          vars: {prompt: 'Make it harder'},
          provider: {
            id: 'file://tests/providers/kahoot-stage-chat-provider.js',
            label: 'kahoot-stage',
          },
          testCase: {description: 'D1: Type preservation'},
        },
      ]),
    );
    expect(text).toContain(
      '**🚫 FAILED:** — `kahoot-stage` · D1: Type preservation',
    );
    expect(text).toContain('Schema validation failed');
  });

  test('falls back to the provider id when there is no label', () => {
    const text = displayResultSummary(
      build([
        {
          success: false,
          error: 'boom',
          vars: undefined,
          provider: {id: 'openai:gpt-4o'},
        },
      ]),
    );
    expect(text).toContain('**🚫 FAILED:** — `openai:gpt-4o`');
  });

  test('omits the suffix entirely when neither is present', () => {
    const text = displayResultSummary(
      build([{success: false, error: 'boom', vars: undefined}]),
    );
    expect(text).toContain('**🚫 FAILED:**\n');
  });

  test('skips successful results', () => {
    const text = displayResultSummary(
      build([{success: true, error: '', vars: undefined}]),
    );
    expect(text).toBe('');
  });
});

describe('configDependencies', () => {
  let dir: string;
  let cwd: string;

  beforeAll(() => {
    cwd = process.cwd();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfgdeps-'));
    // Files the globbed dependency must resolve to.
    fs.mkdirSync(path.join(dir, 'tests/vars/copilot'), {recursive: true});
    fs.mkdirSync(path.join(dir, 'prompts-output/ai'), {recursive: true});
    fs.writeFileSync(path.join(dir, 'tests/vars/copilot/a.yaml'), '');
    fs.writeFileSync(path.join(dir, 'tests/vars/copilot/b.yaml'), '');
    fs.writeFileSync(path.join(dir, 'prompts-output/ai/chat.json'), '{}');
    fs.writeFileSync(
      path.join(dir, 'copilot.yaml'),
      [
        'prompts:',
        '  - file://prompts-output/ai/chat.json',
        'tests:',
        '  - file://tests/vars/copilot/*.yaml',
        'defaultTest:',
        '  options:',
        '    provider: file://tests/providers/gemini.yaml',
        '  assert:',
        // A file:// reference that lives OUTSIDE tests/prompts/prompts-output.
        '    - type: javascript',
        '      value: file://scripts/check.js',
      ].join('\n'),
    );
    fs.writeFileSync(
      path.join(dir, 'bare-tests.yaml'),
      [
        'prompts:',
        '  - file://prompts-output/ai/chat.json',
        // Bare `./`-prefixed tests reference without a file:// scheme.
        'tests: ./tests/vars/copilot/a.yaml',
      ].join('\n'),
    );
    process.chdir(dir);
  });

  afterAll(() => {
    process.chdir(cwd);
    fs.rmSync(dir, {recursive: true, force: true});
  });

  test('includes the config itself, the prompt output, expanded test globs and providers', () => {
    const deps = configDependencies('copilot.yaml');
    expect(deps.has('copilot.yaml')).toBe(true);
    expect(deps.has('prompts-output/ai/chat.json')).toBe(true);
    // The `*.yaml` glob must expand to the actual test files.
    expect(deps.has('tests/vars/copilot/a.yaml')).toBe(true);
    expect(deps.has('tests/vars/copilot/b.yaml')).toBe(true);
    // Provider path referenced even though the file does not exist on disk.
    expect(deps.has('tests/providers/gemini.yaml')).toBe(true);
  });

  test('catches file:// references outside the content directories', () => {
    const deps = configDependencies('copilot.yaml');
    // Regression: assertion script outside tests/prompts/prompts-output.
    expect(deps.has('scripts/check.js')).toBe(true);
  });

  test('catches bare ./-prefixed tests references without a file:// scheme', () => {
    const deps = configDependencies('bare-tests.yaml');
    expect(deps.has('tests/vars/copilot/a.yaml')).toBe(true);
  });
});
