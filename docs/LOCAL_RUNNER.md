# Local Runner

## Review transports and Apple identity

Admitted Claude Code and Codex checkpoint paths can open an isolated review
session with no Gateway tools. Local providers stay on the selected route.
The Apple preview exposes the actual model name when available. Bounded
profiles cover 4,096 and 8,192 tokens, subject to the capability probe.
The OS selects the variant. The smaller context has fixture evidence only. Automated review on the tested Apple model failed the paired formula checks and remains experimental.
[Apple transport](implementation/APPLE_FOUNDATION_MODELS_TRANSPORT_2026-11-25.md).

## Preparing a chat CLI

In the packaged macOS arm64 or Windows x64 app, choose an authenticated
Claude Code or Codex model. The trusted development route uses
`VDT_CLI_SESSION_CANARY_ENABLED=true`. After hydration and exact
binding discovery the client waits 200 ms for picker changes to settle.
It posts `{"bindingId":"…"}` to `/api/agent/bindings/warm`. The server
accepts local same-origin JSON up to 512 bytes. A null ID releases
the standby. A successful prestart runs no inference and tests no quota.
An edit waits up to 650 ms for an unfinished handshake before using the
usual cold route. A failed dispatched turn is never silently resubmitted.

Set `VDT_CLI_WARM_ENABLED=false` before starting the host to disable
preparation, or `VDT_CLI_QUICK_EDITS=false` to retain warm processes and
exercise the full checkpoint loop. These flags never enable production
bindings. Suggested KPI, arbitrary commands and API-key routes are outside
this pool. See [ADR-017](adr/ADR-017-prestarted-cli-sessions.md).

If a standard Windows user cannot create private links, a Codex checkout
can use a fresh process for an ordinary edit. Independent Codex review
still requires a private profile. An unavailable review stops the write.
Choose another connection supporting review or use explicit manual editing.

## Third-party model servers

The host restricts the reviewed local HTTP compatibility adapters to
manifest-owned loopback endpoints and excludes cloud model aliases and redirects.
Settings identifies offline configuration as unverified for these adapters.
Verified Local admission requires a host-owned transport and a model revision
pin. The production runner has no such HTTP transport at this stage.
See [ADR-016](adr/ADR-016-host-execution-admission.md).

### Ollama timing diagnostics

The saved-tree proposal for one to three existing inputs uses the admitted
Ollama model, its existing reasoning policy and the standard context budget.
Fixed, implicit Ollama starts combine binding selection and admission in one
request. The server retains authority over the model and reasoning setting.
For an isolated
measurement set `VDT_LOCAL_MODEL_TIMING=1` on the server. Each completed
stream emits one `vdt.local.timing` record with the stage, elapsed milliseconds,
provider totals for loading, prompt evaluation and generation, token counts,
window, prediction limit and schema size. Missing provider metrics are null.
These records contain no excerpts, prompts, credentials or response text.
Transport failures may have no record. No queue duration is inferred from
the remainder. The editor records User Timing entries under `vdt.agent.`
for `submit`, `catalog-request`, `catalog-response`, `admission-request`,
`admission-response`, `start-post`, `start-response` and `first-saved-update`.
Skipped requests have no marks. Measure browser rendering separately.

## Smart response requirements (2026-11-11)

Smart API, CLI, paired and local-model execution receives the same host-derived
response contract and schema before inference. Admission regenerates those
requirements; caller overrides are rejected. Cancellation/cleanup ownership,
one-call generation and existing size/deadline bounds remain. See
[the repair contract](implementation/AI_RESPONSE_CONTRACT_2026-11-11.md).
Ordinary Cursor `agent_decision` v2 completions now request canonical nested
objects/arrays instead of JSON encoded inside `argsJson`/`callsJson` strings.
Both response representations remain readable for compatibility; Codex's strict
schema path and Smart's separate task schema are unchanged.
A single valid tool call received inside the v2 batch envelope is executed
as a canonical single call. CLI batch schemas, validation of actual tool
arguments and approval rules retain their existing bounds.

## Skill Author waiting and Ollama budget (2026-11-03)

Tree-to-skill creation/update preparation allows 300 seconds for local execution
and 90 seconds for remote APIs. The interface shows elapsed time and keeps
cancellation available. These budgets do not change chat or Suggested KPI limits.

Exactly the Ollama `vdt_skill_author` / `vdt_skill_update_author` roles, with their
expected output contracts, use native `/api/chat` and the registered
`agent-decision-v2` schema. Full serialized-message bytes plus 7,000 output tokens
and 2,048 framing reserve select a 16,384- or 32,768-token context; larger input
fails before inference. A bounded `/api/show` rejects smaller declared model
capacity. Both URLs remain manifest-owned, redirects stay disabled, and no
source content is trimmed. Truncated, incomplete, empty or native-tool-bearing
responses fail before the existing schema/semantic checks.

