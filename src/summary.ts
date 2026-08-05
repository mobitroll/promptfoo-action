// Formats promptfoo eval JSON output into a Markdown report: headline pass rate,
// a per-provider table, the failing assertions, and the errored tests. Shared by
// every entry point of this action (pr-comment, report) so that a promptfoo run
// looks the same wherever it is triggered from.
//
// The pass rate is computed over *scored* tests only (successes + failures).
// Provider errors (e.g. a provider that can't authenticate in CI) are surfaced
// separately and do NOT count toward the pass rate — otherwise an infra problem
// on one provider would mask the prompt quality we're actually gating on.

import * as fs from 'fs';

export const DEFAULT_MARKER = '<!-- promptfoo-eval -->';

// GitHub rejects issue comments over 65536 characters. A large failing eval can
// easily blow past that, so rendering retries with progressively smaller
// per-section failure caps until the body fits — the headline and the provider
// tables always survive.
const MAX_BODY_LENGTH = 65000;
const FAILURE_CAPS = [Number.POSITIVE_INFINITY, 50, 20, 10, 5, 1, 0];

type Provider = string | {id?: string; label?: string} | undefined;

export interface IPromptFooOutput {
  shareableUrl?: string;
  results: {
    results: {
      success?: boolean;
      // 1 = assertion failure (a real prompt regression),
      // 2 = provider/runtime error (infra, not a prompt regression).
      failureReason?: number;
      error?: string;
      vars?: {[key: string]: string | boolean | number} | undefined;
      provider?: Provider;
      testCase?: {description?: string};
      gradingResult?: {reason?: string};
    }[];
    prompts?: {
      provider?: Provider;
      metrics?: {
        testPassCount?: number;
        testFailCount?: number;
        testErrorCount?: number;
        cost?: number;
      };
    }[];
    stats?: {
      successes?: number;
      failures?: number;
      errors?: number;
      tokenUsage?: {total?: number};
    };
  };
}

type ProviderMetrics = {
  label: string;
  pass: number;
  fail: number;
  error: number;
};

type AssertionFailure = {
  provider: string;
  description: string;
  reason: string;
};

type ErrorGroup = {provider: string; message: string; count: number};

// One promptfoo output file, parsed down to what the report needs. Rendering is
// deliberately deferred to `summarizeRuns` so the body can be re-rendered with a
// smaller failure cap when it exceeds GitHub's comment size limit.
export type RunSummary = {
  heading: string;
  successes: number;
  failures: number;
  errors: number;
  scored: number;
  providers: ProviderMetrics[];
  assertionFailures: AssertionFailure[];
  errorGroups: ErrorGroup[];
  tokens: number;
  cost: number;
  shareableUrl?: string;
  loadError?: string;
};

