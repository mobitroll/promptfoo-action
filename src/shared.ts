import * as exec from '@actions/exec';
import * as path from 'path';
import * as fs from 'fs';
import * as glob from 'glob';
import * as core from '@actions/core';
import * as github from '@actions/github';
import {
  RunSummary,
  emptyRun,
  summarizeRun,
  summarizeRuns,
  truncate,
} from './summary';

export function findPromptFile(promptFile: string): string {
  const jsonFiles = glob.sync(`prompts-output/**/*.json`);
  for (const jsonFile of jsonFiles) {
    if (path.basename(jsonFile).includes(promptFile)) {
      return jsonFile;
    }
  }
  throw new Error(`Prompt file not found: ${promptFile}`);
}

export function normalizePath(p: string): string {
  return p.replace(/^\.\//, '').trim();
}

export function findConfigFileFromPromptFile(
  promptFile: string,
): string | undefined {
  // Look for all yaml files and look for promptFile in them
  const yamlFiles = glob.sync('*.yaml');
  for (const yamlFile of yamlFiles) {
    const yamlContent = fs.readFileSync(yamlFile, 'utf8');
    if (yamlContent.includes(promptFile)) {
      return yamlFile;
    }
  }
  return undefined;
}

// Collect every file a config depends on: referenced prompt outputs, test vars
// (globs expanded), providers, assertion scripts and rubrics, plus the config
// file itself. Used to decide whether a changed file should (re)trigger that
// config's evaluation — not just changes to the generated prompt JSON.
export function configDependencies(configFile: string): Set<string> {
  const text = fs.readFileSync(configFile, 'utf8');
  const deps = new Set<string>([normalizePath(configFile)]);

  const addToken = (raw: string): void => {
    const token = normalizePath(raw);
    if (!token) return;
    if (/[*?[\]{}]/.test(token)) {
      for (const f of glob.sync(token)) deps.add(normalizePath(f));
    } else {
      deps.add(token);
    }
  };

  // promptfoo references external files either with a `file://` scheme or as a
  // `./`-relative path. We match both and stay agnostic to the repo's directory
  // layout (prompts/tests/providers can live anywhere). Over-matching is
  // harmless: a captured token is only ever intersected with the changed-file
  // set, so non-paths simply never match.
  //
  // 1. Any `file://` reference — prompt outputs, test vars, providers,
  //    assertion scripts, rubrics — wherever they live.
  const fileUrlRe = /file:\/\/([^\s"',)}\]]+)/g;
  // 2. `./`-relative references written without a `file://` scheme
  //    (e.g. `tests: ./tests/...`).
  const relPathRe = /(?:^|[\s:])(\.\/[^\s"',)}\]]+)/gm;

  let m: RegExpExecArray | null;
  while ((m = fileUrlRe.exec(text)) !== null) addToken(m[1]);
  while ((m = relPathRe.exec(text)) !== null) addToken(m[1]);

  return deps;
}

export async function runPromptfoo(
  promptFile: string,
  env: {[key: string]: string},
  promptFileId: number,
  additionalParameters?: string[],
): Promise<{outputFile: string; run: RunSummary}> {
  const configFile = findConfigFileFromPromptFile(promptFile);
  if (!configFile) {
    return {
      outputFile: '',
      run: emptyRun(promptFile, `No config file found for ${promptFile}`),
    };
  }
  return runConfig(
    configFile,
    promptFile,
    env,
    promptFileId,
    additionalParameters,
  );
}

// Run a single promptfoo config. When `promptFile` is given, the run is scoped
// to that prompt (`--prompts`); otherwise the whole config is evaluated (used
// when a test/provider/assertion dependency changed rather than the prompt).
export async function runConfig(
  configFile: string,
  promptFile: string | undefined,
  env: {[key: string]: string},
  promptFileId: number,
  additionalParameters?: string[],
): Promise<{outputFile: string; run: RunSummary}> {
  const outputFile = path.join(
    process.cwd(),
    `promptfoo-output-${promptFileId}.json`,
  );
  // Emit an HTML report alongside the JSON output (-o is variadic). The JSON is
  // still used below for the PR comment summary; the HTML is for humans to skim.
  const htmlFile = path.join(
    process.cwd(),
    `promptfoo-output-${promptFileId}.html`,
  );
  const promptfooArgs = [
    'eval',
    '-c',
    configFile,
    ...(promptFile ? ['--prompts', promptFile] : []),
    '-o',
    outputFile,
    htmlFile,
    ...(additionalParameters || []),
  ];
  core.info(
    `[action] Running promptfoo with args: ${JSON.stringify(promptfooArgs)}`,
  );
  try {
    const exitCode = await exec.exec('npx promptfoo', promptfooArgs, {env});
    core.info(
      `[action] Finished running promptfoo with exit code: ${exitCode}`,
    );
  } catch (error: unknown) {
    core.error(`[action] Error running promptfoo: ${error}`);
  }
  const heading = promptFile ?? configFile;
  // promptfoo may have died before writing the output file; summarizeRun turns
  // that into a reportable run rather than an exception, so the remaining runs
  // in this job still get posted.
  if (!fs.existsSync(outputFile)) {
    return {
      outputFile,
      run: emptyRun(
        heading,
        `promptfoo wrote no output for ${heading} — check the step logs.`,
      ),
    };
  }
  return {outputFile, run: summarizeRun(outputFile, heading)};
}

// Keep one comment per marker and rewrite it, instead of adding a new comment on
// every push — a busy PR otherwise ends up with a wall of stale eval reports.
export async function upsertComment(
  githubToken: string,
  issueNumber: number,
  marker: string,
  body: string,
): Promise<void> {
  const octokit = github.getOctokit(githubToken);
  const {data: comments} = await octokit.rest.issues.listComments({
    ...github.context.repo,
    issue_number: issueNumber,
    per_page: 100,
  });
  const existing = comments.find(comment => comment.body?.includes(marker));
  if (existing) {
    await octokit.rest.issues.updateComment({
      ...github.context.repo,
      comment_id: existing.id,
      body,
    });
    return;
  }
  await octokit.rest.issues.createComment({
    ...github.context.repo,
    issue_number: issueNumber,
    body,
  });
}

// Surface the report on the workflow run page too, so results are readable
// without opening the PR (and available for workflow_dispatch runs).
export async function writeJobSummary(markdown: string): Promise<void> {
  try {
    await core.summary.addRaw(markdown).write();
  } catch (error: unknown) {
    core.warning(`[action] Could not write job summary: ${truncate(error)}`);
  }
}

export type ReportOptions = {
  githubToken: string;
  title: string;
  marker: string;
  // An empty threshold means report-only: post the results but never fail.
  threshold: number | undefined;
};

// The single reporting path for every entry point: build the markdown, write it
// to the job summary, post it (upserted) on the PR, expose the numbers as
// outputs and fail the job when the pass rate is below the threshold.
export async function reportRuns(
  runs: RunSummary[],
  options: ReportOptions,
): Promise<void> {
  const {markdown, passed, passRate, scored} = summarizeRuns(runs, {
    title: options.title,
    marker: options.marker,
    threshold: options.threshold,
  });

  // Job summary and outputs first, then the comment. Commenting is the only
  // part that can fail for reasons unrelated to the eval (bad credentials, a
  // rate limit); doing it last means an eval's results are still readable on
  // the run page when it does.
  await writeJobSummary(markdown);

  core.setOutput('pass-rate', passRate.toFixed(1));
  core.setOutput('passed', String(passed));
  core.setOutput('scored', String(scored));

  const pullRequest = github.context.payload.pull_request;
  if (pullRequest) {
    await upsertComment(
      options.githubToken,
      pullRequest.number,
      options.marker,
      markdown,
    );
  } else {
    core.info('[action] Not a pull request — skipping the comment.');
  }

  if (options.threshold === undefined) {
    return;
  }
  if (scored === 0) {
    core.setFailed(
      'promptfoo produced no scored results — check the eval step logs.',
    );
    return;
  }
  if (!passed) {
    core.setFailed(
      `Pass rate ${passRate.toFixed(1)}% is below the ` +
        `${options.threshold}% threshold`,
    );
  }
}
