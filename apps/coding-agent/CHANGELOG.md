## @minpeter/pss-coding-agent@0.0.14

### Update pi-tui to 1.x and AI SDK dependencies

Update `@earendil-works/pi-tui` to `^1.4.0` and adapt `@minpeter/pss-coding-agent`, `@minpeter/pss-extension-latex`, and `@minpeter/pss-extension-mermaid` to the 1.x TUI API. Bump `ai` to `7.1.1` and refresh `@ai-sdk/*` provider packages across `@minpeter/pss-runtime`, `@minpeter/pss-coding-agent`, and `@minpeter/pss-extension-web`.

### Add explicit availability modes for provider-backed web tools

`createCodingAgentTools()` and `resolveStartTuiTools()` now gate on
`TINYFISH_API_KEY` before wiring the OpenSearch client, controlled by the new
`webToolsAvailability` option:

- `required` throws `CodingAgentWebToolsUnavailableError` during tool/agent
  initialization when the key is missing.
- `optional` (default) omits `web_search`/`web_fetch` when the key is missing
  and reports the omission through `onWebToolsDisabled` (default:
  `console.warn` logs `web tools disabled: missing TINYFISH_API_KEY`).
- `disabled` never registers the web tools.

The key is read from `openSearchOptions.env` when provided, otherwise from
`process.env`, using the same `;`-separated pool parsing as
`@minpeter/opensearch`. An injected `client` counts as provider configuration.
The default preserves today's no-key startup behavior while making the
omission observable instead of advertising tools that can only fail at
execution time.

### Render assistant output with pi-tui Markdown and centralized themes

Upgrade `@earendil-works/pi-tui` from 0.80.7 to 0.80.10. The new release
expands visible tabs to the layout's fixed width during output normalization,
so terminal tab stops can no longer wrap a logical line mid-render.

The TUI now renders `assistant-output` through pi-tui's `Markdown` component
instead of a single green line: headings, bold/italic, inline code, code
blocks, lists, quotes, and links are styled through a `MarkdownTheme` with the
assistant green applied as the default body style. `createTuiRunner()` accepts
an optional `addMarkdown` sink and routes assistant output there when present,
falling back to the plain formatted line otherwise, so the runner stays
decoupled from pi-tui components.

Scattered hand-rolled ANSI codes in `tui-runner.ts` and `tui-tool-printer.ts`
move into a shared `tui-theme.ts` module (label color functions plus the
markdown theme), preserving the exact SGR sequences the TUI emitted before.
`truncateDetail()` now uses pi-tui's width-aware `truncateToWidth`, so
double-column CJK/emoji text can no longer overflow the truncation budget the
way character-count slicing did.

### Remove Cloudflare host and `PSS_SESSION_*` aliases

Drop `createCloudflareAgentsHost`, `CloudflareHostAgentsOptions`, and
`CloudflareAgentsHostOptions`. Use `createCloudflareHost` /
`CloudflareHostOptions` only.

Coding-agent env falls back only on `PSS_THREAD_DIR` / `PSS_THREAD_KEY`;
`PSS_SESSION_DIR` / `PSS_SESSION_KEY` are no longer accepted.

### Remove legacy negative assertions and orphan probe script

Drop test-only assertions that verify already-removed legacy APIs
(`createCloudflareAgentsHost`, `PSS_SESSION_*` env aliases, object-style
plugin pipeline, legacy `llm`/`description`/`sessions` option fields) do not
exist. The APIs themselves were removed in prior releases; these negative
checks no longer guard a live migration boundary.

Also delete `scripts/probe-cache-stable-response-shape.mts`, a one-off
investigation script not referenced by any npm script or test.

No API or behavior change.

### Structural deslop: flow-aligned layout, module splits, legacy removal

Reorganize `apps/worker-agent/src` from a flat prefix-named directory into
flow-aligned modules (`agent/`, `session/`, `session-index/`, `telegram/`,
`tui/`, `testing/`), and lift the worker tRPC surface out of `tui/` into a new
`rpc/` layer so `session/` and `tui/` no longer import each other. Channel
sink composition moves to the root `message-sinks.ts`, leaving the `agent/`
core free of channel-adapter imports.

Split the eight remaining oversized production modules (>250 pure LOC) by
responsibility — including `runtime`'s `plugin-input-hooks`, `evals/types`,
`agent/core/agent`, and `thread/handle/agent-thread`, plus coding-agent's
`tools` — and remove zero-reference legacy: one dead coding-agent module, five
dead declarations, and sixty-five exports made module-private.

No public API or behavior change: runtime root exports and the coding-agent
subpath exports are unchanged.

### Add update notices and the `pss update` command

The TUI now checks for updates without blocking startup: a cached registry
result in `~/.pss/update-check.json` (24h TTL, written atomically) is read
before the first render, one dim scrollback line announces a newer version
when present, and a stale cache refreshes in the background after the first
render so the startup path performs no network I/O. The version and channel
(`latest` or `next`) are baked at build time, checks skip dev/source runs,
and `PSS_DISABLE_UPDATE_CHECK=1` opts out.

`pss update` re-checks the npm registry's dist-tags and installs the
exact pinned version through the detected package manager. Channels follow
the installed version: stable installs track `latest`, and any prerelease
tracks its own dist-tag (`next`, `beta`, `canary`, or any published tag),
with explicit `--channel <tag>` moves allowed toward stable or across
prerelease channels and refused from stable to prerelease. Package managers
(pnpm/npm/bun/yarn today) are described in a single descriptor registry —
detection patterns, probes, and install arguments — so new managers are one
data entry. dlx/npx/bunx one-off runs and unknown layouts are refused with
manual instructions. `pss update --check` prints the current version,
channel, install method, and the exact command without changing anything.

With `PSS_AUTO_UPDATE=1`, an in-channel, same-major update on a
confidently detected global install is installed automatically after the TUI
exits — never during a session and never as a channel switch.

The TUI web-tools availability warning now renders through the same dim
scrollback seam instead of a pre-start `console.warn`.

### Stream live tokens in the TUI and `pss exec`

The TUI renders the runtime's streaming deltas as they arrive, so assistant
text and reasoning appear token by token instead of in one block at step end.
Dedupe against the committed events is built in: committed `assistant-output`
text renders only when a step produced no deltas.

`pss exec` forwards delta events to stdout as `agent_event` NDJSON lines
alongside the committed events, but excludes them from the accumulated
`result.events` payload, which stays committed-only. The example packages
print deltas live with a committed-only fallback.

### Add hashline edit diffs to the coding-agent TUI

The coding agent now renders anchored `edit_file` results as sorted,
senpi-style word diffs with faint changed regions, stronger intra-token
highlights, and dim context rows for unchanged lines.

The TUI modules are organized by code flow under `src/tui/`, and read/diff
rendering now displays terminal control characters as safe visible
placeholders instead of forwarding them to the terminal.

### Add workspace coding tools and the headless `pss exec` runner

The coding agent now ships a workspace tool set shared by the TUI and a new
headless runner: `read_file`, `glob_files`, `grep_files`, `edit_file`
(hashline-anchored with stale-hash guards), `write_file`, `delete_file`, and
`shell_execute`. The file tools are confined to the workspace — path and
symlink escapes are rejected — and writes are atomic with the target
permissions applied from the outset. `shell_execute` is not a sandbox:
commands run with the user's permissions, but AI provider API keys are
withheld from the child environment.

`pss exec` runs one headless coding task for CI, benchmarks, and scripts. It
streams JSONL events (`metadata`, `agent_event`, `result`) to stdout and
exits 0 only when the task completes, with `--workspace`, exactly one of
`--prompt`/`--prompt-file`/`--stdin`, plus `--model`, `--base-url`,
`--timeout-seconds`, `--web-tools`, and `--result-file`. A `.env` next to the
working directory is loaded automatically.

Both surfaces share one production agent factory, `createCodingAgent`: the
workspace tools are always included and win name collisions, while a custom
`tools` option replaces only the optional web tools.

### Present provider failures without raw diagnostics

The TUI now renders structured runtime failures with a category-owned title,
safe summary, actionable hint, and bounded labeled correlation IDs. It no
longer prints the AI SDK error object or stack and does not classify
provider-specific prose.

`pss exec` exposes the same safe structured `turn-error` metadata in its NDJSON
events and committed result. Legacy events without metadata still render as a
generic failure without speculative guidance.

### Add the core hooks runtime and installable coding-agent extensions

Replace the legacy runtime plugin pipeline with one typed `AgentHooks`
boundary for model transforms and tool interception. Stored thread snapshots
can now run versioned, atomic migrations that persist exactly-once application
metadata without exposing partial state after callback or commit failures.

Coding-agent extensions can be authored as default-export factories receiving
`ExtensionAPI`, while static programmatic extensions remain supported. The
host composes instructions, tools, commands, UI contributions, lifecycle
callbacks, runtime hooks, and durable thread migrations with source-attributed
validation errors. Concise `pss.use()`, `pss.on()`, and `pss.provide()` methods
register control hooks, named event observers, and branded capabilities for
instructions, tools, commands, migrations, and renderers without restoring
the legacy plugin runtime. Factory capabilities validate and publish
atomically after configuration succeeds.

Add `pss extension install`, `list`, `remove`, `update`, `enable`, and
`disable` for npm, Git, local package, and loose ESM sources at global or
project scope. Trusted project discovery loads extensions consistently in the
TUI and headless exec runner. Managed installs validate package boundaries,
reject symlink and export-path escapes, disable lifecycle scripts, and restore
the prior package and settings state when installation, update, or trust
recording fails.

### Token-based auto-compaction and non-compressing summary guard

Auto-compaction thresholds move from message counts to token budgets
(`maxInputTokens` / retain targets). Summaries that would grow the context
instead of shrinking it are rejected so recall-only benchmarks cannot hide
negative compression.

The coding-agent thread config/inspect paths and worker-agent integration
follow the same token-based policy. The expanded compaction-score benchmark
covers lifecycle and boundary cases that the previous suite missed.

### Add /reload, an inter-extension event bus, and provider observations

