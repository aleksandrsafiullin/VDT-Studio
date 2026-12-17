# Architecture

## Desktop ownership

The native launcher owns the authenticated web process and private sidecar.
The web process admits the signed-in subscription and leases a CLI for each
chat run. The sidecar owns a separate session-scoped Whisper decoder.
Audio, model paths and voice grants are outside the tree revision store.
See [desktop execution](architecture/desktop-local-execution.md) and
[CLI reuse](adr/ADR-017-prestarted-cli-sessions.md).

## Staged workspace changes

The server can recover a missing tab receipt from the existing SQLite run,
conversation and revision records. The same-origin recovery endpoint uses
a bounded JSON POST for both listing and inspection. A scoped lookup
cannot start an execution, reclaim a live controller or approve a mutation.
An interrupted single commit needs a matching run, proposal, idempotency
key, original head, generation and stored content hash. Opening the store
can finalize an existing expired revision attempt through normal recovery.
The run report remains separate from the current editor draft.

Repeated checkpoints reuse validated content identities within the same
live run. The adapter rechecks file bytes by SHA-256, checks the working
snapshot and keeps the revision and ownership checks. The weakly keyed
cache contains no model inputs or project snapshots. [Profile](../eval/quick-edit-scale/checkpoint-profile/README.md).

The Supervisor owns an in-memory reviewer per admitted execution. The runtime
stores the private draft and a staged or accepted marker with its internal
checkpoint. The SQLite adapter skips staged project writes. It binds the final
snapshot to its hash, verifies the saved base and uses one replay identity
for the reviewed revision. The public workspace receipt is derived from the
persisted head. The command recovery ticket is distinct from model credentials
and is scoped to one browser tab and tree. [ADR-018](adr/ADR-018-semantic-review-before-save.md).

## Selected CLI process lifetime

The client coalesces model changes and posts only the admitted binding ID.
A host-wide standby is shared by the selection and agent routes alongside
the existing engine registry. The host claims it before awaiting readiness.
A lease closes through the session environment, including failed opens.
The Supervisor remains the owner of saved state, recovery and permissions.
The transport owns the subprocess and the identity of each provider session.
See [ADR-017](adr/ADR-017-prestarted-cli-sessions.md).

## Editor and Supervisor integration · December 2026

The editor tracks an in-flight start by controller until a run ID exists.
A view generation fences late POST, GET and SSE results. Layout overlays are
retained only on the compatible editor base. A local content divergence
keeps the draft separate from the saved agent result.

BYOK and freshly verified Apple sessions can start without a redundant
general catalog lookup. For fixed Ollama selections without an explicit
binding, the editor requests server-side local selection during admission.
The host checks the verified route first, then exact installed model and
reasoning settings where ordinary selection is permitted. Adaptive and
explicit selections retain their original admission rules. During
a burst of events an already fetched, newer committed running snapshot may
reach the store while the next fetch is pending. Session, graph, approval and
revision fences still apply. Identical graph snapshots preserve canvas state.

For eligible saved-tree edits, Ollama and direct OpenAI hold one proposed
operation in memory per run. A model response can supply one value for an
exact input ID or an ordered vector for two or three fixed IDs. The host
checks all targets and values against the current instruction. Admission,
application and finish have separate receipts. Only a live eligible run can
resolve the trusted input list for the batch tool. The builder applies one
combined change set. Interrupted continuations expire.

Event deduplication queries the unique SQLite (run_id, seq) index, including
out-of-order events. The active snapshot path avoids a duplicate Supervisor
authority read. Point lookups in the tool registry read the requested tool
from its name index without materializing the entire catalog.

SQLite persistence reuses a previously verified revision tip for unchanged
live editor projections. The cache is scoped to the run controller and checks
the replay fingerprint, authority, proposal state, active head and runtime
generations. A new effect, lifecycle transition or restored controller follows
the storage replay protocol. Missing or changed preview bytes are repaired.
No durable schema or revision CAS contract changes.

Preliminary Context selection checks the declared domain against available
project context. Without scope, a specific preliminary match needs an exact
declared KPI pattern. Broad search terms remain available for agent discovery.
Earlier automatic specialist pins are rechecked against their pinned contents.
Explicit selections retain their authority. This is the current V1 behavior.


## Feedback-alpha remediation boundaries (2026-11-13)

Structured run recovery adds process-owner evidence to the existing immutable
epoch token and a transactional terminalization path; it does not enable V2 or
implement a general controller lease. Exact owner/epoch/binding comparison and
durable terminal guards protect normalized and legacy writes. Saved revisions
are not rewritten by recovery. The bounded source acceptance and excluded cases
are recorded in [W1](implementation/OPEN_ALPHA_W1_2026-11-13.md).

Saved-copy continuation uses an independently identified VDT in the same project.
It verifies the committed source revision and stages access to referenced retained
files before atomic VDT creation. The existing per-file association store is not
part of SQLite's transaction; stage-first ordering and idempotent link validation
prevent activation of an incomplete copy. Replays require a committed creation
receipt under a reserved command namespace and the immutable initial revision,
not caller-controlled metadata alone. Source stop markers remain scoped to their
VDTs, and switching to a copy checks the editor's revision and unsaved state.
Copy progress is process-local and distinct from the duplicate-request guard.
Persistence and history strip transient progress, including the legacy message;
hydration and history selection restore it only for a matching live request.
Settlement removes only that run's transient indicator and preserves completed
notices, errors and the original stop marker. This changes no storage authority.

`data-harness` runs supported file decoders in a verified generated child asset,
with resource admission, a host deadline and a separate watchdog. CLI and native
packages must carry the exact worker and manifest. The architecture and limit
contract is in [Data Ingestion](DATA_INGESTION.md); review follow-ups remain in
the [execution ledger](implementation/OPEN_ALPHA_EXECUTION_2026-11-13.md).

Diagnostic exports are explicit local snapshots of allowlisted fields. Build
identity is fixed by the Next build configuration and verified source metadata,
not inferred from arbitrary runtime environment or a user's file path. The
support metadata route exposes only build/runtime platform information through
local admission. Windows packaged host/process ownership is separate from
Windows storage capability admission; native process fixture success does not
authorize the still-disabled Windows storage path.

## Selected Skill in Suggested KPI (2026-11-03)

The trusted-local `GET /api/ai/suggestions/skill` reuses the existing Context
selection repository and returns only the pinned ID/title/version/content hash
and content. The canvas retains this scoped projection in runtime-only state;
the scheduler and incoming preview share it through `resolveSmartKpiScope`.
Selection changes invalidate context/cache identity and active/frozen results.
HTTP completion and new model-backed Add check the owning current selection.
The shared core/runner task receives reference data with no native tool authority.
The graph budget remains separate from full selected guidance. No project,
SQLite or committed-journal migration is introduced. Details and qualification:
[selected-Skill report](implementation/SMART_KPI_SELECTED_SKILL_2026-11-03.md).

## Local harness integration (2026-11-02)

A browser-safe HarnessDefinition describes each connection; host-only profile persistence, executable resolution and shared ACP/JSONL/Pi RPC transports live in model-bridge. The current catalog has thirteen presets. Suggested KPI resolves a separate connection/model-scoped preference, pins the effective model/reasoning in its preparation identity, and revalidates that identity before Apply. Completion requests retain backend/task/model IDs; custom command authority exists only at the explicit local Settings boundary. Active bindings pin configuration versions. See [Harness connections](HARNESS_CONNECTIONS.md).

`model-bridge/local-runtime` exposes completion/process APIs without importing
the Supervisor engine graph. `storage/skills` exposes filesystem skill storage
without loading SQLite migrations. This keeps the packaged completion sidecar
independent of the web Supervisor's durable storage assets.

## Static model contract and editable drafts (2026-11-01)

`vdt-core/graph/validation.ts` owns static model validation. Its default `model`
purpose combines shape/formula checks, `graph/model-contract.ts` (root roles,
visual cycles, formula/link reconciliation and declared shared references), and
`formula/unit-validation.ts` (formal algebra and supported known scale checks).
Calculation remains a separate deterministic numeric operation.

Internal changeset apply and agent proposal previews use `purpose: "draft"`
to permit incremental construction. The applied model summary, editor and finish
verifier use the default strict contract. `importProjectJson` uses `purpose:
"import"` so stored semantic errors remain readable and repairable; it retains
the existing malformed-shape/unsafe-formula rejection. No validation purpose is
persisted or exposed as an agent-selected finish bypass. SQL schemas, canonical
snapshot/revision contracts and feature flags are unchanged.

