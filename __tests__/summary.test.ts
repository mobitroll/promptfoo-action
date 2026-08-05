import {
  IPromptFooOutput,
  providerLabel,
  summarizeOutput,
  summarizeRun,
  summarizeRuns,
} from '../src/summary';
import {expect, test, describe, beforeAll, afterAll} from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

type Result = IPromptFooOutput['results']['results'][number];

const buildOutput = (
  overrides: Partial<IPromptFooOutput['results']> = {},
  shareableUrl?: string,
): IPromptFooOutput => ({
  shareableUrl,
  results: {
    results: [],
    stats: {successes: 0, failures: 0, errors: 0},
    ...overrides,
  },
});

const assertionFailure = (
  provider: string,
  description: string,
  reason: string,
): Result => ({
  success: false,
  failureReason: 1,
  provider: {label: provider},
  testCase: {description},
  gradingResult: {reason},
});

const providerError = (provider: string, error: string): Result => ({
  success: false,
  failureReason: 2,
  provider: {label: provider},
  error,
});

const report = (
  output: IPromptFooOutput,
  threshold = 90,
): ReturnType<typeof summarizeRuns> =>
  summarizeRuns([summarizeOutput(output, 'copilot.yaml')], {
    title: 'Prompt Evaluation',
    threshold,
  });

describe('providerLabel', () => {
  test('accepts a plain string, a label, an id, or nothing', () => {
    expect(providerLabel('openai:gpt-4o')).toBe('openai:gpt-4o');
    expect(providerLabel({label: 'gemini25pro', id: 'file://x.js'})).toBe(
      'gemini25pro',
    );
    expect(providerLabel({id: 'openai:gpt-4o'})).toBe('openai:gpt-4o');
    expect(providerLabel(undefined)).toBe('?');
  });
});

describe('pass rate', () => {
  test('is computed over scored tests only, excluding errors', () => {
    // 9 pass, 1 assertion failure, 50 provider errors: the errors must not drag
    // the rate down, otherwise a provider outage looks like a prompt regression.
    const {passRate, passed, scored, errors, markdown} = report(
      buildOutput({stats: {successes: 9, failures: 1, errors: 50}}),
    );
    expect(passRate).toBe(90);
    expect(scored).toBe(10);
    expect(errors).toBe(50);
    expect(passed).toBe(true);
    expect(markdown).toContain('**90.0%** pass rate — 9/10 scored');
    expect(markdown).toContain('🟢');
  });

  test('treats the threshold as inclusive', () => {
    expect(
      report(buildOutput({stats: {successes: 9, failures: 1}}), 90).passed,
    ).toBe(true);
    expect(
      report(buildOutput({stats: {successes: 9, failures: 1}}), 90.1).passed,
    ).toBe(false);
  });

  test('omits the threshold clause in report-only mode', () => {
    const output = buildOutput({stats: {successes: 9, failures: 1}});
    const reportOnly = summarizeRuns(
      [summarizeOutput(output, 'copilot.yaml')],
      {
        title: 'Prompt Evaluation',
        threshold: undefined,
      },
    );
    expect(reportOnly.markdown).toContain(
      '**90.0%** pass rate — 9/10 scored tests passed.',
    );
    // Nothing is gated, so the headline is green only when everything passed.
    expect(reportOnly.passed).toBe(false);
    expect(reportOnly.markdown).toContain('🔴');
  });

  test('does not pass when nothing was scored', () => {
    const {passed, passRate, scored, markdown} = report(
      buildOutput({stats: {successes: 0, failures: 0, errors: 12}}),
      0,
    );
    expect(scored).toBe(0);
    expect(passRate).toBe(0);
    expect(passed).toBe(false);
    expect(markdown).toContain('🔴');
  });
});

describe('provider table', () => {
  test('lists one row per prompt × provider with its own rate', () => {
    const {markdown} = report(
      buildOutput({
        stats: {successes: 3, failures: 1},
        prompts: [
          {
            provider: {label: 'gemini25pro'},
            metrics: {testPassCount: 2, testFailCount: 0, testErrorCount: 1},
          },
          {
            provider: {id: 'openai:gpt-4o'},
            metrics: {testPassCount: 1, testFailCount: 1},
          },
        ],
      }),
    );
    expect(markdown).toContain('| `gemini25pro` | 2 | 0 | 1 | 100.0% |');
    expect(markdown).toContain('| `openai:gpt-4o` | 1 | 1 | 0 | 50.0% |');
  });

  test('shows a dash rather than NaN when a provider scored nothing', () => {
    const {markdown} = report(
      buildOutput({
        stats: {successes: 0, failures: 0, errors: 2},
        prompts: [{provider: 'flaky', metrics: {testErrorCount: 2}}],
      }),
      0,
    );
    expect(markdown).toContain('| `flaky` | 0 | 0 | 2 | — |');
  });
});

