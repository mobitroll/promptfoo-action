// Reporting-only entry point: takes promptfoo JSON output that some earlier step
// already produced, and posts the same report the pr-comment action posts.
//
// This exists for repositories that decide what to evaluate themselves rather
// than from a git diff (e.g. kahoot-frontend's copilot prompt eval, whose config
// and compiled prompt are generated at runtime in a checked-out sibling repo).
// They run `promptfoo eval` directly and delegate only the reporting here, so the
// report stays identical across repos.

import * as core from '@actions/core';
import * as glob from 'glob';
import {reportRuns} from './shared';
import {DEFAULT_MARKER, RunSummary, summarizeRun} from './summary';

export async function run(): Promise<void> {
  try {
    const githubToken: string = core.getInput('github-token', {required: true});
    const outputGlobs: string[] = core
      .getInput('output-files', {required: true})
      .split('\n')
      .map(pattern => pattern.trim())
      .filter(Boolean);
    const title: string =
      core.getInput('title', {required: false}) || 'Prompt Evaluation';
    const marker: string =
      core.getInput('comment-marker', {required: false}) || DEFAULT_MARKER;
    const thresholdInput: string = core
      .getInput('pass-rate-threshold', {required: false})
      .trim();

    core.setSecret(githubToken);

    const outputFiles = [
      ...new Set(outputGlobs.flatMap(pattern => glob.sync(pattern))),
    ].sort((a, b) => a.localeCompare(b));
    core.info(`[action] Reporting on: ${outputFiles.join(', ') || '(none)'}`);
    if (outputFiles.length === 0) {
      core.setFailed(
        `No promptfoo output found for: ${outputGlobs.join(', ')}. ` +
          'Did the eval step run?',
      );
      return;
    }

    const runs: RunSummary[] = outputFiles.map(outputFile =>
      summarizeRun(outputFile, outputFile),
    );

    await reportRuns(runs, {
      githubToken,
      title,
      marker,
      threshold: thresholdInput ? Number(thresholdInput) : undefined,
    });
  } catch (error) {
    core.setFailed(error instanceof Error ? error.message : String(error));
  }
}

if (require.main === module) {
  run();
}