Explicit complete topology seeding derives its decomposition plan and
`sharedWith` declarations from the selected artifact's existing parents and
formula references. It preserves one visual parent and one stored shared input;
it adds no domain inference, formula or numerical default. The general unit
checker cannot certify unresolved custom/per-entity bases. See
[Formula Engine](FORMULA_ENGINE.md#model-validation).

## Baseline reconciliation state

The optional `VdtNode.goalSeek` record belongs to the model, alongside source
values and formulas. The core importer preserves and validates its finite target;
normal strict revision commits, local draft hydration and version snapshots carry
it without a SQL migration. The inspector writes it through ordinary node edits.
Only one balancing KPI is enabled per VDT; conflicting imported settings fail
calculation rather than picking one implicitly.

`formula/goal-seek.ts` compiles a bounded inverse AST from mathematical
dependencies. `calculateGraph` resolves it against independent Baseline values,
verifies a forward pass, then applies scenario overrides. No derived cache is
persisted, so input/formula/branch edits immediately recompute calibration while
preserving measured evidence. Excel translates that same inverse into Baseline
cells; hidden scenario columns inherit the solved Base. See the
[formula contract](FORMULA_ENGINE.md#baseline-back-calculation).

## Offline business evaluation boundary

The [agent evaluator](AGENT_EVALUATION.md) projects only natural user text and
visible setup from `eval/agent-autonomy/requests.v1.json`. Evaluator-only oracles
are loaded by the offline grading path, never the request-export path. Grading
uses captured canonical snapshots and persisted graphs, shared core calculation
and in-memory sensitivity overrides, plus separate independent semantic review.
It cannot execute a provider, repair a stored graph or grant runtime authority.
Its acceptance applies to a case only and does not change provider certification.

## Composer model and reasoning selection

The composer popover consumes provider-discovered IDs and public server binding
summaries. A common catalog client reuses the bounded BYOK list-models route, the
active local-runtime list command or targeted authenticated CLI detection. Its
nonsecret identity excludes model/effort and credentials; credential changes
still invalidate results in memory. Closing or changing the source cancels or
ignores old results. No model catalog or API key is persisted by the picker.
Azure deployment names and API/local model IDs can be entered manually.
Codex reasoning is a discrete slider over only advertised, admitted levels.
Codex/Cursor host catalogs refresh after 60 seconds and add immutable bindings;
existing run engines are retained. macOS Codex discovery also checks the reviewed
ChatGPT app location when it is absent from inherited PATH. Codex's bounded `debug models` parser retains only model IDs/labels and
supported/default reasoning metadata; hidden models, unknown effort values and
model instructions are not exposed. The host admits a separate immutable binding
for each validated model/effort pair, reusing the provider-default model bindings
for Default. Optional public `reasoningEffort` metadata is additive to the existing
summary contract. The client resolves an exact backend/model/effort match and sends
only its opaque binding ID; a missing effort match cannot fall back to Default.
Existing base/model binding IDs retain their identity. Development serialization
uses current summary code even when hot reload retains an older registry instance.

`cliModelSelection.reasoningEffort` is an optional browser-local preference in the
existing settings record, not a credential or provider config edit. The app-wide
readiness key includes it; a separately retained catalog keeps the open menu stable
during revalidation. Each host-pinned Codex transport passes the fixed
`model_reasoning_effort` override on open, resume and envelope correction. Model
changes clear an old effort, and active/paused runs keep their original binding.
This CLI setting affects new chat runs. Ultra/native delegation is not admitted.

`ProviderConnection` is mounted beside `CliConnection` at the root. After settings
and key-vault hydration, its controller probes model access/capabilities without
starting generation. Keys stay separate from nonsecret source identities; source
or credential changes abort old requests. Visible healthy access refreshes after
60 seconds; transient failures retry after 3/10/30/60 seconds. Authentication or
configuration failures wait for a setting change or renewed focus. Connection
state and capabilities are ephemeral, never persisted as proof of access.

`modelReasoningBySource` stores only a boolean, named value or bounded token count,
keyed by provider, backend, endpoint and model/deployment. The resolver attaches
only the exact preference as `modelReasoning`. The picker shows Default plus
validated metadata values. Ollama reads `/api/show` thinking values; Anthropic
reads model effort capabilities; compatible servers may advertise efforts.
Direct OpenAI can use its exact public model card, and Gemini can use its official
thinking guide after its model metadata confirms thinking. Those documentation
requests contain no API key. Azure deployment metadata is unknown, so no levels
are fabricated. Unknown capability data leaves Default and a diagnostic.

The host revalidates an explicit value before admitting the chat, maps it to
native `reasoning_effort`, `output_config.effort`, Gemini thinking configuration or
Ollama `think`, and pins it with the model. False and zero are explicit values;
Default omits the parameter. Existing/paused runs retain their binding. Controls
affect new chat runs and explicit API connection tests; Smart reasoning retains
its separate contract.

## App-wide CLI readiness

The root layout mounts `CliConnection` independently of Settings and VDT panels.
After Zustand settings hydrate, `lib/cli-connection.ts` checks only the saved
subscription CLI (or discovers all when CLI mode has no selection). The existing
trusted runtime owns executable discovery, authentication probes and model lists.
The frontend then requests server-owned chat bindings and requires an exact
selected backend/model match. `cli-connection-state.ts` shares only this ephemeral
binding result with the composer; no ready/authentication result is persisted.
Navigation therefore reuses the current session check, while a reload verifies
access afresh. A partial startup scan does not replace Settings' full discovery.

Transient detection/binding failures retry after 3, 10, 30, then at most every
60 seconds while visible. Healthy sessions do not poll. Window focus, visibility,
network restoration and VDT entry recheck after 60 seconds for healthy access,
or a three-second recovery cooldown. Initial startup also works in background
tabs; subsequent retry timers pause while hidden. Active probes are deduplicated,
manual tests retain their readiness gate, and late model/provider results or
unmounted owners cannot publish a connection. Other execution categories and
intentionally removed subscriptions are preserved. This does not create a model
conversation or change server canary/qualification policy.

## Saved VDT conversations

Runs can share one opaque conversation ID scoped to a project and VDT. Start
admission validates the scope and resolves older run links on the server. For a
continuing run, ordered SQLite messages supply a bounded, user-sourced decision
projection. The run uses the current visible graph under the existing head CAS
or loads the saved graph when no draft was supplied. HTTP responses can display
earlier messages without changing run-owned receipts, events or sessions.
See [ADR-015](adr/ADR-015-ai-first-workspace-operations.md#conversation-and-decisions).

SQLite resolves prior-run links by reading only the project, VDT, conversation
and creation time. Progress checks read the workspace identifiers, status and
complete internal replay state. When both snapshots are replaced, the writer
still reads the stored request and verifies the immutable binding. Partial
updates retain the full read and merge. These [measurements on 100 and 500
nodes](../eval/quick-edit-scale/README.md) cover the server path without a
storage migration or changes to the saved run format.

## Local skill library and selection

The additive V1 repository is owned by `packages/vdt-storage/src/skill-library.ts`
with the single editable working library at `<VDT_DATA_DIR>/skills`. Numbered
immutable records under `<VDT_DATA_DIR>/skill-library-v1/skills` retain admitted
versions for VDT pins and active runs. There is no graph/SQLite migration or V2 metadata,
grant, framed-hash or read-ledger implementation in this change.

`managed-skills.ts` initializes the supplied library into ordinary writable
`<type>/<skill>/SKILL.md` packages, plus the reviewed, declared relative reference
and evaluation resources. `seeded/<id>.json` records completed initialization.
Existing paths are never overwritten; later starts do not restore deliberate
removals. New supplied IDs may be initialized once. The shipped initial record
retains its original version and raw hash, preserving existing selected pins.
The reviewed distribution source and generated sidecar assets remain unchanged.
Old view exports are retained on disk but no longer opened or used as a catalog.

The runtime catalog is derived solely from current working files, not a merged
bundled/user registry. All identities can be edited and versioned. Legacy
explicit IDs remain valid; name/description-only files receive a stable internal
ID from the normalized name. Missing VDT metadata is supplied in the runtime
artifact. The `fileHash` records exact admitted working bytes, so host metadata
normalization never rewrites the editor's file or causes repeated versions.
Moves retain identity; changing a portable name creates another identity.
Invalid/duplicate entries retain history and surface an issue. Removed files
leave the catalog; explicitly pinned historical bytes remain readable.

`skill-files.ts` validates nested relative paths and rejects traversal, symlinks
and hard-linked working files. Enumeration is bounded to 2,000 entries and 12
path components; SKILL.md is capped at 128 KiB. Companion Markdown inside a
package is not indexed as another skill. Reviewed seed resources are capped at
1 MiB each, use declared relative paths only, and have exclusive no-overwrite
publication. On first working-library access, the previous
`<VDT_DATA_DIR>/skill-library-v1/files` directory is renamed in full to
`<VDT_DATA_DIR>/skills`; working bytes, resources, history and selections are
preserved. If both roots already exist, migration fails without changing either
folder. Symlinked roots are rejected.

[Local Markdown editing](adr/ADR-019-local-skill-markdown-editor.md) separates
the immutable read by ID and version from the latest working copy. The local
`/api/skills/markdown` owner validates create, read and conditional edit actions.
An edit must match the ID, version, runtime hash and exact working-file hash. Visible-list polling, focus and manual Refresh
reload the catalog; changes notify Context only when the catalog signature
changes. From this VDT appears only within an open tree. It uses the existing
registered provider transport and publishes a package only through explicit
Create and open. No returned model tool is executed.

A `skill.open_review` offer stores a user message reference, selection revision
and saved tree scope. The client resolves the original message and hands it to
the existing authoring dialog. It has no authority to publish a model response.
The dedicated **Context → Work with skills** dialog adds generated draft review,
selective updates and portable SKILL.md download. Browser-safe semantic source
snapshots and anchored change application live in `apps/web/lib/skill-workflow.ts`;
provider invocation remains server-owned in `skill-author.ts`. The new
`POST /api/skills/update-from-vdt` prepares proposals using the exact source pin,
latest immutable version and exact current working bytes. It cannot publish.
`POST /api/skills/update` separately admits the reviewed update after checking
VDT scope, selection revision, base/latest content hashes and working file hash.
Universal fallback updates are rejected. Saving never changes the tree or pin.

Nonoverlapping instruction anchors preserve unrelated bytes; model patches
cannot rewrite metadata or executable topology. The host may propose original
validated topology separately. Managed publication coordinates cooperating V1
writers, swaps guarded working bytes before immutable publication and compensates
owned failures without overwriting a newer external save. Creation cannot
overwrite an existing portable identity; no-op updates cannot create versions.
Portable working files retain their ordinary metadata while immutable runtime
artifacts receive host identity/version fields. If immutable publication became
visible before a final check failed, or its visibility cannot be confirmed,
working bytes are preserved and the explicit save reports HTTP 503 rather than
rolling back into inconsistent/lost content or automatically retrying.
This is not a crash-atomic
two-file transaction or V2 process-loss recovery. See
[ADR-014](adr/ADR-014-tree-to-skill-review-and-updates.md).

Skill Author's browser-safe deadline policy is in `skill-author-deadline.ts`:
local/CLI 300 seconds, API 90 seconds. Both preparation routes use the same
timeout in their provider config and server-owned deadline; `maxDuration=330`
includes response/cleanup headroom. The server helper in
`app/api/skills/author-deadline.ts` distinguishes deadline exhaustion (safe 504)
from caller cancellation (409), removes timer/listener ownership and prevents a
late ignored-abort result from becoming HTTP success. Paired LocalRunnerProvider
preserves only TIMEOUT and the two fixed Skill Author context/output-limit codes;
the latter become safe 422 responses. No global runtime,
chat or Suggested timeout is changed. The UI captures the execution budget with
the provider/model before awaiting Context and displays elapsed wall time with
continuous cancellation. See
[the follow-up](implementation/SKILL_AUTHOR_LOCAL_TIMEOUT_2026-11-03.md).

For exactly the Ollama creation/update author roles and expected tool contracts,
the local executor uses native `/api/chat` with the registered response schema.
Complete serialized-message bytes plus 7,000 output tokens and 2,048 framing
reserve select a 16,384- or 32,768-token context. Oversize requests fail before
inference; `/api/show` rejects smaller declared model capacity. The manifest
owns both URLs. Thinking remains at the provider default, as in the old author
transport. Only completed, nonempty, tool-free native responses proceed to the
existing schema and semantic validation. Other roles/backends retain their
existing transport.

`/api/skills/files` supports only open.folder, open.file and open.skill. Local,
same-origin, bounded JSON admission precedes library-owned path resolution and a
fixed OS launcher without a shell or client-provided command/URL. Opening a
removed entry fails instead of restoring it. Legacy publish/clone APIs retain
compatibility but have no management UI. No Tauri plugin, command or sidecar
bundle is changed; packaged-native and non-macOS launches remain unqualified.

Context and the main runtime use this same library. Context's Root-KPI recall
can show a provisional choice when the file is available. The local Supervisor
resolves new-tree requests against a run-local catalog snapshot unless the
user has already pinned a version. Catalog and read operations preserve
selection. An explicit selection binds a receipt for the read version and
hash. A recorded gap lets the run build from user facts. Durable V2 selection
authority remains part of the corrective program.
See [ADR-010](adr/ADR-010-local-skill-library-and-context-selection.md).

## Personalisation and user instructions

Personalisation is an origin-local Zustand preference in vdt-studio-state:
{instructions:[{id,enabled,text}]}. The previous single {enabled,text} normalizes
into one stable legacy-user-instruction entry, retaining its state. No SQL
migration or graph field is added. Project-rule editors, their dedicated PATCH
field and the project-rule store action are removed. Existing project metadata
is retained but ignored by new personalisation snapshots.

Only enabled entries, in saved order and separated by blank lines, form the
effective userInstructions string. Entries are bounded to 20, each to 1,500
characters, and their combined text to 3,000 characters including separators.
IDs and disabled text stay in browser preferences rather than model prompts.
Project identity cannot change the effective instruction list. Server admission
strips retired projectRules from starts/follow-ups; new Smart contexts do the
same. Historical snapshot/journal readers still accept the former bounded field.

Initial CLI/Model Agent context, legacy userRequest, HTTP turns and native local
observations retain the effective instructions. Follow-up user instructions
refresh or clear the snapshot; questions/approvals retain the current run context.
Instruction text grants no tool or provenance authority. Smart hashes, cache and
scheduler generation include active instruction text. Complete instructions stay
inside the existing request bound; optional context uses omission reporting.
Immutable committing/Undo receipts preserve their replay contract. See
[ADR-011](adr/ADR-011-personalisation-and-project-rules.md).

## Selected KPI message context

The composer derives its Selected KPI indicator from the active VDT's current
selection. New chat starts capture the valid selected ID alongside the current
project; explicit follow-ups send that message's selected ID. The Supervisor
resolves a bounded `selectedNode` definition from its authoritative builder for
initial context and each follow-up. Queued human inputs embed their own
snapshots so later selection changes do not rewrite an earlier message. The
visible chat preserves original user text. Definitions over 2,000 serialized
characters fall back to identity with `contextTruncated`; missing targets fail
admission. This uses existing request/checkpoint persistence without new storage
fields, mutation permissions or finish authority.

The empty-chat hook derives three local drafts from current graph and selection state. It does not dispatch the compatibility task `suggest_chat_starters` or delay Suggested KPI metadata lookup. Explicit user actions authorize new model generation. The selected node ID travels through the normal chat context.

`chatKpiContextExcludedVdtId` is transient UI state, separate from the inspector's
`selectedNodeId` and excluded from persistence. The clear button and empty-pane
click set it for the active VDT; `selectNode` clears it even when selecting the
same node. Explicit null start options suppress automatic selection fallback.
Follow-up `selectedNodeId: null` clears runtime selection and emits an explicit
`selectedNode: null` context in the Supervisor's model-facing human input.
Omitting the follow-up field keeps the existing compatibility behavior.

## Smart KPI preparation and explicit apply boundary

Preparation policy `smart-kpi-preparation.v12` retains the v5 direction rules and requires at least two components
per alternative in model output and rebuildable cache admission. Store preview
and new Add also reject retained singleton proposals before journal reservation.
Wire proposal
validation stays backward compatible for historical committing journals; no
saved graph or receipt is migrated. The bounded prompt requires substantive
factors and separates missing measurements from an unsupported definition.

The current-policy validator additionally takes the host-built context. It
restricts proposed source IDs to active direct children and rejects exact
normalized target/ancestor/sibling name copies. Materialization, scheduler,
contextual cache lookup/write and new store preview/Add apply this check. Policy
v10 invalidates older rebuildable outcomes; generic historical wire validation and
committing receipt replay are unchanged. Ancestor/sibling formulas remain context
for understanding the target; the shared prompt prohibits algebraic reversal,
including new aliases for a parent. This direction guard is separate from the
general manual compiler, which still supports explicit shared references.

The shared task has no fixed domain guidance catalog. Its input is the bounded
project context, exact Context-selected Skill and existing arithmetic recipe
catalog. Domain definitions belong to the selected Skill and actual project's
`businessContext`, assumptions and model plan;
they are untrusted project data, not new tool authority. No industry-keyword
router or implicit library selection is added. The complete project context is
fingerprinted, so even an omitted tail invalidates stale preparation results.

Context summaries retain at most three assumptions of 160 characters per node.
Project business prose may retain up to 8,000 characters. The context builder
reserves instruction, recipes, schema and escaped provider-envelope bytes.
Ancestors are ordered by distance. Under pressure, distant ancestry, plan rows
and optional prose give way before nearby siblings, children and immediate
parents. Root and target remain explicit, and omission flags/counts remain
visible. The graph allowance remains 24 KiB; full selected Skill content has a
separate 128 KiB allowance. Accepted personalisation is measured with the Skill
and graph in the final 192 KiB input cap. The HTTP body is capped at 208 KiB
including provider configuration.

Codex binding identity includes policy, selected executable/version and config
metadata; `models_cache.json` refresh metadata is excluded. Model selection and
credential epoch checks remain at Add/revalidation. Explicit Refresh/Retry
re-admits metadata before requesting a new attempt. Scheduler deduplication
precedes cache lookup so background prewarming cannot replace an in-flight
explicit attempt with an old artifact. Clean UI drafts adopt an explicitly
refreshed proposal; dirty drafts retain their source and require Review latest.
Action feedback is target scoped.

`smart-kpi-storage-codec.ts` supplies a quota-only fallback in
`studioStateStorage`. The ordinary editor JSON remains the first write attempt.
If it exceeds origin quota, `smart_kpi_storage.v1` references repeated Smart
base/candidate/request data and shared version snapshots, plus Undo's applied
identity/checkpoint. Null placeholders preserve property order. The decoder
restores the original logical journal and exact serialized request order before
Zustand hydration or `smartKpiJournalPersisted` readback. A length/checksum covers
the expanded record so changed anchors or invalid references fail closed;
unsupported/corrupt encoded records are retained and cannot be overwritten by a
default editor state. The checksum detects corruption, not authorship. All
existing journal, execution, head/runtime CAS and acknowledgement checks remain.
Original legacy editor JSON is readable; stored VDT/API schemas and idempotency
bodies do not change. No snapshots, drafts or shared caches are deleted to fit.

Smart's transient cards render through a React Flow `ViewportPortal`, with
collision-aware graph-space placement and dashed presentation connections.
They never enter controlled React Flow nodes/edges or the persisted project.
`smart-kpi-targets.ts` owns Input-leaf eligibility, shared by canvas controls,
activation and the scheduler. Child edges of any relation or an existing formula
exclude the target. Requests/retries fail before context/cache/provider work;
selected/visible/new-child batches filter before their caps. Semantic target
changes cancel obsolete preparation. Post-apply Undo uses a compact canvas
receipt when the parent is no longer eligible. The duplicate card agent shortcut
is removed, while the compatibility runtime action remains.
The existing retained incoming draft, local preview/compiler and atomic revision
apply/Undo ports remain authoritative. Viewport reveal changes only the camera.
Manual entry retains its screen-space panel. This presentation change does not
alter the preparation wire contract, model admission or durable journal format.

The formula/mixed revision uses strict `incoming_kpi_apply.v2` drafts and
`smart_kpi_operation.v2` journals. Preparation-free context/preview ports feed the
pure full-project compiler; one immutable resolved alias/formula/candidate is
saved through the existing authority. Historical v1 committing receipts replay
their exact request without new proposal validation or recompilation. See the
[incoming contract](architecture/SMART_KPI_INCOMING_CONTRACT.md).

The new-Add compiler derives bounded type-only repairs for formula-free
`calculated` nodes declared as plan inputs with no mathematical children. It
validates a virtual repaired base, appends those repairs to the same changeset
and validates the complete resulting hierarchy. Context/fingerprints and the
checkpoint remain based on the original graph. Preview never publishes repairs;
committing v1/v2 journals still replay their exact captured candidate.

`vdt-core/src/suggestions` owns strict contracts, semantic fingerprints, canonical
recipe provenance and one-layer compilation. `vdt-agent/src/smart-kpi-recipes.ts`
projects canonical blocks into browser-safe generated data; Node skill loading
never enters browser imports. The harness task and separate Smart runtime executor
make one completion. The service owns same-origin JSON/stream admission, explicit
provider selection, pinned API transport and terminal requestId cancellation.
Client, HTTP host and common runner/sidecar enforce active workspace ownership;
unknown cleanup quarantines the execution across component disposal and browser
reload for the host session. No durable agent lease/CAS authority is introduced.

Ordinary structured-agent Cancel reuses `pendingIncomingKpiRestart` as a scoped
stop marker, retaining it across errors/reload until the terminal cleanup receipt
and snapshot are confirmed. The current graph is preserved and the old run joins
the callback fence. Sequence 4 permits only the current epoch's runtime
`RUN_CANCELLED`/`cancelled` event to obtain a fresh bounded audit fence after its
ownership fence expires; it does not renew execution authority. Repair of an
already aborted controller first closes it, then verifies the same binding/epoch
before appending that terminal fact through fresh persistence. Epoch takeover,
provider restart and graph writes remain outside this repair.

`smart-kpi-cache.ts` persists only validated proposals and LRU metadata in its own
origin-local IndexedDB: 256 entries, 2 MiB and 7-day TTL. Corruption/quota errors
isolate storage and retain a bounded memory fallback; negative results use a 30 s
memory-only cooldown. Semantic context, preparation-policy version,
catalog/schema/validator and stable backend,
model, binding and credential identity key reuse; admission IDs, heads, layouts,
scenario numeric motion, raw prompts and secrets are excluded.

The workspace scheduler keeps one in-flight job and a bounded queue. The editor
opts into explicit provider preparation. Passive requests can use metadata,
Library and cache. Misses remain idle until Prepare, Retry or Refresh. Legacy
callers can still opt into prewarming. Unknown cleanup quarantines execution.
Semantic graph hashes are shared/memoized, never recomputed on hover. Frozen
list/selection and action-time revalidation APIs connect the editor to preparation.
`smart-kpi-transaction.ts` compiles one immutable candidate and checkpoint, reserves
before awaiting, reconciles ordinary pending writes, and uses ADR-004's actual
revision/runtime CAS. Only an acknowledged, still-owning exact candidate can
publish. A fresh authority read rejects superseded idempotent receipts. Unknown
outcomes (including retryable409 and uncertain503) replay the original body/key/CAS;
known policy rejects and conflicts do not become a new-head retry. An owner/VDT
marker blocks another Smart Add and automatic save of a conflicted draft until an
actual stored reload; the same-active editor shortcut cannot clear it. Undo requires exact post-apply content and authority,
then appends a new revision. The checkpoint remains in Versions.

`smart-kpi-scope.ts` derives owner/VDT and period from current root assumptions and
the stored record; absent/conflicting/custom calendar evidence is retained honestly.
Compatible per-trip formulas do not require a fabricated monthly grain.
`smart-kpi-decisions.ts` separately retains explicit canonical role decisions,
bounded to 128 entries/256 KiB UTF-8/7 days. A validated model decision or accepted
canonical parent-child role supplies Library applicability; names/tags do not.
Accepted child roles are ready before new-node publication/prefetch.

Formula-first preparation admits audited recipes or formally checked generic
definitions. Formula-null starting rows require an explicit edited formula before
Add. Existing sourced/context graphs stay readable; future accepted parents become
calculated only after the local numeric Add gate resolves every effective input
and verifies baseline equality. Missing values, a custom period or no recipe
match alone do not prevent preparation. Genuine model
empty results retain their bounded rationale and limitations through the client,
memory cooldown and escaped panel text. Provider/validation errors remain failures.
Changing preparation policy invalidates rebuildable outcomes independently of
the unchanged proposal wire schema and formula validator.

`incoming-values.ts` resolves existing materialized graph values, user numeric
text, a uniquely invertible last input and optional illustrative allocations.
The reference is the evaluated current
parent, then its retained source value, or an explicit user reference when both
are absent. It never changes known source values to fit. Add materializes finite
inputs with user/derived/assumption provenance in its existing changeset and pins the
resolution in the immutable journal. Recovery checks that resolution against
its captured base and candidate; historical committing v1/v2 bodies without
numeric evidence retain exact replay. Preview/editing invokes no model, raw-file
read or mapping refresh. New source facts are not inferred from KPI names.
Proposal-backed UI drafts enable `estimateMissingValues`; manual drafts can opt
in. Deterministic unit-aware seeds and a solved free operand provide a reconciled
illustration. `estimatedAliases` retains assumption status when estimated text is
edited; disabling estimates clears those estimated edits rather than relabelling
them as facts. Unknown parent references require explicit entry and an optional
`referenceValueEstimated` flag. Parent and input assumption metadata are validated
with the pinned resolution during recovery, alongside their numbers.

The exact committing journal is read back before a stored POST. Browser quota
failure cannot throw after in-memory publication or reclassify an acknowledged
commit as unknown. Recovered candidate/input/CAS/ownership/checkpoint disagreement
retains evidence and blocks replay. Pre-Smart historical chats remain readable;
Continue starts a fresh run with the current graph, while old queued callbacks
stay fenced. Bounded store/native source and protocol reviews passed, as did
local Chrome prepared-control, stored Add/reload/Undo and reconciliation fixtures.
A stored Smart chat card can recover from a dropped response through the
existing idempotency replay. The originating action, owner and base must match
the stored receipt. Before displaying completion the browser compares the live
workspace scope and draft with an authoritative read of the current saved head
and its pending state. A later revision or Undo invalidates the old card.
Cache/scheduler have no revision authority. See
[validation and qualifications](PRODUCTION_READINESS.md#smart-kpi-validation) and
[ADR-008](adr/ADR-008-smart-kpi-preparation-and-explicit-apply.md).

Existing plans are extended atomically with the proposed graph. Inputs can own
context-kind/contextual-edge explanations while remaining factor leaves. Only
the internal incremental-user inspector purpose reports root grouping as a
construction warning. Default agent inspection/finish keep it blocking; all
other hierarchy errors remain blocking in both purposes.

Planned non-numerical reference containers are derived from the root decomposition plan and shared by calculation, runtime backlog summaries and web rendering. They require planned context children and no numeric value/formula; numeric leaves and active factors retain ordinary validation. Root reference-column grouping is an agent construction/finish policy, deliberately separate from JSON import shape validation so historical plans can still be inspected and repaired.

## Decomposition plan and branch repair

The optional `VdtNode.decompositionPlan` root metadata holds the agent-authored version-1 factor plan, or the plan copied from an explicitly selected complete topology. It is a permitted internal node change-set field, not an unrestricted public `vdt.update_node` argument. Existing node-update preview, approval, revision-CAS, receipt, undo and snapshot paths persist it without a storage migration. Formula and visual-edge storage remain separate fields. Default model validation requires mathematical link/formula agreement or explicit shared references; full-tree Supervisor policy additionally checks the declared construction hierarchy before finish. The host validates structure and declared shared references, not domain selection or business formulas. Branch reparenting is one ordinary edge change-set transaction, with no numeric or formula rewriting. Legacy/manual project reading and arithmetic stay backward-compatible.

## Project deletion

Sequence 5 extends the exact historical Sequence 4 manifest with scoped project
deletion guards. `SqliteVdtDatabase.deleteProject` reserves only the selected
project's runs, purges their engine/session/coordinator history, and removes the
revision journals and project in one immediate transaction. Foreign keys remain
enabled, with cyclic references deferred until COMMIT. The project cascade
clears the run scopes; failure rolls all database changes back before filesystem
cleanup. Project directories are removed only after commit.

Legacy adoption hashes move into immutable deletion receipts. Startup combines
them with verified live adoptions and checks the original Sequence 3 transform
result and cardinality; historical SQL, application records and manifest hashes
remain intact. Shared approval policies and migration backups are retained.
This is complete-project cleanup; individual VDT audit cleanup and secure media
erasure are not implemented. See [ADR-009](adr/ADR-009-project-deletion-with-agent-history.md).

## Project file library

Project files are now owned by the SQLite workspace project, with explicit
many-to-many tree associations. The web **Files** tab/dialog keeps its listing and
operation state in the mounted component, reads persisted metadata through the
local file API and does not put file bytes in Zustand/localStorage. A project can
upload before its first tree exists. Builder computer/saved-source selection
retains/attaches immediately; analysis remains a separate operation.

Immutable `files/<datasetId>/{payload.bin,metadata.json}` stay in their existing
locations. Separate `display-name.json`, `archive.json` and
`vdts/<vdtId>.json` sidecars hold labels, reversible archival and attachment
availability. Each sidecar is replaced atomically through its own unique
temporary file. Independent tree associations do not share a mutable manifest.
Legacy metadata `vdtId` supplies the original association unless a sidecar
overrides availability; no SQL migration or source rewrite is needed. Listings
read metadata only. Original reads still validate full size/hash and paths.
Detached/archived originals remain readable by previously associated trees for
saved graph/run references. Attach/restore is explicit; archive is not erasure or
access revocation. Discovery projects a shared source's metadata into the actual
analysis VDT while keeping immutable source identity/hash and separate run/graph
ownership. The existing agent dataset adapter continues listing only current
attachments of its admitted VDT.

For a populated target the server can persist a detached discovery run and
return its run and review IDs in a file handoff. Only a newly finished chat
run can automatically open this comparison. The editor fetches the scoped
snapshot, verifies the active revision and uses the same file review store
and reconciliation route as manual import. Restoring history cannot turn a
later message into approval. See [data ingestion](DATA_INGESTION.md).

## Experimental retained-source session path (2026-10-17)

`packages/data-harness` exports the deterministic retained-source parser without invoking its semantic model loop. `packages/vdt-agent-runtime` owns the five injectable `data.*` tools and aggregation/materialization contract. The trusted-local web dataset adapter derives owner scope from the run, reads immutable retained bytes and verifies the content hash; tools receive no model-controlled filesystem path. Query writes enter the ordinary proposed mutation and revision pipeline. These observations are static; no refresh engine or executable data mapping was added.

The web host may keep an explicitly admitted OpenAI research provider in process memory for one hour. Dynamic research resolution preserves explicit environment configuration and uses the session only as an otherwise unconfigured fallback. OpenAI binding start with research enabled is the admission path; credentials are absent from durable snapshots. CLI output-schema files are private run-state artifacts removed after each completed child process.


Last reviewed against the working tree: **2026-08-26**.

## System Context

```mermaid
flowchart LR
    UI["Next.js workspace and Tauri webview"] --> APP["Application state and execution client"]
    APP --> CORE["VDT Core"]
    APP --> API["Next.js API routes"]
    API --> AGENT["VDT Agent Runtime"]
    API --> DATA["Data Discovery Harness"]
    API --> STORAGE["VDT Storage"]
    AGENT --> SKILLS["Local Skill Library"]
    AGENT --> ENGINE["Bound Agent Execution Engine"]
    ENGINE --> GATEWAY["VDT Tool Gateway"]
    GATEWAY --> CORE
    AGENT --> AI["AI Harness and Model Bridge"]
    DATA --> AI
    AI --> PROVIDERS["API, Local HTTP, Subscription CLI"]
    PROVIDERS --> RUNNER["Paired Local Runner or Desktop Sidecar"]
```

## Design Principles

- AI proposes meaning and structure; deterministic code validates and calculates.
- The user owns approval and must see assumptions, unresolved questions and material evidence.
- Provider execution is bounded by registered tasks, schemas and reviewed manifests.
- The run binds to exactly one cognitive engine/profile/backend/model/session;
  deterministic supervision and the VDT Gateway retain mutation authority.
- A qualified external agent may call only approved VDT application tools;
  external coding agents do not control the app, repository, shell,
  filesystem, database or provider settings.
- Projects, revisions, datasets and evidence require explicit ownership and immutable identities.
- Preview/sample artifacts are not calculation sources.
- Security and documentation are part of the implementation contract.

## Workspace Packages

| Package | Responsibility |
|---|---|
| `apps/web` | Next.js UI, API routes, Zustand UI/draft state and execution-client boundary |
| `apps/desktop` | Tauri shell, reviewed native commands, sidecar host and private IPC |
| `packages/vdt-core` | Graph/domain types, change sets, formula parser/evaluator, validation, scenarios, comparison and export |
| `packages/vdt-storage` | SQLite project metadata, strict atomic revision commit/recovery, production Sequence 3–5 migrations, scoped project deletion, conversations and filesystem layout |
| `packages/vdt-agent` | Current V1 skill parsing/classification/retrieval and recipe compilation; target single-copy repository contracts |
| `packages/vdt-agent-runtime` | Compatibility decision loop plus session contracts, Supervisor, VDT Gateway, Event V2 outbox, receipts, finish verification, research tools and mutation pipeline |
| `packages/data-harness` | Experimental file parsing, profiling, semantic inference, data-agent loop and mapping proposals |
| `packages/ai-harness` | Task prompts, schemas, provider abstraction, local validation and repair |
| `packages/model-bridge` | Backend registry, task/schema IDs, safe parsing, subscription adapter contracts and default-off external session-engine adapters |
| `packages/local-runner` | Loopback API, reviewed backend manifests, process isolation and desktop sidecar runtime |
| `packages/cli` | Deterministic validate/calculate/export commands and runner launcher |
| `packages/ui` | Shared UI primitives |

## Primary Runtime Flows

### Manual project flow

`UI edit -> local command/change set -> core validation/calculation -> save revision -> SQLite metadata + revision file`

W0.1 routes all production revision writers through one domain `commitVdtRevision()` boundary. It validates strict canonical payload bytes, reserves idempotency/attempt/head state under CAS, publishes a revision-ID path with `O_CREAT | O_EXCL` no-clobber semantics, fsyncs the file and directory, and only then commits the active head. Manual/create APIs and agent persistence use the same boundary; list/load responses expose persisted project runtime state and per-VDT heads.

The editor persists the head and runtime compare-and-swap values that belong to its draft. It advances that base after loading the corresponding saved snapshot or receiving its own commit receipt. Summary refreshes can update the displayed server head independently. A terminal manual conflict preserves the draft and blocks fresh saves until the user explicitly loads the stored revision. An older browser draft with no verified base follows the same reload path. Ambiguous writes retain their original request and idempotency key.

An agent continuing a stored VDT starts against the editor's saved revision
and runtime generation. A verified snapshot binds the run's saved project to
its committed head. The active editor adopts that pair only while it still
owns the corresponding draft, preserving later local edits and any newer
server head learned from another tab. Confirmed cancellation may hand off a
verified partial save through the same draft-ownership and revision checks.
A run that loses the revision fence can still be opened from history, with
its conflicting write left unapplied.

Zustand still persists substantial draft state. SQLite-only durable ownership, metadata/revision atomicity and broader dirty-state reconciliation remain W0.5 work. Windows storage durability is not verified.

The workspace rail uses a direct Home link to `/`; the editor header's back link targets `/projects/<projectId>`. Project/editor route synchronization gives changed URL parameters precedence over the workspace snapshot. Store-driven navigation retains its target until Next.js commits the URL, and asynchronous bootstrap/VDT selection blocks reverse URL writes until it settles. An unchanged route can still reflect a newly created local VDT in `?vdt=...`.

`useWorkspaceRouteSync` owns transient bootstrap readiness keyed to the URL
project ID. Cached project summaries select their workspace immediately and
refresh in the background. Cold project routes retain the shared route/Suspense
loading and retryable error surfaces. Direct VDT selection already returns the
owner summary, so it does not first fetch the complete project library.
`GET /api/vdt/projects?projectId=<id>` uses the existing explorer envelope for one
validated owner; scoped responses merge into the client library. Abort and
generation/context guards discard superseded refreshes. Project form drafts
survive background updates. Retry explicitly reloads instead of trusting cache.

Project summary activity counts use SQL aggregates and never decode history
payloads. The AI-run counter is omitted; the legacy optional browser field is
accepted only for persisted-state compatibility. AI history records remain.

Ready-state migration admission retains at most 32 verified immutable backup
generations per process. The cache binds the absolute path, complete evidence
and expected schema to device/inode, ownership/mode/link count, size and
nanosecond modification/change times. Missing/nonregular files, changed evidence
or generations and SQLite journal sidecars miss the cache. Cold admission runs
the complete byte-hash, integrity, schema and foreign-key checks. Actual
migration/recovery always performs full verification. Live database checks and
revision byte/hash verification remain active; no database connection or backup
contents are cached. This assumes trustworthy local filesystem metadata; silent
media corruption with unchanged metadata is rechecked on cold admission and
before backup use. Native/Windows performance qualification remains separate.

On macOS the foreign-key migration latch uses the system `/bin/df` to check
the data directory against the APFS and HFS filesystem names. Darwin's numeric
type IDs can vary by host. The check fails closed and runs alongside the
existing directory owner, mode, no-symlink, device/inode and fsync checks.

The home creation dialog sends name plus client/site/year metadata through one
`createWorkspaceProject` / `POST /api/vdt/projects` request. It uses the existing
SQLite metadata field, with no follow-up PATCH or schema migration. Home search
filters the loaded project summaries in the browser; the query is transient and
does not change saved project data.

`WorkspaceNavigationLink` intercepts normal client navigation through those two editor links and awaits the existing `saveActiveWorkspaceVdt` CAS/idempotency operation. The manual revision route reuses the active revision when the expected head and runtime match and the submitted canonical payload equals the verified stored payload. That path creates no revision file, journal entry or generation change. Changed snapshots use the existing atomic commit. A failure preserves the editor and displays a navigation error. A save covering an older in-flight snapshot also blocks leaving. Successful Back navigation uses the route-sync hook's explicit project intent, superseding any pending creation route.

Successful Home navigation marks a single-use in-memory identity after saving.
The identity contains the active panel/project/VDT, graph reference and revision,
revision-base reference, and pending revision/create journal references. The
Home page consumes it once, including on mismatch. Replacing only the workspace
wrapper during a background summary/loading/error refresh cannot invalidate a
saved Home intent. Changed scope, graph, base or journals still refuse it and
retain the existing cold-draft recovery path. No persistent intent suppresses
startup restoration.

### Scenario comments and presentation

`vdt-core` exposes typed commands for scenario creation, cloning, renaming,
main selection, deletion, numeric overrides and per-KPI comments. Commands use
scenario and KPI IDs. The caller supplies the operation ID and timestamp.
Creation and cloning derive the new scenario ID from the operation ID so the
same operation can be retried against a project that already includes it.
Deletion returns the neighboring fallback for the editor's local selection
and promotes that neighbor if the deleted scenario was main. The editor owns
the active tab independently of the project's main scenario.

An override uses an absolute finite value. Zero applies as a value and null
clears the override. Fixed-in-scenario KPIs reject override edits and ignore
override values retained from earlier edits. The shared comparison reads the
input snapshot with the same scenario engine as the editor. It returns the
root baseline, scenario value, delta and unit with previews of up to 20
impacted KPIs, errors and warnings each, plus their full counts. Scenario Mode
uses the full engine trace for its detailed local display.


`VdtScenario.comments?: { nodeId, text }[]` stores per-KPI action notes separately
from numeric `overrides`. `updateScenarioComment` updates only the addressed
scenario, and clone copies both collections independently. Ordinary project
draft/revision serialization, the JSON importer and version snapshots retain
the optional comments; older projects need no migration. The importer validates
each entry so the strict revision round-trip preserves the new field. Comments
do not enter formula evaluation or create numeric overrides. The Excel exporter
copies the selected scenario's comments by KPI ID into column F of `Scenario Mode`.

Scenario Mode owns transient trace expansion and numeric editing drafts. Trace
expansion resets on each dialog mount and does not alter the inspector's saved
panel state. Resting fields use Baseline's English comma grouping, decimal dot
and two-decimal display precision. A text input with decimal input mode and
spinbutton semantics avoids native number-input locale substitutions. The
scenario-specific parser accepts plain or correctly comma-grouped finite numbers;
invalid drafts cannot clear an existing override. Keyboard arrows retain the
decimal step grid. Focus exposes the exact value and live edits use the unrounded draft.
Focus and blur alone never write numeric changes.

### Editor version flow

`Versions -> selected project.versions checkpoint -> deterministic base comparison / checkpointed restore -> existing draft and revision persistence`

`vdt-core` owns snapshot cloning, the 20-entry FIFO and `restoreVersionWithCheckpoint`. The restore helper resolves the original target before adding the backup so the oldest target remains restorable at capacity. Named saves, renames and checkpointed restores use the shared core version operation with a host-supplied operation ID and timestamp. Named saves use that ID to identify a retry while the snapshot remains in history. Automatic snapshots from existing callers still derive an ID with a collision-checked sequence. Embedded snapshots retain scenarios and source references and omit nested history before cloning. The version comparison reads the same base calculations for the editor and other operation callers and reports scenario and source changes separately.

The project workspace compares two saved VDT revisions through the existing comparison route. The editor verifies both revision scopes and uses a deterministic ID for the ordered pair. A competing submit can reopen the same result. Changing projects cancels the previous panel request and clears its visible result.

Blank, example, copied and imported VDTs share the existing create-and-initial-revision transaction. The editor pins the selected project and repeats the exact journaled request after an ambiguous response. Duplication reads the selected saved VDT in the same project. Portable import validates the local snapshot and detaches external bindings before submission. The currently open draft and original saved VDT retain their own revisions.

Chat `scenario.save` uses the shared scenario operation to save a name and its stated overrides as one revision. It reuses a uniquely matching name in the current VDT. Repeating the same overrides makes no new revision. It preserves other overrides and the baseline graph, and returns the scenario ID for comparison and export.

The web store owns manual checkpoint naming, automatic readable pre-change names, revision increments, restored selection/brief reconciliation and `project_replaced` notifications to an active agent. UI presentation also translates legacy automatic labels. Restore preserves saved node positions. A non-persisted Undo record identifies the backup and restored graph/scenario/source/review references and active VDT; later model changes, missing backups or a different VDT invalidate one-click Undo. The backup itself stays in `project.versions`, including localStorage recovery and ordinary saved VDT revision payloads. This does not introduce a second revision API or close the existing W0.5 persistence/ownership gaps.

### Excel export flow

`UI Export Excel -> createExcelWorkbook(project, activeScenarioId) -> Uint8Array workbook -> browser Blob download (<VDT display name>.xlsx)`

The local chat download handler uses the same core operation. The host describes a workbook with an ID, saved revision, resolved scenario, filename and same-origin download URL. The URL checks the persisted run’s project and VDT ownership before reading the immutable revision and serving its workbook. Repeated requests for the same run, revision and scenario resolve to the same descriptor. An unavailable revision or requested scenario returns an explicit error. Providers receive the descriptor without workbook bytes or a host filesystem path. The Model Agent catalog exposes `export.excel`. The chat activity panel renders the workbook descriptor from the run's retained artifacts.

The browser calls the deterministic `vdt-core` exporter with the complete current project and selected scenario ID. The exporter creates Office Open XML sheets, styles, native border connectors, a native Source table and live formulas in memory, then packages them with `fflate`; it does not call a provider or upload the workbook. `getExcelNodeCells(project)` exposes the VDT stable node-ID-to-cell mapping, and `getExcelWorkbookCells(project, options)` exposes Source/scenario references used by formulas and tests.

Visible sheets are ordered `Scenario Mode`, `VDT`, `Source`, `Guide`, followed by hidden `_Scenario Calc`. `Source` owns editable numeric values for formula-free KPIs, with `KPI`, `Value`, `Source`, `Comment` columns. VDT Baseline formulas compare `SourceInputs[KPI]` with immutable exported human-label keys on the hidden calculation sheet. A `SUMPRODUCT` equality guard requires one matching label; `INDEX` resolves Value using row 1 for a single-row table or `MATCH(TRUE, INDEX(...,0),0)` for larger tables, without comparison-criteria or wildcard interpretation. Unique human-readable KPI labels are stable lookup keys, permitting table sorting/filtering; labels must remain unchanged.

`VDT` places parents left of children with two narrow connector columns between KPI columns. Its Potential formulas consume the same selected scenario calculation as `Scenario Mode`, including a non-main selection or scratch analysis without configured scenarios. `Scenario Mode` uses the selected scenario, or the first scenario as fallback, for totals and driver analysis. Each unconfigured Scenario value is a same-sheet reference to its Baseline cell. The calculation sheet recognizes that exact default formula on formula-bearing drivers as absence of an own override; upstream scenario inputs can therefore recalculate them. Replacing the default reference with a numeric value applies an override. Default-reference recognition uses native `FORMULATEXT` with `IFERROR` and requires Excel 2013 or later. The hidden `_Scenario Calc` sheet evaluates combined and isolated driver cases with live formulas; combined root change minus the sum of isolated effects produces the interaction residual. Scenario Mode keeps compact totals and places the Multiplicative effect label and value on one row; `Guide` holds explanations and errors.

`Scenario Mode` appends `Comment` in column F while existing numeric references
remain in A–E. `getExcelWorkbookCells` exposes a `commentCell` for each driver
and additional override. Selected-scenario comments are matched by stable node
ID and serialized as inline strings, including when no numeric override exists.
Existing wrapped zebra styles and text-height sizing apply to the 64-character
column; legacy/scratch scenarios leave it blank. This is an exported editable
snapshot without application synchronization and is independent of `Source`
provenance comments.

Native conditional formats select literal-space thousands grouping by displayed magnitude without changing Excel's global separators or rounding stored values/formulas. Numeric displays use two decimals; magnitudes at least `1e48` use scientific notation. Base/Potential prefixes keep negative signs with their numbers. Percentage caches use the application's 0–100 scale with a literal percent-sign format. Source/Comment metadata does not establish external refresh connections.

Cached values come from core calculations, and workbook settings request recalculation in Excel. Collapsed/filtered canvas state does not limit export. A filename helper preserves the VDT display name except for filesystem-unsafe characters, trailing Windows dots/spaces and reserved names. A binary download helper preserves workbook bytes and revokes its Blob URL after the download click. **Export to Excel** downloads the editor workbook. **More exports** uses the CLI JSON and Markdown serializers. Full project archive import and export with source attachments remain planned.

### Agent flow

Public legacy compatibility flow:

`POST /api/agent/runs -> first agent_decision-v2 (also supplies the first UX message) -> repeated agent_decision-v2 -> 1 tool or 2-6 sequential tools -> structured feedback -> validate/calculate -> SSE snapshot/events -> user review`

The agent runtime is a real iterative loop. A single user-selected provider/model owns the whole run. The legacy orchestrator no longer makes the independent `orchestrator_first_response` cold call; that contract remains registered for compatibility, while the first `AgentDecision.statusMessage` preserves the first visible agent reply. Batches stop on the first error, pause or approval; `deepen_node` remains a one-call, one-layer exception. Parent formulas can be proposed atomically with sibling additions, and a bottom-up formula backlog blocks ordinary finish until the graph is valid and the root calculates to a finite value. Decision context is capped at 24 priority nodes and 12 events, with node/subtree tools available for expansion. Step-limit exhaustion is a persisted `needs_user_input` pause resumed by `continue_run`, not a terminal failure. Tools are registered and Zod-validated, but the JSON Schema summaries shown to models omit types/required/enums for most tools. Restart auto-resume and complete manual-change reconciliation remain open.

Session-oriented ADR-006 foundation:

```text
UI / API
  -> VdtRunSupervisor (lifecycle, binding, checkpoint, recovery, finish)
     -> exactly one AgentExecutionEngine / AgentRunSession
     -> VdtToolGateway
        -> receipt -> allowlist/policy -> preview -> validate -> calculate -> apply
        -> vdt-core and durable project authority
```

`model_agent` uses structured turns owned by
`InProductModelAgentEngine`; `external_cli_agent` uses a qualified persistent or
checkpoint-resumed CLI session. The engine wire cannot supply run/project/actor,
permissions, revision or idempotency authority. The Gateway derives them from
the immutable server binding and serializes mutation work. At the engine port,
one initial context is followed by deltas. A persistent transport sends that
context once. The currently unqualified stateless HTTP adapter instead carries
a required server-private semantic checkpoint capped at 16 KiB, the confirmed
cursor/hashes and only the current delta; it never replays the raw project,
catalog or full transcript. That semantic checkpoint is process-private, so the
adapter advertises `supportsResume=false` until it has durable state or a
provider-native continuation. Questions, approvals and finish are durable
control checkpoints in the same logical session.

Structured Model Agent checkpoints optionally include server-owned
`modelAgentLoopState` with the consumed turn count and at most 500 hashed
tool-failure counters, each capped at three attempts. New checkpoints preserve
these limits across resume epochs; older checkpoints initialize them to zero.
The public route passes `options.maxSteps` (default 40, cap 60) to the engine.
Three repeated tool/constraint failures terminate before another inference,
preserve the draft and release the Supervisor controller. A successful call to
the same tool clears its failures; a confirmed project mutation clears failures
across tools. Unrelated reads and changing call IDs cannot reset counters.
Turn-limit exhaustion is also terminal today; structured budget continuation
remains an implementation gap. No provider fallback is introduced.

For the structured Model Agent path, the Gateway captures the server-side
builder revision. A manual edit that lands during inference makes the next
mutating or finish call fail with `STALE_REVISION`; no mutation runs, and the
same session receives a compact `manual_reconciliation` delta at a durable
checkpoint. Approved proposals also recheck their base revision before apply.
Their server-only apply is serialized with model tools, reserves a Sequence 4
receipt before mutation and replays the terminal result by stable proposal and
selection identity. This is still not the complete ADR-005 cross-process
ownership/merge coordinator.

The working tree implements the engine ports, Supervisor, Gateway, compact
execution projection, receipt/checkpoint schemas, Event V2 hash chain,
deterministic finish verifier and a default-off Cursor ACP canary. A registered
server-owned structured Model Agent binding now instantiates this stack through
the public start/message/cancel/SSE routes. Its server-owned definition is
registered but disabled and omitted from discovery unless
`VDT_MODEL_AGENT_ENABLED=true`; the legacy provider-ID loop requires its own
explicit production compatibility flag, and there is no automatic
profile/backend fallback. Cursor has no accepted hard-isolation qualification.
On macOS, `run.command` holds a per-checkout file lock while its supervisor owns
the Next.js child. Status and Stop use a private Unix control socket. Stop waits
for the owned child to close. Port inspection checks for conflicts and verifies
the listening process before opening the browser at `http://localhost:3000`.

The trusted-local development launchers explicitly enable unverified CLI
checkpoint sessions. Codex adds immutable model-specific binding IDs, derived
from a SHA-256 model identity, only for validated IDs returned by its
authenticated host CLI catalog. The browser selects an existing binding and
checks its backend/model before enabling Send. Production still rejects the
canary; failed catalog discovery retains only the host default until restart.
When the AgentRunStore is SQLite-backed, the route uses the
normalized Sequence 4 tables as primary Supervisor authority and the V1 run row
as a secondary projection; an Event V2 commit remains authoritative if that V1
projection temporarily fails, and the projection is deterministically caught
up from the V2 chain. Pre-provider `in_flight` exchange state is durable.
Restart auto-resume remains fail-closed as `recovery_required`; a recovery
coordinator does not yet reconstruct the builder or restore paused
interactions. The Supervisor can hydrate and finalize a verified finish receipt
only under the exact successor recovery epoch, but no public coordinator invokes
that path automatically.

`vdt.instantiate_subtree` deterministically clones a validated subtree,
remapping its IDs and internal formula references. Enum mismatch diagnostics
and numeric comma parsing are local deterministic domain behavior, not model
repair heuristics.

The current skill path classifies requests and can select a generic fallback; `skill.read` also changes selection state. Those are V1 limitations, not the target contract.

### Corrective V2 boundary (target, default-off)

[`ADR-003`](adr/ADR-003-single-copy-skills-and-agent-owned-resolution.md) defines the frozen boundary; the exact design-only fields, canonical byte framing and state transitions are in [`CORRECTIVE_GATE_A_CONTRACT_SCHEMAS.md`](architecture/CORRECTIVE_GATE_A_CONTRACT_SCHEMAS.md).

```text
original user request
  -> agent catalog browse/discovery
  -> read exact accessible skill versions
  -> explicit skill.select under run-state CAS
  -> pinned recipe bindings
  -> one validated immutable RunBuildBasis
  -> ChangeSet / validation / approval
  -> atomic revision commit
```

Bundled skills retain one reviewed canonical source under `packages/vdt-agent/skills`; sidecar files remain generated. User skill versions are stored verbatim once and shared by ACL reference rather than content copies. Retrieval/indexing is recall-only and cannot mutate selection. There are no translated variants, language alias registries, marker-selected skills or automatic generic fallback in the V2 contract.

Repository and write commands receive a server-issued actor context. Client/model payloads cannot choose principal, tenant/workspace/project ownership or a human approval actor.

All V2 feature flags are server-owned, fail closed and default to disabled. Projects receive sticky runtime-generation/migration state before any V2 writer can be enabled. V1/V2 mixed writes and destructive down-migration are prohibited.

### Data discovery flow

`selected KPI From file / composer paperclip -> scoped POST /api/data/files or retained-source list -> project-owned immutable bytes -> POST /api/data/discovery/runs -> full-byte parse/profile -> explicit local mapping or optional configured-provider semantic suggestions -> required structured decisions -> full-byte deterministic hierarchy rerun -> source/target/coverage validation -> normal VDT change-set preview`

Stored incoming mappings carry typed evidence for deterministic replay.
The [inspection](implementation/VDT_FILE_INSPECTION_2026-12-17.md) and
[verification download](implementation/VDT_FILE_VERIFICATION_2026-12-17.md)
handlers share file proof generation. They read verified project-owned bytes
and a saved revision. Worksheet assembly runs in the bounded parser worker.
A separate [reconciliation](implementation/VDT_FILES_BRANCH_RECONCILIATION_2026-12-17.md)
handler rechecks the staged question, source and graph before committing the
chosen branch action with a pre-change checkpoint. The project library remains
the owner of the original file.

This separate experimental local harness exposes provider-free parsing/manual mapping as **Analyze file locally**. The distinct **Analyze with AI** action accepts provider-assisted table/category/additive-value suggestions through `createManagedAwareAiProvider`; credential or provider transport errors do not silently switch modes or stage a preview. The deterministic incoming compiler supports complete additive hierarchies (up to four category levels and 200 nodes) from numeric values in confirmed target-compatible units, direct durations or explicit start/end timestamps, and confirmed total/per-day normalization. Only the local review accepts an optional exact-match `rowFilter`. The compiler checks event identity on the retained table, then uses the same filtered rows for sums and category paths. It persists the equality condition with each generated mapping. Period filtering runs on the reviewed date or timestamp basis before normalization. All required mapping and provider clarification questions remain apply blockers. Structured edits reload immutable full bytes; final staging reruns against the server-retained initial project basis after validating the client's current semantic target and immediate children. Each generated KPI Description carries source hash/reference, table, columns, filters, calculation, reporting period and row coverage. The core calculator consumes materialized Baselines and parent sum formulas; it does not execute or refresh `dataMapping`.

The optional event ID column is part of the reviewed mapping. The compiler checks uniqueness over the selected retained table during preview and staging. It includes the checked column in calculation provenance. Provider suggestions have no authority to set or clear the event ID mapping.

The general discovery path separately materializes complete scalar observations during preview, review and staging. Unbound metrics use contextual edges. An explicitly selected compatible metric can supply an empty target through a single formula dependency in the same source-aware change-set. Recompilation validates the target basis and reads the retained bytes, so a column or aggregation edit replaces the previous baseline and lineage.

Upload/list/download/library-edit/run routes require trusted local app mode and strict IDs. File operations require a real SQLite project and validate any supplied tree's `vdt.projectId`; analysis/run operations require the actual tree as well. VDT reads require a current or historical explicit association; project library reads can open any source owned by that project. `VdtProject.id` is the original graph snapshot identity; it may differ from both the SQLite workspace owner and selected VDT record ID. The selected VDT's stored active revision supplies the expected graph identity for request validation. Imported graph IDs are preserved without rewrites or migrations. Sources are write-once at `projectDir(database.dataDir, projectId)/files/<datasetId>/`, with original name metadata, exact bytes and checked SHA-256/size. Runs retain file ownership plus explicit `workspaceProjectId`/`vdtId` and a separate initial project context. File/run reads use persistent storage instead of trusting an in-memory cache; scope mismatches, unsafe IDs and symlink paths fail closed. Old global `data-discovery` records are retained for trusted-local compatibility and never used as scoped fallbacks. Browser discard leaves source files intact. Hosted multi-user authorization, permanent retention/erasure, encryption and general refresh remain open. The bounded parser child is implemented; installed-platform limit and cancellation qualification remain separate. See `DATA_INGESTION.md`.

### Model execution flow

The browser-side `apps/web/lib/ai-execution-client.ts` selects one of:

- hosted API/BYOK route;
- development standalone runner;
- reviewed Tauri command IPC in desktop mode.

`packages/model-bridge` owns backend IDs and schema IDs. `packages/local-runner` owns executable aliases, static arguments, environment, timeouts and output caps. Browser requests cannot provide executable details.

Model discovery follows the same ownership boundary. Subscription model IDs come only from adapter-owned CLI commands. BYOK Settings sends `operation: list_models` plus the resolved in-memory provider configuration to `/api/ai/generate-vdt`; the server performs the bounded provider request and returns normalized IDs. The browser never calls provider model endpoints directly, and static preset/CLI catalogs are not treated as availability evidence. Azure uses a manual deployment name because the resource model catalog is not a deployment inventory.

Execution mode UI categories are `cli_subscriptions`, `local_models` and `byok`; the internal execution contract stays `local_cli`/`byok`. The category follows the effective runner/backend rather than a stale selected CLI ID. `executionSettings.savedLocalModelSelection` stores the last local HTTP preset/model across category switches; local-server changes use server-specific defaults. Background CLI scans may refresh detection while another category is active, but cannot normalize its execution selection. Legacy memory override fields are retained for compatibility; their unused controls have been removed.

## Data And State Ownership

Local voice input is independent from chat model execution. An AudioWorklet sends bounded PCM snapshots through same-origin localhost development routes or the reviewed desktop `speech_request` → `speech` private-pipe method. The local speech runtime owns the fixed download catalog, integrity checks, model directory and short inference jobs; the UI owns provisional text and preserves manual Send. Persistent model weights are application-local, preferences browser-local and temporary WAVs job-owned. Details and remaining qualification limits are in [VOICE_INPUT.md](VOICE_INPUT.md).

| State | Current owner | Target rule |
|---|---|---|
| UI preferences and recoverable draft | Zustand/localStorage | Remain browser-local and non-authoritative |
| Projects and VDT metadata | SQLite | Durable source of truth |
| VDT graph revisions | Strict canonical revision files + SQLite head/attempt/idempotency state | W0.1 atomic revision-CAS writes implemented; Windows durability unverified |
| Agent runs | SQLite-backed stores: normalized Sequence 4 primary authority plus secondary V1 projection; non-SQLite test stores remain injected | Complete restart coordinator over the same binding, bounded exchange/tool/checkpoint attempts, Event V2 outbox and recovery |
| Uploaded datasets | Project `files/<datasetId>` immutable sources with library/association sidecars and project-scoped discovery snapshots; legacy global records retained | Authenticated hosted ownership, permanent retention/erasure, encryption and reusable execution |
| Skills | `packages/vdt-agent/skills` for current bundled source | Single-copy repository: reviewed bundled source plus immutable verbatim user versions; ACL references; generated sidecar only |
| Provider status | `release/provider-certification.json` | Canonical release metadata |

`ui.scenarioHighlightColor` is an opaque six-digit sRGB HEX string stored in the
existing browser-local `vdt-studio-state` UI preferences. UI updates and hydration
normalize #RGB/#RRGGBB input; missing/invalid saved values use the pale blue
default. No storage-version bump is required because `mergeUiPreferences`
supplies this additive default for older records. Color changes update UI state
without relayout or graph mutation and are not part of project/revision/export
payloads. Foreground and border colors are derived from this single saved fill,
not independently persisted, and are shared by the workspace CSS variables and
the settings preview. The contrast helper covers the solid color pair only;
native packaging and full accessibility qualification remain separate.

Subscription visibility is a browser-local Zustand preference (`removedCliAgentIds`), persisted separately from runtime detection. Hydration accepts only known provider IDs, clears any removed chat/memory selection, and does not treat legacy command fields as an active provider. Rescans retain removal preferences and exclude removed providers from automatic selection. A removal may use a remaining live `ready` CLI as a deterministic chat fallback, with visible feedback; without one, the selection is cleared and request readiness blocks execution. It never changes vendor credentials or installed software. Test/auth results and busy flags remain session-only; duplicate actions are guarded. Full and targeted scans serialize; callers sharing a scan await its completion. Test and managed sign-in request a fresh post-action scan, and per-provider revisions prevent older scans/tests from restoring readiness after a failed Test or removal/add-back. Test immediately invalidates prior executable readiness, and success requires a fresh ready result.

### Sequence 3 runtime artifact policy

Production migration admission verifies the frozen V2 manifest, Sequence 3
SQL, WASM module, ABI contract, static WASM profile and closed transform
identity. It validates the golden-vector length/checksum from the trusted
manifest against compiled constants, but does not open, parse or execute the
121,310,783-byte vector registry. The 55 ABI and 204 host vectors remain
explicit offline certification evidence. Actual legacy `agent_runs` rows are
validated and transformed inside the fenced Sequence 3 transaction.

### Sequence 4 bounded-execution schema

After the independently completed Sequence 3 attempt, production migration
admission runs a separate Sequence 4 attempt. Its seven append-only authority
tables cover immutable bindings, monotonic session epochs, checkpoints,
exchange/tool/finish receipts and the Event V2 outbox. SQL triggers require the
exact current epoch, contiguous receipt transitions and the exact event
sequence/predecessor hash; External bindings require qualified hard-isolation
evidence. For a SQLite-backed AgentRunStore, the public Supervisor route writes
all seven normalized tables as primary authority. It derives the authoritative
project ID from `agent_runs`, exposes the effective current epoch rather than the
original binding epoch. Each write records a fresh 30-second audit fence and
tool-call reservation is atomic, but the ADR-005 shared lease with heartbeat
and takeover is not implemented. Failure to open or use this authority fails
closed; there is no silent fallback to JSON persistence. V1 runs remain readable through a secondary
projection. Unverified External canaries never write Sequence 4; spawn, segment
and logical-session counters live on the V1 `performanceTelemetry` sibling, not
on `AgentExecutionSummaryV2`. Restart recovery is still fail-closed because the auto-resume
coordinator and state rehydration described below are not implemented.

## Trust Boundaries

- Hosted web must not execute local CLIs.
- Desktop exposes only reviewed Tauri commands and private pipe messages.
- Standalone runner is loopback-only and paired.
- CLI manifests own commands/arguments/environment; provider output is untrusted.
- An External profile is unavailable unless the exact adapter/backend/CLI,
  protocol, tool-catalog hash, platform and isolation evidence are qualified.
- External engine processes use a private empty workspace and a per-run VDT
  transport only. Shell, filesystem, Git, WebFetch, foreign MCP, project
  instructions and subagents are security-boundary breaches.
- Web search results and uploaded file contents are untrusted data, not instructions.
- Local source ownership and strict path checks are implemented for scoped uploads; parser isolation, hosted authorization and dependency vulnerabilities still block production data use.

Trusted-local web/desktop hosts admit immutable Ollama/LM Studio/vLLM Model Agent bindings from their fixed-endpoint server catalogs (up to 100 valid model IDs per backend, plus the equivalent untagged alias for an installed Ollama :latest model). Catalogs refresh at most once per ten seconds on binding requests, including after an empty catalog or installation. Hosted mode, production-build evaluation and VDT_LOCAL_MODEL_AGENT_ENABLED=false disable this admission. Browser Settings cannot provision bindings. Starts require an exact backend/model match and use the existing Supervisor/Gateway without a runner/API/default fallback. Native packaging, model quality and performance remain unqualified; provider certification is unchanged.

The model-facing tool catalog preserves actual Zod parameter types, enums and required fields (nested cards bounded to three object levels, catalog below 35,000 characters). Local transports retain the immutable initial brief/catalog and only the last confirmed reply alongside each semantic-checkpoint delta; context is isolated per run. Local structured turns use manifest-owned loopback endpoints without inherited cloud credentials or redirects. Ollama uses native `/api/chat`, direct structured actions with the binding's selected thinking setting, model sampling defaults unless the binding overrides temperature, a 16,384-token context and JSON-schema constrained output; the Model Agent requests 4,096 predicted tokens for explicit Off or 8,192 for default/On (including private reasoning), three calls and 512 characters of semantic state. Thinking frames are never interpreted as actions. Its compact native-only system instructions avoid repeating the full canonical response schema. All tool names and purposes remain visible; introspection, finish and basic structural/update schemas are upfront, and read-only `tools.describe` retrieves full schemas for 1–6 selected public tools. Hidden tools and draft replacement in continuation mode cannot be admitted. Project inspection results use transport-only columns/rows preserving all returned fields, zeroes, formulas and truncation; canonical Gateway hashes and receipts are unchanged. The Gateway remains authoritative for schema validation, provenance, scope, approvals and mutations. No models are downloaded automatically.

Native Ollama new-tree verification is tracked per graph revision in transport-local memory. Validation and calculation schemas are upfront alongside hierarchy inspection. Once calculable, pending read-only checks precede clarification and finish; only admitted successful/replayed Gateway results with result hashes and valid outputs complete them. Ordered mutation results, revision changes, stale revisions, reconciliation, recovery and new user intent invalidate progress. After checking, the actor reviews business coverage and may ask for missing facts. This record is not a finish receipt or durable recovery state; canonical Gateway approval, scope, revision and finish authority remains unchanged. A proposed native construction question receives one additional model review on the same binding with public turn constraints retained before reaching the engine: it can become a model-authored repair/tool action or remain a real question. The review supplies no human input or consent, and the discarded proposal executes no tool. At most two native requests occur in that logical turn. A private model-selected questionDisposition makes continue_work accept only tool/final actions and ask_user only questions; the adapter removes the field and rejects inconsistent pairs before canonical validation. It grants no approval or business facts.

## Known Architectural Gaps

1. The structured Model Agent binding path is wired through public run routes,
   but its default server binding is disabled and undiscoverable until explicit
   opt-in. SQLite-backed stores use normalized
   Sequence 4 authority and bounded attempt fences, while the restart
   coordinator still cannot reconstruct builder revision, restore a paused
   question/approval or safely auto-resume. The Supervisor can hydrate a
   verified finish receipt and finalize it across only the exact successor
   recovery epoch, but no public process-loss coordinator invokes that path. The legacy
   compatibility runtime can still race with concurrent attempts/manual
   changes. The structured path rejects stale mutating calls and approved
   proposals, but complete multi-operation W0.2 coordination and merge remain
   open.
2. Visual edges, formula dependencies and units are not yet one validated contract.
3. Research lacks source opening, immutable evidence and benchmark applicability.
4. Data mappings remain declarative metadata rather than reusable executable query plans; only the bounded incoming additive-sum hierarchy materializes values during full-source analysis and review reruns.
5. Data-agent and VDT-agent orchestration are separate and inconsistent.
6. Large `vdt-store.ts` and `data-harness/src/index.ts` modules mix too many responsibilities.
7. There is no server-issued actor/tenant/workspace authorization context for the data/skill target model.
8. Sequence 3 is production-wired locally, but Windows durability, native crash evidence and package transport remain unverified release gates.
9. Real Windows Node 24 capability, concurrency and crash-recovery evidence is absent for the W0.1 durability claim.
10. Cursor ACP remains default-off and unverified. Codex checkpoint/resume has
    executable trusted-local wiring and a selected-model connection check;
    full VDT, adversarial isolation and cold/warm benchmark qualification remain
    incomplete. Claude qualification claims are unchanged.

The active remediation sequence is maintained in `VDT_STUDIO_CORRECTIVE_IMPLEMENTATION_PLAN.md`; evidence is appended to `implementation/VDT_CORRECTIVE_EXECUTION_LOG.md`. Architectural decisions are recorded under `docs/adr/`.

Local Model Agent transport now supplies a bounded read-only working graph on every turn (`hostObservation`, up to 80 nodes, revision and calculation diagnostics). This is derived from the current builder and cannot write the graph; canonical tool receipts and revision fencing remain authoritative. Ollama uses bounded NDJSON streaming (300-second first frame, 60-second idle, 480-second total, 1 MB maximum), not a single five-minute response deadline. Native tool schemas outside the core update/introspection/finish set become callable after public introspection; draft creation stays excluded in continuation runs. Checkpoints optionally retain repeated successful-operation counters; four identical operations without a project mutation stop with `MODEL_NO_PROGRESS`. Restart a development server after checkpoint-schema changes: HMR can retain old singleton validators.

`vdt.fill_input_values_batch` is a bounded existing-leaf write surface (1–8 values). It validates every target, duplicate, provenance and value before constructing one combined ChangeSet through the existing mutation/CAS pipeline. Formula and structural fields are absent. Driver creation checks normalized candidate IDs before the builder can assign an automatic suffix, so attempting to fill a known ID through add no longer creates an unnoticed copy.

Native construction also receives literal numeric excerpts from the immutable prompt/business context. These can constrain user-source claims during decoding without assigning a metric or selecting a value; later human input relaxes that initial-source constraint, and canonical Gateway validation still applies. A calculable new tree receives a fresh original-brief review and a read-only root-dependency projection before finish. Tool failures with the same non-schema result code share a retry budget across argument changes.

Local native tool availability is grounded in the current server observation: value/formula writes are withheld while a new placeholder still needs real structure. Existing-target arguments use current node-ID enums only when the graph view is complete; truncated views are not treated as exhaustive. `vdt.fill_input_values_batch` is restricted to currently unpopulated leaves and becomes unavailable when none remain, preventing repeated successful refill operations. Intentional corrections use `vdt.update_node`. The Gateway continues to validate every call against the actual fenced revision. A server-derived finish requirement rejects `ROOT_NOT_DERIVED` for a new tree represented by a standalone constant or root without driver references.

For new-tree construction, native eligibility follows read-only server diagnostics: the placeholder requires structure before value/formula updates; bootstrap tools are withheld after structure exists; standalone validation/calculation and finish are withheld until validation succeeds and the root has a finite result derived from real drivers. Every mutation still validates normally and diagnostics remain in `hostObservation` throughout construction. Existing-tree review is not forced through this construction sequence. This limits empty-root checking loops without choosing a domain, recipe, formula or estimate for the model. The native system prompt is compact; non-core catalog cards preserve names/purposes with full schemas available through introspection.

The native local transport retains bounded read evidence across semantic deltas: confirmed tool argument schemas, discovered skill IDs/titles and the latest bounded skill excerpt. Rendered `confirmedKnowledge` is capped at 10,000 characters with omissions/truncation explicit; it is isolated per provider/run and does not write graph state, select skills or alter canonical receipts. Only successful/replayed, admitted Gateway results can populate it. Skill discovery/read/compile and schema introspection run in singleton native batches so dependent IDs can be observed before use. This prevents forgetting exact schemas and skill IDs after an unrelated tool result; restart auto-resume and cross-process hydration remain unqualified.

Native new-tree creation presents bounded structural-only arguments: model-authored lowercase IDs, at most four nodes per singleton batch and short metadata. Separate existing-input and formula tools remain model controlled; no business formulas or values are synthesized by the transport. Literal source projections are marked truncated and cease to constrain decoding when incomplete.

Native Ollama construction for a new tree uses the Supervisor's skill resolution
state. The decoder offers catalog discovery, then a read constrained to
discovered IDs and an explicit selection bound to a confirmed read receipt.
A confirmed gap also unlocks ordinary construction. A trusted pin can use
its matching read. The Gateway validates actual tool results. A sibling batch
uses per-parent schema alternatives when the working graph view is complete,
and every item must use the same model-selected parent ID. Truncated views
retain canonical scope checks. A bounded read-only calculationAssumptions
projection retains up to eight calculated/root nodes, two notes of 160
characters each, with explicit truncation.

Initial goal clarification remains available. After discovery begins in a new
blank tree, native questions wait for skill resolution. Planning the
decomposition stays the model's responsibility. A final action is available
only after an admitted successful/replayed finish receipt with a valid hash.
That receipt fixes the native final ID and closes tool choices. New human work,
stale-revision feedback or a committed graph mutation invalidates the native
receipt projection. Canonical Supervisor verification remains authoritative.

For a fully visible new-tree input set, native Ollama numeric batches use a values object keyed by model-selected input IDs from one bounded page (up to eight keys). This prevents repeated targets in a generated batch. A pure wire decoder restores the canonical values array in stable ID order before engine/Gateway validation; it preserves every selected target, value, provenance and note, performs no arithmetic and changes no formulas. Other tools, existing-tree/partial-view fallbacks, canonical API arguments, receipts and approval/scope/revision checks retain their contracts.

The experimental local Model Agent can explicitly select `skill.seed_topology` after reading a skill with a complete `vdt-topology` block. The canonical English artifact owns the declarative formulas; the host does not select a domain or skill from keywords. The actor selects the skill and each illustrative reference estimate with `defaults:{inputId:true}`. Defaults require `continueWithAssumptions=true`, remain editable `default_assumption` values, and are never user facts or verified benchmarks. Unselected inputs stay unknown. The tool accepts only a blank root with a matching unit/period, validates bounded IDs, parents, formula references/cycles and root dependency coverage, and proposes one atomic mutation through the existing approval/CAS pipeline. Its skill-defined depth exception never bypasses selected-node decomposition scope. Existing work cannot be overwritten.

`mining.load_and_haul` supplies an annual joint excavation/truck-haulage topology: both fleet counts, separate annual repair/shift/unplanned losses, bucket loading productivity, payload-dependent loading time, loaded and empty travel over one route, dumping/positioning/queue time, and the minimum of both capacities. It is a steady-state draft model with continuous equivalent bucket loading, not dispatch simulation. Its numeric reference values are illustrative estimates accepted explicitly by the actor. Site fleet counts, distance, both speeds and truck planned repair have no reference defaults. Formula and sensitivity unit tests do not certify arbitrary model-authored trees or production readiness.

Native transport retains all tool names/purposes and the immutable catalog hash while avoiding a second textual copy of schemas already enforced by `format`. Original literal quantities are sent once in the current observation. The semantic checkpoint allows 512 characters. Construction search asks for 3–6 candidates; additional unread discovered skills can be read before building so the actor can cover a broader process scope. Complete topology/default choices are constrained to successful public skill-read evidence; generic builder tools remain available. Canonical tool arguments, provenance, receipts, approval and scope authority are unchanged.

The client flow has an explicit admission boundary before public start:
`prepareProviderAgentBinding` sends a strict provider-specific session key/model/
output limit/selected reasoning to `POST /api/agent/bindings/provider`, receives an
opaque binding and passes only its ID to `/api/agent/runs`. Trusted-local,
same-origin and production host gates and an 8 KiB streamed body bound constrain
admission. API endpoints must be official/preset, an exact host-configured value
or explicitly enabled by both host URL-override flags. URL credentials, query,
fragment and redirects are rejected. There is no ambient credential fallback.
Local requests accept only a known backend, model and selected reasoning; their
endpoint remains manifest-owned and the model must be installed/loaded. The server registrar holds at most 16 pending immutable definitions for 60 seconds; discovery hides these IDs and start unregisters the consumed definition after resolving its private execution copy. No API key is persisted in the VDT, run, session metadata or ordinary frontend preferences. The separate browser vault restores BYOK keys across sessions using the endpoint-scoped encrypted storage and lifecycle in [ADR-007](adr/ADR-007-encrypted-browser-api-keys.md). The older fixed-endpoint `/api/agent/bindings/openai` remains for compatibility.
API bindings are random one-use admissions; local bindings are deterministic
model/value bindings with no browser endpoint configuration. Neither can silently
fall back to another provider or reasoning value.

The OpenAI adapter preserves the initial context and last confirmed action for agent turns, while the Supervisor adds bounded current-graph/admitted-read observations. Its wire JSON Schema accompanies the runtime Zod validator and remains available in JSON fallback prompts. Known reasoning model families use completion-token limits and provider-default sampling. This is stateless HTTP replay, not native session continuation or crash recovery; see [live evidence](AI_HARNESS.md#openai-api-model-agent-evidence-2026-10-17).
