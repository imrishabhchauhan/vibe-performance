# Evals

Small public cases for `claude plugin eval`. Each one runs with and without the skill and shows the difference.

```bash
claude plugin eval . --runs 3 --no-publish --allow-tools Write Edit
```

They cost usage of your own account. A case belongs here when a strong model without the skill gets it wrong at least once, or when it shows that the skill stays out of work that is not its own.

## Last result

23 December 2026, Claude Opus 5.6, 2 runs each way. The score goes from 0 to 1.

| Case                         | Without | With |
| ---------------------------- | ------- | ---- |
| pooled-connection-that-hangs | 0.00    | 1.00 |
| scaling-that-starts-too-late | 0.00    | 1.00 |
| effect-is-the-owners-choice  | 0.00    | 1.00 |
| nothing-to-fix               | 1.00    | 1.00 |
| leaves-a-color-alone         | 1.00    | 1.00 |

The cases with 1.00 on both sides check that the skill does no harm: it stays out of other work and does not invent problems.
