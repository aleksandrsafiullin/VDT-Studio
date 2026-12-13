# Provider Compatibility

## Scope of the December source checks

The editor can request a separate review from a pinned structured provider,
the Apple preview or an admitted Claude Code or Codex binding. A CLI
without this capability needs human approval. The additional call can
consume quota. Live construction results cover the specific connections and
tasks in the [report](implementation/AI_FIRST_DELIVERY_2026-12-13.md). They
do not change provider certification.

## Current desktop alpha qualification

The [alpha.3 connection evidence](implementation/AI_FIRST_P1_2026-12-13.md)
is for installed `76a43b3` components. Claude Code and Codex starter
completions on macOS, Ollama edits on macOS and Ollama's connection
probe on hosted Windows x64 passed. This does not certify either desktop
chat matrix. That build had no packaged Codex or Claude Supervisor session.
The [new desktop path](implementation/DESKTOP_CHAT_AND_VOICE_2026-12-13.md)
registers signed-in models only under the verified desktop bootstrap.
The registered certification levels are unchanged.

No real AI configuration was qualified for the earlier Mac or Windows
installed alpha.2 candidate. Statuses and `liveVerified` in the certification
manifest describe only their named evidence, including historical host runs;
they do not establish native per-platform acceptance. The deterministic mock
is a fixture. Follow the [current acceptance matrix](implementation/OPEN_ALPHA_ACCEPTANCE_MATRIX_2026-11-13.md)
for the pending installed live matrix.

The [remediation experiment](implementation/AI_FIRST_REMEDIATION_2026-12-13.md)
covers Ollama in Chrome and synthetic runs through Codex, Cursor, Claude
and direct OpenAI. Direct OpenAI can use a single compact proposal on eligible
edits. CLI subscriptions use separate transports. Claude Code may report
signed in with an expired OAuth token. A confirmed expired login now returns
HTTP 401 and asks the user to sign in again. The 13 December 2026 Enterprise
SSO retest on macOS with Claude Code 2.1.323 reached a verified finish for
single and three-input edits via the local Supervisor. Results were checked
after reopening SQLite. See the experiment above for timings and limitations.
The prestart experiment exercised Claude Code 2.1.323 and Codex CLI 0.177.1
on macOS. Claude used streaming input and a fresh worker per run. Codex
used one app-server process with separate threads. The Codex warm path
requires the reviewed 0.177+ protocol and private-home links. Unsupported
startup retains cold execution. Eligible baseline groups used a single
inference and a single revision. See [ADR-017](adr/ADR-017-prestarted-cli-sessions.md).
Certification and installed qualification remain unchanged.

Direct OpenAI Model Agent and OpenAI-compatible compatibility runs use structured argument objects for
closed builder schemas in the admitted tool catalog. The response schema
ties each tool name to its own fields and bounds. Smart recipe branches use
the eligible recipe's equation, factors and exact units from the current
response contract. The live checks qualify the recorded scenarios.

For reasoning-model OpenAI-compatible `agent_decision` requests, the implicit
completion allowance is 4,096 tokens, including reasoning. Explicit caller
limits still take priority. A length-limited decision preserves the draft and
reports incomplete structured output without replaying the exhausted
request. The adapter does not silently change model or effort. Smart KPI
retains its separate 2,048-token cap.

For Settings **Test connection**, the OpenAI-compatible adapter uses a
4,096-token completion cap for GPT-5, GPT-6 and recognized o-series models
with Default reasoning. Reasoning and the structured reply share that cap.
The request uses the selected model and leaves its reasoning effort to the
provider. Other Default connection probes retain their 1,024-token cap.

