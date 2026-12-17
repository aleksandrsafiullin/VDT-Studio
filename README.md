# VDT Studio

VDT Studio is a local-first workspace for building and calculating Value Driver
Trees: connect business KPIs, edit formulas, compare scenarios and review the
assumptions behind a result. Start in chat with the provider you configure.
You can also edit individual factors directly or work without a provider.

For an existing tree, try “Set Nominal Rate to 240 and Planned Downtime to 30.
Recalculate.” With automatic application enabled, Ollama and direct OpenAI
can propose up to three explicit baseline values in one model call. VDT
checks each value and commits the group in one revision. Speed depends on
the model, its readiness and the machine.

For a proposed breakdown, choose **Prepare** on an input. You can cancel
while the model works, review units and totals, then add or decline the
proposal. A manual request to a managed local Ollama model can take up to
60 seconds, subject to a lower configured limit. In Excel, use the KPI
label in Guide to locate a Source input after sorting. See the
[P1 checks and remaining limitations](docs/implementation/AI_FIRST_P1_2026-12-13.md).

In updated desktop builds, sign in to Claude Code or Codex, select the CLI
and model, then wait for **Chat ready**. A successful connection test alone
does not establish chat access. A supported selection can prepare an idle
process. Each run gets separate conversation state. See [desktop checks](docs/implementation/DESKTOP_CHAT_AND_VOICE_2026-12-13.md)
for the builds tested and outstanding release checks.

For offline dictation, choose **Fast**, **Balanced** or **High accuracy** in
**Settings → Voice input**. Review the model and download size before enabling
it. Check the draft, especially signs, numbers and units, before sending.
[Whisper models and local processing](docs/VOICE_INPUT.md).
[Scope and measurements](docs/implementation/AI_FIRST_REMEDIATION_2026-12-13.md)

For new trees and open-ended changes, supported connections check the
draft in a separate conversation with the selected model. This can use an
additional request against your plan or API quota. The chat shows progress
and the saved result. Undo is available for the last saved command in the
current editor session until a subsequent change. See the
[implementation and acceptance report](docs/implementation/AI_FIRST_DELIVERY_2026-12-13.md).

If the window closes or the reply is lost, open the same tree and choose
**Check saved changes** in chat history. Select the request by time and ID.
Check its revision and the workbook link separately before repeating anything.
The lookup does not ask the model to run again. An active request in another
window stays under that window's control. [Recovery and release checks](docs/implementation/AI_FIRST_PRE_RELEASE_2026-12-13.md).

In a desktop build, open **Help → This installation** to check GitHub for
updates. The app checks only when asked. Copy the release link to download
the appropriate installer.

## Get the app