export function truncate(value: unknown, max = 200): string {
  const s = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function providerLabel(provider: Provider): string {
  if (typeof provider === 'string') return provider;
  return provider?.label ?? provider?.id ?? '?';
}

export function summarizeOutput(
  output: IPromptFooOutput,
  heading: string,
): RunSummary {
  const results = output.results ?? {};
  const stats = results.stats ?? {};

  const successes = stats.successes ?? 0;
  const failures = stats.failures ?? 0;
  const errors = stats.errors ?? 0;

  // Per-provider metrics: results.prompts[] has one entry per prompt × provider.
  const providers = (results.prompts ?? []).map(prompt => {
    const metrics = prompt.metrics ?? {};
    return {
      label: providerLabel(prompt.provider),
      pass: metrics.testPassCount ?? 0,
      fail: metrics.testFailCount ?? 0,
      error: metrics.testErrorCount ?? 0,
    };
  });

  const rows = results.results ?? [];
  const assertionFailures = rows
    .filter(row => row.failureReason === 1)
    .map(row => ({
      provider: providerLabel(row.provider),
      description: row.testCase?.description ?? '(no description)',
      reason: row.gradingResult?.reason ?? row.error ?? '',
    }));

  // Errors are usually repetitive (same provider, same message), so collapse
  // them to one line per (provider, message) with a count.
  const grouped = new Map<string, ErrorGroup>();
  for (const row of rows) {
    if (row.failureReason !== 2) continue;
    const provider = providerLabel(row.provider);
    const message = truncate(row.error, 300);
    const key = `${provider}::${message}`;
    const group = grouped.get(key) ?? {provider, message, count: 0};
    group.count += 1;
    grouped.set(key, group);
  }

  return {
    heading,
    successes,
    failures,
    errors,
    scored: successes + failures,
    providers,
    assertionFailures,
    errorGroups: [...grouped.values()],
    tokens: stats.tokenUsage?.total ?? 0,
    cost: (results.prompts ?? []).reduce(
      (sum, prompt) => sum + (prompt.metrics?.cost ?? 0),
      0,
    ),
    shareableUrl: output.shareableUrl,
  };
}

export function summarizeRun(outputPath: string, heading: string): RunSummary {
  try {
    const output: IPromptFooOutput = JSON.parse(
      fs.readFileSync(outputPath, 'utf8'),
    );
    return summarizeOutput(output, heading);
  } catch (error: unknown) {
    return emptyRun(heading, `Could not read results: ${truncate(error, 300)}`);
  }
}

// A run that produced no usable output (promptfoo crashed before writing the
// file, or wrote something unparseable). Reported inline rather than thrown so
// the other runs in the same job still get their results posted.
export function emptyRun(heading: string, loadError: string): RunSummary {
  return {
    heading,
    successes: 0,
    failures: 0,
    errors: 0,
    scored: 0,
    providers: [],
    assertionFailures: [],
    errorGroups: [],
    tokens: 0,
    cost: 0,
    loadError,
  };
}

function renderRunBody(run: RunSummary, failureCap: number): string[] {
  if (run.loadError) {
    return [`⚠️ ${run.loadError}`];
  }

  const lines = [
    '| Provider | ✅ Pass | ❌ Fail | ⚠️ Error | Rate |',
    '|---|--:|--:|--:|--:|',
  ];
  for (const provider of run.providers) {
    const providerScored = provider.pass + provider.fail;
    const rate = providerScored
      ? `${((provider.pass / providerScored) * 100).toFixed(1)}%`
      : '—';
    lines.push(
      `| \`${provider.label}\` | ${provider.pass} | ${provider.fail} | ` +
        `${provider.error} | ${rate} |`,
    );
  }

  if (run.assertionFailures.length) {
    lines.push(
      '',
      `<details><summary>❌ ${run.assertionFailures.length} failing assertion(s)</summary>`,
      '',
    );
    for (const failure of run.assertionFailures.slice(0, failureCap)) {
      lines.push(`- **\`${failure.provider}\`** — ${failure.description}`);
      lines.push(`  > ${truncate(failure.reason, 200)}`);
    }
    const hidden = run.assertionFailures.length - failureCap;
    if (hidden > 0) {
      lines.push(`- …and ${hidden} more (see the run artifacts)`);
    }
    lines.push('', '</details>');
  }

  if (run.errorGroups.length) {
    lines.push(
      '',
      `<details><summary>⚠️ ${run.errors} errored test(s) — not counted toward the pass rate</summary>`,
      '',
    );
    for (const group of run.errorGroups.slice(0, failureCap)) {
      lines.push(
        `- **\`${group.provider}\`** ×${group.count} — ${group.message}`,
      );
    }
    const hidden = run.errorGroups.length - failureCap;
    if (hidden > 0) {
      lines.push(`- …and ${hidden} more (see the run artifacts)`);
    }
    lines.push('', '</details>');
  }

  const footer = [`${run.successes + run.failures + run.errors} tests`];
  if (run.tokens) footer.push(`${(run.tokens / 1e6).toFixed(1)}M tokens`);
  if (run.cost) footer.push(`$${run.cost.toFixed(2)}`);
  if (run.shareableUrl) footer.push(`[full report](${run.shareableUrl})`);
  lines.push('', `<sub>${footer.join(' · ')}</sub>`);

  return lines;
}

function render(
  runs: RunSummary[],
  opts: {title: string; marker: string; threshold: number | undefined},
  totals: {
    successes: number;
    scored: number;
    passRate: number;
    passed: boolean;
  },
  failureCap: number,
): string {
  // Without a threshold there is nothing to state: the report is informational.
  const thresholdClause =
    opts.threshold === undefined ? '.' : ` (threshold ${opts.threshold}%).`;
  const lines = [
    opts.marker,
    `### ${totals.passed ? '🟢' : '🔴'} ${opts.title}`,
    '',
    `**${totals.passRate.toFixed(1)}%** pass rate — ${totals.successes}/${
      totals.scored
    } scored tests passed${thresholdClause}`,
  ];

  // A single run reads better inline; several runs are collapsed so the comment
  // stays scannable when a PR touches many configs.
  if (runs.length === 1) {
    lines.push('', ...renderRunBody(runs[0], failureCap));
    return lines.join('\n');
  }

  for (const run of runs) {
    const scoreLabel = run.loadError
      ? 'no results'
      : `${run.successes}/${run.scored}`;
    lines.push(
      '',
      `<details><summary><code>${run.heading}</code> — ${scoreLabel}</summary>`,
      '',
      ...renderRunBody(run, failureCap),
      '',
      '</details>',
    );
  }
  return lines.join('\n');
}

export function summarizeRuns(
  runs: RunSummary[],
  // An undefined threshold means report-only: nothing is gated, so the headline
  // is green only when every scored test passed.
  opts: {title: string; marker?: string; threshold: number | undefined},
): {
  markdown: string;
  passed: boolean;
  passRate: number;
  scored: number;
  errors: number;
} {
  const successes = runs.reduce((sum, run) => sum + run.successes, 0);
  const scored = runs.reduce((sum, run) => sum + run.scored, 0);
  const errors = runs.reduce((sum, run) => sum + run.errors, 0);
  const passRate = scored ? (successes / scored) * 100 : 0;
  const passed = scored > 0 && passRate >= (opts.threshold ?? 100);
  const totals = {successes, scored, passRate, passed};
  const options = {...opts, marker: opts.marker ?? DEFAULT_MARKER};

  for (const cap of FAILURE_CAPS) {
    const markdown = render(runs, options, totals, cap);
    if (markdown.length <= MAX_BODY_LENGTH) {
      return {markdown, passed, passRate, scored, errors};
    }
  }
  // Even with every failure list emptied the body is too long (a config with a
  // very large provider matrix); hard-truncate as a last resort.
  const markdown = render(runs, options, totals, 0).slice(0, MAX_BODY_LENGTH);
  return {markdown, passed, passRate, scored, errors};
}

if (require.main === module) {
  const [, , outputPath, thresholdArg, title] = process.argv;
  if (!outputPath) {
    // eslint-disable-next-line no-console
    console.error('usage: node summary.js <output.json> [threshold] [title]');
    process.exit(1);
  }
  const run = summarizeRun(outputPath, outputPath);
  const {markdown} = summarizeRuns([run], {
    title: title ?? 'Prompt Evaluation',
    threshold: Number(thresholdArg ?? 90),
  });
  // eslint-disable-next-line no-console
  console.log(markdown);
}
