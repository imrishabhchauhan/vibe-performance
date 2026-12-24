# Vibe Performance

A skill that helps AI coding agents measure, audit and improve software: how fast it is, how much load it holds, how much it costs, and whether its data stays correct and private.

The agent gets a short map, 15 topic files with the facts that are easy to get wrong, and seven scripts that measure. It works in Claude Code, Codex and other agents that read the [Agent Skills](https://agentskills.io) format, on any web or server stack.

## Install

**The easy way.** Paste this into your AI agent (Claude Code, Codex, Cursor or another one that can run commands):

```text
Install the skill from https://github.com/imrishabhchauhan/vibe-performance for all my projects.
Then tell me in three lines how to use it.
```

**With one command.** `-g` means all your projects. Leave it out to install in the current project only.

```bash
npx skills add imrishabhchauhan/vibe-performance -g
```

**As a Claude Code plugin.**

```bash
claude plugin install vibe-performance --marketplace imrishabhchauhan/vibe-performance
```

**In the Claude app, without a terminal.** Download `vibe-performance.zip` from the [latest release](https://github.com/imrishabhchauhan/vibe-performance/releases/latest). In Claude, open Plugins, then Add, then Upload skill (or Upload plugin), and choose the file.

**The whole family with one command.** See [Vibe Skills](https://github.com/imrishabhchauhan/vibe-skills).

Start a new session after the install. The scripts need Node 22 or later and install nothing. `route-weight.mjs` also needs an installed Chrome, Edge, Chromium or Brave, and `pg-health.sql` needs `psql`. Without them the agent still has all the topic files.

<details>
<summary>Update, remove, and notes for agents</summary>

|                    | Update                                                   | Remove                                                      |
| ------------------ | -------------------------------------------------------- | ----------------------------------------------------------- |
| `npx skills`       | `npx skills update vibe-performance -g`                  | `npx skills remove vibe-performance -g`                     |
| Claude Code plugin | `claude plugin update vibe-performance@vibe-performance` | `claude plugin uninstall vibe-performance@vibe-performance` |
| Claude app         | Upload the new zip                                       | Remove it in Plugins                                        |

If you are an agent that installs this for a user, run `npx -y skills add imrishabhchauhan/vibe-performance -g -y`. It asks no questions. Then check that `SKILL.md` is in the folder that the command prints, and tell the user to start a new session.

</details>

## Use

Ask in your own words. The skill starts when the work is about speed, load, cost or reliability.

| You say                                            | The agent does                                                                                 |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| "Why is the invoice list slow?"                    | Splits the time into parts, names the cause with a number, and asks before it changes anything |
| "Will this hold for 5,000 people at once?"         | Calculates the load, finds what fails first, and lists problems by harm                        |
| "Make the checkout faster."                        | Changes one thing at a time and compares before and after in the same way                      |
| "Is this migration safe while people are working?" | Names the locks and rewrites, and gives the safe form                                          |
| "We are about to build a booking platform."        | Agrees on a few targets and limits before any code                                             |

"No change needed" is a valid result. If nothing fails at the load you expect, the agent says so and stops.

To call it by name, type `/vibe-performance` in Claude Code or `$vibe-performance` in Codex. Do this with small models: they often do not start a skill by themselves.

## The family

Each skill has one job. It says where that job ends and which skill goes on. A job with several sides starts several of them. Each one also works alone.

| You say                                                                                          | Skill                                                                    |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| "The menu stutters when it opens." "The home page looks dated." "Name this button."              | [Vibe UI](https://github.com/imrishabhchauhan/vibe-ui)                   |
| "The page takes 6 seconds to open." "Typing lags with 5,000 rows." "Our bill doubled."           | Vibe Performance                                                         |
| "Can other customers open this?" "Our key leaked." "Add coupon codes."                           | [Vibe Security](https://github.com/imrishabhchauhan/vibe-security)       |
| "Write the sales page." "Shorten this email." "This sounds like AI."                             | [Vibe Copywriting](https://github.com/imrishabhchauhan/vibe-copywriting) |
| "Why are we not on Google?" "We change our domain." "ChatGPT never names us."                    | [Vibe SEO](https://github.com/imrishabhchauhan/vibe-seo)                 |
| "What do people say about this tool?" "Read this post with all its comments."                    | [Vibe Researcher](https://github.com/imrishabhchauhan/vibe-researcher)   |
| "Plan my posts for this month." "People say it is too expensive." "What works in these numbers?" | [Vibe Marketing](https://github.com/imrishabhchauhan/vibe-marketing)     |

All seven with one command: [Vibe Skills](https://github.com/imrishabhchauhan/vibe-skills).

**How Vibe Performance works with the others:**

- **Slow and ugly:** speed first, then Vibe UI does its half. A new page is measured when its look stands.
- **A public page that gets faster** keeps its text and its links in the first HTML. Search does not find what loads only on a click or a scroll. The rest about search belongs to Vibe SEO.
- **Row security** that is slow belongs here. Row security that lets the wrong person in belongs to Vibe Security.
- **An AI feature:** the size of a request and the budget belong here. Who may ask, and how often, belongs to Vibe Security.
- **A notice about an outage:** the facts come from here, the words from Vibe Copywriting.
- **A full check** with several of them gives one list: each fault once, the worst first.

## Scripts

They also work without an agent. The `.mjs` files explain themselves with `--help`; run the SQL file with `psql -X -f`.

| Script                | What it tells you                                                         |
| --------------------- | ------------------------------------------------------------------------- |
| `compare.mjs`         | Whether B is faster than A, slower, the same, or too noisy to say         |
| `time-sample.mjs`     | Median, range and first byte of an address or a command                   |
| `route-weight.mjs`    | What a page costs on a slow phone, with an optional budget for CI         |
| `pg-health.sql`       | PostgreSQL overview: top statements, indexes, dead rows, blocked sessions |
| `explain-read.mjs`    | What a PostgreSQL plan really spent its time on                           |
| `migration-check.mjs` | Locks, table rewrites and unsafe order in PostgreSQL migrations           |
| `cache-leak.mjs`      | Whether one user can get another user's cached page                       |

```
$ node migration-check.mjs migrations/ --timeout-outside
check  migrations/0042_orders_mobile.sql:1  breaks-running-code  orders RENAME COLUMN phone TO mobile
         code that still runs during the deploy uses the old table, column, view, function or type
         -> first release code that works with the old and the new schema, then change the schema in a later release
check  migrations/0042_orders_mobile.sql:2  index-blocks-writes  orders
         CREATE INDEX without CONCURRENTLY stops all writes to the table until it ends
         -> use CREATE INDEX CONCURRENTLY, alone in its own file, outside a transaction
clear  migrations/0041_order_note.sql
```

Exit code 2 means that a script could not tell. It never reports that as a pass. Secrets are given as names of environment variables and are not printed.

## What it covers

Measuring and load tests, audits and capacity, page load, clicks and scrolling, caching, SQL and row security, migrations, retries and queues, infrastructure and cost, CPU and memory, calls to language models, and notes for Next.js, Supabase, AWS, MySQL, MongoDB, SQLite, Django, Rails, Laravel, FastAPI, Go and Node.

An agent opens one to three of these files for a normal job, not all of them.

## Your own rules

Rules in your project always win. The agent reads your agent instructions file and `.vibe-performance/PROJECT.md`. For defaults in all your projects, use `~/.vibe-performance/PROJECT.md`.

## Does it help?

We measured it on 23 December 2026 with 120 short work requests, eight for each topic file. Each one tests one rule and does not hint at it.

| Right answers    | Without | With the topic file |
| ---------------- | ------- | ------------------- |
| Claude Opus 5.6  | 93%     | 100%                |
| Claude Haiku 5.5 | 74%     | 95%                 |

We also gave Opus 29 of these requests with the skill installed and never named: 10 that it had missed at least once and 19 that it had passed. It went from 74% to 95%.

For version 2.1 we tested the new facts on 24 December 2026 with 13 requests that at least one of the two models had missed. All points right in every run: Haiku 12 of 13 with the topic file. Opus had missed six of them, and got all six with it.

Limits of these tests:

- A model wrote the requests from the rules of the skill, and a model judged the answers.
- In whole tasks with clear instructions, one run each, Opus did about as well without the skill. The gain is in the details that a task does not mention.
- Small models often do not start a skill by themselves. On the 32 hardest requests for this skill and [Vibe UI](https://github.com/imrishabhchauhan/vibe-ui), Haiku got 23% alone, 39% with the skills installed and 67% when we called them by name.

You can run the public cases in [`evals`](evals) yourself.

## Contributing

Issues and pull requests are welcome. Each fact lives in one file and has a source or a test in [`docs/sources`](docs/sources). A new line must say something that a strong model gets wrong without it.

```bash
npm install
npm run check   # structure, sizes, one home per topic
npm test        # database tests run when PostgreSQL is on your PATH
```

## License

[MIT](LICENSE) © Rishabh Chauhan
