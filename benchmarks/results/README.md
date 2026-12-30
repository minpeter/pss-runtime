# pss-runtime Benchmark Results

> **Provenance:** Losslessly absorbed from [`minpeter/pss-benchmark-results`](https://github.com/minpeter/pss-benchmark-results) at commit [`215fa64e0cda882e7168ff14c269173576f23485`](https://github.com/minpeter/pss-benchmark-results/commit/215fa64e0cda882e7168ff14c269173576f23485) (`main`, 2026-12-30).
> `campaigns/`, `METHODOLOGY.md`, and `scripts/validate_archive.py` are preserved byte-for-byte. The standalone repo's `.github/workflows/archive-integrity.yml` was not imported into this monorepo's workflows; run `python3 benchmarks/results/scripts/validate_archive.py` to validate locally. Note that the Next.js benchmark harness referenced below now lives at [`experimental/nextjs-bench`](../../experimental/nextjs-bench) (and generated local runs go to `.artifacts/nextjs-bench/results`).

Measurement data archive for the [pss-runtime](https://github.com/minpeter/pss-runtime) coding agent, evaluated against the official [Vercel Next.js AI Agent Evals](https://github.com/vercel/next.js/tree/canary/evals/evals).

## Campaign Index

| Campaign | Profile | Sandbox | Model | Score | Attempts | Date |
|---|---|---|---|---|---|---|
| [08-28-44Z](campaigns/pss-official/qwen3.8-max-preview/2026-07-22T08-28-44.620Z/) | official | Docker | qwen3.8-max-preview | **19/24 (79.17%)** | 44 | 2026-07-22 |
| [14-24-49Z](campaigns/pss-official/qwen3.8-max-preview/2026-07-22T14-24-49.729Z/) | official | Docker | qwen3.8-max-preview | **19/24 (79.17%)** | 49 | 2026-07-22 |
| [15-31-54Z](campaigns/pss-official/qwen3.8-max-preview/2026-07-22T15-31-54.488Z/) | official (96-parallel) | Docker | qwen3.8-max-preview | 10/24 (41.67%) | 69 | 2026-07-22 |
| [14-00-55Z](campaigns/pss-official/qwen3.8-max-preview/2026-07-22T14-00-55.596Z/) | smoke | Docker | qwen3.8-max-preview | 3/4 (75%) | 11 | 2026-07-22 |
| [17-00-08Z](campaigns/pss-official/qwen3.8-max-preview/2026-07-22T17-00-08.479Z/) | smoke | **Vercel** | qwen3.8-max-preview | 3/4 (75%) | 15 | 2026-07-22 |
| [20-02-07Z](campaigns/pss-internal/qwen3.8-max-preview/2026-07-21T20-02-07.107Z/) | internal | Docker | qwen3.8-max-preview | — | — | 2026-07-21 |

### Key Findings

- **Docker 4/min vs 96-parallel**: 19/24 → 10/24. 53/69 attempts hit the 1200s timeout due to CPU contention (load 186 on 16 cores). The model API handled 96 concurrent requests with only 1 error — **hardware was the bottleneck, not the API**.
- **Docker vs Vercel Sandbox**: Identical scores (3/4 smoke), equivalent durations (246-385s vs 245-334s), zero errors on both. Vercel Sandbox eliminates local CPU contention by design.
- **Stable failures**: agent-029 (use-cache-directive), agent-038 (refresh-settings), agent-040 (instant), agent-043 (view-transitions) fail consistently across all runs — model capability gaps, not infrastructure issues.

## Methodology

See [METHODOLOGY.md](METHODOLOGY.md) for full details.

- **Fixtures**: 24 official Vercel Next.js AI Agent Evals, pinned at `34d92a5`
- **Next.js**: `16.3.0-canary.89` (pinned)
- **Profiles**: official (4 runs, early exit), internal (4 runs, forced), smoke (4 fixtures)
- **Scoring**: fixture passes if ≥1 run passes; official score = passed fixtures / total
- **Sandbox**: Docker (local) or Vercel Sandbox (remote microVMs, auto-detected via `VERCEL_TOKEN`)

## Data Structure

```
campaigns/<profile>/<model>/<UTC-timestamp>/
├── benchmark-manifest.json   # versions, config, git SHA, fixture pin
├── score.json                # aggregated scoring
├── score.csv                 # per-fixture pass/fail + durations
└── agent-NNN-<name>/
    ├── summary.json          # fixture-level result
    └── run-N/
        └── result.json       # individual run outcome
```

This is a lightweight, selective archive. It keeps manifests, scores, summaries, and individual results for every archived run. A subset of processed `transcript.json` files is present for diagnostic context; raw transcripts, generated output files, and project snapshots are not archived. Paths to those generation artifacts can therefore appear in `result.json` without a corresponding archived file. The source campaign's local `results/` directory may retain artifacts that are omitted here.

Run `python3 scripts/validate_archive.py` to check JSON parsing and portable paths, cross-file manifest/result/summary/score/CSV consistency, and local Markdown links. The same check runs in CI.

## Reproducing

```bash
cd benchmarks/nextjs
pnpm eval:sync          # fetch pinned fixtures
pnpm eval:official      # run official campaign
pnpm score              # score the latest campaign
```

Requires Docker (or Vercel Sandbox credentials in `.env`). See the [benchmark README](https://github.com/minpeter/pss-runtime/tree/main/benchmarks/nextjs) for full setup.

> **Dirty-source campaigns:** `pssWorkingTreeDirty: true` means the recorded Git SHA does not fully identify the agent source that produced the result. The artifact hash identifies the packed agent bytes, but reproducing the exact source requires the original uncommitted changes. Treat these campaigns as measurements, not as exactly source-reproducible baselines; prefer clean-tree campaigns for comparisons.