**The public Mac and Windows feedback release is being prepared.** Accepted
installers for the current candidate are not published yet. The
[GitHub Releases page](https://github.com/aleksandrsafiullin/VDT-Studio/releases)
will carry the installers, supported OS versions, checksums and known limitations
when qualification is complete. The repository's source archive and CLI tarball
are development tools, not desktop installers.

| Platform | Current availability |
| --- | --- |
| Mac with Apple Silicon | A local desktop packaging path exists; the current public candidate still needs installed-app acceptance. See [desktop build and installation](docs/desktop-installation.md#local-apple-silicon-alpha). |
| Windows | Public installer and Windows storage/native qualification are pending. The source checkout is not yet a supported Windows application. |
| Other architectures | No support claim; use only the architectures listed in an accepted release. |

The [current readiness assessment](docs/implementation/OPEN_ALPHA_READINESS_2026-11-13.md)
tracks the remaining gates. Developers can use the [source quickstart](#quickstart)
and [contribution guide](CONTRIBUTING.md).

Apple on-device analytics and conversation are opt-in engineering previews on
eligible Apple Silicon Macs. Automatic Apple selection and physical voice
qualification remain release gates. [Preview requirements](docs/desktop-installation.md#apple-ai-preview-package)

## First project

Once you have an accepted desktop build or a working development setup:

1. Create a project and a VDT, then enter a root KPI with its unit and reporting period.
2. Add or edit inputs and formulas manually. Check the model's warnings before relying on a result.
3. Compare scenarios and save a named milestone in **Versions**. Reopen the VDT to check your saved work.
4. If you want AI assistance, open **Settings → Execution mode**, choose a CLI, local model or API provider, and complete that provider's setup. A successful connection test does not certify every model or workflow; use the support matrix in the release notes.

On a saved tree, reopen a chat from **Chat history** to continue with a different
model. The next run can use saved business decisions from that conversation.
Choose **New** for a separate conversation.

Projects are stored locally. AI requests can be sent to the selected provider;
review the provider setup and the data you include. The source development server
binds to loopback by default. Public hosted deployment is not supported by this
release.

## Feedback and help

Use [GitHub Issues](https://github.com/aleksandrsafiullin/VDT-Studio/issues/new/choose)
to report a problem or suggest an improvement. Include the app version or source
commit, OS and architecture, steps to reproduce, expected result and actual
result. For an AI issue, include the selected provider, model and reasoning setting.
In **Settings → Help & feedback**, prepare and preview a diagnostic report before
downloading it. Model names are omitted by default; include them only if you are
comfortable sharing those identifiers and review the new preview. Attach the
file only if it helps explain the problem. Reports are public: exclude credentials,
private projects, source files, personal paths and unreviewed logs or screenshots.

Detailed workflow and implementation notes follow. Start with the
[product workflows](#product-workflows) or [documentation map](docs/README.md)
when you need more detail.

## Selected-Skill behavior

Suggested KPI uses the exact modelling Skill selected in Context, including its
pinned version and content. It preserves applicable direct factors and scoped
cause categories. The six-component limit is removed throughout preparation,
preview and Add; bounded processing and explicit Add remain. See the
[selected-Skill contract and verification](docs/implementation/SMART_KPI_SELECTED_SKILL_2026-11-03.md).

## Local harness integration (2026-11-02)

Thirteen current local harness presets and custom ACP/JSONL profiles share the AI task dispatcher, including Suggested KPI. Suggested KPI has its own saved model and reasoning controls in Settings → Execution mode; reasoning starts Off and does not inherit the chat setting. The catalog contains current connections only; unpublished versions do not retain retired providers or compatibility adapters. Integration is implemented; live-provider and native qualification remain separate. See [Harness connections](docs/HARNESS_CONNECTIONS.md).

Baseline reconciliation: select an incoming KPI, enable **Back-calculated** in
Properties below Description, beside **Not changeable**, choose an **Output KPI**
and enter its **Actual output** in that KPI's
units. One balancing KPI per VDT is recalculated whenever model inputs or formulas
change. The read-only **Back-calculated Base** field is part of that lower form.
A dashed card and badge identify it. This can represent unmeasured losses,
cycle time or another balancing parameter; it is derived evidence, not a measured
value. Scenarios inherit the solved Base and can show improvements independently
of the actual target. Stored source values/formulas resume when the option is
disabled. See [the calculation contract and limits](docs/FORMULA_ENGINE.md#baseline-back-calculation).

Model validation checks the root role, visual cycles, mathematical links against
formula references and supported unit algebra. The amber **Review model issues**
control opens the affected KPI's warnings. Incomplete or incompatible stored
drafts remain editable; a valid calculation alone does not certify the model.
See [the validation contract](docs/FORMULA_ENGINE.md#model-validation).

### Skill library and VDT context

**Settings → Skills** shows one searchable library backed by the **Skills folder**
at `<VDT_DATA_DIR>/skills` (the resolved path is displayed).
The supplied approaches and their reference/evaluation files are initialized
there once. All working skills are editable; there are no Built-in/My skills
categories. Later starts preserve edits and deletions, and newly supplied IDs
can be initialized without replacing existing files.

Use **New skill** to write instructions or **Import Markdown** to review a
document and save a copy. Open a card to edit the current file. **Open folder**
and the external editor remain available. In **Context**, **Read skill** shows
the exact version associated with the tree. **Edit Markdown** opens the library
copy. [Saving](docs/adr/ADR-019-local-skill-markdown-editor.md) and choosing a
version for this tree are separate actions.
Changes appear on return, during visible-library polling, Refresh and new agent
catalog access. Removed files leave the catalog; immutable history and active
run pins remain available. Duplicate identities or invalid skills show an issue.

**From this VDT** is available only while a VDT is open. Skill Author prepares a
draft from a tree with a root formula and 2–80 nodes. **Create and open** saves it
in the same folder for external review, without selecting it or changing the
VDT. Source numerical values are excluded.

**Context → Work with skills** opens a dedicated tree workflow, separate from
Excel export. **Save as new skill** prepares editable name/description/instructions
and a final Markdown preview before an explicit library save or SKILL.md download.
**Update used skill** proposes individually selectable/editable changes against
the Context-pinned skill and its latest working version, with reasons and source
nodes. Universal fallback trees create a new thematic skill. Updates reject
stale pins/files and append a version without changing the tree or its selection.
The dialog shows elapsed preparation time and keeps Cancel available. Local/CLI
preparation can take up to five minutes; remote APIs retain a 90-second budget.
See [the workflow contract](docs/adr/ADR-014-tree-to-skill-review-and-updates.md)
and [implementation/review evidence](docs/implementation/SKILL_WORKFLOW_2026-11-03.md).

The left panel’s **Context** summary shows the current skill, version and
whether the root KPI suggested it, you chose it or the agent selected it.
Expand **Context** to read the explanation or choose a different skill.
Chat retains each request's decision. To adapt a method, ask the agent to
review a rule against this tree, open its offer and choose the changes to save.
You can then switch this tree to the new version. Other trees keep their pins.

**Context → Skill** selects from this same library. A Root KPI
receives a provisional matching skill or the available universal skill. If the
default was removed, the user can choose another file. For a new tree without a
user pin, the main agent considers the whole request, reads a candidate and
selects its version. If the review finds no specialist, the agent reads and
uses the actual general skill. A missing general method or incomplete library
requires attention. An explicit choice or approval requirement still applies. See
[ADR-010](docs/adr/ADR-010-local-skill-library-and-context-selection.md).

### Smart KPI suggestions

Suggestions are available only for **Input** KPIs without an incoming KPI layer
or a formula. The same rule filters hover, selection, cache display, background
preparation and explicit retry. After Add, the parent no longer offers Suggested;
a compact canvas notice keeps guarded **Undo** available, including after reload.
The node-card AI/chat decomposition shortcut is removed; Manual and From file
remain, and explicit AI requests still use the chat.

Each suggested alternative must contain at least two distinct component KPIs;
a single renamed copy is rejected. Preparation may propose measurable inputs
whose values are still unknown. Refresh/Retry re-admits the current execution
before a fresh attempt. Codex catalog refreshes no longer invalidate Add, and
failed Add feedback stays with its target KPI.

Suggested preserves the current decomposition direction. Siblings and ancestors
are context, never suggested inputs to reuse. New preparation rejects such
references and exact normalized copies; the prompt also prohibits inverse
identities or renamed copies of a higher-level metric. If no supported deeper
split exists, a primitive Input may have no suggestions. Explicit manual shared
references and already committing historical requests keep their own contracts.

Preparation uses the actual project's definitions and bounded KPI assumptions.
The shared instruction is domain-neutral; it does not attach an excavation skill
to every request or select a model from industry keywords. Project business
context may retain up to 8,000 characters within the 24 KiB graph allowance.
Full Context-selected Skill content has a separate 128 KiB allowance; the final
provider envelope is bounded at 192 KiB. Suggested may deepen a reference leaf through a physically meaningful
measurement definition. Units, populations, periods, exclusive attribution and
independent sources still have to agree. Named fixed reference parameters already
defined by the project may be proposed as labelled inputs; values are supplied
separately. Literal conversions and invented coefficients remain constrained by
the arithmetic contract. Complete partitions may exceed six immediate components;
the processing ceiling is 64 rows, with separate formula and output bounds.
The [all-level audit](docs/implementation/SMART_KPI_FULL_DEPTH_EVALUATION_2026-10-25.md)
records measured behavior and limits for all 33 reference nodes over six levels,
construction/manufacturing controls and a persisted seven-level browser extension.
The excavation reference belongs only to that QA project.

The Add count includes all selected inputs, with a separate new/reused count
when an existing KPI is reused. Reuse keeps the original KPI rather than creating
a duplicate. If browser quota is reached, Smart persistence stores repeated
project/history payloads by reference and restores the exact journal before
readback/recovery; it does not discard versions or bypass the pre-send check.

The [formula/mixed revision](docs/architecture/SMART_KPI_INCOMING_CONTRACT.md)
adds selected proposals and own KPIs with one explicit editable formula and
revision-CAS Add. The parent becomes Calculated; its source measurement remains
reference evidence. Manual opens against the current KPI context and needs no
provider. Historical v1 writes replay exactly; old graphs are not migrated.

Smart suggestions appear directly on the canvas as gray, dashed preview cards
connected to the target KPI. They follow graph pan/zoom and remain outside the
saved graph until **Add KPIs**. A compact readable formula and **Edit** sit below
the cards; Edit contains own/existing KPIs, raw formula tools and details.
Close, Escape or an outside click dismisses the preview without graph changes.
Successful Add removes the preview cards and retains feedback/Undo. The separate
manual entry panel keeps **Add & calculate**.
A new Add also restores an incorrectly Calculated, formula-free node to Input
when its plan declares an input and it has no mathematical children. The same
revision/checkpoint retains its values, source metadata and reference children.

Smart Add now requires finite input values and preserves the current KPI's
baseline result. The panel shows input values and current → calculated totals.
Existing materialized values are retained. Smart offers illustrative estimates
for missing inputs, marked **≈** in the Smart preview/editor and saved as assumptions. **Use estimates**
can be disabled for measured-value entry. One remaining input can also be derived
uniquely from known values. Every accepted layer must still reconcile to the
unchanged parent. If the target has no value, enter its reference explicitly;
**Reference is an estimate** records an illustrative reference as an assumption.
This does not implement automatic source-file mapping or refresh.

If an agent is waiting for your answer, **Cancel** confirms its cleanup before
unlocking Smart Add. A failed cancellation remains retryable; cancellation keeps
the current graph edits. Long-paused current sessions can still be cancelled
after their execution fence expires.

Current local Chrome fixtures passed mixed/manual Add, real stored recovery and
Undo. Prepared controls met the 1 s p95 target in four 30-sample cells; Library200
p95 was 279.8 ms. The 200 ms goal is not met on the 200-node fixtures. These UI timings
use deterministic preparation, not live model inference.

Suggested gives an opened KPI priority over automatic viewport preparation.
Visible/new-child work waits 350 ms before taking the slot; an already running
background request yields only after confirmed cancellation. Prepared proposals
remain reusable without another model call. A cold CLI/model response can still
take several seconds; see the [latency investigation](docs/implementation/SMART_KPI_LATENCY_2026-11-02.md).

The [Smart KPI plan](docs/implementation/SMART_KPI_SUGGESTIONS_PLAN.md) has versioned
contracts, four explicitly bound canonical recipes, a validated one-layer compiler,
one-completion configured API/Codex/local-model transports and a bounded persistent
cache/workspace scheduler. Same-hover controls, real revision-CAS Add/Undo, exact
journal recovery and native metadata IPC are implemented. Historical pre-revision local Chrome fixtures
verified prepared Library/cache controls below 200 ms p95 for 1- and 200-node
graphs, plus real stored Add/reload/Undo and lost-response reconciliation. Cold
model speed and native packaging remain unqualified. See
[validation](docs/PRODUCTION_READINESS.md#smart-kpi-validation) and
[ADR-008](docs/adr/ADR-008-smart-kpi-preparation-and-explicit-apply.md).

### Chat outcomes

Choose **Build structure** in the chat composer to model relationships before
measurements are available, or **Calculate baseline** for a numerical result.
Reopen the conversation to see the verified formula and current measurement
checklist. Select a missing input to edit it in the Node Inspector, or give
the value in chat. The checklist labels illustrative estimates.

### Planned factor hierarchy (experimental)

New full-tree Supervisor runs record an agent-authored decomposition plan before adding factors, build complete factor layers in order, and verify the plan against visual parents and formula dependencies before finishing. Agents can atomically reparent an existing branch while preserving its values and source lineage. Context metrics and cross-branch shared inputs must be declared explicitly. This structural check does not certify business correctness; see [readiness](docs/PRODUCTION_READINESS.md).

### Retained files in session agents (experimental)

Session agents now have project-scoped `data.*` tools to discover retained uploads, inspect schemas, page definitions and deterministically aggregate complete tables. Agents can bind query results to existing empty inputs through the ordinary mutation Gateway; formulas remain agent-authored. This is a local experiment, not general production-qualified data ingestion. Search can use Brave/Tavily or an explicitly enabled, one-hour in-memory OpenAI research session using the existing configured key. Live task outcomes and limitations must be assessed per model.


VDT Studio is an AI-first, local-first workspace for building editable Value Driver Trees and calculable KPI models. AI proposes structure, users own business logic and approval, and deterministic code owns calculation and validation.

> The current candidate is `0.1.0-alpha.1` for development and controlled alpha evaluation. See [Production readiness](docs/PRODUCTION_READINESS.md).

## Current Product Surface

- Project and VDT workspace backed by local SQLite metadata and revision files. The workspace rail's Home link opens the home page; the editor header's back link opens the project workspace. Navigation respects browser Back/Forward.
- For project and VDT management, chat can offer **Open project workspace**. The link uses the editor's save and conflict controls. In the workspace, create a blank VDT or start from an example. Use **Duplicate VDT** on a saved card to copy its model. Use **Import JSON** to review and save a local model file as a new VDT.
- The project workspace's **Comparisons** tab compares two saved VDTs and keeps the result pinned to the selected revisions for later reopening.
- Cached projects and the home list render immediately while their metadata refreshes in the background. A direct VDT link loads its own payload without fetching every project first. Cold project loads show **Loading project…**; failures provide Retry and Back to projects. The AI-run counter has been removed; saved AI history remains available.
- The home page has a compact **Projects** heading, consistent-width cards in up to four columns, and a **Search** button that reveals filtering across project names and details. **Create project** opens a modal for the name, client, site and year; all details are saved with the initial creation.
- Confirmed project deletion also removes its saved AI sessions and history. Database cleanup rolls back on failure before the project's files are removed; existing migration backups are retained. See [project deletion](docs/adr/ADR-009-project-deletion-with-agent-history.md).
- Left-to-right editable factor-tree canvas with direct node editing, branch movement, properties and formula warnings.
- Deterministic formula evaluation, scenario calculation and calculation trace.
- Scenario Mode shares the rounded neutral Settings styling and emphasizes its four totals with larger numbers. Its calculation trace starts collapsed and uses the inspector's panel toggle. Scenario inputs match Baseline's comma-grouped thousands and decimal dot, at most two decimals, regardless of browser locale. Focusing a value exposes its exact editable number; keyboard arrows and pasting grouped numbers remain supported. A per-KPI Comment column saves the actions planned to achieve the scenario, independently of numeric overrides, and copies them when cloning a scenario.
- One **Versions** panel for named checkpoints, before/after KPI and formula comparison, restoration with an automatic backup, and Undo before further model edits.
- In-product agent runtime with bounded tools, skills, structured events and a calculation-aware finish gate.
- BYOK API providers, fixed local HTTP backends and reviewed subscription-CLI adapters.
- Standalone paired local runner for development and a private-pipe desktop sidecar foundation.
- Local whisper.cpp dictation into an editable chat draft, with incremental text, model selection and confirmed downloads in Settings → Voice input. See [Voice input](docs/VOICE_INPUT.md) for platform and verification limits.
- Settings → Voice input includes setup guidance for eligible ChatGPT Pro and Business API credits and the separate experimental Codex CLI protocol check. See [OpenAI voice setup](docs/VOICE_INPUT.md#openai-voice-and-api-credits) for preview availability and billing.
- Editable Excel (`.xlsx`) export directly from the VDT editor. **More exports** downloads the current tree as JSON or Markdown with the same serializers as the CLI.
- Experimental raw-data discovery for CSV/TSV, XLS/XLSX, JSON/NDJSON and Parquet.

The inspector contains **Properties** and **Warnings**. Use **Outgoing links** to add, change or remove a link in the current draft. AI requests use the chat or the node-card incoming-KPI action. Chat can open **More exports** for the current VDT. You choose the file format. Portable JSON import retains models and versions with external source bindings detached. Full project archives with attachments remain planned.

The **VDT Agent** chat uses a compact **Context** disclosure for the brief, dark
user bubbles and formatted assistant responses with Copy. Three local drafts reflect the current selection, formula, unit and connected sources.
Click a starter to fill an empty draft. Opening a tree or hovering a KPI does
not send the tree for generation. For a new model suggestion, select **Prepare**.
The rounded composer groups **+ → Attach a file / Edit model
context**, search, local voice input and a model picker. Enter sends;
Shift + Enter adds a line. Stop is available during connection checks and startup.
Status and the collapsed **Work log** use recorded runtime activity.
The context editor shows the root KPI and compact unit field in one row, without a Period field. Web search
uses a globe icon with **Off / Auto / On**, with explanations in its menu and separate
provider-availability feedback. The model button shows a colored readiness dot
and model name, with status details in its tooltip/accessibility label. Clicking
opens the active CLI/API/local provider’s model catalog and a discrete slider
for supported model reasoning values; Provider settings is a separate menu action.
Catalog IDs come from the provider, including newer installed Codex app versions
on macOS. Azure uses a manually entered deployment name. Providers without
reasoning metadata do not show invented levels. API/local connections are checked
automatically after settings and saved keys load. API/local reasoning preferences
are scoped to provider, endpoint and model; Codex uses its CLI model/effort preference.
Choices persist and are pinned for new chat runs. Ollama exposes its actual
Off/On or named thinking values, and API transports use their native effort or
thinking parameters. Explicit API connection tests also check the selected value.
For native Ollama new-tree construction, validation, calculation and hierarchy
inspection are already authorized by the creation request. The agent performs
these checks before clarification or finish, then reviews the brief and obtains
the normal verified finish receipt. Real missing business facts can still require
a question. See [the local workflow and evidence](docs/AI_HARNESS.md#ollama-completion-workflow-2026-10-27).
A proposed construction question is reviewed once by the same model before it
reaches the user, allowing the agent to correct its own unnecessary confirmation.
Voice capture shows a real microphone waveform and recording duration;
final transcription has a separate processing timer and explicit failure state.

In an open tree, the composer shows **Selected KPI** with the current node's
name and unit. New chats and follow-up messages carry that node's ID; the host
resolves its current definition for the model. Selecting another node updates
the next message's context. Selection alone does not request a model change.
Use the indicator's × button or click empty canvas space to ask about the whole
tree. The draft is preserved; selecting a KPI again reattaches it to the chat.

Context uses a single heading without a repeated Current brief label. Settings
shares the editor's neutral palette, with a light sidebar, grouped fields and
segmented execution tabs. Selected Protocol/Gateway buttons use a dark fill and
white text in place of checkmarks. Its content scrolls independently inside a stable
dialog; narrow windows use horizontal section navigation.

The editor's top bar, navigation, canvas tools, chat and Node Inspector share an
Apple-style neutral palette: white surfaces, light gray chrome and graphite
controls, without decorative green accents. The inspector header omits the node
status icon; node status remains available through the type-icon tooltip and
the card's accessible description. The canvas
uses a rounded surface with one floating toolbar for zoom, fit, layout, spacing
and node interaction. The inspector leads with the KPI value and unit,
retains visible source/estimate notes, and groups definition, formula and detail
fields. Existing warnings, scenario locks, saved panel widths/collapse and
save-aware navigation remain available.
Tree cards use the same neutral surfaces, with two compact Base/Potential rows:
labels align left and numbers align right on the same line. The unit appears
once in the header's upper-right corner in place of the status icon. Graphite
selection, the integrated root Effect footer and relation symbols remain visible.
Saved Base/Potential values omit **≈**; their tooltips identify illustrative estimates.
Manual/File actions and eligible Input-leaf Smart suggestions appear on hover or keyboard focus and on touch devices.
When the main scenario's Potential differs from Base, its row and card border
are highlighted for tree overview. **Settings → Display → Scenario highlight**
offers presets, a color picker, HEX entry, a live preview and Reset color.
The fill is saved with browser-local display preferences; text automatically
switches to a contrasting dark or white color, including on a black fill.
Both direct changes and their calculated effects are marked; the color indicates
a difference, not an improvement. Unchanged values remain neutral.
Formula rows use compact chips and plain math symbols. Long names retain their
full text on hover, numeric inputs fit their contents, and drag/remove controls
appear on hover or keyboard focus. Each remove button stays inside its token,
clear of the neighboring insertion slots.

Raw-data discovery currently proposes semantic models and metadata mappings. Its local incoming-KPI path also retains the original project source and calculates a complete category hierarchy from confirmed additive numeric values in the KPI unit, duration columns or start/end timestamps, with explicit per-day decisions and provenance in each generated KPI Description. General mapping execution, refresh, reconciliation and production-trusted KPI baselines are not implemented. Web research currently returns search results but does not yet provide an auditable benchmark evidence pipeline. These limitations are tracked in [Data ingestion](docs/DATA_INGESTION.md) and the [roadmap](docs/ROADMAP.md).

`Export to Excel` downloads `<VDT display name>.xlsx`, preserving spaces and Unicode while replacing unsafe filename characters. The visible sheets are ordered `Scenario Mode`, `VDT`, `Source`, `Guide`. Numbers display at most two decimal places with spaces between thousands; their full precision remains available to formulas. The full VDT uses native spreadsheet cells and formulas. Each KPI is a vertical block containing its name and unit, Baseline and Potential. Parents sit to the left of their children; two narrow blank columns between levels contain cell-border connectors.

`Scenario Mode` mirrors the selected application scenario (or the first scenario if none is selected) in a compact view of baseline/scenario totals, absolute/percentage change, input-driver effects and the multiplicative effect. Its `Comment` column copies that scenario's per-KPI action comments, including comments on unchanged drivers, as editable wrapped text. Unconfigured scenario values initially link to the Baseline cell in the same row; enter a number to override them. Scenario edits recalculate the totals, effects and every VDT Potential value, including for a non-main scenario. Without configured scenarios, the same controls provide scratch analysis and update Potential.

The `Source` sheet contains an editable Excel table with `KPI`, `Value`, `Source`, `Comment`. Change its numeric Value cells to recalculate the tree and scenario analysis. Keep KPI labels unchanged; sorting and filtering are supported. `Guide` explains inputs, formulas and unavailable calculations. Source/Comment are workbook metadata and do not refresh external data. Workbook re-import, synchronization and image export remain outside this workflow. Raw Excel source ingestion for incoming KPI analysis is described below.

For a Back-calculated KPI, `Source!B3` holds the editable **Back-calculation target**, with the output KPI name and unit beside it. The inverse formula references this cell. Change it to recalculate the balancing KPI and output Baseline directly in Excel.

The active corrective program is
[`VDT_STUDIO_CORRECTIVE_IMPLEMENTATION_PLAN.md`](docs/VDT_STUDIO_CORRECTIVE_IMPLEMENTATION_PLAN.md).
Gate A and W0.1 are complete with independent `GO`: local revision writes use
one strict CAS/idempotency commit boundary and exclusive-create no-clobber
publication. The W0.2 design contract is accepted with independent contract-only `GO`,
and Gate R1 SQL-only code has independent code-only `GO` with zero blockers.
However, no W0.2 agent-runtime task is complete as a release-qualified
end-to-end task; W0.2 remains incomplete and unauthorized as a whole.

The three Sequence 3 byte-level contracts retain independent contract-only
`GO`; the separate 13-file inert artifact freeze retains artifact-freeze `GO`.
See the [2026-07-31 artifact-freeze checkpoint](docs/implementation/VDT_CORRECTIVE_EXECUTION_LOG.md#sequence-3-artifact-freeze-go-2026-07-31).
The accepted freeze is bound to verifier raw SHA-256
`817a090c48ba580fb5145ae0958f61e7be2255126f3dba17fcb65359f737c7ec`,
freeze-record raw SHA-256
`6d5497733df9d1a184be34897ee20bba09355192239cdb904088b452d0b5dc73`,
framed freeze-record hash
`sha256:6aca44eded3fe69cac16f30fd0f4419523e49507ac6be099ec64d2e53efa6e7a`
and V2 manifest hash
`sha256:791fc7c7cce9abd11b2509ddaa6ba9e92e469178a3d1add6803b083295c849e8`.
Sequence 3 is production-wired locally: runtime admission verifies
manifest/SQL/WASM/ABI integrity and frozen vector identity, while the
121,310,783-byte golden registry remains offline certification evidence and is
never loaded by production migration.

For a SQLite-backed AgentRunStore, the public structured Supervisor uses all
seven normalized Sequence 4 tables as primary authority with current-epoch and
per-write fence audit metadata; the V1 run row remains a secondary readable
projection. Supervisor/Sequence 4 finish hydration and exact-successor
finalization are implemented, but restart auto-resume, builder reconstruction,
paused-interaction recovery and live/security qualification remain open. All
V2 flags stay OFF; Windows durability, native crash evidence, package equality
and large-file transport remain unverified. Production/release remains
`NO-GO`.

Implementation note: the current Sequence 4 "30-second per-attempt fence"
records current-epoch, token and expiry audit metadata for a bounded write; it
does not yet implement the ADR-005 shared lease acquisition, heartbeat,
takeover and release state machine. Atomic tool-call reservation is the
implemented cross-instance execute-once guard.

## Quickstart

This section runs the source development workspace. It does not install the
desktop app. Windows project storage remains gated until Windows capability and
installed-app checks pass; these commands are not a Windows support claim.

Requirements: Node `>=24 <25`, pnpm `10.33.2`.

```bash
git clone https://github.com/aleksandrsafiullin/VDT-Studio.git
cd VDT-Studio
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

On macOS, double-click `run.command` or run `./run.command start`, `./run.command stop` or `./run.command restart` in Terminal. The launcher manages its own Next.js process for this checkout and keeps the browser URL at `http://localhost:3000`. If port 3000 is occupied outside this launcher, it reports the conflict. For an earlier launch or a manually started server, use its original Terminal window to stop it.
The local development launcher limits Webpack module concurrency to reduce contention during cold route compilation. Set `NEXT_WEBPACK_PARALLELISM` before launching to override the default of 16.

Open the URL printed by Next.js. For standalone local-runner development:

`pnpm dev` explicitly starts the web app in trusted `development_web` mode so
local project and VDT revision writes are enabled. Both `pnpm dev` and `run.command`
enable the unverified local CLI session canary by default; set
`VDT_CLI_SESSION_CANARY_ENABLED=false` to opt out. Legacy per-decision fallback
remains disabled. Codex chat models are registered from its authenticated CLI
catalog, so a model selected in Settings can resolve to its own immutable
server binding. Production builds still reject the canary. A production-style
`pnpm start` remains fail-closed unless the server owner explicitly configures a
trusted application mode; a localhost URL alone never grants write authority.

```bash
pnpm local-runner:start
```

Desktop CLI subscriptions and local model servers use reviewed Tauri commands and the managed sidecar; it does not ask production users to start or pair a runner manually.

When CLI mode is saved, opening or reloading the app checks the selected CLI and
its chat-model binding immediately, including on Projects. Opening a VDT reuses
that verified session state without a Settings/Test step. Temporary failures retry
automatically while the app is visible; returning to the window, reconnecting to
the network or opening a VDT rechecks stale access. Saved provider/model choices
survive reload, while authentication and readiness are verified afresh.

For subscription CLIs, the agent-composer indicator reports live request readiness rather than the saved selection. Light gray means the CLI check is still running, green **Chat ready** means the selected CLI reports `ready` and the server has a compatible chat binding for the selected model, amber means it is installed but needs authentication, an update, or another recovery action, and red means the completed scan confirmed that it is not installed. The composer remains blocked until the selected CLI reaches `ready`; Settings does not show install options while detection is still unknown. Cursor's **Sign in** action runs the fixed provider-owned `agent login` flow, waits for browser confirmation, verifies CLI access and rescans models; instruction-only providers use the distinct **Sign-in help** label.

**Settings → Personalisation → Your instructions** is one browser-local list.
Compact rows show a one-line preview and User Rule label. New and row/Edit
open a separate instruction dialog; Save commits that entry and Cancel discards
its draft. The row menu also provides Enable/Disable and Delete, with Undo for
the latest deletion. The earlier single text becomes the first
entry without losing its enabled state. Enabled entries are combined for chat,
Suggested KPI and tree analysis. Suggested keeps the accepted text in full
within its total input budget. Project-rule editors and automatic project-rule
application have been removed; old project metadata is retained but inactive.
See [the Personalisation contract](docs/adr/ADR-011-personalisation-and-project-rules.md).

**Settings → Execution mode** has three separate tabs: **CLI**, **Local models**, and **API keys**. A provider CLI runs on this computer and uses the provider account/cloud service; local inference through Ollama, LM Studio or vLLM belongs to Local models. The active backend determines the selected tab when settings reopen, and switching categories preserves saved CLI and local-server/model choices. Each provider has Test, sign-in and reversible Remove actions; provider details and developer runner pairing are collapsed; local model servers have their own panel. Remove hides a subscription in this browser across reloads and rescans without uninstalling its CLI or signing out. Undo or **Add provider → Add back** restores it. Removing the active provider switches to a remaining verified-ready CLI with explicit feedback, or clears selection until you choose another; legacy memory preferences remain compatibility-only. Managed sign-in succeeds only after a ready rescan. Settings Test verifies CLI/session readiness and does not certify the selected model or response quality.

Local model chat uses the in-product Model Agent. Start Ollama, LM Studio or vLLM, install or load a model, then refresh models in Settings. The trusted local server admits installed models for chat; hosted web stays disabled. VDT_LOCAL_MODEL_AGENT_ENABLED=false opts out. This alpha path requires no cloud API key and is not qualified for model quality, native packaging or performance. Local runs receive a current graph view at each step. Ollama streams within bounded cold-start, idle and total limits; repeated rejected calls and repeated reads without graph progress stop with the draft preserved. When you allow draft assumptions, the agent is instructed to choose and label estimates instead of requesting the same permission again.

Model Agent runs preserve their draft and stop after three repeats of the same tool error. A single driver uses `vdt.add_driver`; `vdt.add_drivers_batch` requires at least two siblings. The configured turn budget also applies (40 by default). A stopped run needs an explicit new start; same-session budget continuation remains unfinished.

## Product Workflows

### Build and review a VDT

1. Create a project and VDT.
2. Enter the root KPI, business context, unit and period.
3. Start an agent run or edit the tree manually.
4. Review formulas, assumptions, warnings and proposed changes.
5. Apply accepted changes, calculate scenarios and save named milestones in Versions.

The editor's Home and Back to project links save the current model as a revision before navigating. A failed save keeps the editor open. If another tab saves first, review your local edits before choosing **Discard local edits and reload**, then reapply the ones you want to keep to the saved version. Versions provides checkpoint comparison, restoration and session Undo. Broader draft recovery remains an alpha limitation.

`pnpm dev` and the macOS launcher bind the development app to `127.0.0.1` by default. The normal browser address remains `http://localhost:3000`.

The dedicated node-card **Add incoming KPIs with AI** button is removed. Use Suggested on an undecomposed Input or make an explicit request in the VDT Agent chat. The compatibility `deepen_node` action retains its existing bounded one-layer runtime contract; removing its card shortcut does not change that contract.

The local Supervisor lets the model inspect the skill catalog and choose a
version for the request. After a reviewed specialist gap it can use the
versioned general method together with the facts supplied by the user. The durable V2 target keeps one canonical copy of each skill
and does not create translated skill copies. See
[ADR-003](docs/adr/ADR-003-single-copy-skills-and-agent-owned-resolution.md).

### Discover data candidates

The project workspace has a **Files** tab. Upload client data before creating a tree, search and rename library entries, download originals, or archive/restore files. Select a VDT in **Files for** to manage its attachments; the editor's **Files** button opens the same library for the current tree. **Add from project** reuses an existing source without copying its bytes. Removing an attachment or archiving a file preserves originals needed by saved revisions and reviews; this is not permanent deletion. Library storage accepts files up to 50 MB each; only supported structured formats can be analyzed.

**From file** and the composer paperclip can choose supported sources from the entire project. A computer upload is retained immediately on selection, before analysis, and an existing source is attached to the selected tree when chosen. Closing the review does not undo that retention or attachment. Explicitly attached structured files are also available to the existing owner-scoped `data.*` agent tools.

Choose whether to ask a question about a file or build from it. From **Project →
Files** you can start a tree with an attached report. To use a company method
with a journal, name the KPI that the journal should supply. For example, use
the excavation method for production and the journal for unplanned downtime.
To update an existing breakdown, select the KPI, attach the file in chat and
choose **Use only for** that KPI. With a complete mapping, the agent shows
the old and new totals and asks whether to replace the branches. Reply
**yes** to replace them, **keep at zero** to retain the old branches and add
the new ones, or **cancel**. You can also review matches to fill existing
inputs. If the mapping needs work, complete it in the file import wizard.
See the [chat walkthrough](docs/implementation/VDT_FILE_CHAT_2026-12-17.md).

**Open file** links the original rows, saved KPI summary and activity. Select
a row count to inspect the contributing or excluded events. For a supported
XLSX, download the [verification copy](docs/implementation/VDT_FILE_VERIFICATION_2026-12-17.md).
Change a source value there to compare the recalculated sheet with the saved
tree. The original stays in the project.

The general discovery API calculates reviewed scalar file mappings from complete retained tables and saves their source evidence with the Baseline. [Mapping contract](docs/DATA_INGESTION.md#general-scalar-mappings)

Choose **From file** for the selected KPI, or use the VDT Agent composer paperclip, to upload a supported extract or reopen a retained project source. **Analyze file locally** parses the source and opens manual mapping without an AI provider or internet connection. **Analyze with AI** explicitly uses the configured provider to suggest its table, category hierarchy and additive value mapping, including duration columns or start/end timestamps. Missing credentials or a failed provider connection leave the source available for local analysis. In **Rows to include**, leave **All rows** or select one column and an exact value. For example, choose **Type** equal to **Unplanned** and group by **Reason**. Check the included and excluded counts. Confirm units, formats, reporting period and any per-day denominator before the local calculation sums the selected rows and builds up to four category levels and 200 nodes. The normal change-set preview includes Baselines and source provenance in every generated KPI Description. Original bytes remain available in the project source list for download and repeat analysis after reload or discard. Unresolved questions, invalid/truncated data, stale target definitions and incomplete coverage block staging. When a source has a date column, review the inclusive date filter before dividing by the agreed number of days. This remains a local experimental workflow; general ratios, refresh, joins and production-trusted calculations are not implemented.

## AI Task Surface

The schema registry contains 20 task contracts. Nineteen are exposed product tasks; `agent_plan` remains an internal compatibility contract and is not the primary build path.

The editor creates chat starters locally. The one-shot `suggest_chat_starters` contract remains available for explicit callers. See the [AI-first remediation plan](docs/implementation/AI_FIRST_REMEDIATION_2026-12-13.md) for the limits of workspace verification.

| Category | Exposed tasks |
|---|---|
| Compatibility agent registry | `orchestrator_first_response` (registered only), `agent_decision` |
| Data discovery | `data_agent_decision`, `analyze_raw_dataset`, `review_dataset_proposal` |
| Generate | `generate_tree` |
| Read-only preparation | `suggest_incoming_kpis` |
| Graph mutation | `deepen_node`, `simplify_branch`, `suggest_alternative`, `suggest_formula` |
| Advisory | `review_model`, `check_units`, `identify_missing_drivers`, `identify_duplicate_drivers` |
| Explanation | `explain_node`, `explain_scenario`, `generate_executive_summary` |

Project creation runs through `/api/agent/runs`. Data discovery runs through `/api/data/discovery/runs`. `/api/ai/generate-vdt` is retained for BYOK connection tests and session-key model discovery; direct generation on that route returns `410`. Smart preparation uses `/api/ai/suggestions` with terminal cancellation; the guarded generic task/native runtime registries also admit its schema. Other bounded tasks use `/api/ai/run-task`.

The legacy build runtime no longer invokes a separate `orchestrator_first_response` inference. Its first user-facing agent message is the `statusMessage` from the first `agent_decision`; the older task contract remains registered only for transport/schema compatibility.

## Model Configuration

The deterministic mock provider is the offline reference for tests. API/BYOK providers are configured in `Settings -> AI`. API keys are saved encrypted on this device across sessions until replaced or removed; plaintext keys remain excluded from Zustand preferences and project exports. See [the storage and security boundary](docs/adr/ADR-007-encrypted-browser-api-keys.md).

Model availability is not maintained as a static product catalog. Subscription pickers use the installed CLI's model-list response when the adapter supports one. API-key pickers load the current OpenAI-compatible, Anthropic or Gemini response through the server using the current in-memory key, restored from encrypted local storage when available. Failed or unsupported discovery is labeled explicitly and falls back to manual model entry. Azure OpenAI continues to require the deployed name because a base-model catalog does not prove that a deployment exists.

The local execution boundary supports:

- fixed local HTTP manifests for Ollama, LM Studio and vLLM;
- subscription CLI adapters with status recorded in `release/provider-certification.json`;
- development standalone-runner pairing;
- managed desktop sidecar execution over reviewed Tauri commands.

Provider detection or a passing fake-executable test is not proof of live production support. See [Provider compatibility](docs/provider-compatibility.md).

## Development Commands

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
pnpm docs:verify
pnpm phase7:verify
pnpm certification:verify
pnpm agent:eval check
pnpm security:audit
pnpm desktop:sidecar:verify
pnpm package:alpha
pnpm package:verify
```

`pnpm security:audit` checks production dependencies and must pass for each candidate. The 2026-10-19 dependency remediation passed with zero reported production vulnerabilities. Development-tool advisories and the separate browser, recovery and native release gates remain visible in [Production readiness](docs/PRODUCTION_READINESS.md).

Natural business-agent testing uses [separate user requests and evaluator criteria](docs/AGENT_EVALUATION.md).
`pnpm agent:eval check` verifies those assets without starting an agent. The
earlier guided revenue checks and mock provider evaluation do not establish
independent business autonomy; live acceptance on the natural cases remains open.

## Product CLI

```bash
pnpm vdt -- validate examples/production-volume.json
pnpm vdt -- calculate examples/production-volume.json
pnpm vdt -- export examples/production-volume.json --format markdown
pnpm vdt -- doctor
pnpm vdt -- runner start
```

The CLI does not install MCP servers, distribute coding-agent skills or give external agents control of the repository. The application does contain a bounded in-product VDT agent; see [ADR-002](docs/adr/ADR-002-bounded-in-product-agent-runtime.md).

The corrective skill and migration boundary is recorded in [ADR-003](docs/adr/ADR-003-single-copy-skills-and-agent-owned-resolution.md). The implemented W0.1 atomic revision decision and its limits are recorded in [ADR-004](docs/adr/ADR-004-atomic-revision-commit-and-legacy-migration-adoption.md).

## Alpha Packaging

`pnpm package:alpha` builds the Node 24 CLI/runner tarball under `output/release/`.
The requested public alpha needs separately qualified Mac and Windows installers.
An embedded Node runtime is acceptable for this alpha when users do not need to
install Node themselves. A CLI package or desktop foundation check does not
establish native installation support.

```bash
pnpm package:alpha
pnpm release:bundle:verify
pnpm package:verify
```

See [Alpha release](docs/RELEASE.md), the [release checklist](docs/release-checklist.md)
and the [GitHub delivery guide](docs/release/github-delivery.md).

## Documentation

Start with the [documentation map](docs/README.md):

- [Product specification](docs/PRODUCT_SPEC.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Agent and AI harness](docs/AI_HARNESS.md)
- [Formula engine](docs/FORMULA_ENGINE.md)
- [Data ingestion](docs/DATA_INGESTION.md)
- [Roadmap](docs/ROADMAP.md)
- [Production readiness](docs/PRODUCTION_READINESS.md)
- [Corrective implementation plan](docs/VDT_STUDIO_CORRECTIVE_IMPLEMENTATION_PLAN.md)
- [Corrective execution log](docs/implementation/VDT_CORRECTIVE_EXECUTION_LOG.md)

Contributors and coding agents must update documentation with behavior changes; see [AGENTS.md](AGENTS.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT

Experimental complete library topologies: a local Model Agent may explicitly select `mining.load_and_haul` through `skill.seed_topology`, accept individually named illustrative defaults, fill supplied facts, and use the normal calculation/finish gates. The single canonical skill artifact contains the annual joint excavation/haulage formulas; defaults are editable assumptions, not site facts or verified benchmarks. Seeding preserves the existing root and cannot replace existing drivers. A fresh local `qwen3.5:4b-q4_K_M` run on 2026-10-17 completed this library workflow with 35 calculable nodes in 10 turns, without operator formula/value edits. See [the live evidence and its limits](docs/AI_HARNESS.md#local-library-completion-evidence-2026-10-17); production/provider qualification is unchanged.

API Model Agent execution is experimental in the trusted local app. Send admits
the selected OpenAI-compatible, Anthropic, Gemini or Azure configuration through
`/api/agent/bindings/provider`, then starts with an opaque one-use binding ID;
credentials never enter the saved run request. Official/preset endpoints or an
exact host-configured endpoint are required. The binding expires after one minute
if unused. Ollama, LM Studio and vLLM use manifest-owned local endpoints and
installed model checks. Explicit reasoning is validated against current model
capabilities before an immutable binding is created; unsupported choices cannot
silently become Default. GPT-5/GPT-6 and o-series requests use `max_completion_tokens` without an unsupported temperature override. One fresh `gpt-6-luna` excavation/haulage run on 2026-10-17 completed 35 calculable nodes in 10 turns (145.436 seconds), with no operator formula/value edits. See [OpenAI execution evidence](docs/AI_HARNESS.md#openai-api-model-agent-evidence-2026-10-17); this is not general provider or performance qualification.