The TUI gains a `/reload` command that rebuilds the extension runtime from
disk without restarting the session. Extensions are rediscovered across
managed installs, local modules, and `-e` paths, re-imported past the module
cache, and activated against a replacement agent while the durable thread
keeps its history. Reload is staged for safety: discovery, configuration,
validation, and agent construction happen while the previous runtime keeps
running, the previous runtime is then disposed under a bounded timeout
before the replacement activates (so old cleanup can never overwrite the
replacement's extension state), and an activation failure rebuilds a
runtime from the previous extensions so the session stays usable. Cache
busting propagates through the extension-owned module graph via a module
customization hook, including CommonJS helpers and a managed package's own
modules; CommonJS eviction is transactional and restored when a reload
fails, and dependency trees under `node_modules` keep their loaded versions
so repeated reloads do not accumulate duplicate dependency graphs. The
runtime exports `commitThreadStateMigrations`, which `/reload` uses to run
and commit reloaded migrations for the stored thread before the swap,
preserving exactly-once migration semantics; a failed reload also refreshes
the surviving thread handle so it cannot commit on a stale revision. The
command is offered only when the host can rediscover extensions, and
`reload` joins the reserved command names extensions cannot register.

Extension services gain `services.events`, a shared publish/subscribe bus
for extension-to-extension communication. Payloads are JSON values cloned
per delivery, delivery is deferred so synchronous handler work cannot block
the publisher, handlers run under the host timeout/abort boundary, and
failures are attributed to the subscribing extension without affecting the
publisher or other subscribers. The `host:` and `provider:` namespaces are
reserved for host-originated events.

The host now publishes read-only provider HTTP observations on the bus:
`provider:request`, `provider:response`, and `provider:error`. URLs are
stripped of credentials, query strings, and fragments, request bodies and
request headers are never exposed, response headers pass a safelist, and
transport error messages are scrubbed of URL-like tokens. Observation
failures never interrupt provider traffic, and both the TUI and headless
exec wire the observation fetch automatically.

### Load local extensions without installing

Loose extension modules now load automatically from
`~/.pss/extensions/<name>.<ts|mts|js|mjs>` and
`~/.pss/extensions/<name>/index.*`, plus the project-scoped
`<project>/.pss/extensions/` once the project is trusted. TypeScript modules
run directly through Node's native type stripping, so authoring an extension
needs no packaging or build step. File and directory names become the stable
extension id and must match `[a-z0-9][a-z0-9._-]*`; symbolic links and invalid
names are skipped with startup notices instead of failing startup.

Managed installs keep precedence: a local module whose id collides with an
installed extension is skipped with a notice, and project-local modules
override global-local modules with the same id. Untrusted projects that
contain loose extension modules surface the existing blocked-extensions
notice.

Add a repeatable `-e`/`--extension <path>` flag to the TUI and `pss exec` that
loads a module file or index directory for the current run only, without
touching settings. CLI extensions are an explicit user action, so they load
without trust gating and take precedence over configured extensions with the
same id. Invalid paths, non-module files, duplicate ids, and missing index
modules fail fast with actionable errors before the session starts.

### Delegate web tool providers to OpenSearch instead of gating on TinyFish

`createCodingAgentTools()` no longer gates `web_search`/`web_fetch` behind
`TINYFISH_API_KEY`. Provider selection is delegated to
`@minpeter/opensearch`, which resolves keyed engines (TinyFish, Exa, Brave,
Tavily, ...) from the environment and always has keyless fallbacks such as
DuckDuckGo search and local fetch, so the tools register whenever
`webToolsAvailability` is not `disabled`.

The now-dead missing-key surface is removed: `WEB_TOOLS_DISABLED_MESSAGE`,
`CodingAgentWebToolsUnavailableError`, and the `onWebToolsDisabled` option are
gone, and the TUI no longer emits a startup notice for a missing key. The
`webToolsAvailability` type and the `pss exec --web-tools` flag keep accepting
`disabled|optional|required` (`optional` and `required` now behave the same),
and `pss exec` still defaults to `disabled`.

### Load AGENTS.md context files, prompt templates, and skills

pss now loads file-based context resources without requiring an extension.
`AGENTS.md` context files are discovered from `~/.pss/AGENTS.md` and from
the repository root (the first ancestor containing `.git`) down to the
working directory, closest file last, and injected into the system prompt
in both the TUI and headless exec.

Prompt templates (`~/.pss/prompts/*.md` globally,
`<project>/.pss/prompts/*.md` trust-gated per project) become `/name`
slash commands in the TUI and expand `pss exec` prompts of the form
`/name args`. `$ARGUMENTS` receives the full argument string and
`$1`–`$9` positional arguments in a single substitution pass, so
placeholder-like text inside arguments is never re-substituted; bodies
without placeholders get the arguments appended. An optional
`description:` frontmatter line labels the command. Built-in and extension
commands always win name collisions; shadowed templates are skipped with a
notice, and project templates beat global ones, which beat
extension-contributed ones.

Skills are `skills/<name>/SKILL.md` directories with `name`/`description`
frontmatter, discovered globally and (trust-gated) per project. Only the
metadata loads eagerly; the system prompt lists each skill and the model
reads the `SKILL.md` on demand when a task matches.

Extensions contribute prompt and skill directories with the new
`resources` capability (absolute paths, validated). Untrusted project
resources stay blocked with a notice — the same trust gate the extension
loader uses — and malformed trust settings fail safe. Context resources
are re-discovered by `/reload`, so edits apply without a restart; a failed
reload keeps the previous resources with the previous runtime.

### Model thread and TUI session lifecycles as explicit state machines

Replace scattered boolean/promise flag combinations with small typed finite
state machines so every lifecycle state is explicit and illegal transitions
fail fast instead of silently corrupting state.

The runtime gains an `Fsm` helper (discriminated-union states plus a
validated transition table), exported as `@minpeter/pss-runtime/fsm` so the
coding agent reuses the same implementation instead of hand-rolling its own.
`AgentThread` now tracks four orthogonal machines — lifecycle (`created/starting/started/stopping/stopped`), terminal
(`open/killed/deleting/deleted`), drain (`idle/draining`), and turn
(`none/active/finishing`) — replacing the previous `started`, `killed`,
`running`, `drainRequested` flags and their companion promises. The
relationships between the orthogonal machines that transition tables cannot
express (a turn only exists inside a running drain loop; shutdown requires a
killed thread) are enforced by `assertThreadMachineInvariants` at machine
synchronization points. Machines transition before their async continuations
are wired (via a small `deferred` helper), so state never depends on
microtask scheduling order, and a kill is observable by synchronous
re-entrant callers (e.g. abort listeners) before teardown starts.
`ThreadState` persistence follows a
`unloaded/loading/ready/deleting/deleted` machine with an explicit rollback
target when a store delete fails. `BufferedAgentTurn` models its producer
channel (`open/closed`) and consumer delivery
(`unconsumed/idle/waiting/delivering/delivered`) explicitly, and durable
input-claim recovery follows `pending/recovering/recovered`.

The coding-agent TUI replaces its `shouldExit`, `inputResolver`,
`activeRun`, and `activeTurnInterrupted` closure variables with a
`TuiSessionMachine` that models the prompt
(`idle/awaiting/processing/closed`) and the streaming turn (`none/active`)
separately, keeping steering submits routed to the active run while the
prompt keeps waiting. `ExtensionHostLifecycle` tracks
`idle/activating/active/disposed` so agent/mode references cannot exist
outside an activation.

The explicit machines also fix latent lifecycle bugs the old flags hid:

- A failed initial thread-state load is no longer sticky; the next
  `thread.send()` retries the load instead of replaying the first failure
  forever.
- `thread.delete()`/`dispose()` now complete for a thread whose load
  failed; shutdown previously chained onto the rejected start promise and
  wedged the delete permanently.
- Concurrent `ThreadState.delete()` calls share one in-flight store delete
  instead of issuing duplicates.
- A slow store load that loses a race against delete discards its snapshot
  instead of resurrecting deleted history in memory.
- A TUI turn interrupt can no longer be swallowed by a steering replacement
  run resetting the shared interrupted flag.

Public API shapes are unchanged.

### Add a `/model` selector and a keyless free-tier default provider

pss now starts without any configuration. When neither `AI_API_KEY` nor
`AI_BASE_URL` is set, the model environment falls back to the OpenCode Zen
free tier (`https://opencode.ai/zen/v1`, the reserved anonymous key
`public`, default model `mimo-v2.5-free`). `AI_MODEL` still picks a
different free model, an explicit `AI_BASE_URL` without a key still fails
validation so custom endpoints are never silently ignored, and the TUI
shows a startup notice plus a `(free tier)` header tag so the fallback is
never mistaken for a configured provider.

The TUI gains a `/model` command backed by the provider's OpenAI-compatible
`/models` catalog: `/model` opens a focused inline picker, while
`/model <id>` switches directly for an exact catalog id or opens the picker
prefiltered for a partial id. Switches apply to the live session immediately
— the agent keeps one stable model identity whose underlying provider model
is swapped, so the next step uses the new model without rebuilding the agent
or losing the thread.

Catalogs are cached persistently under `~/.pss/model-catalogs`. Cache files
contain only a timestamp and model ids; their opaque filename hashes the
normalized endpoint and credential, so no raw API key or endpoint is stored.
A fresh catalog is reused for 15 minutes. A catalog up to seven days old is
returned immediately while pss refreshes it in the background, keeping the
picker responsive during temporary provider failures. Writes are atomic,
cache reads reject symlinks/corrupt or oversized files, and Zen applies its
`-free` filter after reading either cache or network data.

`createCodingModelSession`/`createCodingModelSessionFromEnv` expose the
switchable session (current model id, catalog listing, switching) for
embedders, and the free-tier constants are exported from the package
entrypoint.

### Stage /reload extension imports in an isolated module context

`/reload` now evaluates every replacement extension candidate in a
worker-thread module context before anything in the live process is
touched. A candidate that throws at module scope, or exports the wrong
shape, fails the reload during staging — so the live runtime's ESM module
graph and CommonJS cache are only modified once all candidates load
cleanly, and a rolled-back reload can no longer leave freshly re-executed
helper instances observable to the still-running previous runtime through
that window. The staging worker reports the observed export shape
(factory, extension object, or invalid), letting loader validation fail at
staging time exactly as the commit-time import would.

Module side effects run once in the discarded worker context and once more
at commit time; staging trades that repeat execution for keeping the live
module graph untouched on failure. The staging worker keeps the process
alive only while imports are in flight and is terminated when the staging
session ends, and remaining commit-time failures (for example an
activation error after a clean import) continue to use the transactional
CommonJS snapshot/rollback.

### Manage named, resumable, forkable sessions with lifecycle events

The TUI now manages sessions per working directory. Metadata — display
names, fork parentage, and the active session resumed on the next startup —
lives in a fail-safe sidecar index next to the thread files; a corrupt
index degrades to an empty one with a notice and never touches durable
thread state. Session recency bumps on every completed turn, so pickers
sort by actual use. `PSS_THREAD_KEY` still forces a key; the forced key is
registered (naming and forking work) but never clobbers the active pointer
for regular startups, and `pss inspect-thread` follows the active session
unless the key is forced.

Commands: `/new [name]` starts a new empty session. `/resume` opens an
interactive picker to switch, rename, or delete a session (deleting the
live session is blocked); `/resume <key|name>` switches directly with
argument completions. `/name <name>` and the `--name` startup flag set the
display name shown in the header. `/fork` offers branch points: the latest
state or before any earlier user message — the fork keeps the truncated
history, drops compaction records that extend past the cut, seeds
`appliedMigrations` so migrations never re-run, and records the parent
thread key; a fork whose registration fails deletes its copied thread.
`/clear` keeps its wipe-in-place meaning and loses its `new` alias to the
dedicated command. `new`, `resume`, `name`, `fork`, and `model` join the
reserved command names.

Extensions observe the lifecycle through host bus events:
`host:session-start` (reasons `startup`/`new`/`resume`/`fork`/`clear`),
`host:session-switch`, and `host:session-shutdown`. The new `sessionGuard`
capability adds cancelable pre-switch/pre-fork decision points; guard
errors, timeouts, malformed decisions, and explicit `null` returns fail
closed, consistent with strict hook decisions.

`@minpeter/pss-runtime` exports the thread snapshot codecs
(`decodeStoredThreadState`, `encodeThreadSnapshot`, and their types and
validation errors) so hosts can implement branch-before-message forks over
validated state instead of parsing stored snapshots by hand.

### Tighten model options and remove stale internal code

Model-catalog cache configuration is now exposed only by coding-model session
factories, where it is actually used. The native language-model factories no
longer advertise and silently forward a no-op `catalogCache` option, while the
new session-specific option types preserve explicit cache configuration for
embedders and tests. Shared provider construction also keeps native and
switchable model setup from drifting apart.

Remove an unused copied TUI color palette, three orphaned image-codec
initialization promises, a dead test fixture, and a mismatched image-codec
comment. Repository TypeScript checks now reject unused locals and parameters,
and workspace/Biome metadata is kept aligned with the active pnpm workspace and
tool versions.

### Fix the frozen "0 tokens (0 in / 0 out)" footer and make it live

The OpenAI-compatible provider is now created with `includeUsage: true`, so
streaming responses carry token usage (`stream_options:
{"include_usage": true}`). Previously usage chunks were never requested,
every `model-usage` event arrived without token counts, and the TUI footer
stayed at "0 tokens (0 in / 0 out)" forever.

The footer also updates live while the model streams: assistant text,
reasoning, and tool-call input fragments feed a chars-based estimate
(prefixed with `≈`) that is replaced by the authoritative per-step usage as
soon as it arrives. When no usage was ever reported and nothing is
streaming, the footer is hidden instead of claiming a false zero.

### Default to minimax/MiniMax-M3

The fallback model id used when `AI_MODEL` is unset moves from
`minimax/MiniMax-M2.7` to `minimax/MiniMax-M3`. Set `AI_MODEL` to pin the
previous model.

### Render LaTeX display math through an overridable extension

Assistant `$$ ... $$` and `\[ ... \]` display blocks now render through
LaTeX, DVI, `dvipng`, and ImageMagick into cached transparent PNGs in
Kitty-graphics terminals. The renderer preserves incomplete or invalid source
as Markdown, repairs common single-backslash row terminators, keeps
high-resolution source images at terminal-sized logical dimensions, and
deduplicates missing-dependency notices for the lifetime of the TUI session.
Formula scale and terminal-specific horizontal correction are configurable
with `PSS_LATEX_SCALE` and `PSS_LATEX_ASPECT`.

The implementation ships as the independently versioned
`@minpeter/pss-extension-latex` package, which coding-agent includes by
default. The assistant-renderer capability now exposes lifecycle cancellation,
disposal, redraw, notification, ownership, conflict, and reload boundaries.
Official LaTeX registers as a fallback; third-party renderers must explicitly
opt into replacing it, and removing an override restores the official
renderer.

Native rendering uses an allowlisted environment, bounded queue and cache
reads, process-tree cancellation, PNG dimension limits, disabled
Ghostscript/raw-PostScript paths, and per-stage time and output limits. It runs
only on Linux with Bubblewrap namespace/filesystem isolation and `prlimit`
resource bounds available; otherwise the original Markdown remains visible.

### License the workspace under the Sustainable Use License

The repository previously shipped without a license file, leaving published
packages with no stated terms. `LICENSE.md` now declares the Sustainable Use
License 1.0 at the workspace root and is mirrored into the two published
packages, which set `"license": "SEE LICENSE IN LICENSE.md"` and include the
file in their published `files` list.

Internal business, non-commercial, and personal use stay free, including
modification and free redistribution. Reselling the software or offering it as
a paid product or service requires a separate commercial license.

The license applies retroactively to every earlier release, including the ones
published with no license field, so previously installed versions are covered by
the same terms instead of being left unlicensed.

### Update the AI SDK

Update the runtime, coding agent, and web extension to AI SDK 7.0.45.

### Generate titles for new coding sessions

Use the active conversation model and cache-friendly first-turn context to name unnamed sessions, with a prompt-text fallback and protection for manually assigned names.

### Harden file ownership and extension mutation transactions

Replace time-expiring local file leases with atomic PID/token-owned locks.
Live processes retain ownership even while suspended, dead owners are reaped
under a separately owned lock, and stale holders cannot release a successor's
lock. The lock explicitly targets one shared PID namespace and a local
filesystem rather than claiming cross-container or distributed-filesystem
safety.

Serialize each extension scope's install, update, remove, enable, and trust
mutations through one operation owner. Package updates validate before
mutation and restore a single install-root snapshot if any package or final
settings commit fails; failed removals likewise restore package bytes before
restoring settings, and failed project trust restores the prior enabled state.
Package-manager subprocesses now have bounded output, a configurable deadline,
and process-group SIGTERM/SIGKILL escalation where supported.

Reload staging now rejects candidate graphs that introduce extension-owned
CommonJS modules before importing them into the live process. Existing
CommonJS cache entries return a restart-required result instead of attempting
unsafe process-wide cache eviction, while ESM reload remains supported.

### Improve resume autocomplete responsiveness

Match displayed session labels during `/resume` completion, show progress while sessions load, and cache resumable session discovery so subsequent keystrokes respond immediately.

### Add speculative background compaction

Replace the legacy auto-compaction options with a callable compaction policy
and add a speculative strategy that prepares summaries before promotion.
Preserve overflow recovery, hook interception, and stale-commit protection.

### Stabilize package timeout testing

Give spawned test processes enough startup time on loaded CI runners while preserving coverage of forced descendant termination.

### Make edit_file anchors symmetric

Use `target` for one line or `first` and `last` for ranges, with non-empty `new_content`.
Align the edit benchmarks with the real tool contract and add deterministic multi-file recovery coverage.

### Fix token usage footer accounting

Avoid recounting cached and reasoning prompt tokens when aggregating token usage in the coding-agent footer.

### Extract the coding agent's web tools into an extension

Move `web_search`, `web_fetch`, their OpenSearch integration, and TUI renderers
into a default `@minpeter/pss-extension-web` package while preserving existing overrides and headless defaults.

### Add adaptive context token accounting

Measure provider-visible prompts in the runtime and calibrate estimates from
reported usage so context gating, compaction, and TUI usage stay aligned.

### Keep private workspaces out of release planning

Exclude every private and experimental workspace from Tegami's dependency graph so benchmark dependency bumps cannot indefinitely block coding-agent publication.

### Describe LINE#ID anchors in the edit tool schemas

Add Zod field descriptions so `read_file` and `edit_file` expose the LINE#ID anchor format in their JSON Schema.
Export `./instructions` and `./workspace-tools` subpaths for the edit-format benchmark.

### Add Mermaid ASCII diagram renderer with composable assistant renderers

Compose fallback assistant renderers into an ordered chain, and render mermaid fences as CJK-safe Unicode box art below their preserved source via the new mermaid extension.

### Prevent private dependent version bumps

Disable Tegami dependency propagation into excluded workspaces so coding-agent releases cannot mutate private benchmark versions or delay publication.

### Update the AI SDK

Update runtime and consumer packages to AI SDK 7.0.51 for consistent tool types and downstream version alignment.

### Verify coding-agent dependencies before publishing

Pack the coding agent and resolve its registry dependencies before Tegami can publish, preventing releases that depend on missing npm packages.

### Bundle built-in extensions into the coding agent

Ship the LaTeX, Mermaid, and web extensions inside the coding-agent tarball
via tsdown alwaysBundle instead of publishing them as separate npm packages,
so adding a built-in extension no longer requires a new published package.
Only pss-runtime and pss-coding-agent remain published.

### Add a compact pixel wordmark to the coding-agent TUI

Render the startup `pss` title as a low-profile orange bitmap wordmark while preserving the existing model and workspace subtitle.

### Harden built-in web, extension, and shell tool handling

Validate built-in web and extension tool schemas before execution, improve model-facing parameter descriptions, and report failed shell commands accurately.

### Update the OpenAI-compatible AI SDK provider

Bump @ai-sdk/openai-compatible from 3.0.16 to 3.0.20 in the coding agent and example workspaces.

### Update the pi-tui renderer dependency

Bump @earendil-works/pi-tui from 0.82.1 to 0.83.0 in the coding agent and the LaTeX and Mermaid extensions.

### Shadow bundled extensions with installed ones

An installed extension whose id matches a bundled default (latex, mermaid, web) now replaces the bundled copy instead of crashing host creation with a duplicate-id error. The three built-in extension packages are publishable, so `pss extension install`/`update` can deliver them between coding-agent releases.

### Add a focused core coverage gate

Report and enforce sustainable, package-specific coverage floors for the published runtime and coding-agent source in CI.

### Make the extension factory API canonical

Make the extension factory API canonical, add typed event maps and explicit renderer modes, and preserve the deprecated registry API through a legacy subpath.

### Add the versioned JSONL agent protocol

Add a versioned transport-neutral JSONL RPC protocol, TypeScript client, and Node spawn transport.
Expose coding-agent prompt, steer, abort, and state operations through a protocol-clean stdio mode.

### Add lazy provider descriptors with API-key selection

Add lazy Anthropic, OpenAI, and OpenAI-compatible provider descriptors with API-key selection for headless and library use while preserving legacy AI environment behavior.

### Add session TUI compaction parity

Add explicit `/compact` and Pi-compatible `/session` commands to the interactive TUI, with runtime-owned durable context compaction and documented session UX.

### Bound automatic compaction blocking

Enforce one deadline at the serialized store boundary, preserve compatible
conflict tails, coalesce retries, and reuse only source-stable candidates.
Bound diagnostics and add causal benchmark evidence.

### Adopt the Pi TUI main-screen renderer

Move the coding-agent TUI to Pi TUI's explicit main-screen renderer and use a
stable muted color that stays readable in both light and dark terminals.

### Update release-note tooling

Upgrade the repository's Tegami tooling without changing published package
behavior.

### Update workspace lint tooling

Upgrade Ultracite while keeping workspace source conditions and declaration
builds correctly separated from package consumer types.

### Cancel in-flight web tool requests

Forward coding-agent abort signals to web search and page fetch clients so active network work can stop promptly.

### Re-verify workspace containment at mutation time

Workspace mutations re-canonicalize the nearest existing ancestor immediately
before writing or deleting, so an intermediate directory swapped for an
escaping symlink between resolution and mutation now fails closed instead of
writing or deleting outside the workspace.

### Harden thread and session lifecycle ownership

Retain the authoritative thread handle when deletion fails, and remove the
destructive behavior of the deprecated `new-session` extension action. Existing
extensions remain source-compatible, but hosts now ignore that action; use the
built-in `/new` or `/clear` command for guarded session replacement.

### Reliable session resume output on exit

Reuse the composer separator row for the current session's resume command after bounded turn finalization and runtime cleanup, without an extra rule or blank line. Keep shutdown failures above the final separator and command, including on narrow streaming exits.

### Show provider retry waits in the TUI footer

Render an active `model-retry` schedule in the existing one-row footer status as
a live countdown with the next attempt number and remaining retry budget. The
wait clears on retry start, any stop reason, turn end, abort, error, and session
switches, and is never written to the transcript.

### Surface provider call attempts as runtime events

Emit an ephemeral `model-attempt` agent event for every physical provider call
in a model step, including retries performed beneath both `streamText` and
`generateText`. Each event carries the step's `attemptId`, a 1-based `attempt`
counter, and a start/end phase. The end event reports the outcome and, when
measurable, the duration of that provider call excluding retry backoff. Failed
attempts also report a normalized provider error when it can be classified,
including failures that the AI SDK subsequently retries. Hosts that already
consume stream events receive these automatically; the committed `model-usage`
event remains the durable successful-step record. Object models and string ids
resolved by a configured `AI_SDK_DEFAULT_PROVIDER` are observed. String ids
resolved through the SDK's implicit gateway emit no attempt events because its
resolved model and individual retry failures are not exposed.

Extensions can subscribe to the new event through
`pss.on("model-attempt", ...)`, which previously threw for this event id, and
headless coding-agent runs forward it on their live NDJSON stream. The event is
live-only and never lands in durable history or headless result payloads.

### Expose authoritative provider retry scheduling

Add live-only `model-retry` scheduled/started/stopped events with delay, deadline,
remaining retries, and cancellation or terminal decisions. Runtime-owned provider
retries preserve the SDK baseline; extensions and NDJSON receive the events without persisting them.

### Workspace source exports

Place the opt-in `@minpeter/pss-source` workspace source condition before `types` in package exports.
Default published consumers continue to resolve declarations and JavaScript from `dist`.

### Freeze completed TUI output

Keep the startup header and completed transcript immutable, with only the latest output block live. Interleaved tools and steering append continuations; extension prompts stay inline, and late renderer callbacks cannot rewrite history.

### Re-layout sealed transcript content on terminal resize

Keep COLD content immutable while text, Markdown tables/code, selected body tails, and startup information re-layout at new widths. Custom views can supply renderer-free snapshots; opaque graphics retain their captured asset and fixed geometry without restarting producers.

### Clarify edit_file anchor selection

Explicitly disable strict tool generation for edit_file, correct its anchor examples, and explain that unused anchor keys must be omitted entirely. Conflicting anchors still fail without writing, with actionable guidance for retrying.

### Change

Assistant text still follows its latest eight rendered rows while streaming. On its committed text completion boundary, the active block expands to its full rendered text before becoming an immutable snapshot. Complete tables, code, and verification paragraphs remain in terminal scrollback.

### Boundaries

Reasoning and tool bodies remain bounded. Abort, errors, steering, and other handoffs preserve their current partial display rather than marking it complete. Continuations append separately and never reopen older snapshots. Late reasoning completion cannot seal a newer text block. Custom renderers retain their current output and are disposed once after capture.

### Keep shrinking output cards from lifting the composer

Keep the composer steady when HOT output shrinks by reserving blank rows at the transcript tail. Completed blocks contain only actual content, and subsequent output consumes the shared reserve. Width changes recompute it; canonical messages and files remain unchanged.

### Reuse shrinking output's reserved space at the transcript tail

Keep synthetic shrink padding separate from immutable completed output. Following blocks and their normal separators consume the shared trailing reserve before transcript height grows, without removing genuine blank lines, Markdown spacing or graphics reserved rows. Width changes recompute the reserve and transcript resets clear it.

### Bounded streaming text bodies

Streaming assistant text, reasoning, and tool text bodies follow the latest eight wrapped terminal rows. Completed assistant text expands fully before becoming immutable; full source content, headers, the composer, and atomic graphical output are preserved.

### Progressive tool arguments

Show streamed arguments for every tool in the pretty TUI, including decoded multiline source before execution. Keep raw I/O and completed result/error rendering unchanged.

### Clarify write_file hash preconditions

New files omit `expected_file_hash`; guarded overwrites copy the exact eight-character lowercase hash from the latest successful `read_file` for the same existing path, without placeholders or null.
Reject malformed hashes (including uppercase, never normalized) as SDK invalid input; `00000000` remains syntactically valid, not a missing-file sentinel.
Distinct `FILE_HASH_MISMATCH` and `FILE_HASH_TARGET_MISSING` execution errors explain how to proceed without weakening stale-overwrite checks.

### Preserve CLI startup and status ownership

Honor the selected workspace and startup output stream, clear retry-only labels when no base status exists, and keep detached callbacks from observing expired busy owners.

### Preserve transcript and prompt ownership across lifecycle changes

Stage session replay before replacing the transcript, finish hidden tool results,
and stop consuming stale streams. Cancel mounted extension prompts when their
host revokes interactive access, restoring composer focus without disturbing replacements.

### Preserve tool graphics and sealed transcript presentation

Keep multiline tool graphics and reserved rows intact, capture completed views and syntax highlighting once, and avoid reflowing ordinary box art as Markdown tables.

### Report rejected tool arguments without executing them

Replace the SDK's source dump for tool calls rejected during input validation with a bounded `INVALID_TOOL_ARGUMENTS` result that states the tool was not executed and asks for smaller writes or edits, distinguishing malformed JSON from schema violations. In pretty mode the card keeps the streamed argument preview instead of the placeholder `{}` and is marked as not executed.

### Compact new-session notice

Show only the short session selector after `/new` or `/clear`, without repeating the current model and directory.

### Separate tool cards from following output

Keep one blank terminal row between tool cards, including empty directory reads, and the following assistant or reasoning block without adding gaps between streamed deltas.

### Keep streamed assistant text visible

Render ordinary assistant text without the eight-row streaming tail so the content shown while generating matches the completed transcript. Keep the compact viewport for reasoning and tool bodies.

### Show write paths during argument streaming

Show `write <path>` as soon as a streamed write argument exposes a nonempty path, while preserving the live input preview. Render paths literally and safely in both streaming and completed write headers.

### Keep composer controls within their viewport

Budget editor text, completion menus, model/session selectors, and extension prompts with their chrome while retaining the cursor and selected option. Preserve the complete cap across terminal resizes and keep search cursors visible on very narrow terminals.

Retain caller limits and occupied session space on resize, let open extension selections grow, and preserve decorated model labels until the startup header freezes on the first transcript content.

### Continue stopped unfinished tasks

Empty Enter can continue interrupted, failed, or output-limited unfinished tasks in the current live session without duplicating the user prompt or replaying completed tools. Ambiguous effects and storage failures keep an explicit recovery boundary; continuation is not restored after disposal or restart.

### Repository quality and release checks

Add repository quality gates and Worker route validation, with stale release-age exemptions rejected and optional dependency drift detected.
Measure complete published build output and bound unused-code and duplicate-code reports.

### Update ESLint development tooling

Update the root ESLint dependency to 10.10.0 and its required toolchain dependencies.
This tooling-only update does not bump a published package version.

### Update browser QA tooling

Update the LaTeX workspace development dependency playwright-core to 1.63.0 for repository browser QA.
Published rendering behavior is unchanged; this tooling-only update does not bump a package version.

### Update TypeScript runner tooling

Update tsx to 4.23.13 across the workspace development consumers.
This tooling-only update does not bump a published package version.

### Preserve recovery contracts and terminal presentation

Retain queued callers across execution-start failures and preserve completed tool inputs and structured results during recovery. Keep narrow transcript tails, renderer notifications, and streamed tool previews intact.

### Stable MCP client dependency

Update the workspace development MCP client from 2.0.0-beta.5 to 2.0.0 while retaining the existing patched Worker dependency resolutions. This development-only change does not bump a published package.

### Private benchmark dependency security

Keep the private Next.js benchmark's agent-eval dependency on patched Undici and expose its existing custom-agent runner through a version-pinned export compatibility patch. This tooling-only change does not alter published coding-agent behavior.

### Update the OpenAI-compatible adapter

Update the OpenAI-compatible adapter to 3.0.44 across all workspaces, preserving structured output and streamed tool inputs while reporting abruptly closed streams without retrying or executing incomplete arguments.

### Update the terminal renderer to pi-tui 0.85.0

Upgrade pi-tui to 0.85.0 and align the bundled LaTeX and Mermaid extension peers with the tested renderer range.

### Tooling

Update the private Worker application's Chat SDK to 4.40.0 while preserving the declared Telegram and memory-state adapter versions. This private tooling change does not bump a published package.

### Tooling

Update the private Worker application's evlog dependency to 2.28.1 while retaining its caret range. This private tooling change does not bump a published package.

### Update Zod validation

Update Zod to 4.5.4 for structured model output and built-in web tool input validation.

### Harden extension packages

Ship explicit license, public-access, and provenance metadata, validate packed ESM types, and enforce package-specific test coverage floors.

### Stabilize duplicate-code validation

Exclude generated changelogs from duplicate-code signatures so release updates do not invalidate the source baseline.
Exercise the production exclusion with real scanner fixtures and batch streamed tool-input previews per frame to avoid repeatedly rebuilding large partial writes.
Preserve the latest queued arguments when an aborted or failed stream seals the transcript.

### Close remaining release-policy bypasses

Allowlist the exact same-SHA build, verification, and final publish sequence, and
reject alternate publication paths or fail-open validation overrides.

### Close release policy bypasses

Reject publish-step status overrides and require inspectable bounded timeout evidence for reusable workflow jobs.

### Gate publication on the validated commit

Run the complete reusable CI gate for the release SHA before a separate least-privilege publish job, with serialized release runs and bounded job timeouts.

### Harden repository quality checks

Fail closed when Knip or jscpd cannot run in CI, remove an invalid retired benchmark snapshot, and resolve the remaining private benchmark dependency advisory.

### Localize repository text in English

Translate Korean user-facing strings, examples, fixtures, and documentation to English. Preserve multilingual Mermaid label handling through Unicode letter matching.

### Address CodeQL code scanning alerts

Decode S3 XML entities in one pass in the private Celld QA harness, and drop test-only patterns that CodeQL flagged (`cat`, identity replace, first-only `\r` strip). Remaining scanner hits were dismissed on GitHub. No published package behavior changes.

### Durable Execution Recovery, Public API vNext, and Pi v1.3.0 Baseline

Add cross-process turn recovery (`agent.resume` and `thread.continue` over persisted `HostStore` runs and checkpoints left non-terminal by a crash), crash-loop `maxAttempts` parking, transactional `HostStoreTransaction.scheduler` outbox support, and the RFC 0004 public surface (`AgentTurn` async iteration, `thread.replay()`, `thread.identity`, `DisposedResourceError`, and `AsyncDisposable`). Custom `AgentInstrumentation.wrapTurn` implementations may keep returning `{ events, runId }` (`AgentInstrumentationTurn`); the runtime still returns an iterable `AgentTurn`. After a successful `agent.dispose()`, `thread()`, `send()`, `followUp()`, `overlay()`, and `resume()` throw `DisposedResourceError`. Wire `threadDirectory` and `sessionKey` into `createCodingAgent` and `runCodingAgentExec`, deduplicate the TUI `FileHost` instance, and record the Pi v1.3.0 (`@earendil-works/pi-durable`) compatibility baseline.

`tx.scheduler` is defined only when the host scheduler can join store transactions (memory, file, the default Durable Object storage host, and Celld); `createCloudflareHost` leaves it undefined, so schedule through `host.scheduler` after commit. `CelldDurableObjectStorage` now declares the `transaction()` it already required; its transactions must provide `setAlarm()`, and Celld uses the transaction's `getAlarm()`/`deleteAlarm()` when present. Scheduled-work drainers acknowledge runs parked as `needs-recovery` instead of retrying them, and a crashed run whose earlier completed tool results cannot be restored is parked as `needs-recovery` rather than resumed.

`agent.resume(runId)` returns `null` after cancelling a crashed run that newer thread work superseded, discarding its uncommitted tool results, and rejects with `THREAD_CONTINUATION_BUSY` while the run still waits behind older pending input; the file and Celld drainers skip busy runs and retry them on a later pass.

### Run CI on ubuntu-latest again

Revert the workflows' `runs-on` from the `instabox-k3s` runner scale set back to `ubuntu-latest`. The scale set registered no runners, so every job stayed queued, and the last jobs it did pick up failed in `Setup pnpm`. CI-only; no package changes.

### Resolve dependency audit advisories

Refresh vulnerable transitive dependencies within their declared ranges, update the parent-scoped security overrides (`undici`, `sharp`), and bump the workspace `@modelcontextprotocol/client` peer to 2.2.0 so `pnpm audit --audit-level moderate` passes again. The `braces` advisory, which has no patched release and is reached only through lint tooling, is ignored explicitly. Workspace-only; published package dependency ranges are unchanged.

### Update dotenv to 18

Bump `dotenv` from 17.4.2 to 18.0.8. `pss` still loads `.env` quietly with explicit options; dotenv 18 additionally honors `DOTENV_*` environment defaults (for example `DOTENV_PATH`) for options `pss` does not pass explicitly.

### Durable tool rounds survive crashes

A durable thread now commits each finished tool round at step end, and every tool checkpoint journals the current step: calls recorded without an outcome and finished results not yet committed, including failed calls as their error result. A crashed run resumes from committed history plus that journal, so finished tools (including parallel siblings) never rerun and no longer park the run as `needs-recovery`; a `manual-recovery` sibling left without an outcome still parks it. `inspectDurableTurn` reports `pendingToolCalls`, which `pss exec` uses to refuse sessions that need manual recovery.

### Bump pinned GitHub Actions

Move the SHA pins to `actions/setup-node` v7.1.0, `actions/upload-artifact` v7.0.2, and `github/codeql-action` v4.39.0 (each SHA verified against the upstream tag), and update the workflow policy checks that pin those exact references and the canonical CI step digests. CI-only; no package changes.

### Update AI SDK and minor/patch dependencies

Bump the npm minor/patch dependency group, including `ai` 7.0.143 and the `@ai-sdk/*` providers. AI SDK cancellation no longer waits for in-flight tool executions, so an interrupted model step now waits for its own tool effects to settle before concluding: a tool result that lands after interruption is kept for continuation instead of forcing manual recovery.

### Crashed turns resume on their own on Celld

A host scheduler can now check each started run later through the optional `HostScheduler.scheduleBackstop` and `cancelBackstop`. A turn schedules its check 310 seconds out when it starts (inside the start's store transaction when `tx.scheduler` provides it), and settlement cancels it. `runTurnBackstop(agent, runId)` from `@minpeter/pss-runtime/execution` decides what a due check does: nothing for a settled, parked, or requeued run; check again past a live owner's lease or a busy thread; otherwise resume the run. Celld hosts implement it behind the object's alarm: `drainCelldScheduledWork` runs due checks after runs and thread prompts and reports them in `ackedBackstops` and `skippedBackstops`, so a turn whose isolate died resumes without a `thread.continue()` call. Other hosts schedule no checks.

### The TUI explains an unfinished last turn

Opening a session whose last turn never finished now says what happened after the replayed history: press Enter to continue when the turn's process is gone, that it is still running in another `pss` process, or that a tool may have partly run and new instructions are needed. The TUI never resumes the turn on its own.

### Crash recovery follows each tool's retry policy

A tool call that a crash left unfinished is now settled before the recovered turn's first model request: `idempotent` calls run again under the same idempotency key, the new `interrupt` policy reports the call to the model as interrupted, and `manual-recovery` calls park the run until `agent.resolveRecovery(runId, …)` records a decision (`rerun`, `interrupt`, or a supplied `result`). Pure calls no longer write an intent checkpoint of their own: one that a later checkpoint of its step recorded runs again, and a step of only pure calls is requested from the model again. Cancelling the recovered turn keeps the outcomes already settled and reports the rest as interrupted. The coding agent now declares policies for its built-in tools: reads and web tools are pure; edits, writes, deletes, and shell commands are reported as interrupted. `runCodingAgentExec` refuses new work while the session's run has recorded recovery decisions.

### Live turns keep their runs

Every running turn now holds a lease on its run from the moment it starts and renews it while it runs, so another process can no longer take over a live turn. A crashed owner's run is reclaimed as soon as its host proves the owner gone (`AgentHost.ownerLiveness`): file hosts check the owning process on the same machine, so a restarted `pss` session continues at once, and Durable Object hosts treat earlier activations as gone; otherwise the lease lapses after 300 seconds. A turn that finds its run taken over stops immediately, writes nothing, and reports `turn-error` with code `THREAD_OWNERSHIP_LOST`. Run records now carry the lease and its owner, so Durable Object hosts configured with a very small `maxPayloadBytes` need room for them.

### Patch vite for GHSA-698v-4r3x-3vcv

Bump the workspace `vite` override from 8.1.0 to 8.1.6, the first release patched against GHSA-698v-4r3x-3vcv (`launch-editor` command escaping on Windows), so `pnpm audit --audit-level moderate` passes again. Vite reaches the repository only through Vitest. Workspace-only; published package dependency ranges are unchanged.

### Resolve new dependency audit advisories

Advisories published for `@vitest/mocker`, `body-parser`, `fast-uri`, `undici`, and `zod` failed `pnpm audit --audit-level moderate` on every branch. This change bumps the workspace Vitest to 4.1.12, refreshes `body-parser` (2.4.0) and `fast-uri` (3.1.9) within their declared ranges, and raises the parent-scoped `undici` overrides to 6.29.1 (`@ai-sdk/provider-utils`) and 7.30.1 (`miniflare`). The zod advisory has no patched zod 3 release. Zod 3 is reached only through `@vercel/agent-eval` in the private experimental nextjs-bench, so that advisory is ignored explicitly. The change is workspace-only: published package dependency ranges are unchanged.

## @minpeter/pss-coding-agent@0.0.14-next.24 (next)

### Durable tool rounds survive crashes

A durable thread now commits each finished tool round at step end, and every tool checkpoint journals the current step: calls recorded without an outcome and finished results not yet committed, including failed calls as their error result. A crashed run resumes from committed history plus that journal, so finished tools (including parallel siblings) never rerun and no longer park the run as `needs-recovery`; a `manual-recovery` sibling left without an outcome still parks it. `inspectDurableTurn` reports `pendingToolCalls`, which `pss exec` uses to refuse sessions that need manual recovery.

### Crashed turns resume on their own on Celld

A host scheduler can now check each started run later through the optional `HostScheduler.scheduleBackstop` and `cancelBackstop`. A turn schedules its check 310 seconds out when it starts (inside the start's store transaction when `tx.scheduler` provides it), and settlement cancels it. `runTurnBackstop(agent, runId)` from `@minpeter/pss-runtime/execution` decides what a due check does: nothing for a settled, parked, or requeued run; check again past a live owner's lease or a busy thread; otherwise resume the run. Celld hosts implement it behind the object's alarm: `drainCelldScheduledWork` runs due checks after runs and thread prompts and reports them in `ackedBackstops` and `skippedBackstops`, so a turn whose isolate died resumes without a `thread.continue()` call. Other hosts schedule no checks.

### The TUI explains an unfinished last turn

Opening a session whose last turn never finished now says what happened after the replayed history: press Enter to continue when the turn's process is gone, that it is still running in another `pss` process, or that a tool may have partly run and new instructions are needed. The TUI never resumes the turn on its own.

### Crash recovery follows each tool's retry policy

A tool call that a crash left unfinished is now settled before the recovered turn's first model request: `idempotent` calls run again under the same idempotency key, the new `interrupt` policy reports the call to the model as interrupted, and `manual-recovery` calls park the run until `agent.resolveRecovery(runId, …)` records a decision (`rerun`, `interrupt`, or a supplied `result`). Pure calls no longer write an intent checkpoint of their own: one that a later checkpoint of its step recorded runs again, and a step of only pure calls is requested from the model again. Cancelling the recovered turn keeps the outcomes already settled and reports the rest as interrupted. The coding agent now declares policies for its built-in tools: reads and web tools are pure; edits, writes, deletes, and shell commands are reported as interrupted. `runCodingAgentExec` refuses new work while the session's run has recorded recovery decisions.

### Live turns keep their runs

Every running turn now holds a lease on its run from the moment it starts and renews it while it runs, so another process can no longer take over a live turn. A crashed owner's run is reclaimed as soon as its host proves the owner gone (`AgentHost.ownerLiveness`): file hosts check the owning process on the same machine, so a restarted `pss` session continues at once, and Durable Object hosts treat earlier activations as gone; otherwise the lease lapses after 300 seconds. A turn that finds its run taken over stops immediately, writes nothing, and reports `turn-error` with code `THREAD_OWNERSHIP_LOST`. Run records now carry the lease and its owner, so Durable Object hosts configured with a very small `maxPayloadBytes` need room for them.

## @minpeter/pss-coding-agent@0.0.14-next.23 (next)

### Localize repository text in English

Translate Korean user-facing strings, examples, fixtures, and documentation to English. Preserve multilingual Mermaid label handling through Unicode letter matching.

### Durable Execution Recovery, Public API vNext, and Pi v1.3.0 Baseline

Add cross-process turn recovery (`agent.resume` and `thread.continue` over persisted `HostStore` runs and checkpoints left non-terminal by a crash), crash-loop `maxAttempts` parking, transactional `HostStoreTransaction.scheduler` outbox support, and the RFC 0004 public surface (`AgentTurn` async iteration, `thread.replay()`, `thread.identity`, `DisposedResourceError`, and `AsyncDisposable`). Custom `AgentInstrumentation.wrapTurn` implementations may keep returning `{ events, runId }` (`AgentInstrumentationTurn`); the runtime still returns an iterable `AgentTurn`. After a successful `agent.dispose()`, `thread()`, `send()`, `followUp()`, `overlay()`, and `resume()` throw `DisposedResourceError`. Wire `threadDirectory` and `sessionKey` into `createCodingAgent` and `runCodingAgentExec`, deduplicate the TUI `FileHost` instance, and record the Pi v1.3.0 (`@earendil-works/pi-durable`) compatibility baseline.

`tx.scheduler` is defined only when the host scheduler can join store transactions (memory, file, the default Durable Object storage host, and Celld); `createCloudflareHost` leaves it undefined, so schedule through `host.scheduler` after commit. `CelldDurableObjectStorage` now declares the `transaction()` it already required; its transactions must provide `setAlarm()`, and Celld uses the transaction's `getAlarm()`/`deleteAlarm()` when present. Scheduled-work drainers acknowledge runs parked as `needs-recovery` instead of retrying them, and a crashed run whose earlier completed tool results cannot be restored is parked as `needs-recovery` rather than resumed.

`agent.resume(runId)` returns `null` after cancelling a crashed run that newer thread work superseded, discarding its uncommitted tool results, and rejects with `THREAD_CONTINUATION_BUSY` while the run still waits behind older pending input; the file and Celld drainers skip busy runs and retry them on a later pass.

### Update dotenv to 18

Bump `dotenv` from 17.4.2 to 18.0.8. `pss` still loads `.env` quietly with explicit options; dotenv 18 additionally honors `DOTENV_*` environment defaults (for example `DOTENV_PATH`) for options `pss` does not pass explicitly.

### Update AI SDK and minor/patch dependencies

Bump the npm minor/patch dependency group, including `ai` 7.0.143 and the `@ai-sdk/*` providers. AI SDK cancellation no longer waits for in-flight tool executions, so an interrupted model step now waits for its own tool effects to settle before concluding: a tool result that lands after interruption is kept for continuation instead of forcing manual recovery.

## @minpeter/pss-coding-agent@0.0.14-next.22 (next)

### Harden extension packages

Ship explicit license, public-access, and provenance metadata, validate packed ESM types, and enforce package-specific test coverage floors.

### Stabilize duplicate-code validation

Exclude generated changelogs from duplicate-code signatures so release updates do not invalidate the source baseline.
Exercise the production exclusion with real scanner fixtures and batch streamed tool-input previews per frame to avoid repeatedly rebuilding large partial writes.
Preserve the latest queued arguments when an aborted or failed stream seals the transcript.

## @minpeter/pss-coding-agent@0.0.14-next.21 (next)

### Keep composer controls within their viewport

Budget editor text, completion menus, model/session selectors, and extension prompts with their chrome while retaining the cursor and selected option. Preserve the complete cap across terminal resizes and keep search cursors visible on very narrow terminals.

Retain caller limits and occupied session space on resize, let open extension selections grow, and preserve decorated model labels until the startup header freezes on the first transcript content.

### Continue stopped unfinished tasks

Empty Enter can continue interrupted, failed, or output-limited unfinished tasks in the current live session without duplicating the user prompt or replaying completed tools. Ambiguous effects and storage failures keep an explicit recovery boundary; continuation is not restored after disposal or restart.

### Repository quality and release checks

Add repository quality gates and Worker route validation, with stale release-age exemptions rejected and optional dependency drift detected.
Measure complete published build output and bound unused-code and duplicate-code reports.

### Preserve recovery contracts and terminal presentation

Retain queued callers across execution-start failures and preserve completed tool inputs and structured results during recovery. Keep narrow transcript tails, renderer notifications, and streamed tool previews intact.

### Update the OpenAI-compatible adapter

Update the OpenAI-compatible adapter to 3.0.44 across all workspaces, preserving structured output and streamed tool inputs while reporting abruptly closed streams without retrying or executing incomplete arguments.

### Update the terminal renderer to pi-tui 0.85.0

Upgrade pi-tui to 0.85.0 and align the bundled LaTeX and Mermaid extension peers with the tested renderer range.

### Update Zod validation

Update Zod to 4.5.4 for structured model output and built-in web tool input validation.

## @minpeter/pss-coding-agent@0.0.14-next.20 (next)

### Keep streamed assistant text visible

Render ordinary assistant text without the eight-row streaming tail so the content shown while generating matches the completed transcript. Keep the compact viewport for reasoning and tool bodies.

## @minpeter/pss-coding-agent@0.0.14-next.19 (next)

### Harden thread and session lifecycle ownership

Retain the authoritative thread handle when deletion fails, and remove the
destructive behavior of the deprecated `new-session` extension action. Existing
extensions remain source-compatible, but hosts now ignore that action; use the
built-in `/new` or `/clear` command for guarded session replacement.

### Reliable session resume output on exit

Reuse the composer separator row for the current session's resume command after bounded turn finalization and runtime cleanup, without an extra rule or blank line. Keep shutdown failures above the final separator and command, including on narrow streaming exits.

### Show provider retry waits in the TUI footer

Render an active `model-retry` schedule in the existing one-row footer status as
a live countdown with the next attempt number and remaining retry budget. The
wait clears on retry start, any stop reason, turn end, abort, error, and session
switches, and is never written to the transcript.

### Surface provider call attempts as runtime events

Emit an ephemeral `model-attempt` agent event for every physical provider call
in a model step, including retries performed beneath both `streamText` and
`generateText`. Each event carries the step's `attemptId`, a 1-based `attempt`
counter, and a start/end phase. The end event reports the outcome and, when
measurable, the duration of that provider call excluding retry backoff. Failed
attempts also report a normalized provider error when it can be classified,
including failures that the AI SDK subsequently retries. Hosts that already
consume stream events receive these automatically; the committed `model-usage`
event remains the durable successful-step record. Object models and string ids
resolved by a configured `AI_SDK_DEFAULT_PROVIDER` are observed. String ids
resolved through the SDK's implicit gateway emit no attempt events because its
resolved model and individual retry failures are not exposed.

Extensions can subscribe to the new event through
`pss.on("model-attempt", ...)`, which previously threw for this event id, and
headless coding-agent runs forward it on their live NDJSON stream. The event is
live-only and never lands in durable history or headless result payloads.

### Expose authoritative provider retry scheduling

Add live-only `model-retry` scheduled/started/stopped events with delay, deadline,
remaining retries, and cancellation or terminal decisions. Runtime-owned provider
retries preserve the SDK baseline; extensions and NDJSON receive the events without persisting them.

### Workspace source exports

Place the opt-in `@minpeter/pss-source` workspace source condition before `types` in package exports.
Default published consumers continue to resolve declarations and JavaScript from `dist`.

### Freeze completed TUI output

Keep the startup header and completed transcript immutable, with only the latest output block live. Interleaved tools and steering append continuations; extension prompts stay inline, and late renderer callbacks cannot rewrite history.

### Re-layout sealed transcript content on terminal resize

Keep COLD content immutable while text, Markdown tables/code, selected body tails, and startup information re-layout at new widths. Custom views can supply renderer-free snapshots; opaque graphics retain their captured asset and fixed geometry without restarting producers.

### Clarify edit_file anchor selection

Explicitly disable strict tool generation for edit_file, correct its anchor examples, and explain that unused anchor keys must be omitted entirely. Conflicting anchors still fail without writing, with actionable guidance for retrying.

### Change

Assistant text still follows its latest eight rendered rows while streaming. On its committed text completion boundary, the active block expands to its full rendered text before becoming an immutable snapshot. Complete tables, code, and verification paragraphs remain in terminal scrollback.

### Boundaries

Reasoning and tool bodies remain bounded. Abort, errors, steering, and other handoffs preserve their current partial display rather than marking it complete. Continuations append separately and never reopen older snapshots. Late reasoning completion cannot seal a newer text block. Custom renderers retain their current output and are disposed once after capture.

### Keep shrinking output cards from lifting the composer

Keep the composer steady when HOT output shrinks by reserving blank rows at the transcript tail. Completed blocks contain only actual content, and subsequent output consumes the shared reserve. Width changes recompute it; canonical messages and files remain unchanged.

### Reuse shrinking output's reserved space at the transcript tail

Keep synthetic shrink padding separate from immutable completed output. Following blocks and their normal separators consume the shared trailing reserve before transcript height grows, without removing genuine blank lines, Markdown spacing or graphics reserved rows. Width changes recompute the reserve and transcript resets clear it.

### Bounded streaming text bodies

Streaming assistant text, reasoning, and tool text bodies follow the latest eight wrapped terminal rows. Completed assistant text expands fully before becoming immutable; full source content, headers, the composer, and atomic graphical output are preserved.

### Progressive tool arguments

Show streamed arguments for every tool in the pretty TUI, including decoded multiline source before execution. Keep raw I/O and completed result/error rendering unchanged.

### Clarify write_file hash preconditions

New files omit `expected_file_hash`; guarded overwrites copy the exact eight-character lowercase hash from the latest successful `read_file` for the same existing path, without placeholders or null.
Reject malformed hashes (including uppercase, never normalized) as SDK invalid input; `00000000` remains syntactically valid, not a missing-file sentinel.
Distinct `FILE_HASH_MISMATCH` and `FILE_HASH_TARGET_MISSING` execution errors explain how to proceed without weakening stale-overwrite checks.

### Preserve CLI startup and status ownership

Honor the selected workspace and startup output stream, clear retry-only labels when no base status exists, and keep detached callbacks from observing expired busy owners.

### Preserve transcript and prompt ownership across lifecycle changes

Stage session replay before replacing the transcript, finish hidden tool results,
and stop consuming stale streams. Cancel mounted extension prompts when their
host revokes interactive access, restoring composer focus without disturbing replacements.

### Preserve tool graphics and sealed transcript presentation

Keep multiline tool graphics and reserved rows intact, capture completed views and syntax highlighting once, and avoid reflowing ordinary box art as Markdown tables.

### Report rejected tool arguments without executing them

Replace the SDK's source dump for tool calls rejected during input validation with a bounded `INVALID_TOOL_ARGUMENTS` result that states the tool was not executed and asks for smaller writes or edits, distinguishing malformed JSON from schema violations. In pretty mode the card keeps the streamed argument preview instead of the placeholder `{}` and is marked as not executed.

### Compact new-session notice

Show only the short session selector after `/new` or `/clear`, without repeating the current model and directory.

### Separate tool cards from following output

Keep one blank terminal row between tool cards, including empty directory reads, and the following assistant or reasoning block without adding gaps between streamed deltas.

### Show write paths during argument streaming

Show `write <path>` as soon as a streamed write argument exposes a nonempty path, while preserving the live input preview. Render paths literally and safely in both streaming and completed write headers.

## @minpeter/pss-coding-agent@0.0.14-next.18 (next)

### Cancel in-flight web tool requests

Forward coding-agent abort signals to web search and page fetch clients so active network work can stop promptly.

### Re-verify workspace containment at mutation time

Workspace mutations re-canonicalize the nearest existing ancestor immediately
before writing or deleting, so an intermediate directory swapped for an
escaping symlink between resolution and mutation now fails closed instead of
writing or deleting outside the workspace.

## @minpeter/pss-coding-agent@0.0.14-next.17 (next)

### Bound automatic compaction blocking

Enforce one deadline at the serialized store boundary, preserve compatible
conflict tails, coalesce retries, and reuse only source-stable candidates.
Bound diagnostics and add causal benchmark evidence.

### Adopt the Pi TUI main-screen renderer

Move the coding-agent TUI to Pi TUI's explicit main-screen renderer and use a
stable muted color that stays readable in both light and dark terminals.

## @minpeter/pss-coding-agent@0.0.14-next.16 (next)

### Harden built-in web, extension, and shell tool handling

Validate built-in web and extension tool schemas before execution, improve model-facing parameter descriptions, and report failed shell commands accurately.

### Make the extension factory API canonical

Make the extension factory API canonical, add typed event maps and explicit renderer modes, and preserve the deprecated registry API through a legacy subpath.

### Add the versioned JSONL agent protocol

Add a versioned transport-neutral JSONL RPC protocol, TypeScript client, and Node spawn transport.
Expose coding-agent prompt, steer, abort, and state operations through a protocol-clean stdio mode.

### Add lazy provider descriptors with API-key selection

Add lazy Anthropic, OpenAI, and OpenAI-compatible provider descriptors with API-key selection for headless and library use while preserving legacy AI environment behavior.

### Add session TUI compaction parity

Add explicit `/compact` and Pi-compatible `/session` commands to the interactive TUI, with runtime-owned durable context compaction and documented session UX.

## @minpeter/pss-coding-agent@0.0.14-next.15 (next)

### Shadow bundled extensions with installed ones

An installed extension whose id matches a bundled default (latex, mermaid, web) now replaces the bundled copy instead of crashing host creation with a duplicate-id error. The three built-in extension packages are publishable, so `pss extension install`/`update` can deliver them between coding-agent releases.

## @minpeter/pss-coding-agent@0.0.14-next.14 (next)

### Bundle built-in extensions into the coding agent

Ship the LaTeX, Mermaid, and web extensions inside the coding-agent tarball
via tsdown alwaysBundle instead of publishing them as separate npm packages,
so adding a built-in extension no longer requires a new published package.
Only pss-runtime and pss-coding-agent remain published.

### Add a compact pixel wordmark to the coding-agent TUI

Render the startup `pss` title as a low-profile orange bitmap wordmark while preserving the existing model and workspace subtitle.

## @minpeter/pss-coding-agent@0.0.14-next.13 (next)

### Update the OpenAI-compatible AI SDK provider

Bump @ai-sdk/openai-compatible from 3.0.16 to 3.0.20 in the coding agent and example workspaces.

### Update the pi-tui renderer dependency

Bump @earendil-works/pi-tui from 0.82.1 to 0.83.0 in the coding agent and the LaTeX and Mermaid extensions.

## @minpeter/pss-coding-agent@0.0.14-next.12 (next)

### Update the AI SDK

Update runtime and consumer packages to AI SDK 7.0.51 for consistent tool types and downstream version alignment.

## @minpeter/pss-coding-agent@0.0.14-next.11 (next)

### Verify coding-agent dependencies before publishing

Pack the coding agent and resolve its registry dependencies before Tegami can publish, preventing releases that depend on missing npm packages.

## @minpeter/pss-coding-agent@0.0.14-next.10 (next)

### Keep private workspaces out of release planning

Exclude every private and experimental workspace from Tegami's dependency graph so benchmark dependency bumps cannot indefinitely block coding-agent publication.

### Prevent private dependent version bumps

Disable Tegami dependency propagation into excluded workspaces so coding-agent releases cannot mutate private benchmark versions or delay publication.

## @minpeter/pss-coding-agent@0.0.14-next.9 (next)

### Describe LINE#ID anchors in the edit tool schemas

Add Zod field descriptions so `read_file` and `edit_file` expose the LINE#ID anchor format in their JSON Schema.
Export `./instructions` and `./workspace-tools` subpaths for the edit-format benchmark.

## @minpeter/pss-coding-agent@0.0.14-next.8 (next)

### Add speculative background compaction

Replace the legacy auto-compaction options with a callable compaction policy
and add a speculative strategy that prepares summaries before promotion.
Preserve overflow recovery, hook interception, and stale-commit protection.

## @minpeter/pss-coding-agent@0.0.14-next.7 (next)

### Stabilize package timeout testing

Give spawned test processes enough startup time on loaded CI runners while preserving coverage of forced descendant termination.

## @minpeter/pss-coding-agent@0.0.14-next.6 (next)

### Load AGENTS.md context files, prompt templates, and skills

pss now loads file-based context resources without requiring an extension.
`AGENTS.md` context files are discovered from `~/.pss/AGENTS.md` and from
the repository root (the first ancestor containing `.git`) down to the
working directory, closest file last, and injected into the system prompt
in both the TUI and headless exec.

Prompt templates (`~/.pss/prompts/*.md` globally,
`<project>/.pss/prompts/*.md` trust-gated per project) become `/name`
slash commands in the TUI and expand `pss exec` prompts of the form
`/name args`. `$ARGUMENTS` receives the full argument string and
`$1`–`$9` positional arguments in a single substitution pass, so
placeholder-like text inside arguments is never re-substituted; bodies
without placeholders get the arguments appended. An optional
`description:` frontmatter line labels the command. Built-in and extension
commands always win name collisions; shadowed templates are skipped with a
notice, and project templates beat global ones, which beat
extension-contributed ones.

Skills are `skills/<name>/SKILL.md` directories with `name`/`description`
frontmatter, discovered globally and (trust-gated) per project. Only the
metadata loads eagerly; the system prompt lists each skill and the model
reads the `SKILL.md` on demand when a task matches.

Extensions contribute prompt and skill directories with the new
`resources` capability (absolute paths, validated). Untrusted project
resources stay blocked with a notice — the same trust gate the extension
loader uses — and malformed trust settings fail safe. Context resources
are re-discovered by `/reload`, so edits apply without a restart; a failed
reload keeps the previous resources with the previous runtime.

### Stage /reload extension imports in an isolated module context

`/reload` now evaluates every replacement extension candidate in a
worker-thread module context before anything in the live process is
touched. A candidate that throws at module scope, or exports the wrong
shape, fails the reload during staging — so the live runtime's ESM module
graph and CommonJS cache are only modified once all candidates load
cleanly, and a rolled-back reload can no longer leave freshly re-executed
helper instances observable to the still-running previous runtime through
that window. The staging worker reports the observed export shape
(factory, extension object, or invalid), letting loader validation fail at
staging time exactly as the commit-time import would.

Module side effects run once in the discarded worker context and once more
at commit time; staging trades that repeat execution for keeping the live
module graph untouched on failure. The staging worker keeps the process
alive only while imports are in flight and is terminated when the staging
session ends, and remaining commit-time failures (for example an
activation error after a clean import) continue to use the transactional
CommonJS snapshot/rollback.

### Manage named, resumable, forkable sessions with lifecycle events

The TUI now manages sessions per working directory. Metadata — display
names, fork parentage, and the active session resumed on the next startup —
lives in a fail-safe sidecar index next to the thread files; a corrupt
index degrades to an empty one with a notice and never touches durable
thread state. Session recency bumps on every completed turn, so pickers
sort by actual use. `PSS_THREAD_KEY` still forces a key; the forced key is
registered (naming and forking work) but never clobbers the active pointer
for regular startups, and `pss inspect-thread` follows the active session
unless the key is forced.

Commands: `/new [name]` starts a new empty session. `/resume` opens an
interactive picker to switch, rename, or delete a session (deleting the
live session is blocked); `/resume <key|name>` switches directly with
argument completions. `/name <name>` and the `--name` startup flag set the
display name shown in the header. `/fork` offers branch points: the latest
state or before any earlier user message — the fork keeps the truncated
history, drops compaction records that extend past the cut, seeds
`appliedMigrations` so migrations never re-run, and records the parent
thread key; a fork whose registration fails deletes its copied thread.
`/clear` keeps its wipe-in-place meaning and loses its `new` alias to the
dedicated command. `new`, `resume`, `name`, `fork`, and `model` join the
reserved command names.

Extensions observe the lifecycle through host bus events:
`host:session-start` (reasons `startup`/`new`/`resume`/`fork`/`clear`),
`host:session-switch`, and `host:session-shutdown`. The new `sessionGuard`
capability adds cancelable pre-switch/pre-fork decision points; guard
errors, timeouts, malformed decisions, and explicit `null` returns fail
closed, consistent with strict hook decisions.

`@minpeter/pss-runtime` exports the thread snapshot codecs
(`decodeStoredThreadState`, `encodeThreadSnapshot`, and their types and
validation errors) so hosts can implement branch-before-message forks over
validated state instead of parsing stored snapshots by hand.

### Tighten model options and remove stale internal code

Model-catalog cache configuration is now exposed only by coding-model session
factories, where it is actually used. The native language-model factories no
longer advertise and silently forward a no-op `catalogCache` option, while the
new session-specific option types preserve explicit cache configuration for
embedders and tests. Shared provider construction also keeps native and
switchable model setup from drifting apart.

Remove an unused copied TUI color palette, three orphaned image-codec
initialization promises, a dead test fixture, and a mismatched image-codec
comment. Repository TypeScript checks now reject unused locals and parameters,
and workspace/Biome metadata is kept aligned with the active pnpm workspace and
tool versions.

### Default to minimax/MiniMax-M3

The fallback model id used when `AI_MODEL` is unset moves from
`minimax/MiniMax-M2.7` to `minimax/MiniMax-M3`. Set `AI_MODEL` to pin the
previous model.

### Render LaTeX display math through an overridable extension

Assistant `$$ ... $$` and `\[ ... \]` display blocks now render through
LaTeX, DVI, `dvipng`, and ImageMagick into cached transparent PNGs in
Kitty-graphics terminals. The renderer preserves incomplete or invalid source
as Markdown, repairs common single-backslash row terminators, keeps
high-resolution source images at terminal-sized logical dimensions, and
deduplicates missing-dependency notices for the lifetime of the TUI session.
Formula scale and terminal-specific horizontal correction are configurable
with `PSS_LATEX_SCALE` and `PSS_LATEX_ASPECT`.

The implementation ships as the independently versioned
`@minpeter/pss-extension-latex` package, which coding-agent includes by
default. The assistant-renderer capability now exposes lifecycle cancellation,
disposal, redraw, notification, ownership, conflict, and reload boundaries.
Official LaTeX registers as a fallback; third-party renderers must explicitly
opt into replacing it, and removing an override restores the official
renderer.

Native rendering uses an allowlisted environment, bounded queue and cache
reads, process-tree cancellation, PNG dimension limits, disabled
Ghostscript/raw-PostScript paths, and per-stage time and output limits. It runs
only on Linux with Bubblewrap namespace/filesystem isolation and `prlimit`
resource bounds available; otherwise the original Markdown remains visible.

### License the workspace under the Sustainable Use License

The repository previously shipped without a license file, leaving published
packages with no stated terms. `LICENSE.md` now declares the Sustainable Use
License 1.0 at the workspace root and is mirrored into the two published
packages, which set `"license": "SEE LICENSE IN LICENSE.md"` and include the
file in their published `files` list.

Internal business, non-commercial, and personal use stay free, including
modification and free redistribution. Reselling the software or offering it as
a paid product or service requires a separate commercial license.

The license applies retroactively to every earlier release, including the ones
published with no license field, so previously installed versions are covered by
the same terms instead of being left unlicensed.

### Update the AI SDK

Update the runtime, coding agent, and web extension to AI SDK 7.0.45.

### Harden file ownership and extension mutation transactions

Replace time-expiring local file leases with atomic PID/token-owned locks.
Live processes retain ownership even while suspended, dead owners are reaped
under a separately owned lock, and stale holders cannot release a successor's
lock. The lock explicitly targets one shared PID namespace and a local
filesystem rather than claiming cross-container or distributed-filesystem
safety.

Serialize each extension scope's install, update, remove, enable, and trust
mutations through one operation owner. Package updates validate before
mutation and restore a single install-root snapshot if any package or final
settings commit fails; failed removals likewise restore package bytes before
restoring settings, and failed project trust restores the prior enabled state.
Package-manager subprocesses now have bounded output, a configurable deadline,
and process-group SIGTERM/SIGKILL escalation where supported.

Reload staging now rejects candidate graphs that introduce extension-owned
CommonJS modules before importing them into the live process. Existing
CommonJS cache entries return a restart-required result instead of attempting
unsafe process-wide cache eviction, while ESM reload remains supported.

### Make edit_file anchors symmetric

Use `target` for one line or `first` and `last` for ranges, with non-empty `new_content`.
Align the edit benchmarks with the real tool contract and add deterministic multi-file recovery coverage.

### Extract the coding agent's web tools into an extension

Move `web_search`, `web_fetch`, their OpenSearch integration, and TUI renderers
into a default `@minpeter/pss-extension-web` package while preserving existing overrides and headless defaults.

## @minpeter/pss-coding-agent@0.0.14-next.5 (next)

### Add hashline edit diffs to the coding-agent TUI

The coding agent now renders anchored `edit_file` results as sorted,
senpi-style word diffs with faint changed regions, stronger intra-token
highlights, and dim context rows for unchanged lines.

The TUI modules are organized by code flow under `src/tui/`, and read/diff
rendering now displays terminal control characters as safe visible
placeholders instead of forwarding them to the terminal.

### Add the core hooks runtime and installable coding-agent extensions

Replace the legacy runtime plugin pipeline with one typed `AgentHooks`
boundary for model transforms and tool interception. Stored thread snapshots
can now run versioned, atomic migrations that persist exactly-once application
metadata without exposing partial state after callback or commit failures.

Coding-agent extensions can be authored as default-export factories receiving
`ExtensionAPI`, while static programmatic extensions remain supported. The
host composes instructions, tools, commands, UI contributions, lifecycle
callbacks, runtime hooks, and durable thread migrations with source-attributed
validation errors. Concise `pss.use()`, `pss.on()`, and `pss.provide()` methods
register control hooks, named event observers, and branded capabilities for
instructions, tools, commands, migrations, and renderers without restoring
the legacy plugin runtime. Factory capabilities validate and publish
atomically after configuration succeeds.

Add `pss extension install`, `list`, `remove`, `update`, `enable`, and
`disable` for npm, Git, local package, and loose ESM sources at global or
project scope. Trusted project discovery loads extensions consistently in the
TUI and headless exec runner. Managed installs validate package boundaries,
reject symlink and export-path escapes, disable lifecycle scripts, and restore
the prior package and settings state when installation, update, or trust
recording fails.

### Add /reload, an inter-extension event bus, and provider observations

The TUI gains a `/reload` command that rebuilds the extension runtime from
disk without restarting the session. Extensions are rediscovered across
managed installs, local modules, and `-e` paths, re-imported past the module
cache, and activated against a replacement agent while the durable thread
keeps its history. Reload is staged for safety: discovery, configuration,
validation, and agent construction happen while the previous runtime keeps
running, the previous runtime is then disposed under a bounded timeout
before the replacement activates (so old cleanup can never overwrite the
replacement's extension state), and an activation failure rebuilds a
runtime from the previous extensions so the session stays usable. Cache
busting propagates through the extension-owned module graph via a module
customization hook, including CommonJS helpers and a managed package's own
modules; CommonJS eviction is transactional and restored when a reload
fails, and dependency trees under `node_modules` keep their loaded versions
so repeated reloads do not accumulate duplicate dependency graphs. The
runtime exports `commitThreadStateMigrations`, which `/reload` uses to run
and commit reloaded migrations for the stored thread before the swap,
preserving exactly-once migration semantics; a failed reload also refreshes
the surviving thread handle so it cannot commit on a stale revision. The
command is offered only when the host can rediscover extensions, and
`reload` joins the reserved command names extensions cannot register.

Extension services gain `services.events`, a shared publish/subscribe bus
for extension-to-extension communication. Payloads are JSON values cloned
per delivery, delivery is deferred so synchronous handler work cannot block
the publisher, handlers run under the host timeout/abort boundary, and
failures are attributed to the subscribing extension without affecting the
publisher or other subscribers. The `host:` and `provider:` namespaces are
reserved for host-originated events.

The host now publishes read-only provider HTTP observations on the bus:
`provider:request`, `provider:response`, and `provider:error`. URLs are
stripped of credentials, query strings, and fragments, request bodies and
request headers are never exposed, response headers pass a safelist, and
transport error messages are scrubbed of URL-like tokens. Observation
failures never interrupt provider traffic, and both the TUI and headless
exec wire the observation fetch automatically.

### Load local extensions without installing

Loose extension modules now load automatically from
`~/.pss/extensions/<name>.<ts|mts|js|mjs>` and
`~/.pss/extensions/<name>/index.*`, plus the project-scoped
`<project>/.pss/extensions/` once the project is trusted. TypeScript modules
run directly through Node's native type stripping, so authoring an extension
needs no packaging or build step. File and directory names become the stable
extension id and must match `[a-z0-9][a-z0-9._-]*`; symbolic links and invalid
names are skipped with startup notices instead of failing startup.

Managed installs keep precedence: a local module whose id collides with an
installed extension is skipped with a notice, and project-local modules
override global-local modules with the same id. Untrusted projects that
contain loose extension modules surface the existing blocked-extensions
notice.

Add a repeatable `-e`/`--extension <path>` flag to the TUI and `pss exec` that
loads a module file or index directory for the current run only, without
touching settings. CLI extensions are an explicit user action, so they load
without trust gating and take precedence over configured extensions with the
same id. Invalid paths, non-module files, duplicate ids, and missing index
modules fail fast with actionable errors before the session starts.

### Delegate web tool providers to OpenSearch instead of gating on TinyFish

`createCodingAgentTools()` no longer gates `web_search`/`web_fetch` behind
`TINYFISH_API_KEY`. Provider selection is delegated to
`@minpeter/opensearch`, which resolves keyed engines (TinyFish, Exa, Brave,
Tavily, ...) from the environment and always has keyless fallbacks such as
DuckDuckGo search and local fetch, so the tools register whenever
`webToolsAvailability` is not `disabled`.

The now-dead missing-key surface is removed: `WEB_TOOLS_DISABLED_MESSAGE`,
`CodingAgentWebToolsUnavailableError`, and the `onWebToolsDisabled` option are
gone, and the TUI no longer emits a startup notice for a missing key. The
`webToolsAvailability` type and the `pss exec --web-tools` flag keep accepting
`disabled|optional|required` (`optional` and `required` now behave the same),
and `pss exec` still defaults to `disabled`.

## @minpeter/pss-coding-agent@0.0.14-next.4 (next)

### Add workspace coding tools and the headless `pss exec` runner

The coding agent now ships a workspace tool set shared by the TUI and a new
headless runner: `read_file`, `glob_files`, `grep_files`, `edit_file`
(hashline-anchored with stale-hash guards), `write_file`, `delete_file`, and
`shell_execute`. The file tools are confined to the workspace — path and
symlink escapes are rejected — and writes are atomic with the target
permissions applied from the outset. `shell_execute` is not a sandbox:
commands run with the user's permissions, but AI provider API keys are
withheld from the child environment.

`pss exec` runs one headless coding task for CI, benchmarks, and scripts. It
streams JSONL events (`metadata`, `agent_event`, `result`) to stdout and
exits 0 only when the task completes, with `--workspace`, exactly one of
`--prompt`/`--prompt-file`/`--stdin`, plus `--model`, `--base-url`,
`--timeout-seconds`, `--web-tools`, and `--result-file`. A `.env` next to the
working directory is loaded automatically.

Both surfaces share one production agent factory, `createCodingAgent`: the
workspace tools are always included and win name collisions, while a custom
`tools` option replaces only the optional web tools.

## @minpeter/pss-coding-agent@0.0.14-next.3 (next)

### Add update notices and the `pss update` command

The TUI now checks for updates without blocking startup: a cached registry
result in `~/.pss/update-check.json` (24h TTL, written atomically) is read
before the first render, one dim scrollback line announces a newer version
when present, and a stale cache refreshes in the background after the first
render so the startup path performs no network I/O. The version and channel
(`latest` or `next`) are baked at build time, checks skip dev/source runs,
and `PSS_DISABLE_UPDATE_CHECK=1` opts out.

`pss update` re-checks the npm registry's dist-tags and installs the
exact pinned version through the detected package manager. Channels follow
the installed version: stable installs track `latest`, and any prerelease
tracks its own dist-tag (`next`, `beta`, `canary`, or any published tag),
with explicit `--channel <tag>` moves allowed toward stable or across
prerelease channels and refused from stable to prerelease. Package managers
(pnpm/npm/bun/yarn today) are described in a single descriptor registry —
detection patterns, probes, and install arguments — so new managers are one
data entry. dlx/npx/bunx one-off runs and unknown layouts are refused with
manual instructions. `pss update --check` prints the current version,
channel, install method, and the exact command without changing anything.

With `PSS_AUTO_UPDATE=1`, an in-channel, same-major update on a
confidently detected global install is installed automatically after the TUI
exits — never during a session and never as a channel switch.

The TUI web-tools availability warning now renders through the same dim
scrollback seam instead of a pre-start `console.warn`.

## @minpeter/pss-coding-agent@0.0.14-next.2 (next)

### Remove legacy negative assertions and orphan probe script

Drop test-only assertions that verify already-removed legacy APIs
(`createCloudflareAgentsHost`, `PSS_SESSION_*` env aliases, object-style
plugin pipeline, legacy `llm`/`description`/`sessions` option fields) do not
exist. The APIs themselves were removed in prior releases; these negative
checks no longer guard a live migration boundary.

Also delete `scripts/probe-cache-stable-response-shape.mts`, a one-off
investigation script not referenced by any npm script or test.

No API or behavior change.

## @minpeter/pss-coding-agent@0.0.14-next.1 (next)

### Remove Cloudflare host and `PSS_SESSION_*` aliases

Drop `createCloudflareAgentsHost`, `CloudflareHostAgentsOptions`, and
`CloudflareAgentsHostOptions`. Use `createCloudflareHost` /
`CloudflareHostOptions` only.

Coding-agent env falls back only on `PSS_THREAD_DIR` / `PSS_THREAD_KEY`;
`PSS_SESSION_DIR` / `PSS_SESSION_KEY` are no longer accepted.

# @minpeter/pss-coding-agent

## 0.0.13

### Patch Changes

- Updated dependencies [496e522]
- Updated dependencies [7c4bb7e]
- Updated dependencies [d8e36b7]
  - @minpeter/pss-runtime@0.2.0

## 0.0.12

### Patch Changes

- bf07086: Add `help`/`--help`/`-h` to the `pss` CLI and make unknown commands print usage and exit with code 1 instead of throwing.
- 4c50311: Add local thread compaction configuration and inspection support to the coding
  agent CLI.

  The TUI now shows the active thread key and auto-compaction policy, accepts
  `PSS_THREAD_*` storage settings with legacy `PSS_SESSION_*` aliases, and can
  enable runtime auto-compaction through `PSS_AUTO_COMPACTION_MIN_MESSAGES` plus
  `PSS_AUTO_COMPACTION_RETAIN_MESSAGES`. The CLI also adds `pss inspect-thread`
  for checking the configured local thread file without starting the TUI. The
  coding agent now uses the runtime Node platform host and runtime-owned file
  thread inspection helper for local thread storage.

- 617b9f9: Refresh dependencies across the v0.1 workspace, including AI SDK 7 latest.
- e8bd679: Remove the built-in web tools from the coding-agent package and TUI. Callers can still pass their own tools through `@minpeter/pss-runtime`.
- Sync dependency updates from main into the v0.1 prerelease line.
- 1dd09de: Replace the public `agent.session(key)` entrypoint with `agent.thread(key)`.
  Threads are the app-facing conversation unit; runtime session state remains an
  internal storage concern behind the thread handle. `agent.thread({ key, scope })`
  now provides an optional scoped address for multi-user integrations while
  preserving opaque session storage under the host boundary.

  Rename execution, Cloudflare scheduling, and notification APIs from
  `sessionKey`/`resumeSession`/scheduled session prompts to
  `threadKey`/`resumeThread`/scheduled thread prompts so edge apps can model
  linear conversation history without leaking storage-session terminology.

- Updated dependencies [e989f88]
- Updated dependencies [5cc6285]
- Updated dependencies [4a2ab2b]
- Updated dependencies [d1c015c]
- Updated dependencies [74dc8de]
- Updated dependencies [320c01c]
- Updated dependencies [617b9f9]
- Updated dependencies [b03d3ac]
- Updated dependencies [836a1c4]
- Updated dependencies [1f3a46c]
- Updated dependencies [41736e7]
- Updated dependencies [7346750]
- Updated dependencies [b21c318]
- Updated dependencies [fedd6be]
- Updated dependencies [b03d3ac]
- Updated dependencies [0ffe9e7]
- Updated dependencies [515b089]
- Updated dependencies [c8bf377]
- Updated dependencies [a5418f0]
- Updated dependencies [ae58a13]
- Updated dependencies [f3c4461]
- Updated dependencies [d1e0186]
- Updated dependencies [ae8de0e]
- Updated dependencies [641ccbf]
- Updated dependencies [8c3e696]
- Updated dependencies [307f8fd]
- Updated dependencies [0a1f556]
- Updated dependencies [b687931]
- Updated dependencies
- Updated dependencies [1dd09de]
- Updated dependencies [a58c756]
- Updated dependencies [11dd14d]
  - @minpeter/pss-runtime@0.1.0

## 0.0.11-next.5

### Patch Changes

- 617b9f9: Refresh dependencies across the v0.1 workspace, including AI SDK 7 latest.
- Updated dependencies [617b9f9]
- Updated dependencies [7346750]
- Updated dependencies [11dd14d]
  - @minpeter/pss-runtime@0.1.0-next.24

## 0.0.11-next.4

### Patch Changes

- bf07086: Add `help`/`--help`/`-h` to the `pss` CLI and make unknown commands print usage and exit with code 1 instead of throwing.
- 4c50311: Add local thread compaction configuration and inspection support to the coding
  agent CLI.

  The TUI now shows the active thread key and auto-compaction policy, accepts
  `PSS_THREAD_*` storage settings with legacy `PSS_SESSION_*` aliases, and can
  enable runtime auto-compaction through `PSS_AUTO_COMPACTION_MIN_MESSAGES` plus
  `PSS_AUTO_COMPACTION_RETAIN_MESSAGES`. The CLI also adds `pss inspect-thread`
  for checking the configured local thread file without starting the TUI. The
  coding agent now uses the runtime Node platform host and runtime-owned file
  thread inspection helper for local thread storage.

- Updated dependencies [836a1c4]
- Updated dependencies [fedd6be]
  - @minpeter/pss-runtime@0.1.0-next.23

## 0.0.11-next.3

### Patch Changes

- Harden Cloudflare Durable Object storage for long-running agent threads and
  rename the runtime domain from sessions to threads. Runtime storage now rejects
  oversized single-row payloads before Durable Object writes, stores tool
  checkpoints as bounded thread references instead of full history snapshots, and
  uses a SQLite row queue for scheduled Cloudflare work.

  The public app-facing API now uses `agent.thread(...)`, `ThreadInput`, and
  ThreadStore names. Deprecated Session aliases remain as explicit compatibility
  adapters, while the coding-agent local thread store imports have moved to the
  new thread-store subpaths.

- Updated dependencies
  - @minpeter/pss-runtime@0.1.0-next.11

## 0.0.11-next.2

### Patch Changes

- 1dd09de: Replace the public `agent.session(key)` entrypoint with `agent.thread(key)`.
  Threads are the app-facing conversation unit; runtime session state remains an
  internal storage concern behind the thread handle. `agent.thread({ key, scope })`
  now provides an optional scoped address for multi-user integrations while
  preserving opaque session storage under the host boundary.
- Updated dependencies [4a2ab2b]
- Updated dependencies [1dd09de]
  - @minpeter/pss-runtime@0.1.0-next.9

## 0.0.11-next.1

### Patch Changes

- Sync dependency updates from main into the v0.1 prerelease line.
- Updated dependencies
  - @minpeter/pss-runtime@0.1.0-next.6

## 0.0.11-next.0

### Patch Changes

- e8bd679: Remove the built-in web tools from the coding-agent package and TUI. Callers can still pass their own tools through `@minpeter/pss-runtime`.
- Updated dependencies [0ffe9e7]
- Updated dependencies [3761c93]
  - @minpeter/pss-runtime@0.1.0-next.0

## 0.0.10

### Patch Changes

- 92af1da: Update the coding-agent TUI dependency range to pick up the latest `@earendil-works/pi-tui` release.
- Updated dependencies [5fc427d]
  - @minpeter/pss-runtime@0.0.10

## 0.0.9

### Patch Changes

- 20103d2: Make the coding-agent TUI subpath import-safe, correct multimodal docs, and remove redundant runtime type exports.
- Updated dependencies [20103d2]
  - @minpeter/pss-runtime@0.0.9

## 0.0.8

### Patch Changes

- c991a6a: Replace the public current-turn input API with `session.steer(input)` and keep
  `session.send(input)` as the new-turn queue. Active TUI submissions now steer the
  current run through the session API.
- Updated dependencies [c991a6a]
  - @minpeter/pss-runtime@0.0.8

## 0.0.7

### Patch Changes

- Updated dependencies [c71ea7d]
  - @minpeter/pss-runtime@0.0.7

## 0.0.6

### Patch Changes

- Updated dependencies [37a14b9]
- Updated dependencies [37a14b9]
- Updated dependencies [1b43c77]
  - @minpeter/pss-runtime@0.0.6

## 0.0.5

### Patch Changes

- fbe0448: Make agent sessions runtime-owned and durable through an opaque session store boundary, including memory/file stores and coding-agent TUI file-backed sessions.
- Updated dependencies [fbe0448]
  - @minpeter/pss-runtime@0.0.5

## 0.0.4

### Patch Changes

- Updated dependencies [23cce55]
  - @minpeter/pss-runtime@0.0.4

## 0.0.3

### Patch Changes

- Updated dependencies [c5b7c8b]
  - @minpeter/pss-runtime@0.0.3

## 0.0.2

### Patch Changes

- Updated dependencies [f503ccd]
  - @minpeter/pss-runtime@0.0.2

## 0.0.1

### Patch Changes

- 990086e: Add the publishable `pss` CLI entrypoint for global installs and package runners.
- 8f03383: Publish the initial pss-next runtime and coding-agent packages from the new Turborepo workspace.
- Updated dependencies [8f03383]
  - @minpeter/pss-runtime@0.0.1