Thinking is omitted to preserve the author transport's effective provider
default. Explicit author reasoning forwarding remains unqualified; the old
generic path also omitted it. Other tasks and backends keep their existing
transport. See the [execution evidence](implementation/SKILL_AUTHOR_LOCAL_TIMEOUT_2026-11-03.md)
and Ollama's primary [chat](https://docs.ollama.com/api/chat) and
[thinking](https://docs.ollama.com/capabilities/thinking) contracts.
Task-specific local checks do not promote canonical provider certification or
establish native-package/release qualification.

## Local harness integration (2026-11-02)

Thirteen current harnesses and saved ACP/VDT JSONL profiles share the local runner task contracts. Pi uses the common session port through its native RPC. Suggested KPI carries its independent model and modelReasoning choice, including explicit false for Off, through admission and completion. /v1/harnesses is a paired, Origin-guarded settings operation; generation still accepts only saved backend/model/task IDs. Smart metadata accepts registered harness backend IDs, while Codex retains its private adapter policy. See [Harness connections](HARNESS_CONNECTIONS.md).

Paired model discovery uses authenticated `GET /v1/backends/:id/models` and the
existing `listRuntimeModels` implementation without inference. Smart reasoning
metadata reuses `POST /v1/smart-execution` for current harnesses and the
manifest-owned Ollama, LM Studio and vLLM backends. It accepts backend/model
selection, never a caller-provided provider URL. Browser requests validate the
selected loopback runner before sending its pairing token and reject redirects.

Native Smart CLI invocations on macOS and Linux own a detached process group.
When the CLI leader exits, the runner signals that same group before removing
the request directory. This also releases helpers that survive a successful
completion. The Windows process lifecycle stays platform-specific.

## Agent testing scope

The October 26–27 revenue checks below are guided workflow diagnostics: their
user prompt supplied the formula and execution sequence. Reload/native parameter
evidence remains valid, but it does not establish independent business reasoning.
[Agent Evaluation](AGENT_EVALUATION.md) defines natural requests and separate
private criteria for API, CLI and local models. Its offline commands do not
start a provider or server; live acceptance with those requests remains unrun.

## Composer model and reasoning controls

The chat model button shows the model name and readiness dot. It opens a summary
with the current model and reasoning controls. Selecting the model name in the
summary opens the model list. Status text remains in tooltip/accessibility metadata.
Reasoning uses a discrete horizontal slider with ticks, the selected level and a
provider-default reset. Positions include only the selected model’s admitted
metadata, in ascending effort order. API and local catalogs load when the model
list opens through the same provider routes used by Settings. Azure requires a manual
deployment name. API credentials are scoped to the configured endpoint and are
not stored in a catalog key or diagnostics. Older responses are ignored after
provider, endpoint, credential or menu-lifecycle changes.
Codex's optional `listModelOptions` probe reads supported reasoning levels from
the same bounded `debug models` response as model discovery. Existing string-ID
lists and other adapters retain their contract. Only whitelisted model metadata
is retained; instructions/hidden models are omitted.

The trusted chat host admits an immutable binding per validated model/effort pair for Codex and Claude Code.
The browser selects that ID, with no executable/argument/config authority. The
Codex one-shot transport passes `-c model_reasoning_effort="<effort>"` on open
and resume. The warm app-server pins the matching thread and turn effort.
Claude Code uses the model’s SDK-advertised effort levels and passes `--effort`
on open and resume. Default omits the effort flag. The client persists model/effort selection and requires an
exact binding. These controls apply to new chat runs and remain locked for active
or paused runs. Ultra enables native delegation and is excluded from this
Gateway-only profile. API/local preferences are keyed separately by provider,
endpoint and model/deployment, and preserve explicit false/zero values. API
admission validates metadata or official documentation before pinning native
effort/thinking configuration. Ollama Default omits `think`; explicit boolean or
named values pass through every turn. Local output limits allow up to 32,768
tokens; an unconfigured Ollama chat uses 4,096 for explicit Off and 8,192 for
Default/On/named thinking. This does not download models or start a model server.
Smart reasoning and native pipe contracts are unchanged; provider/native
qualification remains separate.

For an existing Enterprise account on Claude Code 2.1.323, start
`claude auth login --claudeai --sso` in the host user's terminal and complete
the browser flow. Verify the login with a test run through the selected
Claude binding. The host retains the CLI profile. The VDT checkpoint parser
requires the same session ID on interleaved informational events.
On resume, Claude can correct a completed response that mixed a control
call such as `skill.select` with another call. The host checks the entire
stream first, discards the rejected batch and requests one correction in
the same session with the same tools. The corrected turn passes through
the normal checks. An ambiguous dispatch, an unsafe stream or an initial
turn cannot trigger this correction.
See [Claude checkpoint behavior](provider-compatibility.md#claude-checkpoint-session--unverified).

Both one-shot and warm Claude checkpoints disable native tools, hooks,
slash commands and inherited MCP servers. The Codex reviewer checks
`login status` for a ChatGPT login in its private home before receiving
the evidence. This confirms the sign-in method only. It then makes one
`exec --ephemeral` call with `web_search="disabled"` and ignores user
configuration, project instructions and rules. An unexpected search event
or invalid response stops the review. There is no format retry or thread
resume. Ordinary chat keeps its durable threads and research policy.

Native Ollama new-tree runs expose validation/calculation/hierarchy checks
directly when calculable and execute them before asking questions or requesting
finish. Current-revision Gateway results prevent redundant checks; edits, new
intent or reconciliation invalidate that progress. Routine tool execution needs
no user confirmation. Real business clarification remains available after the
checks, and only a verified finish receipt permits final. No server/model start,
download, endpoint or credential authority changes. See
[the completion workflow](AI_HARNESS.md#ollama-completion-workflow-2026-10-27).
A proposed construction or saved-workspace question gets one review on the
same pinned native model before publication. Real missing-fact questions remain
available. The direct web Model Agent may also regenerate one invalid native
turn envelope. The canonical action and Gateway checks still govern execution.
The final local revenue case completed with explicit Off; its selected model and
think:false survived reload and every native turn. The final On attempt reached
the 480-second first-turn deadline. These are separate outcomes; no automatic
reasoning fallback, arbitrary-model success or restart recovery is implied.

A root-mounted API/local connection controller checks saved model access after
settings/key hydration, refreshes visible connections and ignores stale source or
credential results. It does not run generation. Azure access cannot be confirmed
from model metadata; its deployment is checked at chat start. Local model catalogs
do not wait for unrelated CLI binding discovery.

## Automatic app connection checks

When subscription-CLI mode is saved, the app starts a targeted detection/auth/model
check after settings hydration, including on Projects and direct VDT links. It
also checks the selected model's server-owned chat binding before the composer
reports **Chat ready**. This uses the existing trusted development or desktop
bridge; it does not run Settings Test, sign in, start a model conversation or
accept an executable from browser storage. Selection remains durable and live
readiness remains session-only. Settings still performs full catalog discovery
after a targeted startup check.

The Codex status summary distinguishes ChatGPT, API key and unknown sign-in
methods when the CLI supplies that information. It never echoes account details.
A ready probe alone cannot establish a plan or billing source.

Transient failures retry with 3/10/30/60-second backoff while visible. Healthy
connections are reused without polling; window/network return or VDT entry
rechecks access after a 60-second freshness window. Authentication and other
explicitly blocked statuses remain non-executable and can be rechecked after
provider sign-in on window return. Hosted web, server binding registration,
native qualification and provider certification boundaries are unchanged.

## Smart suggestion completion profile

`suggest_incoming_kpis` / `suggest-incoming-kpis-v1` is a separate one-completion
read-only contract through `/v1/completions`, managed development execution and
the desktop `complete` pipe method. It never boots/resumes an agent, researches,
retains conversation or repairs output. API/BYOK uses the same compact task via
the guarded `/api/ai/suggestions` service. Input/final output are 192/16 KiB and
transport envelopes 64 KiB. API/local generation is capped at 2048 tokens; Codex's
2048 is prompt-requested only. HTTP normally allows 15 seconds and CLI allows
30 seconds including CLI version selection. An explicit Prepare, Retry or
Refresh through managed local Ollama can take up to 60 seconds. The lower
user setting wins. Automatic preparation and paired HTTP retain 15 seconds.
The metadata check has its own five-second cap. Cancel stops waiting for
the suggestion and prevents late display or application.

The graph-context allowance remains 24 KiB; full Context-selected Skill guidance
has a separate 128 KiB content bound and participates in context/cache identity.
The runner verifies its raw-content hash before inference and treats it as
reference data, with no file/skill tool access. Ollama requests 32,768 context
tokens when a selected Skill is present (8,192 otherwise); actual model/server
context capacity and live local-provider quality remain separate qualifications.
The former six-component restriction is removed; 64 rows and existing formula,
output, cancellation and explicit-Add bounds remain.

Smart Codex uses a private 0700 HOME/CODEX_HOME/workspace, copies only reviewed auth/
installation/catalog artifacts, ignores config/rules, preserves the selected or
configured default model explicitly, uses read-only sandbox, disables reviewed tool
features/web search, and rejects reported tools/unknown events/multiple turns or
malformed UTF-8. One invocation does not establish an opaque provider hard token
limit or OS isolation. All current harness adapters also use the structured Smart contract through the shared dispatcher; native Codex execution retains this private policy.

Codex Smart policy `smart-codex-readonly.v2` keeps the standalone Code Mode host
available for models whose catalog requires `code_mode_only`, including
`gpt-5.6-luna`. Code Mode stays off for ordinary models; required Code Mode has
the entire built-in `functions` namespace excluded from its nested tool surface,
image reading disabled, and no in-process host fallback. The private home has no
user MCP/hooks/plugins. Every reported tool event, including Code Mode, still
fails preparation; the task has no tool loop. Policy versioning invalidates
preparations admitted under the incompatible v1 profile. See the
[local diagnosis and verification](implementation/CODEX_SMART_KPI_2026-11-03.md).

`POST /v1/smart-execution` admits registered harness metadata and requires the same pairing/
Origin/JSON controls as other protected routes. Its closed body is
`{backendId,model?,timeoutMs?}`; executable paths, flags,
endpoints and credentials stay host-owned. Metadata admission is a separate
settings-time step, capped at 5 s/lower raw budget plus bounded owned cleanup.
Shared host admission ownership deduplicates concurrent probes and quarantines
unknown cleanup before any workspace identity/scheduler exists. Exact defaults
are used when provable; otherwise `host_default` is an explicitly qualified alias
bound to nonsecret config/CLI/policy metadata. Routine Codex model-catalog
refreshes do not change the binding; selected model and credential identity
remain checked. Re-admission uses no one-use
session ID or secret hash.

For Smart, `/v1/completions/:requestId/cancel` waits for actual executor cleanup and
returns `cleanupConfirmed`; ordinary full-agent cancellation retains its 202
signal-acknowledgement contract. The common runtime enforces one active Smart job
per workspace and sticky execution quarantine, covering managed, paired and native
callers. It retains at most 64 workspace quarantine lanes, up to 32 execution keys
per lane; completed empty lanes are released. A missing request is never cleanup
proof. `CLEANUP_UNCONFIRMED` preserves owned private evidence and blocks reuse until
privileged host confirmation or an actual different execution. HTTP closure means
our request/reader, not remote GPU termination. These are host-session boundaries,
not durable crash/reboot coordination. Native metadata admission/revalidation uses
the new `ai_smart_execution` -> `smart_execution` pipe method; it shares probe
ownership and accepts only registered backend/model/deadline. The original metadata request
stays pending until cleanup, with a separate framed cancel writer at the Rust
host. Real pipe/synthetic native invoke/parser checks passed, not a Rust/native
build. Local Chrome prepared-control and stored editor/recovery evidence passed;
native-package and live-inference qualification remain separate gates. See
[validation](PRODUCTION_READINESS.md#smart-kpi-validation).

## Codex checkpoint wire amendment (2026-10-17)

The web-hosted Codex session transport places `--search` before `exec`/`exec resume`, pins the native shell feature off and supplies a private per-segment `--output-schema`. The strict wire uses `argsJson` for model-authored Gateway argument objects and at most three calls; decoding is followed by canonical argument, scope, mutation and finish validation. One envelope-only same-session correction is bounded and never retries native tool violations or ambiguous output. Each temporary schema file is removed after the child exits. These changes do not certify CLI hard isolation, native packaging or the standalone runner's separate execution path.

Managed structured data discovery supplies Codex an object-root strict schema.
It decodes the nested decision before dispatching a typed data-harness tool.
The development Cursor checkpoint supplies compact `action.calls` and
verified-finish examples and uses a private CLI permissions config even with
subscription authentication. Request uncertain schemas and enums via
`tools.describe` in the returned JSON. The transport can correct one invalid
envelope after a successful, tool-clean stream within the segment deadline.
See [CLI compatibility](provider-compatibility.md#cursor-external-profile-canaries).

Last reviewed against the working tree: **2026-07-23**.

The local runner is a loopback-only execution boundary for approved local HTTP and subscription-CLI model backends. It is used for repository development, headless CLI workflows and the alpha CLI package. Normal production desktop UX uses the managed sidecar over private IPC instead of browser pairing.

Start the development runner with:

```bash
pnpm local-runner:start
# packaged CLI equivalent
vdt runner start
```

The terminal prints a short-lived pairing code. In explicit standalone-runner Developer Mode, exchange it in `Settings -> AI`. The returned high-entropy token remains in browser memory, expires and is revoked on restart/unpair.

## v1 API

| Endpoint | Purpose |
|---|---|
| `GET /v1/health` | Public loopback health |
| `POST /v1/pair` | Exchange one-time code for session token |
| `POST /v1/unpair` | Revoke session |
| `GET /v1/backends` | Public backend capabilities without executable details |
| `POST /v1/backends/:id/test` | Fixed reviewed connection probe |
| `POST /v1/smart-execution` | Paired, bounded Smart Codex metadata admission |
| `POST /v1/completions` | Execute registered task/schema contract |
| `POST /v1/completions/:requestId/cancel` | Cancel active request |
| `GET /v1/runs/:requestId` | Bounded status/result lookup |

All endpoints except health and pair require `Authorization: Bearer <session-token>`.

The web and desktop clients fail closed on subscription-CLI readiness. Finding an executable is not sufficient: the selected backend must also report runtime status `ready` before the composer or another AI action can submit a request. Detection that is pending, failed, missing, unauthenticated, rate-limited, unsupported, unsafe or unavailable remains non-executable. Install guidance appears only after an explicit completed `not_installed` result.

Provider auth probes must reflect request capability, not merely the presence of stored tokens. In particular, Cursor's `authenticated` status is mapped to `authentication_required` when the same payload reports that user details could not be fetched, because protected Cursor commands reject that session until `agent login` succeeds.

Cursor's **Authenticate** action is not a dashboard/documentation link. The trusted desktop or development runtime resolves the reviewed Cursor executable, runs only the manifest-owned `login` argument, waits up to five minutes for Cursor's browser confirmation, verifies the resulting CLI session and then lets the client rescan models. The frontend cannot provide an executable, arguments, environment or credentials. Other providers remain instruction-only and are labelled **Sign-in help**.

Settings **Test** checks subscription CLI/session readiness through the development runtime or desktop sidecar. It runs the reviewed detection/auth probe and succeeds only for an installed backend with status `ready`; it does not start a separate model-completion run or prove that a selected model can generate a VDT. Providers without a usable status command can still require the adapter's bounded minimal connection prompt. Local HTTP tests and the standalone `POST /v1/backends/:id/test` diagnostic retain the registered `connection-test-v1` completion probe.

Development rescans share in-flight probes per provider, including between targeted and full scans. Completed account/session results expire immediately. ACP and RPC model lists come from the same handshake used to verify the connection. Development Settings shows each provider as its result arrives. A timed-out scan keeps results that already arrived. Settings keeps known cards and models visible while marking pending providers as checking. The chat picker reads the shared live connection catalog, so opening it or choosing an already admitted effort does not launch another probe. The development browser reports a timeout with a Rescan option after 35 seconds, or 100 seconds on Windows to allow the bundled Cursor probes. Responses use `Cache-Control: no-store`, so a rescan after sign-in sees fresh state. Protected model-list probes run only after CLI readiness is verified. Browser-facing detection diagnostics contain concise, fixed guidance rather than raw subprocess commands, credential output or environment instructions. Empty or unrecognized successful status output remains unverified; negative states such as `unauthenticated` cannot be mistaken for `authenticated`. Cursor's stored-session/account-validation failure remains non-executable and its summary explains why reconnecting is required.

Subscription model choices are provider-owned. Codex and Cursor populate Settings from their model-list commands. Claude Code uses the model metadata in the installed CLI’s Agent SDK initialization reply after auth verification. The metadata probe runs in a temporary workspace with tools, hooks, and MCP disabled. It sends no model prompt and does not persist a session. Settings uses the resolved model ID when reported and otherwise uses the CLI’s selectable value. Adapters without a confirmed machine-readable list command, and any failed/auth-blocked list probe, expose `auto` and manual entry instead of a hardcoded catalog. Local HTTP backends continue to load models from their manifest-owned `/models` or native Ollama endpoint.

Trusted-local web/desktop hosts admit immutable Ollama/LM Studio/vLLM Model Agent bindings from their fixed-endpoint server catalogs (up to 100 valid model IDs per backend, plus the equivalent untagged alias for an installed Ollama :latest model). Catalogs refresh at most once per ten seconds on binding requests, including after an empty catalog or installation. Hosted mode, production-build evaluation and VDT_LOCAL_MODEL_AGENT_ENABLED=false disable this admission. Browser Settings cannot provision bindings. Starts require an exact backend/model match and use the existing Supervisor/Gateway without a runner/API/default fallback. Native packaging, model quality and performance remain unqualified; provider certification is unchanged.

The model-facing catalog preserves Zod types, enums and required fields. The full catalog is tested below 50,000 UTF-8 bytes. Local transports retain the immutable brief and the last confirmed reply with the current semantic-checkpoint delta. Ollama uses native `/api/chat`, a 16,384-token context and native JSON-schema format. Binding-specific reasoning and sampling control the request. Native actions are limited to three calls and 512 characters of semantic state. The first turn supplies an opening message. Later questions and the verified final retain their dedicated actions.

Focused prompts show callable tool cards and the names available through read-only `tools.describe`. Existing models expose scenario, version, workbook and factor-probe operations directly. Other structural edits can be discovered explicitly. The structure outcome admits an early question about business relationships even with skill resolution pending. Skill receipts and hierarchy rules still gate construction and finish. The Gateway continues to verify each operation's arguments, provenance, scope and revisions.

An unpinned Ollama structure can continue after the skill catalog confirms a gap. The first plan uses the original brief and submitted process decision, with unavailable measurements left blank. After a plan is applied, the native turn offers the existing parent and eligible factor IDs from the next ready layer. Calculations use the shared formula tokenizer. For a direct instruction to save a named version and export a resolved scenario, the native turn offers the next operation based on the applied save and the current saved revision's workbook artifact.

Ollama responses stream with independent bounds: 300 seconds to the first valid frame, 60 seconds of stream inactivity, 480 seconds total and 1 MB of response bytes. Healthy generation may pass five minutes; missing completion, truncated output, malformed frames, inactivity and caller cancellation fail closed. Other local HTTP exchanges keep their 180-second limit. Endpoints remain manifest-owned loopback URLs with redirects disabled and no inherited cloud credentials. Every local turn receives `hostObservation`, a read-only current-revision view of up to 80 node rows and bounded calculation errors. It supplies confirmed IDs, formulas, zero values, a bounded explicit list of unpopulated inputs and a formula backlog, without authoring changes or replacing finish verification. Larger graphs are explicitly marked truncated. Project-tool results retain the lossless `project-tables-v1` transport projection; canonical Gateway payloads, hashes and receipts are unchanged. Models are installed only by an explicit user-authorized operation, never by the application automatically.

On a Mac under memory pressure, Ollama supports optional host tuning with `launchctl setenv OLLAMA_FLASH_ATTENTION 1` and `launchctl setenv OLLAMA_KV_CACHE_TYPE q8_0`, followed by an Ollama restart while inference is idle. This global Ollama setting halves the K/V-cache allocation compared with f16, with a precision tradeoff; it does not change the selected weights or the requested context length. See the [Ollama FAQ](https://docs.ollama.com/faq#how-can-i-set-the-quantization-type-for-the-kv-cache). VDT does not silently change these host settings. The 2026-10-17 local run confirmed the same qwen3:8b weights and 16,384-token context with a loaded allocation of about 6.3 GB instead of 7.4 GB; decoding on this Mac fell from about 5–6 to about 3 tokens/second and another exchange hit the 300-second deadline. The host tuning was reverted to its original unset values. This is not provider qualification or a task-quality guarantee.


For chat, CLI authentication and execution availability are separate checks. The composer shows **Chat ready** only after the selected backend/model resolves to a server-owned session binding. `pnpm dev` and `run.command` enable the unverified CLI session canary by default; `VDT_CLI_SESSION_CANARY_ENABLED=false` opts out, and production builds reject it. Codex registers its provider-default binding (`auto`, omitted from native `--model` arguments) plus up to 100 validated model IDs from an authenticated CLI catalog. A browser cannot supply executable arguments or invent model bindings. Explicit `VDT_CODEX_SESSION_MODEL` pins the default binding. Codex, Cursor and Claude catalogs are rechecked on demand after 60 seconds, with concurrent refreshes coalesced; newly admitted IDs are appended while existing bindings and engines remain immutable. A fresh Claude Settings discovery can admit new models immediately after rechecking the same CLI and its authentication. An absent CLI is also rechecked after that interval. Cursor and Claude register the same per-model bindings from their authenticated catalogs. Their provider defaults use `auto` and omit native `--model`. Explicit trusted-host model overrides remain supported. This is development wiring, not hard-isolation or provider certification.

The standard desktop package connects Cursor separately through its managed
Settings sign-in. It admits only exact reviewed CLI payload and model records
inside its native isolation policy. The Extra High record accepts its reviewed
catalog and runtime display labels while retaining the same model ID on every
segment. [Desktop connection](desktop-installation.md#connect-cursor-in-the-desktop-app)

When multiple Codex installations are already present, detection and default runtime execution share one selector: choose the newest recognizable semantic version, prefer a stable release over a prerelease with the same core version, and retain `PATH` order for equivalent versions. On macOS, discovery also checks the fixed ChatGPT bundled-CLI location under `/Applications` and the host home’s `Applications` folder, even when the development server inherited an older PATH. An explicit trusted-host PATH disables those extra locations unless the host opts in. The selector inspects only absolute directories and reviewed `codex` names, resolves executable regular files outside the current workspace, and deduplicates realpaths before probing. It considers at most 128 directories and eight candidates, with at most two concurrent version probes bounded to 1.5 seconds and 64 KiB each. Unknown or failed versions cannot outrank recognizable versions; if none are recognizable, detection retains the first safe installation with `version: null` and a sanitized error. This detection fallback does not change independent auth probing or execution-profile qualification. Explicit trusted-host executor overrides remain authoritative. This policy does not install or update a CLI, modify global `PATH` or user configuration, or add model IDs to the provider's response.

Probe termination adds at most 1.25 seconds of grace, then closes the owned read pipes and settles even if process `close` never arrives. POSIX cleanup kills the owned process group; Windows tree termination uses a separately bounded one-second `taskkill` attempt. Descendants that deliberately escape the owned POSIX process group, and native Windows tree-cleanup behavior, are not qualified cleanup guarantees.

The default Codex `list_models` and generic executor now use that same
selector without treating inherited PATH as a host override. Supplying a
custom executor environment still constrains discovery, even if PATH is
empty. A host-supplied executable resolver retains priority. In the
[P1 comparison](implementation/AI_FIRST_P1_2026-12-13.md), `detect_clis`
already populated Settings correctly before the separate listing fix.

Example completion request:

```json
{
  "requestId": "018f3f58-c81d-7a73-a8d0-915253744906",
  "backendId": "ollama",
  "taskType": "generate_tree",
  "schemaId": "generate-tree-v1",
  "input": {},
  "model": "qwen3",
  "timeoutMs": 60000
}
```

The browser supplies IDs and bounded input only. Manifests own executable aliases, arguments, endpoints, environment and supported tasks/schemas.

## Security Contract

- Bind only to `127.0.0.1`; reject non-local `Host` values.
- Require allowlisted browser origins for mutations in addition to pairing.
- Accept JSON only; bound bodies, prompts, lines, stdout, stderr and validated results.
- Resolve reviewed executable aliases to regular files outside the repository and spawn with `shell: false`.
- Use a fresh owner-only temporary directory for every request and clean it after completion.
- Filter environment variables and never accept browser-supplied commands, paths, arguments or environment.
- Disable redirects for local HTTP providers; built-in endpoints are manifest-owned.
- Enforce timeout and cancellation with `SIGTERM`, bounded grace and `SIGKILL`.
- Log only redacted request/backend/task/timing/schema/error metadata.
- Reject manifests that require an unavailable OS-specific sandbox with `UNSAFE_CONFIGURATION`.

Provider-specific tool/session restrictions vary. Release status and live evidence are canonical in `release/provider-certification.json` and summarized in `provider-compatibility.md`.

## Verification

```bash
pnpm test
pnpm certification:verify
pnpm package:verify
```

Passing fake-executable and schema tests proves the bounded adapter contract, not live provider quality or production support.

The generic `vdt.fill_input_values_batch` fills 1–8 existing unpopulated non-calculated input leaves in one atomic mutation with a finite number, explicit user/default provenance and a source note. User values require the same trusted quote/answer grounding as single writes. Unknown IDs, duplicate writes, computed/root nodes, non-leaf nodes, ungrounded user values and invalid arguments reject the whole batch. It cannot add nodes, change formulas or bypass mutation approval, scoped `deepen_node` checks, revision fencing or finish verification. Single/batch driver additions reject collisions in their normalized IDs instead of silently suffixing a copied input ID; distinct quantities require explicit unique IDs.

Local native tool availability is grounded in the current server observation: value/formula writes are withheld while a new placeholder still needs real structure. Existing-target arguments use current node-ID enums only when the graph view is complete; truncated views are not treated as exhaustive. `vdt.fill_input_values_batch` is restricted to currently unpopulated leaves and becomes unavailable when none remain, preventing repeated successful refill operations. Intentional corrections use `vdt.update_node`. The Gateway continues to validate every call against the actual fenced revision. A server-derived finish requirement rejects `ROOT_NOT_DERIVED` for a new tree represented by a standalone constant or root without driver references.

The native local transport retains bounded read evidence across semantic deltas: confirmed tool argument schemas, discovered skill IDs/titles and the latest bounded skill excerpt. Rendered `confirmedKnowledge` is capped at 10,000 characters with omissions/truncation explicit; it is isolated per provider/run and does not write graph state, select skills or alter canonical receipts. Only successful/replayed, admitted Gateway results can populate it. Skill discovery/read/compile and schema introspection run in singleton native batches so dependent IDs can be observed before use. This prevents forgetting exact schemas and skill IDs after an unrelated tool result; restart auto-resume and cross-process hydration remain unqualified.

Native local response schemas namespace opaque turn/message/batch IDs by the server exchange ID. Call arrays use positional tuple schemas with a distinct stable externalCallId per exchange/position, preventing a small model from reusing a prior call ID for changed arguments. Exact-exchange retry IDs remain stable. Tool names, graph IDs, formulas, estimates and other business arguments remain model-authored and pass the unchanged Gateway authority/revision/idempotency checks. A live native format probe confirmed tuple-position ID constraints on Ollama.

New-tree native construction exposes generic single/batch driver creation
schemas upfront. The skill-resolution gate controls when those tools become
callable. Read receipts and gap outcomes come from confirmed Gateway results.
Review/deepen runs retain their ordinary discovery access.

Native new-tree driver batches run alone, contain at most four nodes and require short model-authored lowercase formula identifiers, with bounded optional metadata. Native structural additions omit formulas and numeric baselines; the model fills inputs and assigns formulas in subsequent calls against observed IDs. Canonical tool schemas remain unchanged. The initial prompt and business context are both retained; exact numeric excerpts guide user-source claims, while estimates and semantic mapping remain the model's responsibility. A fresh brief/root-dependency review precedes finish but does not certify business completeness.

Native Ollama construction for a new tree follows the Supervisor's skill
resolution. The model can read a discovered candidate and explicitly select it
using the matching confirmed receipt. A trusted pin uses its exact read.
When the model records a gap, ordinary construction unlocks without a recipe.
A sibling batch uses per-parent schema alternatives when the working graph
view is complete, and every item must use the same model-selected parent ID.
Truncated views retain canonical scope checks. The read-only
calculationAssumptions projection retains up to eight calculated/root nodes,
two notes of 160 characters each, with explicit truncation.

Initial goal clarification remains available. After discovery begins in a new
blank tree, native questions wait for skill resolution. Planning the
decomposition stays the model's responsibility. A final action requires an
admitted successful/replayed finish receipt with a valid hash. That receipt
fixes the native final ID and closes tool choices. New human work,
stale-revision feedback or a committed graph mutation invalidates the native
receipt projection. Canonical Supervisor verification remains authoritative.

For a fully visible new-tree input set, native Ollama numeric batches use a values object keyed by model-selected input IDs from one bounded page (up to eight keys). This prevents repeated targets in a generated batch. A pure wire decoder restores the canonical values array in stable ID order before engine/Gateway validation; it preserves every selected target, value, provenance and note, performs no arithmetic and changes no formulas. Other tools, existing-tree/partial-view fallbacks, canonical API arguments, receipts and approval/scope/revision checks retain their contracts.

The experimental local Model Agent can call `skill.seed_topology` for a
selected skill with a complete `vdt-topology` block. The canonical artifact
owns the declarative formulas. The actor chooses each illustrative reference
estimate with `defaults:{inputId:true}`. Defaults require
`continueWithAssumptions=true` and remain editable `default_assumption`
values. Unselected inputs stay unknown. The tool accepts a blank root with a
matching unit/period, validates bounded IDs, parents, formula references/cycles
and root dependency coverage, and proposes one atomic mutation through the
existing approval/CAS pipeline. Selected-node scope checks apply to the
skill-defined depth exception.

`mining.load_and_haul` supplies an annual joint excavation/truck-haulage topology: both fleet counts, separate annual repair/shift/unplanned losses, bucket loading productivity, payload-dependent loading time, loaded and empty travel over one route, dumping/positioning/queue time, and the minimum of both capacities. It is a steady-state draft model with continuous equivalent bucket loading, not dispatch simulation. Its numeric reference values are illustrative estimates accepted explicitly by the actor. Site fleet counts, distance, both speeds and truck planned repair have no reference defaults. Formula and sensitivity unit tests do not certify arbitrary model-authored trees or production readiness.

Native transport retains all tool names/purposes and the immutable catalog hash while avoiding a second textual copy of schemas already enforced by `format`. Original literal quantities are sent once in the current observation. The semantic checkpoint allows 512 characters. Construction search asks for 3–6 candidates; additional unread discovered skills can be read before building so the actor can cover a broader process scope. Complete topology/default choices are constrained to successful public skill-read evidence; generic builder tools remain available. Canonical tool arguments, provenance, receipts, approval and scope authority are unchanged.

When the original structured brief already specifies KPI, unit and period, new-tree library discovery/read precedes questions, including the initial turn. Missing core metric definitions can still be clarified immediately. This prevents delegating internal library/tool selection to the user; essential clarification remains available after reading relevant guidance. Final source-quote diagnostics expose equal-value candidates with units as hints, and explicitly preserve the assumption status of numbers labelled as estimates in the brief.

The later successful local test used the smaller `qwen3.5:4b-q4_K_M` model (3,324,173,934 bytes on disk), the direct Ollama Model Agent profile and the complete library workflow. It completed 35 nodes in 10 turns without a timeout, while the earlier qwen3:8b construction had not completed reliably on this Mac. The requested qwen3:8b/qwen3:4b/qwen3:4b-instruct models and task-owned diagnostic alternatives were removed; qwen3.5:4b-q4_K_M remains selected. This is one case, not a universal model recommendation or release qualification; see [live evidence](AI_HARNESS.md#local-library-completion-evidence-2026-10-17).

API execution uses a separate experimental trusted-local admission path through
`/api/agent/bindings/provider`. It allows official/preset or exact host-configured
endpoints, keeps the supplied key in process memory for the admitted execution,
and starts with an opaque one-use ID. Explicit reasoning is validated and mapped
to native provider parameters. The older fixed-OpenAI admission is retained for
compatibility. GPT-5/GPT-6 and o1/o3/o4 requests use `max_completion_tokens` with provider-default sampling. Default omits reasoning; validated explicit effort stays pinned. Agent exchanges allow 180 seconds; Default connection probes allow 1,024 output tokens and explicit reasoning probes reserve a larger bounded output budget. The HTTP adapter retains the initial brief/catalog and last confirmed action; runtime validation and bounded repair still apply. Hosted mode/build evaluation are excluded and production needs the host Model Agent flag. See [the 145.436-second gpt-6-luna completion and limitations](AI_HARNESS.md#openai-api-model-agent-evidence-2026-10-17).

Codex private `argsJson` decoding covers both wrapped `action.batch.calls` and direct `action.calls` carriers, including the action type aliases already accepted by the canonical parser. Unknown/duplicate fields and authority arguments still fail canonical validation. One same-session envelope correction receives a bounded validation diagnostic; failed correction stops rather than retrying indefinitely.


For the official Windows Cursor CLI, the runner binds the completed vendor
release selected during discovery and uses its bundled executable and fixed
entrypoint for CLI calls. Windows Cursor version and status probes allow up to
25 and 40 seconds respectively. A single direct vendor-process observation
for each measured 10.616 seconds for version and 16.965 seconds for status. Bundled Windows Cursor
model discovery allows 25 seconds because the prior 10-second deadline was
shorter than the observed vendor startup. One warmed direct model listing
completed in 2.944 seconds. Other providers retain their existing probe deadlines.


The private Windows installer at `467b9b4` passed Cursor CLI authentication,
model listing and Settings **Test**. The ordinary composer still requires
a matching production session binding. A separate Windows vendor CLI
`2026.11.13-eacade1` probe opened and resumed a single print session using
a private configuration with sandboxing disabled and observed no tool
calls. Native sandbox-enabled print refused to run on Windows. Production
composer and enforceable Windows isolation remain unqualified. See
[Cursor compatibility](provider-compatibility.md#cursor-agent-cursor_subscription).

The 17 November private installed candidates passed both exact model
bindings, `grok-4.7-low` and `grok-4.7-xhigh`, on Apple Silicon macOS
and on an x64 Windows app in the Windows 11 ARM64 QA guest. Each model
used the approved CLI runner and its existing session across checkpoints.
The same revision and calculation reopened after app restart. The
standard package still requires a release-reviewed activation resource
to expose the corresponding bindings.