describe('failures and errors', () => {
  test('lists assertion failures individually with provider and test case', () => {
    const {markdown} = report(
      buildOutput({
        stats: {successes: 1, failures: 1},
        results: [
          assertionFailure(
            'kahoot-stage',
            'D1: Type preservation',
            'Expected   a\nquiz\t question',
          ),
        ],
      }),
      0,
    );
    expect(markdown).toContain('❌ 1 failing assertion(s)');
    expect(markdown).toContain('- **`kahoot-stage`** — D1: Type preservation');
    // Whitespace inside the reason is collapsed so the list stays one line each.
    expect(markdown).toContain('  > Expected a quiz question');
  });

  test('groups identical provider errors into one line with a count', () => {
    const {markdown} = report(
      buildOutput({
        stats: {successes: 1, failures: 0, errors: 3},
        results: [
          providerError('gemini25pro', '429 rate limited'),
          providerError('gemini25pro', '429 rate limited'),
          providerError('gemini25pro', '401 unauthorized'),
        ],
      }),
      0,
    );
    expect(markdown).toContain(
      '⚠️ 3 errored test(s) — not counted toward the pass rate',
    );
    expect(markdown).toContain('- **`gemini25pro`** ×2 — 429 rate limited');
    expect(markdown).toContain('- **`gemini25pro`** ×1 — 401 unauthorized');
  });

  test('omits both sections when everything passed', () => {
    const {markdown} = report(buildOutput({stats: {successes: 4}}));
    expect(markdown).not.toContain('failing assertion(s)');
    expect(markdown).not.toContain('errored test(s)');
  });
});

describe('footer', () => {
  test('reports totals, tokens, cost and the shareable report link', () => {
    const {markdown} = report(
      buildOutput(
        {
          stats: {
            successes: 8,
            failures: 1,
            errors: 1,
            tokenUsage: {total: 2_500_000},
          },
          prompts: [
            {metrics: {cost: 0.75}},
            {metrics: {cost: 0.5}},
            {metrics: {}},
          ],
        },
        'https://promptfoo.app/eval/abc',
      ),
      0,
    );
    expect(markdown).toContain(
      '<sub>10 tests · 2.5M tokens · $1.25 · ' +
        '[full report](https://promptfoo.app/eval/abc)</sub>',
    );
  });

  test('drops the optional parts when promptfoo did not report them', () => {
    const {markdown} = report(buildOutput({stats: {successes: 2}}), 0);
    expect(markdown).toContain('<sub>2 tests</sub>');
  });
});

describe('multiple runs', () => {
  const twoRuns = (threshold = 90): ReturnType<typeof summarizeRuns> =>
    summarizeRuns(
      [
        summarizeOutput(
          buildOutput({stats: {successes: 10, failures: 0}}),
          'copilot.yaml',
        ),
        summarizeOutput(
          buildOutput({stats: {successes: 2, failures: 8}}),
          'story.yaml',
        ),
      ],
      {title: 'Prompt Evaluation', threshold},
    );

  test('aggregates the pass rate across every run', () => {
    const {passRate, scored, passed} = twoRuns();
    expect(scored).toBe(20);
    expect(passRate).toBe(60);
    expect(passed).toBe(false);
  });

  test('collapses each run into its own labelled section', () => {
    const {markdown} = twoRuns();
    expect(markdown).toContain(
      '<details><summary><code>copilot.yaml</code> — 10/10</summary>',
    );
    expect(markdown).toContain(
      '<details><summary><code>story.yaml</code> — 2/10</summary>',
    );
  });

  test('renders a lone run inline, without a wrapper section', () => {
    const {markdown} = report(buildOutput({stats: {successes: 1}}));
    expect(markdown).not.toContain('<code>copilot.yaml</code>');
    expect(markdown).toContain('| Provider | ✅ Pass |');
  });
});

describe('comment size', () => {
  test('keeps the body under the GitHub comment limit', () => {
    const results = Array.from({length: 5000}, (_, index) =>
      assertionFailure(
        'gemini25pro',
        `T${index}: a fairly long test case description to pad the body`,
        'x'.repeat(200),
      ),
    );
    const {markdown} = report(
      buildOutput({stats: {successes: 0, failures: results.length}, results}),
      0,
    );
    expect(markdown.length).toBeLessThanOrEqual(65000);
    // The headline survives truncation; the tail is summarised.
    expect(markdown).toContain('**0.0%** pass rate');
    expect(markdown).toContain('more (see the run artifacts)');
  });
});

describe('summarizeRun', () => {
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'summary-'));
    fs.writeFileSync(
      path.join(dir, 'good.json'),
      JSON.stringify(buildOutput({stats: {successes: 3, failures: 1}})),
    );
    fs.writeFileSync(path.join(dir, 'broken.json'), 'not json');
  });

  afterAll(() => {
    fs.rmSync(dir, {recursive: true, force: true});
  });

  test('reads and summarizes a promptfoo output file', () => {
    const run = summarizeRun(path.join(dir, 'good.json'), 'good.json');
    expect(run.successes).toBe(3);
    expect(run.scored).toBe(4);
  });

  test('reports an unreadable or missing file instead of throwing', () => {
    for (const file of ['broken.json', 'missing.json']) {
      const run = summarizeRun(path.join(dir, file), file);
      expect(run.loadError).toBeTruthy();
      expect(run.scored).toBe(0);
    }
    const {markdown} = summarizeRuns(
      [summarizeRun(path.join(dir, 'missing.json'), 'missing.json')],
      {title: 'Prompt Evaluation', threshold: 90},
    );
    expect(markdown).toContain('⚠️ Could not read results');
  });
});
