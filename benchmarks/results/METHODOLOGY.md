# Methodology

## Benchmark Source

Fixtures are the official [Vercel Next.js AI Agent Evals](https://github.com/vercel/next.js/tree/canary/evals/evals), fetched via sparse checkout at a pinned commit (`34d92a50266d2b70be5ac8ac147bd270f52d4a12`). The pin ensures measurement reproducibility — Vercel may modify evals over time, so we lock the fixture set.

Each fixture contains:
- `PROMPT.md` — the task given to the coding agent
- `EVAL.ts` — vitest-style assertions the agent's output must satisfy
- `next.config.ts` + `app/` — the starting Next.js project state

## Execution

The benchmark runner ([@vercel/agent-eval](https://github.com/vercel-labs/agent-eval)) orchestrates:

1. **Sync**: sparse-checkout fixtures at pinned SHA
2. **Pack**: create a tarball of the pss-runtime coding agent
3. **Run**: for each fixture × run, create an isolated sandbox, install the agent, execute the eval prompt, and run the EVAL.ts checks
4. **Score**: aggregate pass/fail across runs and fixtures

### Sandbox Backends

- **Docker**: local containers. Limited by host CPU (16 cores tested). At 96 concurrent sandboxes, load reaches 186 and 53/69 attempts hit the 1200s timeout.
- **Vercel Sandbox**: remote Firecracker microVMs with dedicated resources per sandbox. Eliminates local CPU contention. Auto-detected when `VERCEL_TOKEN` is present (`sandbox: "auto"`).

### Profiles

| Profile | Runs | Early Exit | Use Case |
|---|---|---|---|
| official | 4 | Yes (stop on first pass) | External comparison, headline score |
| internal | 4 | No (all 4 always run) | Stability analysis, flakiness detection |
| smoke | 4 | Yes | Quick pipeline validation (~10 min) |

### Rate Limiting

`PSS_BENCH_STARTS_PER_MINUTE` (default: 4) controls how many eval attempts start per minute. At 4/min with ~6.5min average run duration, steady-state concurrency is ~26. Raising this on local Docker causes CPU contention; on Vercel Sandbox, higher values are safe.

## Scoring

- A **run** passes if all EVAL.ts assertions succeed within the timeout (1200s)
- A **fixture** passes if ≥1 run passes (pass@any)
- **Official score** = passed fixtures / total fixtures
- **Attempt pass rate** = passed runs / total runs (informational)

## Environment

| Parameter | Value |
|---|---|
| Model | qwen3.8-max-preview |
| Model endpoint | Alibaba Cloud ModelStudio (compatible-mode) |
| Next.js | 16.3.0-canary.89 (pinned) |
| Fixtures | 24 (pinned at 34d92a5) |
| Host | AMD Ryzen 9 5900X, 16 cores, Linux |
| Timeout | 1200s per run |

## Known Limitations

- **Dirty source state**: some archived manifests record `pssWorkingTreeDirty: true`. For those campaigns, `pssGitSha` identifies only the committed base; uncommitted source changes also contributed to the packed agent. `pssArtifactSha256` identifies the exact packed bytes but does not reconstruct their source. Exact source-level reproduction therefore requires the original working-tree diff, and clean-tree campaigns should be preferred as reproducible comparison baselines.
- **pass@any variance**: ±1-2 fixture flips between identical runs are expected noise. Two official campaigns on the same code produced 19/24 both times, but with 1 fixture differing in the failure set.
- **Stable failures**: agent-029, agent-038, agent-040, agent-043 fail consistently — these are model capability gaps (bleeding-edge APIs like `use cache`, View Transitions), not infrastructure issues.
- **Docker contention**: local Docker at high concurrency inflates durations 3-4x and causes timeout false-negatives. Use Vercel Sandbox or limit starts to 4/min.
