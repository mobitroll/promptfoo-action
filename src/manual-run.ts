import * as core from '@actions/core';
import {findPromptFile, runPromptfoo, writeJobSummary} from './shared';
import {summarizeRuns} from './summary';

export async function run(): Promise<void> {
  try {
    const promptName = core.getInput('prompt-file', {required: true});
    const inputFile = core.getInput('input-file', {required: true});
    const promptFile = findPromptFile(promptName);
    const provider = core.getInput('provider', {required: true});
    const openaiApiKey: string = core.getInput('openai-api-key', {
      required: false,
    });
    const azureOpenaiApiKey: string = core.getInput('azure-openai-api-key', {
      required: false,
    });
    const cachePath: string = core.getInput('cache-path', {required: false});

    core.setSecret(openaiApiKey);
    core.setSecret(azureOpenaiApiKey);

    const env = {
      ...process.env,
      ...(azureOpenaiApiKey ? {AZURE_OPENAI_API_KEY: azureOpenaiApiKey} : {}),
      ...(openaiApiKey ? {OPENAI_API_KEY: openaiApiKey} : {}),
      ...(cachePath ? {PROMPTFOO_CACHE_PATH: cachePath} : {}),
    };

    core.info('Running promptfoo...');
    const args = [
      ...(provider !== 'all' ? ['--filter-providers', provider] : []),
      '--tests',
      inputFile,
    ];
    const {outputFile, run: promptRun} = await runPromptfoo(
      promptFile,
      env,
      1,
      args,
    );
    // A manual run has no pull request to comment on, so the report goes to the
    // log and the job summary. There is no threshold: this is an exploration
    // tool, not a gate.
    const {markdown} = summarizeRuns([promptRun], {
      title: `Prompt Evaluation — ${promptName}`,
      threshold: undefined,
    });
    core.info(markdown);
    await writeJobSummary(markdown);
    core.setOutput('output-path', outputFile);
  } catch (error) {
    if (error instanceof Error) {
      handleError(error);
    } else {
      handleError(new Error(String(error)));
    }
  }
}

export function handleError(error: Error): void {
  core.setFailed(error.message);
}

if (require.main === module) {
  run();
}