OpenAI Direct has a default-off voice preview on local builds. An
active saved direct run can authorize a fixed sample, one-shot
dictation with local output, or readback of the current verified
question or pending approval with local recognition. The API organization
associated with the key governs usage, permissions and billing. Eligible
ChatGPT Pro and Business owners can claim API credits and link one
organization. VDT's Codex CLI option separately checks an experimental
installed protocol. Account-specific Codex speech access and live API
voice remain unqualified. [Voice Input setup](VOICE_INPUT.md#openai-voice-and-api-credits)

## Original GPT-5 effort discovery (2026-11-11)

Original released GPT-5/mini/nano IDs retain documented Minimal/Low/Medium/High
controls after selected-card identity verification when their cards omit the
effort row. Off remains unsupported and choices remain explicit. Safe Smart
errors distinguish provider failures from rejected output. Limited live nano
Low evidence does not promote provider-wide qualification. See
[response-contract repair](implementation/AI_RESPONSE_CONTRACT_2026-11-11.md).

## Local harness integration (2026-11-02)

Copilot, OpenCode, Hermes, Kiro, Kimi Code, Mistral Vibe, Kilo Code, Qwen Code and Grok Build use the shared ACP integration. Pi uses native RPC behind the same session contract. Only current harness connections are registered; pre-release versions do not retain retired providers or compatibility adapters. Custom profiles are experimental and checked at protocol/session/schema boundaries. The fixture matrix includes Suggested KPI for all thirteen current presets; no new live or native provider certification is implied. See [Harness connections](HARNESS_CONNECTIONS.md).

## Business-quality evidence boundary

Suggested KPI model/reasoning controls are implemented independently of chat;
their current contract is [ADR-013](adr/ADR-013-independent-suggested-kpi-execution-settings.md).
Off is advertised only when Smart execution can honor it. The existing provider
endpoint has a read-only `smart_capabilities` operation for that purpose; it
does not alter generic chat capabilities. Native Cursor has no reviewed
independent control. Native Claude Off requires verified `claude.ai` access and
a compatible selected model; always-thinking models remain excluded.
Vibe Smart keyring identity currently requires an inspectable macOS encrypted
store, or a verified environment/`.env` source. Unknown stores are explicit
limitations, not a provider or key fallback. See [harness credential boundaries](HARNESS_CONNECTIONS.md).

Codex Smart v2 resolves the required-Code-Mode startup conflict while retaining
read-only execution and rejection of tool activity. Local `gpt-5.6-luna` / Low
verification on CLI `0.166.0-alpha.5.1` is recorded in the
[2026-11-03 report](implementation/CODEX_SMART_KPI_2026-11-03.md).
The historical Sol failure below used v1. This does not qualify every model,
native distribution or provider isolation; Codex remains alpha and
`liveVerified: false` in the certification manifest.

The October 26–27 revenue runs below are guided workflow diagnostics. Supplying
the formula and tool sequence in the initial prompt prevents treating even a
successful finish without operator replies as independent business autonomy.
[Agent Evaluation](AGENT_EVALUATION.md) defines separate natural requests,
private criteria and semantic review across provider types. Those test assets
are implemented; their live acceptance is unrun. Mock/unit checks do not assess
model quality. Canonical provider statuses remain unchanged.

## Composer model and reasoning selection

The model button opens provider-owned choices and keeps readiness text in its
tooltip/accessibility label, with only a dot and model name visible. Codex chat
reasoning choices come from each model's authenticated CLI metadata and require
an admitted immutable server model/effort binding. Default omits the effort
override; explicit choices pass `model_reasoning_effort` to every checkpoint
segment. Unsupported/unknown levels and Ultra native delegation are not admitted.
The UI uses a discrete slider and a Default reset; it does not fabricate effort
metadata for other providers. Model catalogs load for the active CLI, BYOK API
or local HTTP backend, without a static model-ID list. Codex and Cursor expose
reviewed CLI catalogs; Native Claude without a list command exposes provider-default/host-configured choices; ACP/Pi catalogs come from their session/model protocol. An unavailable chat binding stays
non-executable. OpenAI-compatible, Anthropic and Gemini APIs reuse the existing
credential-scoped catalog route. Azure accepts a deployment name manually.
Ollama, LM Studio and vLLM use their local runtime catalog commands. Catalog
loading/selection does not implement a missing chat adapter or promote provider
support. Trusted-local browser-key admission now supports OpenAI-compatible,
Anthropic, Gemini and Azure through a strict short-lived boundary. Official/preset
or exact trusted-host endpoints are required; local endpoints remain manifest-owned.
API/local access is checked automatically after settings/key hydration.

API/local reasoning preferences are scoped to provider, endpoint and model and
are validated before immutable chat binding. Ollama uses actual `/api/show`
thinking values, including explicit Off/On; Anthropic uses model effort flags;
compatible servers may expose named efforts. Direct OpenAI can read its official
model card, and Gemini can read its official thinking documentation after model
metadata confirms support. No key is sent to documentation endpoints. Unknown
metadata, including Azure deployment capabilities, leaves Default. Native request
mappings are covered by fixtures; live evidence in
`output/api-ollama-reasoning-20261026/verification.md` covers OpenAI High and
Ollama Off/On only. Smart reasoning and other providers' live inference remain
unqualified.
macOS discovery compares the installed ChatGPT bundled Codex with PATH versions;
CLI model bindings refresh on demand after 60 seconds without replacing runs.
This is a chat control/transport change, not a provider support or certification
promotion. Native packaging, live model quality and Smart reasoning remain outside
this change.

### Live new-tree follow-up

Browser reload restored OpenAI GPT-6 Luna High and Ollama qwen3.5:4b-q4_K_M On
without Settings Test. Actual native request metadata preserved those selections
through the tested runs. OpenAI completed with a finish receipt; Ollama produced
a saved three-node, 2,000-USD graph but entered repeated routine-confirmation
questions and was cancelled after one QA answer. Its parameter transport passed;
autonomous completion did not. Both saved graphs passed independent arithmetic
and structural checks. These are single local cases, with no certification,
native-platform or comparative-performance promotion. Evidence, first-attempt
interruption and UI limitations: `output/provider-vdt-reload-20261026/verification.md`.

The follow-up Ollama completion fix exposes the existing validation/calculation
schemas directly and tracks current-revision Gateway checks before finish.
Routine checks precede clarification; actual business questions and all
canonical finish/approval gates remain. This transport workflow does not change
canonical provider certification. Follow-up evidence:
`output/ollama-autonomous-completion-20261027/verification.md`.
Proposed construction questions receive one review on the same pinned local
model before publication, with at most one additional inference call; genuine
missing-fact questions and Gateway approvals remain intact.
The final synthetic qwen3.5:4b-q4_K_M / Off build completed with a real finish
receipt, zero operator answers and ten pinned native requests. The final On
attempt exceeded the 480-second first-turn limit. Reload/data checks and two
read-only native private-schema fixtures passed; missing input units, UI status
lag and recovery limits remain explicit in the evidence. This qualifies only the
tested local control flow and transport, with no certification-status change.

## Automatic connection lifecycle

The app verifies the saved subscription CLI and its selected chat-model binding
at startup, including Projects, and shares the result across VDT navigation.
Transient failures retry while visible; stale access is rechecked on window or
network return and VDT entry. Saved choices never count as verified authentication.
These are client lifecycle changes over the existing reviewed probes, with no
adapter, supported model, certification status or native-platform qualification
change. Canonical `release/provider-certification.json` remains unchanged.

## Skill Author local budget (2026-11-03)

Local creation/update preparation now waits up to 300 seconds, with elapsed time
and cancellation; remote API preparation remains 90 seconds. The two exact
Ollama author roles use native schema-constrained `/api/chat`, bounded 16K/32K
context and 7,000 output tokens. Complete-message fit and declared model context
are checked; source input is never trimmed to fit. Provider-default thinking is
preserved because the previous generic author path did not forward overrides.
Other local roles/backends and canonical certification remain unchanged.
See [local execution details](LOCAL_RUNNER.md#skill-author-waiting-and-ollama-budget-2026-11-03)
and the [task-specific evidence](implementation/SKILL_AUTHOR_LOCAL_TIMEOUT_2026-11-03.md).

## Skill Author CLI parsing check (2026-10-25)

Codex completion parsing now accepts a valid structured result before applying
fallback diagnostic heuristics. The previous substring check treated
`skill.author_draft` as an authentication failure because `author` contains
`auth`. Explicit terminal stream failures still reject the response; plain
authentication/quota diagnostics remain available when no structured result is
present. Regression checks cover both cases.

A live trusted-local Codex invocation prepared a 14,682-character draft from
`project_full_depth_universal_final_08` / `vdt_full_depth_universal_final_08`.
The host validated a 24-driver executable topology with unit `t`, no illustrative
numeric defaults and no original 1,000,000 root value. The draft was not
published. Evidence is under `output/playwright/skills-2026-10-25/`.
The CLI host default was used; its exact resolved model and input-source hash
were not captured. This is a task-specific functional check, not provider or
native-package certification.

## Smart preparation profile (2026-10-19, deterministic fixtures)

The registered read-only Smart task has real configured OpenAI-compatible,
Anthropic, Gemini, Azure, trusted-local Codex and manifest Ollama/LM Studio/vLLM
transport paths. Focused fixtures verify one request/invocation, no retry/fallback/
repair, protocol completion/tool/truncation rejection, byte/token/deadline caps,
selected identity and cancellation ownership. This does not qualify a live model,
packaged platform, cold latency or hard CLI isolation/cost ceiling. Other CLI
adapters are explicitly unavailable for this profile even though their general
manifests advertise the common task registry. Existing certification statuses and
release `NO-GO` remain authoritative.

The 2026-10-25 Smart binding correction excludes automatically refreshed Codex
catalog-file metadata. Config/executable/policy, selected model and credential
changes remain guarded. Smart preparation policy v4 requires at least two
components in every alternative; this is a structural gate, not live-model
semantic qualification or a provider certification change.

Installed Codex `0.146.0` help/features inspection (no inference) verified the
`exec --ignore-user-config`, `--ignore-rules`, `--strict-config`, read-only/schema
flags and effective disabled shell/unified-exec features. The removed
`apply_patch_freeform` flag is not evidence of disabled editing by itself; the
profile also uses the read-only sandbox, private workspace and tool-stream gate.
The selected top-level model is retained independently of ignored user config.
CLI's 2048-token prompt request is not a hard generation-token guarantee.

Policy keys were checked against the versioned [Codex schema](https://raw.githubusercontent.com/openai/codex/rust-v0.146.0/codex-rs/core/config.schema.json)
and [shell feature implementation](https://raw.githubusercontent.com/openai/codex/rust-v0.146.0/codex-rs/tools/src/tool_config.rs).
Live adversarial policy/performance qualification remains open.

## Experimental source-aware checks (2026-10-17)

The local session catalog now shares retained-file aggregation/input tools and may use explicitly enabled ephemeral OpenAI web research. Codex checkpoint framing now uses a private strict output schema and bounded correction. These code changes and task-specific live checks are not provider certification. Canonical `release/provider-certification.json` statuses and existing native isolation limitations remain authoritative. Record exact model, transport, source hash, task, completion state and timing for each live result; do not equate cancelled/failed attempts with successful runs.


Last reviewed against canonical metadata and the current working tree: **2026-09-14**. The certification file itself is dated **2026-06-22**. The 2026-08-26 agent-decision-v2 qualification attempts below did not pass and therefore do not promote provider certification.

Checkpoint-session live status last reviewed **2026-09-13**: Codex and Cursor opt-in harnesses reached `full_success` with a calculable tree; Claude checkpoint session remains **unverified** (`claude` CLI not installed on the maintainer machine). That asymmetry is not a qualification promotion — see [CLI checkpoint session canaries](#cli-checkpoint-session-canaries).

VDT Studio certifies subscription CLIs against reviewed manifest flags, structured-output contracts, and (where required) OS sandbox profiles. This document records tested versions, platform support, and explicit non-goals.

See also [Local Runner](LOCAL_RUNNER.md) for pairing and API details.

## Testing methodology

- **Unit / integration:** Fake executables under `packages/local-runner/src/server/fixtures/` and parser fixtures under `packages/model-bridge/src/subscription-cli/*/fixtures/`.
- **Playwright e2e:** Mocked `/api/ai/detect-clis` enrichment and local-runner pairing; no real CLI install required in CI.
- **Cross-platform CLI execution:** Subscription CLIs run from reviewed manifests with provider-owned auth, fixed args, fresh temp workspaces, filtered env and local schema validation. VDT does not depend on OS-specific sandbox wrappers for supported Local AI execution.
- **Maintainer live gate:** Optional real CLI probes behind `VDT_LIVE_*=1` env vars (never run in default CI).
- **Subscription model discovery:** Subscription adapters own provider-specific model-list commands. Codex uses `codex debug models`; Cursor Agent uses `cursor-agent models`. Settings displays only model IDs returned by the installed CLI. A missing command, missing auth, unsupported list operation, or timeout leaves only `auto` plus manual entry; VDT does not substitute a bundled suggestion catalog.
- **API-key model discovery:** Settings sends the current in-memory key and resolved provider configuration to the local server and requests `list_models`. OpenAI/OpenAI-compatible providers use `GET <baseUrl>/models`, Anthropic uses `GET <baseUrl>/v1/models` (or `<baseUrl>/models` when the base already ends in `/v1`), and Gemini uses `GET <baseUrl>/v1beta/models`. Responses are size/item bounded, redirects are disabled, keys are not returned to the browser, and only the current response populates the picker. An unsupported or failed list operation leaves manual entry available.
- **Codex service tier:** Codex CLI 0.128.0 rejects legacy `service_tier = "default"` config values. VDT-owned Codex runtime calls set `service_tier="fast"` through reviewed `-c` args so a stale user config does not block local AI execution.

Certification labels in manifests/registry reflect fake-backend + schema validation gates. Maintainer live verification dates are recorded per backend when run.

## UI request-readiness contract

Release labels such as `beta` and `alpha` describe reviewed adapter maturity; they do not prove that a provider can execute the user's next request. The agent composer derives a separate live readiness state from the selected CLI detection result:

- **Checking** (gray): detection has not completed or a rescan is active; requests are disabled.
- **Ready** (green): the executable is installed and the provider probe reports `ready`; requests may proceed.
- **Action required** (amber): the executable exists but authentication, version, rate limit, safety, availability or probe errors prevent a confirmed request; requests are disabled.
- **Not installed** (red): a completed scan explicitly reports `not_installed`; requests are disabled and Settings may show an install option.

Settings must not translate an unknown or in-progress detection into `not_installed`. The install grid is populated only from explicit completed `not_installed` results.

Model-list success is separate from request readiness. A green CLI readiness badge means the provider probe can execute a request; it does not authorize VDT to invent model availability. A model shown as **Live from CLI** or loaded from a BYOK provider came from that current provider response. When discovery is unavailable, the UI says so and permits manual entry without presenting catalog suggestions as verified.

Azure OpenAI is intentionally different: execution requires a deployment name, while the Azure model catalog reports base models rather than the resource's deployment names. Settings therefore keeps Deployment as a manual field and does not present base-model results as executable deployments.

## Backend status versus execution-profile qualification

The backend labels below describe the existing task/compatibility adapters.
They do not make the ADR-006 `external_cli_agent` profile available. Execution
profile qualification is a separate fail-closed capability record bound to the
exact engine adapter, backend, model policy, CLI and protocol versions,
tool-catalog hash, platform, test timestamp and evidence hash.

- `model_agent`: admitted structured bindings use the public Supervisor path.
  The cloud default requires explicit opt-in; trusted-local catalogs separately
  admit Ollama/LM Studio/vLLM models. The micro-CLI loop remains compatibility-only.
- `external_cli_agent`: no adapter currently has accepted `hard_verified`
  isolation evidence; the profile is unavailable in product UI/API.
- executable/auth/model readiness, a manifest `alpha`/`beta` label or a
  permission flag cannot substitute for profile qualification. Version,
  protocol or tool-catalog drift makes prior evidence unusable.
- there is no silent fallback to the compatibility loop, another backend or a
  new logical session after an execution binding is accepted.

Profile qualification additionally requires functional/recovery checks, the
negative shell/filesystem/Git/WebFetch/foreign-MCP/project-instruction/subagent
suite and the fixed Ore hauled benchmark: 3/3 cold successful runs no slower
than 420 seconds, followed by at least 20 warm runs with p95 no slower than 420
seconds. The approximately 180-second median is a stretch target, not a current
support or speed claim. No qualifying session benchmark was completed in this
review.

### Local Model Agent wiring (alpha)

Trusted-local web/desktop hosts admit immutable Ollama/LM Studio/vLLM Model Agent bindings from their fixed-endpoint server catalogs (up to 100 valid model IDs per backend, plus the equivalent untagged alias for an installed Ollama :latest model). Catalogs refresh at most once per ten seconds on binding requests, including after an empty catalog or installation. Hosted mode, production-build evaluation and VDT_LOCAL_MODEL_AGENT_ENABLED=false disable this admission. Browser Settings cannot provision bindings. Starts require an exact backend/model match and use the existing Supervisor/Gateway without a runner/API/default fallback. Native packaging, model quality and performance remain unqualified; provider certification is unchanged.

The model-facing catalog preserves Zod types, enums and required fields (nested cards bounded to three object levels, catalog below 35,000 characters). Local transports retain the immutable brief/catalog, the last confirmed reply and the new semantic-checkpoint delta, without sharing history across runs. Ollama uses native `/api/chat`, direct structured actions (`think=false`), model sampling defaults unless the binding overrides temperature, a 16,384-token context and native JSON-schema format. The Model Agent allows up to 4,096 predicted tokens for the compact JSON action, three tool calls and 512 characters of semantic state. Private thinking frames maintain stream liveness but are never parsed or executed as actions. The opening assistant message is capped at 500 characters; subsequent turns omit that duplicate prose, while questions and the verified final retain their dedicated actions. All tool cards are visible; read-only `tools.describe` retrieves full schemas for 1–6 selected public names. Native decoding includes introspection, finish and core structural/value/formula schemas upfront, then unlocks other tools after successful schema discovery; `vdt.create_draft` stays unavailable in continuation mode. Control calls, numeric-input batches and draft/topology/recipe seeding use singleton native batches, so returned IDs are observed before further mutations. Hidden tools cannot be admitted. The Gateway still checks arguments, provenance, scope and mutations.

Ollama responses stream with independent bounds: 300 seconds to the first valid frame, 60 seconds of stream inactivity, 480 seconds total and 1 MB of response bytes. Healthy generation may pass five minutes; missing completion, truncated output, malformed frames, inactivity and caller cancellation fail closed. Other local HTTP exchanges keep their 180-second limit. Endpoints remain manifest-owned loopback URLs with redirects disabled and no inherited cloud credentials. Every local turn receives `hostObservation`, a read-only current-revision view of up to 80 node rows and bounded calculation errors. It supplies confirmed IDs, formulas, zero values, a bounded explicit list of unpopulated inputs and a formula backlog, without authoring changes or replacing finish verification. Larger graphs are explicitly marked truncated. Project-tool results retain the lossless `project-tables-v1` transport projection; canonical Gateway payloads, hashes and receipts are unchanged. Models are installed only by an explicit user-authorized operation, never by the application automatically.

## Canonical release status

This table must match `release/provider-certification.json`, `packages/model-bridge/src/registry.ts`, and `packages/local-runner/src/server/manifests.ts` where a runner manifest exists. `pnpm certification:verify` fails on drift.

| Backend ID | Release status |
| --- | --- |
| `mock` | `supported` |
| `openai_compatible` | `supported` |
| `anthropic` | `supported` |
| `gemini_api` | `supported` |
| `azure_openai` | `supported` |
| `alibaba_coding_plan` | `beta` |
| `ollama` | `supported` |
| `lm_studio` | `supported` |
| `vllm` | `beta` |
| `cursor_subscription` | `beta` |
| `codex_subscription` | `alpha` |
| `claude_subscription` | `alpha` |
| `copilot_subscription` | `experimental` |
| `opencode_subscription` | `experimental` |
| `hermes_subscription` | `experimental` |
| `kiro_subscription` | `experimental` |
| `kimi_subscription` | `experimental` |
| `vibe_subscription` | `experimental` |
| `kilo_subscription` | `experimental` |
| `qwen_subscription` | `experimental` |
| `grok-build_subscription` | `experimental` |
| `pi_subscription` | `experimental` |
| `custom_cli` | `experimental` |

## Live environment variables

| Variable | Purpose |
| --- | --- |
| `VDT_LIVE_CURSOR=1` | Enable maintainer-only live Cursor CLI tests. Requires `agent` on PATH and an authenticated Cursor account. |
| `VDT_LIVE_CODEX=1` | Enable maintainer-only live Codex CLI tests (`codex.live.test.ts`). Requires `codex` on PATH and ChatGPT subscription sign-in. |
| `VDT_LIVE_CLAUDE=1` | Enable maintainer-only live Claude Code tests (`claude.live.test.ts`). Requires `claude` on PATH and Claude Pro sign-in. |
| `VDT_LIVE_COPILOT=1` | Enable maintainer-only GitHub Copilot CLI auth + tool-free executor tests. |

Run live probes from a normal developer terminal, not from a sandboxed CI container:

```bash
pnpm live:codex
pnpm live:cursor
pnpm live:copilot -- --connection-only
pnpm live:cli-session:codex
pnpm live:cli-session:cursor
pnpm live:cli-session:claude
```

For a cheaper auth/connection-only check on the compatibility adapters, append `-- --connection-only`.

`pnpm live:cli-session:*` is a separate opt-in Supervisor checkpoint harness (never default CI). Codex and Cursor have been demonstrated live; `pnpm live:cli-session:claude` is expected to fail fast on the maintainer machine.

## Cursor Agent (`cursor_subscription`)

| Field | Value |
| --- | --- |
| Executable aliases | `agent`, `cursor-agent`, `cursor` |
| Minimum version | `0.45.0` (`CURSOR_CLI_MIN_VERSION`) |
| Release status | **Beta** |
| Tested in CI | Fake backend + open-design-style ephemeral workspace executor tests; mocked e2e |
| Maintainer live verification | **2026-06-23:** version/auth/model-list probes passed on the maintainer machine. **2026-06-24:** Cursor was switched to the open-design-style adapter posture. **2026-08-26:** two real `agent-decision-v2` qualification attempts reached Cursor but produced no schema-valid terminal result (`BACKEND_PARSE_FAILED`), so the live gate remains open. |
| OS sandbox | Not required for Cursor in the current manifest. Cursor is constrained by a fresh VDT temp workspace rather than an OS-specific wrapper. |
| CLI tool mode | Cursor runs in `--mode ask` for direct schema-bound JSON responses. VDT does not claim all Cursor internals are disabled; certification depends on `ephemeralWorkspaceOnly`, reviewed args, no `--force`/`--yolo`, no repo cwd, no VDT MCP injection and no browser-supplied paths/env. |
| Platform matrix | **Beta:** macOS and Linux, with setup checks confirmed on the private Windows installed candidate below. Production Windows composer execution remains pending. |

The historical Mac live flag covers a development composer canary and
separate native Smart evidence. The private Windows installer at
`467b9b43a0c776e5728c02e04731527585d695ee` passed Cursor CLI authentication,
model listing and Settings **Test**. The normal composer had no matching
production binding and kept **Send** disabled.

A direct Windows Cursor CLI `2026.11.13-eacade1` diagnostic opened a print
session and resumed that same session using a private configuration with
sandboxing disabled. Cursor reported GPT-5.6 Sol 272K Low for the requested
`gpt-5.6-sol-low`. The resume used a fresh private workspace, and the probe
observed no tool calls. The Windows CLI refused
print mode when its native sandbox was enabled. This leaves installed
composer inference and enforceable Windows isolation open. The integration
continues on the official CLI path. See the
[release execution record](implementation/OPEN_ALPHA_EXECUTION_2026-11-13.md#ra-04-windows-cursor-cli-and-production-chat).

### Reviewed CLI flags (manifest static args)

```
--print
--output-format stream-json
--stream-partial-output
--mode ask
```

`--force` and `--yolo` are not allowed. `--trust` is not static; the runner enables it only when the installed CLI advertises `--trust` in `--help`, and only for the fresh owner-only temp workspace. Arbitrary trust paths remain forbidden. Dynamic spawn args: optional `--trust`, `--model`, `--workspace <temp>`. Prompt text is delivered through stdin, never argv.

`--stream-partial-output` remains enabled. A 2026-08-26 A/B agent-decision-v2 run produced `BACKEND_PARSE_FAILED` both with the flag (83,678 ms) and without it (91,657 ms), with zero schema-valid output bytes in both cases. Because removing the flag neither restored terminal result parsing nor reduced latency, and could not establish the required cancellation/diagnostics equivalence on a successful run, the reviewed manifest was left unchanged.

### Cursor External-profile canaries

`packages/model-bridge/src/agent-engines/` contains a default-off Cursor ACP
engine canary. It maps one persistent ACP logical session to the canonical
engine interface, streams completed messages/questions, supports cancellation
and same-session resume, and routes the server-created VDT MCP bridge through
`VdtToolGateway`. The trusted host factory must supply the private workspace;
the low-level transport currently proves only that cwd is an absolute non-root
path, not that it is empty or outside the repository. Model arguments do not
carry run/project/actor/revision authority.

This code is deterministic integration evidence only. No accepted adversarial
test proves that the shipped Cursor version cannot reach shell, filesystem,
Git, WebFetch, foreign MCP, project instructions or subagents. The capability
therefore reports `unverified`, stays default-off and is not promoted by the
Cursor backend's existing Beta label.

The same package also contains an experimental
`CursorResumeCheckpointEngine` / `CursorResumeCheckpointTransport`. It starts
one print-mode process for the initial segment, executes each returned
one-to-six-call `ActionBatch` sequentially through `VdtToolGateway`, and starts
the next process only at that durable checkpoint, a human pause or recovery.
Every later process uses `--resume` with the exact opaque session ID. The
adapter requires an exact server-probed CLI version, a stable private
environment ID, an empty non-repository workspace and a small environment
allowlist. API-key mode uses a private HOME root. The trusted-local subscription
canary keeps the authenticated user's Cursor home for auth and uses a separate
private CLI config. This config restricts the read boundary to the workspace
and denies file, shell, MCP and WebFetch permissions. The canary supplies
`--trust` only after verifying that the private workspace is empty. It fails
closed on session drift, unknown
stream protocol, workspace writes, credential output or any Cursor
`tool_call` other than native web search (which is recorded on the run).
It never uses `--force` or `--yolo`.

Each prompt illustrates the compact VDT action envelope and directs schema
lookup and file access through the Gateway. `tools.describe` supplies exact
argument schemas and enums, including driver relations. For a new calculated
tree with a known English or Russian
report language, the host formats the verified result and completes through
the existing final event. Model-authored finals use the exact verified receipt.
If a completed tool-clean stream contains an invalid envelope, one
same-session format retry may use the remaining segment deadline. Ambiguous
output, an invalid stream or a prohibited native tool blocks dispatch.

Cursor documents that print mode still has built-in write and bash tools.
These local negative tests are therefore boundary diagnostics, not proof that
the provider could not execute an unreported built-in capability. The
checkpoint adapter always reports `toolIsolation: unverified`, is default-off,
has no production/public binding and is not an automatic fallback from ACP or
the compatibility runtime. It requires its own credentialed adversarial hard-
isolation qualification before release.

Opt-in maintainer live smoke (`pnpm live:cli-session:cursor`) has since reached
harness `full_success` with a calculable haulage tree. That is a demonstration,
not qualification: `qualification.status` remains `unverified` and the binding
stays default-off. Claude is not in the same category — see
[CLI checkpoint session canaries](#cli-checkpoint-session-canaries).

Auth/version detection (web UI): `agent status --format json` when available; otherwise a minimal stdin-based `--print` connection probe. Probes time out after 5 seconds.

Cursor may report `status: authenticated` solely because token files exist while also returning `unable to fetch user details`. VDT treats that payload as `authentication_required`, not `ready`, because both protected generation and `agent models` reject the stale session. Settings then shows **Sign in to load models**. Its **Authenticate** action runs the reviewed manifest-owned `agent login` flow, waits for Cursor's one-time browser confirmation, verifies CLI access and automatically rescans; merely signing into the normal Cursor dashboard does not complete this CLI exchange.

Model discovery: `cursor-agent models`, parsed from JSON or line/table output.

### Not supported in the public product profile

- `--yolo`, broad/persistent trust, or user-selected trust paths
- qualified Cursor External execution (both ACP and checkpoint/resume canaries
  above are default-off and unverified)
- user- or model-supplied MCP server configuration (the canary accepts only the
  server-created per-run VDT Gateway bridge)
- Arbitrary user-supplied executable paths or argument overrides

### Current beta boundary

The current public compatibility adapter delegates each bounded provider
decision to the installed Cursor CLI in a fresh temp workspace; it does not
preserve one cognitive session for the whole VDT run. This avoids
repository-cwd coupling but remains a weaker boundary than hard isolation. Do
not promote either the backend or the distinct External profile without their
respective live, functional, recovery, security and benchmark gates.

## Codex CLI (`codex_subscription`)

| Field | Value |
| --- | --- |
| Executable | `codex` |
| Minimum version | `0.20.0` (`CODEX_CLI_MIN_VERSION`) |
| Release status | **Alpha** |
| Tested in CI | Fake backend (`fake-codex.cjs`) + adapter/parser fixtures; mocked e2e |
| Maintainer live verification | **2026-08-26:** a real `agent-decision-v2` qualification attempt reached Codex CLI but returned `SCHEMA_INVALID` after 91,444 ms with zero schema-valid output bytes. Three-run certification remains pending. |
| Auth modes | Codex CLI reports ChatGPT, API key or unconfirmed authentication. Login alone does not establish plan coverage, billing or remaining allowance. |
| OS sandbox | Codex CLI `--sandbox workspace-write` in a fresh temp cwd; no VDT OS-specific wrapper |
| Platform matrix | **Alpha:** macOS, Linux, Windows when `codex` is on PATH and certified manifest flags apply; not supported until maintainer live and security gates pass |

### Reviewed CLI flags (manifest static args)

```
exec
--ephemeral
--json
--color never
--skip-git-repo-check
--ignore-rules
--sandbox workspace-write
-c sandbox_workspace_write.network_access=true
-c service_tier="fast"
```

Dynamic spawn args (adapter): `-C <temp>`, optional `--model <selected-model>`, `--output-schema`, `--output-last-message`. When the user leaves the model on `auto`, VDT omits `--model` and lets the installed Codex CLI select its current provider-owned default. The `--output-schema` file is generated from VDT's registered schema as an OpenAI-compatible strict response schema: every object is closed with `additionalProperties:false`, including nested array items such as `nodes[]`.

Auth/version detection (web UI): `codex login status --json` when available; otherwise a minimal `exec` connection probe returning `connection-test-v1`. Probes time out after 5 seconds.

Runtime auth isolation: VDT creates a writable per-run `CODEX_HOME` inside the temp execution cwd and copies only `auth.json`, `installation_id`, and `models_cache.json` when present. This keeps ChatGPT subscription auth available while preventing VDT runs from mutating the user's real `~/.codex` session, state, skills, or rule files.

Model discovery: `codex debug models`, parsed from JSON, JSONL or table output. If a legacy `service_tier = "default"` config blocks the command, VDT retries discovery with `-c service_tier="fast"`. VDT returns IDs the selected installed Codex CLI marks visible and omits records whose CLI-owned metadata says `visibility: "hide"`; there is no VDT-maintained model-name allowlist. Detection, readiness, model discovery, default compatibility execution and detected External binding wiring use the same executable selection policy: newest recognizable Codex version already on safe absolute `PATH`, stable over same-core prerelease, and `PATH` order for equivalent versions. Other providers keep their existing alias/`PATH` policy; trusted executor overrides remain explicit host authority. See [Local Runner](LOCAL_RUNNER.md) for candidate/probe bounds. Execution remains authoritative if the CLI later rejects a selected ID.

Model availability can differ between installed CLI versions even for the same signed-in account. A successful catalog refresh does not prove that every advertised model can execute VDT requests, and selecting a newer installed CLI does not promote provider certification. VDT does not download or update a CLI to populate the picker.

Codex raw model-catalog output is bounded to 2 MiB per output stream with a ten-second command timeout. The catalog includes provider instruction text as well as model metadata; the previous 512 KiB limit could reject a valid current catalog before parsing. Only parsed model IDs populate Settings. Oversized output still fails discovery rather than creating unbounded buffers, and other CLI catalog limits are unchanged.

### Limitations

- No repo cwd, MCP, or project instructions are passed to Codex; the working directory is always a fresh VDT temp directory
- Structured output is validated locally against registered Zod/JSON schemas
- VDT Studio does not read Codex credential or token files

### Not supported

- Arbitrary `--sandbox` overrides or user-supplied args
- API-key billing mode from VDT Studio settings (subscription auth only)
- MCP or tool execution from VDT tasks

A typed `codex exec`/`exec resume` checkpoint protocol canary now exists in
`packages/model-bridge`. It pins the opaque thread ID, supplies only one
required `vdt_gateway` MCP configuration, keeps prompt/checkpoint bytes on
stdin and rejects reported shell/file/foreign-MCP activity. Native web search
is allowed and recorded. The canary has
no default process runner: its public engine ports always return
`EXTERNAL_ENGINE_NOT_QUALIFIED`, and deterministic fake-CLI diagnostics are
the only enabled execution path. This does not change the Alpha compatibility
adapter or expose an External binding.

The canary is not live-qualified. Opt-in maintainer live smoke
(`pnpm live:cli-session:codex`) has since reached harness `full_success` with a
calculable haulage tree. Functional demonstration is not isolation
qualification: `qualification.status` remains `unverified` and the binding stays
default-off. For separate Claude saved-tree evidence see
[CLI checkpoint session canaries](#cli-checkpoint-session-canaries).

Codex still has a built-in command execution
surface even under its read-only sandbox, reported stream events cannot prove
absence of unreported activity, private subscription-auth seeding is not
implemented, and exact-version MCP/resume output has not passed recovery or
adversarial tests. The reviewed protocol surface follows the official
[Codex CLI reference](https://developers.openai.com/codex/cli/reference) and
[Codex MCP configuration](https://developers.openai.com/codex/mcp); neither is
a hard-isolation guarantee.

### Native web search

Codex models expose native web search on the `exec` JSONL session path even
when VDT does not pass `--search` and does pass `--ignore-user-config`. Config
toggles such as `-c tools.web_search=false` do not suppress it. `--search` is
used only to force search on when `options.researchMode` is `on`; it is not a
way to turn search off. `--no-search` is not a valid Codex flag.

Stream `item.type=web_search` is recorded on the run (count and query text
when present) and is not a security-boundary breach. Shell
(`command_execution`), file changes, collaboration tools, and MCP tool calls
remain forbidden. Native results bypass `research.search_web`, so they carry
no auditable citations; values must be written as `default_assumption` with
`valueSource.sourceTier=native_web_search`.

## Claude Code (`claude_subscription`)

| Field | Value |
| --- | --- |
| Executable | `claude` |
| Minimum version | `1.0.0` (`CLAUDE_CLI_MIN_VERSION`) |
| Release status | **Alpha** |
| Tested in CI | Fake backend (`fake-claude.cjs`) + adapter/parser fixtures; mocked e2e |
| Maintainer live verification | Date TBD — run `VDT_LIVE_CLAUDE=1 pnpm vitest run packages/local-runner/src/server/claude.live.test.ts` on a Claude-Pro-signed-in machine |
| Auth modes | Claude subscription login. Claude Code 2.1.323 also supports Enterprise via `claude auth login --claudeai --sso`. |
| OS sandbox | Not required in manifest — tools disabled via CLI flags |
| Platform matrix | **Alpha:** macOS, Linux, Windows when `claude` is on PATH; not supported until maintainer live and security gates pass |

### Reviewed CLI flags (manifest static args)

```
-p
--output-format json
--no-session-persistence
--tools ""
--disallowedTools *
--strict-mcp-config
```

Dynamic spawn args (adapter): `--model`, `--json-schema`, task prompt text.

Auth/version detection (web UI): `claude auth status --json` when available; otherwise a minimal `-p` connection probe returning `connection-test-v1`. Probes time out after 5 seconds.

### Limitations

- All tools disabled; no MCP; no persistent sessions
- Only the bounded task prompt and schema are sent to Claude Code
- Local schema validation is authoritative

The compatibility adapter and the opt-in Claude checkpoint engine have
different contracts. The latter runs with `--tools ""`, `--permission-mode
dontAsk`, `--no-chrome` and verbose stream JSON. It resumes the exact
previous session ID. VDT validates each turn before dispatching a domain
operation through the Gateway. See [CLI checkpoint session canaries](#cli-checkpoint-session-canaries)
for the separate qualification state.

### Not supported

- Tool use, MCP servers, session persistence, or `--allowedTools` overrides from VDT Studio
- Arbitrary user-supplied executable paths or argument overrides
- Treating Claude checkpoint session as validated, qualified, or CI-required

## CLI checkpoint session canaries

These Supervisor bindings (`codex_session_canary`, `cursor_session_canary`,
`claude_session_canary`) are default-off trusted-local canaries. They are **not**
an External-profile qualification record. This section does **not** change
`qualification.status` (`unverified`) or `enabled` defaults.

| Binding | CLI on PATH | Maintainer live as of 2026-09-13 |
| --- | --- | --- |
| `codex_session_canary` | `codex` | Demonstrated: opt-in harness reached `full_success` with a calculable haulage tree. Qualification remains `unverified`. |
| `cursor_session_canary` | `cursor-agent` / `agent` | Demonstrated: opt-in harness reached `full_success` with a calculable haulage tree. Qualification remains `unverified`. |
| `claude_session_canary` | `claude` | **Unverified.** Requires the `claude` CLI on PATH. Not validated on the maintainer machine as of 2026-09-13. No live run. Fake-runner unit tests only. |

The table is a historical September snapshot. The December Enterprise
check above adds evidence for saved-tree edits using the real Claude CLI.
Full construction, isolation and recovery qualification remain open.

Registration (`register*SessionCanary` in the agent-runs runtime) returns
`"absent"` when `detectSubscriptionCli` does not find the executable. For Claude
that `"absent"` outcome is **expected** on hosts without the CLI; the binding is
omitted from `GET /api/agent/runs`. The live harness
(`pnpm live:cli-session:claude`) then exits **2** with
`Claude CLI not detected; see docs/provider-compatibility.md`.

Admission onto the Supervisor path still requires
`allowUnqualifiedExternalCanary`, exactly as for Codex and Cursor. Claude is in
`ADMITTED_CLI_SESSION_CANARIES` so the wiring exists; that is not a
qualification claim and is not a CI live gate.

### Packaged Cursor checkpoint admission — qualification pending

The packaged Supervisor can register separate Grok bindings from a single
native bootstrap. Each requires a release-pinned isolation runner and its
own accepted platform evidence. The evidence records the exact vendor catalog
label separately from the CLI initialization label. Each segment must report the selected model ID or its
verified initialization label. The qualified `grok-4.7-xhigh` binding also
accepts its separately reviewed catalog label, `Grok 4.7 Extra High`, with
equivalent runs of ASCII spaces between words. It checks this identity at
both open and resume. The runner uses private session state
and the VDT Gateway. Reported native tool activity, including native WebSearch,
stops this profile. Usage, retry and connection stream records are ignored after their fields and
session identity are checked. Provider interactions still stop the run.
The development canary remains separately gated. On 17 November 2026, a
private Developer ID signed Apple Silicon package and a private Windows
x64 candidate both saved and reopened calculable trees on the exact
`grok-4.7-low` and `grok-4.7-xhigh` bindings. Both used standalone web
`f0cd622`. The Windows candidate used the verified `08966a5` NSIS native
baseline in the Windows 11 ARM64 guest. The public bootstrap manifest
has no accepted entry.

### Claude checkpoint session — unverified

The December host check used Claude Code 2.1.323, a trusted signed-in home
and the automatic model binding. The transport uses the trusted home for
normal CLI configuration discovery. Without a trusted home, it sets
`CLAUDE_CONFIG_DIR` to private state. Every resumed segment must report
the original session ID and the private working directory. A successful
`auth status` alone does not prove a working model connection.

After initialization and before the terminal result, the parser ignores
same-session `system/thinking_tokens`, `system/commands_changed` and
unsubtyped `rate_limit_event` notifications. Their contents are never used
as commands, authority or a model response. Unknown events, duplicate
initialization, foreign session IDs and assistant tool calls remain errors.
A successful terminal result and a valid VDT checkpoint turn are required.

The probe covers synthetic edits on the development host. Full platform,
recovery and adversarial qualification, required CI and provider promotion
are separate decisions. There is no automatic backend or profile fallback.

## Alibaba Cloud Coding Plan (`openai_compatible` / BYOK preset)

| Field | Value |
| --- | --- |
| Preset id | `alibaba-coding-plan` |
| Protocol | OpenAI-compatible (`openai_compatible` provider) |
| Base URL | `https://coding.dashscope.aliyuncs.com/v1` |
| Default model | `qwen3-coder-plus` |
| Credential mode | Encrypted local API key, restored across sessions (plaintext excluded from localStorage and export; see ADR-007) |
| Release status | **Beta** |
| Tested in CI | Catalog/resolver unit tests; mocked BYOK connection e2e |
| Maintainer live verification | Pending — optional maintainer gate with a real Coding Plan key |

### Configuration

Select **BYOK → OpenAI → Gateway preset: Alibaba Cloud Coding Plan (Beta)** in Settings. Enter a Coding Plan API key; it is retained encrypted on this device until replaced or removed in Settings. Connection tests and model discovery route through `/api/ai/generate-vdt` with `providerId: openai_compatible` and the DashScope coding base URL.

`inferGatewayPresetId` recognizes `coding.dashscope` and `coding-intl.dashscope` URLs and maps them to `alibaba-coding-plan`.

### Limitations

- Beta preset — the model picker uses the gateway's live `/models` response when available; if the Coding Plan endpoint does not expose that operation, enter the documented model ID manually
- No separate Qwen agent or local-runner backend; OpenAI-compatible HTTP only
- Usage and limits are managed by Alibaba Cloud and the user's Coding Plan policy (no numeric quota surfaced in VDT Studio)
- Structured VDT output is validated locally after the provider response

### Not supported

- Including API keys in ordinary preferences or project exports; encrypted local retention is described in [ADR-007](adr/ADR-007-encrypted-browser-api-keys.md)
- Silent fallback to mock or another provider when the DashScope endpoint fails
- Arbitrary base URL overrides without explicit user customization in BYOK settings

## GitHub Copilot CLI (`copilot_subscription`)

| Field | Value |
| --- | --- |
| Executable | `copilot` |
| Transport | ACP over stdio: `--acp --stdio` |
| Release status | **Experimental** |
| Protocol/model check | Initialize and open an ACP session, then discover/select the exact model through ACP |
| Tests | Shared ACP process/session/cancellation fixtures and `fake-copilot.cjs` executor integration |
| Last host check (2026-11-01) | CLI `1.0.74` installed; ACP session requires sign-in; live inference not verified |
| Account | Official Copilot CLI sign-in; GitHub plan and organization policy apply |
| Tool boundary | Empty `--available-tools`, built-in MCP and custom instructions disabled; native tool/permission activity rejected |
| Native qualification | OS isolation, background cleanup and supported-platform qualification remain unverified |

The preset uses `--available-tools=`, `--disable-builtin-mcps`,
`--no-custom-instructions` and `--no-auto-update` with ACP. The shared runtime
handles sessions, model selection, structured responses and cancellation. There
is one Copilot transport; no headless JSONL parser or adapter is retained.
See [Harness connections](HARNESS_CONNECTIONS.md) for the shared contract.

The generic `vdt.fill_input_values_batch` fills 1–8 existing unpopulated non-calculated input leaves in one atomic mutation with a finite number, explicit user/default provenance and a source note. User values require the same trusted quote/answer grounding as single writes. Unknown IDs, duplicate writes, computed/root nodes, non-leaf nodes, ungrounded user values and invalid arguments reject the whole batch. It cannot add nodes, change formulas or bypass mutation approval, scoped `deepen_node` checks, revision fencing or finish verification. Single/batch driver additions reject collisions in their normalized IDs instead of silently suffixing a copied input ID; distinct quantities require explicit unique IDs.

Local native tool availability is grounded in the current server observation: value/formula writes are withheld while a new placeholder still needs real structure. Existing-target arguments use current node-ID enums only when the graph view is complete; truncated views are not treated as exhaustive. `vdt.fill_input_values_batch` is restricted to currently unpopulated leaves and becomes unavailable when none remain, preventing repeated successful refill operations. Intentional corrections use `vdt.update_node`. The Gateway continues to validate every call against the actual fenced revision. A server-derived finish requirement rejects `ROOT_NOT_DERIVED` for a new tree represented by a standalone constant or root without driver references.

For new-tree construction, native eligibility follows read-only server diagnostics: the placeholder requires structure before value/formula updates; bootstrap tools are withheld after structure exists; standalone validation/calculation and finish are withheld until validation succeeds and the root has a finite result derived from real drivers. Every mutation still validates normally and diagnostics remain in `hostObservation` throughout construction. Existing-tree review is not forced through this construction sequence. This limits empty-root checking loops without choosing a domain, recipe, formula or estimate for the model. The native system prompt is compact; non-core catalog cards preserve names/purposes with full schemas available through introspection.

The native local transport retains bounded read evidence across semantic deltas: confirmed tool argument schemas, discovered skill IDs/titles and the latest bounded skill excerpt. Rendered `confirmedKnowledge` is capped at 10,000 characters with omissions/truncation explicit; it is isolated per provider/run and does not write graph state, select skills or alter canonical receipts. Only successful/replayed, admitted Gateway results can populate it. Skill discovery/read/compile and schema introspection run in singleton native batches so dependent IDs can be observed before use. This prevents forgetting exact schemas and skill IDs after an unrelated tool result; restart auto-resume and cross-process hydration remain unqualified.

Native local response schemas namespace opaque turn/message/batch IDs by the server exchange ID. Call arrays use positional tuple schemas with a distinct stable externalCallId per exchange/position, preventing a small model from reusing a prior call ID for changed arguments. Exact-exchange retry IDs remain stable. Tool names, graph IDs, formulas, estimates and other business arguments remain model-authored and pass the unchanged Gateway authority/revision/idempotency checks. A live native format probe confirmed tuple-position ID constraints on Ollama.

Native Ollama new-tree construction requires a confirmed model-selected skill read. Structural batches use at most four nodes under one model-selected parent when the current graph is fully visible; the native schema enforces sibling scope. Calculation-assumption notes are retained in a bounded read-only observation. These constraints do not establish model quality, business completeness or release qualification.

For a fully visible new-tree input set, native Ollama numeric batches use a values object keyed by model-selected input IDs from one bounded page (up to eight keys). This prevents repeated targets in a generated batch. A pure wire decoder restores the canonical values array in stable ID order before engine/Gateway validation; it preserves every selected target, value, provenance and note, performs no arithmetic and changes no formulas. Other tools, existing-tree/partial-view fallbacks, canonical API arguments, receipts and approval/scope/revision checks retain their contracts.

The experimental local Model Agent can explicitly select `skill.seed_topology` after reading a skill with a complete `vdt-topology` block. The canonical English artifact owns the declarative formulas; the host does not select a domain or skill from keywords. The actor selects the skill and each illustrative reference estimate with `defaults:{inputId:true}`. Defaults require `continueWithAssumptions=true`, remain editable `default_assumption` values, and are never user facts or verified benchmarks. Unselected inputs stay unknown. The tool accepts only a blank root with a matching unit/period, validates bounded IDs, parents, formula references/cycles and root dependency coverage, and proposes one atomic mutation through the existing approval/CAS pipeline. Its skill-defined depth exception never bypasses selected-node decomposition scope. Existing work cannot be overwritten.

`mining.load_and_haul` supplies an annual joint excavation/truck-haulage topology: both fleet counts, separate annual repair/shift/unplanned losses, bucket loading productivity, payload-dependent loading time, loaded and empty travel over one route, dumping/positioning/queue time, and the minimum of both capacities. It is a steady-state draft model with continuous equivalent bucket loading, not dispatch simulation. Its numeric reference values are illustrative estimates accepted explicitly by the actor. Site fleet counts, distance, both speeds and truck planned repair have no reference defaults. Formula and sensitivity unit tests do not certify arbitrary model-authored trees or production readiness.

Native transport retains all tool names/purposes and the immutable catalog hash while avoiding a second textual copy of schemas already enforced by `format`. Original literal quantities are sent once in the current observation. The semantic checkpoint allows 512 characters. Construction search asks for 3–6 candidates; additional unread discovered skills can be read before building so the actor can cover a broader process scope. Complete topology/default choices are constrained to successful public skill-read evidence; generic builder tools remain available. Canonical tool arguments, provenance, receipts, approval and scope authority are unchanged.

When the original structured brief already specifies KPI, unit and period, new-tree library discovery/read precedes questions, including the initial turn. Missing core metric definitions can still be clarified immediately. This prevents delegating internal library/tool selection to the user; essential clarification remains available after reading relevant guidance. Final source-quote diagnostics expose equal-value candidates with units as hints, and explicitly preserve the assumption status of numbers labelled as estimates in the brief.

A 2026-10-17 local `qwen3.5:4b-q4_K_M` run completed one fresh 35-node library-backed excavation/haulage tree with a verified finish receipt and no operator formula/value edits. A separate composer smoke resolved the same model's server-managed binding and was cancelled before mutation. This is narrow live evidence, not a provider status promotion or a performance qualification; see [the complete evidence boundary](AI_HARNESS.md#local-library-completion-evidence-2026-10-17).

The direct OpenAI Model Agent has one successful fresh `gpt-6-luna` library-backed excavation/haulage construction on 2026-10-17: 35 finite nodes, 10 model turns, 31 successful tool operations and 145.436 seconds, with a verified finish receipt and no operator formula/value edits. The session uses explicit short-lived key/model admission and corrected reasoning-model parameters/schema/context transport. Earlier failed API attempts are retained separately. This does not promote the canonical provider status, qualify other API gateways, establish a cross-model speed ranking or certify CLI support for a same-named model; see [evidence](AI_HARNESS.md#openai-api-model-agent-evidence-2026-10-17).
