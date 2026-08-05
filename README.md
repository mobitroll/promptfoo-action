# Github Action for LLM Prompt Evaluation

This Github Action uses [promptfoo](https://www.promptfoo.dev) to produce a before/after view of edit prompts.

When you change a prompt, an eval will automatically be posted on the pull request:

<img width="650" alt="pull request llm eval" src="https://github.com/typpo/promptfoo-action/assets/310310/ec75fb39-c6b1-4395-9e41-6d66a7bf8657"/>

The provided link opens the promptfoo web viewer, which allows you to interactively explore the before vs. after:

<img width="650" alt="promptfoo web viewer" src="https://github.com/typpo/promptfoo-action/assets/310310/d0ef0497-0c1a-4886-b115-1ee92680891b"/>


## Sub-actions

This repository ships three entry points. They all produce the **same** report —
headline pass rate, a per-provider table, the failing assertions, and the errored
tests (grouped) — built by `src/summary.ts`:

| Sub-action | Use it when |
| --- | --- |
| `pr-comment` | You want the action to work out what changed and run promptfoo for you. |
| `report` | You run `promptfoo eval` yourself and only want the reporting. |
| `manual-run` | `workflow_dispatch` runs of one prompt against one provider. |

The pass rate is computed over **scored** tests only (successes + failures).
Provider errors are reported separately and never count toward it, so a provider
that cannot authenticate in CI can't mask the prompt quality being gated on.

### Reporting inputs (`pr-comment` and `report`)

| Parameter | Description | Required |
| --- | --- | --- |
| `github-token` | The Github token. Used to authenticate requests to the Github API. | Yes |
| `title` | Heading used in the comment and the job summary. Defaults to `Prompt Evaluation`. | No |
| `pass-rate-threshold` | Minimum pass rate (%). The job fails below it. Defaults to `90`; set to an empty string to report without gating. | No |
| `comment-marker` | HTML comment used to find and update the existing PR comment, so each run rewrites one comment instead of adding another. Defaults to `<!-- promptfoo-eval -->`. | No |

Outputs: `pass-rate`, `passed`, `scored`.

### `pr-comment`

| Parameter | Description | Required |
| --- | --- | --- |
| `prompts` | The glob patterns for the prompt files. These patterns are used to find the prompt files that the action should evaluate. | Yes |
| `openai-api-key` | The API key for OpenAI. Used to authenticate requests to the OpenAI API. | No |
| `azure-openai-api-key` | The API key for Azure OpenAI. Used to authenticate requests to the Azure OpenAI API. | No |
| `cache-path` | The path to the cache. This is where the action stores temporary data. | No |

### `report`

| Parameter | Description | Required |
| --- | --- | --- |
| `output-files` | Newline-separated globs matching the promptfoo JSON output files to report on. | Yes |

```yaml
      - name: Run the eval however you like
        run: npx promptfoo eval -c copilot.yaml -o promptfoo-output.json || true

      - name: Report results
        uses: mobitroll/promptfoo-action/report@main
        with:
          github-token: ${{ secrets.GITHUB_TOKEN }}
          output-files: promptfoo-output.json
          title: Copilot Prompt Evaluation
          pass-rate-threshold: '90'
```

Note the `|| true`: promptfoo exits non-zero on any failing test, and the report
step should stay the single source of truth for pass/fail.

## Configuration

Here is a generic Github Action configuration using "typpo/promptfoo-action@v1" with a cache step:

```yaml
name: 'Prompt Evaluation'
on:
  pull_request:
    paths:
      - 'prompts/**'

jobs:
  evaluate:
    runs-on: ubuntu-latest
    permissions:
      contents: read # Required for actions/checkout
      pull-requests: write # Ability to post comments on Pull Requests
    steps:
      # Required for promptfoo-action's git usage
      - uses: actions/checkout@v4 

      # This cache is optional, but you'll save money and time by setting it up!
      - name: Set up promptfoo cache
        uses: actions/cache@v3
        with:
          path: ~/.cache/promptfoo
          key: ${{ runner.os }}-promptfoo-v1
          restore-keys: |
            ${{ runner.os }}-promptfoo-

      - name: Run promptfoo evaluation
        uses: promptfoo/promptfoo-action@v1
        with:
          openai-api-key: ${{ secrets.OPENAI_API_KEY }}
          github-token: ${{ secrets.GITHUB_TOKEN }}
          prompts: 'prompts/**/*.json'
          cache-path: ~/.cache/promptfoo
```

If you are using an OpenAI model, remember to create the secret in Repository Settings > Secrets and Variables > Actions > New repository secret.

For more information on how to set up the promptfoo config, see [documentation](https://promptfoo.dev/docs/getting-started).
