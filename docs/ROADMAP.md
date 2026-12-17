# Roadmap

## File decisions in chat

[Existing branch decisions](implementation/VDT_FILE_CHAT_2026-12-17.md)
are implemented in the web editor. Extend qualification beyond the saved
excavation example to other providers, file layouts and installed builds.

## Joint desktop acceptance

[Desktop chat and voice](implementation/DESKTOP_CHAT_AND_VOICE_2026-12-13.md)
tracks the transition from development-only CLI sessions to packaged
admission. Priorities are equivalent on macOS and Windows. Measure both
real signed-in sessions and process reuse under load, then repeat the voice
commands with a live microphone before recommending a larger default.

## AI-first workspace · 13 December 2026

[P1 results](implementation/AI_FIRST_P1_2026-12-13.md) include real responses
from both installed runtimes, a Claude construction retest, editable
workbooks and local speech measurements. Repeat on the updated installed
pair, verify the two incomplete Mac chat tasks and run the
[consultant pilot](implementation/CONSULTANT_PILOT_P1_2026-12-13.md).

The [joint desktop plan](implementation/AI_FIRST_PRE_RELEASE_2026-12-13.md)
now includes source changes for clean builds, interrupted saves and faster
checkpoints. [Frame measurements](../tests/e2e/CHAT_FRAMES.md) use a
controlled provider. Repeat the tests with real providers on both installed
applications and verify signed upgrades before release.

Windows and macOS have equal priority in development, testing and release.
Ship both installers together in one [GitHub release](release/github-delivery.md).
The website may link to that release. Manual update checks are implemented for both platforms.
Installed upgrade acceptance remains open. A separate Mac App Store build and Apple Private Cloud
Compute are deferred. On-device Apple qualification continues.

The [prioritized beta plan](implementation/AI_FIRST_RELEASE_PLAN_2026-12-13.md)
starts with enforcing the scope of each write across providers, safe recovery
and a usable first launch. [ADR-018](adr/ADR-018-semantic-review-before-save.md)
is partially implemented in the workspace. See the [current evidence](implementation/AI_FIRST_DELIVERY_2026-12-13.md).
Recognized literal edits retain one proposal. Other phrasing may require a review call. The plan sets a 10-second target for
warm simple edits from submission to the visible saved result. See the
[previous stages](implementation/AI_FIRST_REMEDIATION_2026-12-13.md) for
timings and limitations. No release date is set.

Ollama, direct OpenAI and the experimental warm Claude Code and Codex
connections can apply two or three distinct populated baseline inputs in one
revision. Priorities include reducing time spent generating the first Codex
reply, checking repeated edits under load and measuring click-to-render
latency on larger trees. Verify installed packages and credential isolation
before enabling these CLI profiles for release.

## Apple on-device AI and voice

Native analytics, offline model qualification and opt-in speech are tracked
with the first-launch journey. The shipping default requires a signed clean
installation and the live workflow evidence in the plan. Optional speech,
Shortcuts and adaptive reasoning have separate release decisions.
[Plan](implementation/APPLE_LOCAL_AI_VOICE_WORKSPACE_PLAN_2026-11-25.md) · [Execution](implementation/APPLE_LOCAL_AI_VOICE_EXECUTION_2026-11-25.md)

## GitHub + Mac + Windows feedback release (2026-11-13)

The [active remediation plan](implementation/OPEN_ALPHA_REMEDIATION_PLAN_2026-11-13.md)
is being executed through scoped implementation and independent acceptance.
The [execution ledger](implementation/OPEN_ALPHA_EXECUTION_2026-11-13.md) is the
current status record. New-run orphan recovery, bounded ingestion and diagnostic
export have scoped source/browser acceptance. Windows native storage passed its
34-test/65-case gate; both native packages and the actual Windows compiled-server
standard-user smoke passed at `8c60019`. Mac manual clean/upgrade preservation,
local diagnostics and normal Quit passed in the retained VM.

Installed QA exposed a missing offline file-analysis entry point. Explicit
**Analyze file locally**, separate **Analyze with AI**, and actionable provider
errors are implemented in source; compiled browser and installed retests remain.
Other release gates include remaining installed recovery/fault cases, Mac
notarization, Windows signing/trust, minimum-OS acceptance, the declared
per-platform provider matrix and final GitHub delivery assets. Both platform VMs
are retained on Corsair-SSD. A narrower Mac-only milestone does not complete
the agreed release. Hosted service work remains outside this scope.

## Structural drafts and measurements (2026-11-24)

The chat composer exposes the outcome for the next task. The verified
structure summary shows the formulas and assumptions recorded at completion,
with a current measurement checklist that opens the existing Inspector.
Chat can also open the current project workspace through the editor's save guard.
Project and VDT changes remain user actions in the workspace. The workspace
supports creation from an example, duplication of a saved VDT and reviewed
portable JSON import. Editor and chat share link-edit rules.
Follow live acceptance and provider qualification in the
[AI-first workspace execution ledger](implementation/AI_FIRST_WORKSPACE_EXECUTION_2026-11-24.md).

## Suggested KPI selected guidance (2026-11-03)

Implemented locally: Suggested KPI receives the full immutable Skill selected in
Context. Selection/version changes invalidate preparation and stale Add requests.
The six-component product restriction is removed; a 64-row processing ceiling
and separate formula/output resource bounds remain. Applicable cause layers take
priority over optional event-count/mean-duration measurement detail, including
scoped subsets introduced by the graph. Definitions remain in the selected Skill;
the common instruction contains no mining taxonomy. Exact Luna checks and the
remaining provider/platform/semantic qualification limits are recorded in the
[selected-Skill report](implementation/SMART_KPI_SELECTED_SKILL_2026-11-03.md).

## Local harness integration (2026-11-02)

Implemented: declarative thirteen-harness catalog, shared ACP and Pi RPC execution, custom host profiles and multi-harness Suggested KPI with independent model/reasoning settings. CLI suggestions start with Provider default, and API and local HTTP suggestions start with Off. Unsupported controls remain explicit. The pre-release catalog retains only current systems; retired entries and compatibility adapters are removed. Remaining: exact-version live semantic/permission qualification, packaged desktop acceptance and supported-platform certification; existing corrective/release gates remain open. See [Harness connections](HARNESS_CONNECTIONS.md).

## Inspector layout (2026-11-02)

Implemented: the complete Back-calculated form, including its enabled read-only
Base field, sits below Description beside Not changeable. Ordinary Baseline/Source
fields remain above Description when the option is off.
The large inspector Value and saved canvas Base/Potential values omit the
estimate symbol; Value notes and card tooltips retain source/assumption context. Calculation and
scenario behavior are unchanged.

## Suggested KPI latency (2026-11-02)

Implemented locally: foreground enqueue before speculation, a 350 ms grace for
visible/new-child work, and cancellation of active speculation for an eligible
opened target, with acknowledged cleanup and the existing quarantine/budget.
No model, reasoning, prompt, cache identity or validation policy changes were
needed. Cold CLI/model generation remains several seconds and has no new speed
SLA. Measurements and qualification limits are in the
[latency investigation](implementation/SMART_KPI_LATENCY_2026-11-02.md).

## F-05 regression closure (2026-11-01)

Implemented locally: strict root, visual-cycle, formula/link and supported unit
checks, with an actionable editor issue indicator and repairable saved drafts.
The original F-05 test no longer uses expected failure. Progressive construction
uses a separate internal draft check; final validation stays strict. Explicit
topology seeding records shared references from the selected artifact.
See the [F-05 report](implementation/F05_MODEL_VALIDATION_2026-11-01.md).
The wider W1A typed metric/conversion/quality-state and W4 approval requirements
remain open; native/package/provider and business-semantic qualification are
separate gates.

## Baseline reconciliation (2026-11-01)

Implemented in source: one back-calculated balancing KPI per VDT with an actual
output target, automatic Baseline reconciliation, a visible card badge, persistent
settings/checkpoints and matching Excel inverse formulas. Excel exposes the actual
output target as an editable **Back-calculation target** in `Source!B3`; the inverse
references that cell so target changes recalculate the workbook. Scenarios inherit the
solved Base and show changes without pinning output to actuals. The bounded
arithmetic solver rejects nonlinear/multiple-root and dependent min/max paths;
business validity, broader native Excel coverage and packaged/native qualification
remain separate. A native Excel for Mac arithmetic smoke check is recorded in the
[follow-up QA](implementation/BACK_CALCULATION_QA_2026-11-01.md). See
[Formula Engine](FORMULA_ENGINE.md#baseline-back-calculation).

## Business-agent evaluation (2026-10-27)

Implemented: ten natural business requests with separate evaluator-only oracles,
offline result/sensitivity checks and an independent semantic-review requirement.
See [Agent Evaluation](AGENT_EVALUATION.md). Previous revenue runs are guided
workflow diagnostics because the user prompt supplied the formula and tool
sequence. Live acceptance with the new requests, repeated unseen cases and
broader provider/model/reasoning coverage remain open; mock passes and correct
arithmetic alone do not close these tasks.

## Ollama completion workflow (2026-10-27)

Implemented in source: native new-tree validation/calculation schemas are
available without an extra discovery turn, and revision-scoped Gateway results
guide validation, calculation and hierarchy inspection before finish. Routine
tool execution does not require a user confirmation; real business clarification
and the canonical finish/approval boundaries remain. Targeted regression checks
passed; a live guided qwen3.5:4b-q4_K_M / Off case completed with a finish receipt and
no operator answers. The final On attempt hit its first-turn deadline. Evidence
and remaining unit/UI/recovery limits are recorded in
`output/ollama-autonomous-completion-20261027/verification.md`.
Proposed construction questions get one model review before publication, without
fabricating an answer or bypassing genuine missing facts.
Arbitrary model quality, restart recovery and native qualification remain open.

## Local skill library (2026-10-25)

The [local skill workflow](implementation/VDT_SKILLS_TASK_2026-12-17.md) now
includes catalog review with an explicit general method, per-request selection
history, [in-app Markdown editing](adr/ADR-019-local-skill-markdown-editor.md)
and a chat offer to review reusable changes. Live provider quality and installed
desktop validation remain open.

Waiting-budget follow-up 2026-11-03: Skill Author local/CLI preparation now uses
the existing five-minute runtime allowance, with elapsed time and Cancel in the
dedicated dialog. API preparation remains 90 seconds. Deadline errors are
explicit and retain the unsaved review. Independent review/live evidence is
tracked in [the follow-up report](implementation/SKILL_AUTHOR_LOCAL_TIMEOUT_2026-11-03.md).

2026-11-03 extension, implemented in source with review/acceptance tracked in
[the execution plan](implementation/SKILL_WORKFLOW_2026-11-03.md): a dedicated
**Context → Work with skills** dialog supports editable new-skill drafts,
library save/download and individually reviewed updates to the pinned skill's
latest working version. Universal trees create thematic skills. Explicit
publication validates current pin/version/content/file identity and preserves
tree pins, graph and companion resources. This amends generated-draft review,
not V2 repository authority; see [ADR-014](adr/ADR-014-tree-to-skill-review-and-updates.md).

Implemented in source: one searchable, filesystem-backed library with Open
folder, New skill and From this VDT only in an open VDT. Supplied and new skills
share the same editable directory; source categories and in-app filesystem
management are removed. Packages use SKILL.md, with portable name/description
frontmatter supported alongside existing VDT metadata. Supplied reference/eval
resources are copied once; later starts preserve edits and removals.
The working root is `<VDT_DATA_DIR>/skills`; the previous
`skill-library-v1/files` directory moves intact on first access, keeping private
version and selection history separate and unchanged.

External saves update immutable history and the current catalog; removed files
leave the catalog, while pinned versions remain readable. Context uses that
same library. Provisional Root-KPI recall uses the universal skill when present;
users can select another file after removing the default. The local Supervisor
resolves new trees through a selected specialist or a reviewed general method. Skill Author prepares
a value-free draft from the 2–80-node open VDT and explicit Create and open saves
it for external review.

V1 persistence is additive. V2 metadata/grants/read receipts/run-state CAS,
general semantic qualification, automatic Smart Suggested binding and native/
Windows qualification remain open. See [ADR-010](adr/ADR-010-local-skill-library-and-context-selection.md).

## Suggested KPI instruction quality (2026-10-25)

Implemented locally: preparation v10 is domain-neutral and uses the actual
project's definitions plus bounded node assumptions in the existing completion.
It does not attach an excavation skill to other projects. Project business prose
may retain up to 8,000 characters within the unchanged provider-envelope cap;
full project semantics invalidate stale cache results. The model preserves the
project's direct factor layer and uses exact recipes only when concepts/units match.
The [initial evaluation](implementation/SMART_KPI_QUALITY_EVALUATION_2026-10-25.md) is historical.
The [full-depth follow-up](implementation/SMART_KPI_FULL_DEPTH_EVALUATION_2026-10-25.md)
tests all 33 reference nodes on six levels. Reference leaves may receive deeper
Suggested definitions, assessed by physical meaning and scope rather than exact
reference depth. A real browser Add reached seven levels, persisted 25 nodes and
preserved the root after reload. Full-reference acceptance
still requires the complete ten-category downtime layer; explanatory empty
responses do not satisfy required reference splits. Fixed reference inputs may
use project-defined values entered separately; automatic fixed-value locking is
not added. Applicable-skill retrieval/binding for Suggested, arbitrary model
semantic consistency, non-child shared-input reuse, larger immediate partitions and native/Windows qualification
remain open. This does not change the release gate.

## Suggested decomposition and execution refresh (2026-10-25)

Implemented in source: preparation policy v5 restricts Suggested reuse to active
direct children and rejects exact normalized copies of contextual metrics. The
prompt prohibits inverse parent/sibling identities and asks for the target's own
lower-level components or a genuine empty result. New preview/Add also blocks
old retained unsafe proposals. General business-semantic quality, including
synonym recognition, remains a separate qualification task; historical receipt
replay and explicit manual shared references retain their contract.

Implemented in source: mixed-input Add counts selected new and reused KPIs,
with an explicit breakdown. Smart recovery persistence has a quota-only,
lossless reference encoding for repeated project/history/request payloads.
Readback/hydration restores the exact journal before the existing write gate;
corrupt or unsupported encoded evidence is retained. Browser/storage verification
for this correction is recorded separately from live-provider qualification.

Implemented in source: new preparation/cache admission requires two or more
component KPIs and rejects a single renamed total. The prompt permits unknown
measurements while requiring a supported definition. Codex catalog refresh
metadata no longer changes binding identity; actual config, model and credential
changes remain guarded. Refresh/Retry re-admits execution and clean drafts adopt
the new source; failed Add messages stay with their target. Live model semantic
quality and native package qualification remain separate verification work.

## Suggested KPI canvas preview (2026-10-24)

Suggested now targets only undecomposed Input KPIs. A shared eligibility rule
filters controls, activation, cached displays and every scheduler entry before
preparation. The duplicate card AI/chat button is removed; Manual/File remain.
After Add, a compact receipt retains guarded Undo while the parent loses
Suggested. The compatibility agent runtime action and explicit chat remain.

Implemented for local web: gray, dashed suggested KPI cards and connections
render directly in the graph viewport. Collision-aware placement, preparation
placeholders, per-card values/selection, readable formula, Edit and one Add action
replace the default Smart popup. Previews stay outside persisted nodes/edges;
dismissal leaves the graph intact. Successful Add removes temporary cards and
keeps feedback/Undo. Manual entry opens against the current graph context and
retains edited drafts for review. Existing numeric,
formula and revision safeguards remain; native packaging and live-provider
qualification are separate.

## Editor workspace panels

Implemented for local web: a shared Apple-style white, light gray and graphite
palette for the chat, top action bar, navigation rail, canvas tools and Node
Inspector. The inspector header's node-status icon is omitted; node cards
retain status through accessible descriptions and type-icon tooltips. The canvas has a rounded
surface and one floating toolbar for zoom/fit, layout/spacing and node interaction; its desktop
height follows the viewport. The inspector groups properties and formula tools
around a prominent value/unit, retaining visible estimate/source notes and all
existing edit, warning, readonly and scenario-lock controls. Saved panel sizing,
collapse and guarded navigation remain. Dialog contents, model generation,
calculation contracts and native qualification are separate from this redesign.
The visual formula row now uses compact reference/number tokens and plain math
symbols, with hover/focus editing controls and bounded labels. Each removal
control sits within its token, leaving the adjacent caret slots available.
Factor-tree cards now share the neutral theme: a compact type/name/unit header,
with the unit replacing the upper-right status icon. Base and Potential are
stacked rows with labels aligned left and numbers aligned right on the same
line, without repeated units. The integrated root Effect footer is retained.
Main-scenario Potential differences use a configurable value-row fill,
contrasting stronger type and card border for overview. Display settings offer
presets, a picker, validated HEX input, live preview and color-only Reset; the
color persists browser-locally and full display Reset restores pale blue.
Foreground contrast is calculated automatically for dark/white/black text;
the same foreground keeps labels and numbers legible on colored rows. Direct and propagated value differences use
the same treatment in either direction; unchanged/unavailable comparisons and
reference groups remain neutral. Selection/highlight borders retain priority.
Graphite selection stays synchronized with the inspector; hover/focus/touch
actions retain Manual/File and eligible Input-leaf Smart entry points. Estimate explanations, unavailable
values, reference groups and relation semantics remain visible. Saved positions
and card width are preserved.

## Agent chat interface

Saved VDT conversations span multiple model bindings. The bounded decision
projection recognizes explicit definitions and submitted answers. Free-form
semantic extraction, live cross-provider acceptance and desktop qualification
remain open.

Implemented for local web: a neutral conversation rail, collapsed model context,
dark user bubbles, formatted assistant responses with Copy, and one rounded
composer. The welcome panel appears with the generated tree-specific prompts before Smart KPI starts preparing suggestions. The + menu exposes existing file attachment
and context editing; search, voice and active-model readiness remain accessible.
Web search uses a compact globe + Off/Auto/On control, neutral state emphasis,
and separate provider feedback. The
model control retains a colored status dot and model name, with readiness text in
the tooltip/accessibility label. Its popover selects provider-owned models and
supported model reasoning values with a discrete slider for new chat runs; active
bindings remain fixed. Catalogs now load from the active CLI/API/local provider;
Azure uses manual deployments. macOS discovery includes the installed ChatGPT
Codex bundle, and Codex/Cursor catalogs refresh without a server restart. Missing
provider chat adapters remain separate gaps. API/local startup checks and
endpoint/model-scoped reasoning preferences are implemented locally. Native API
parameter mappings cover OpenAI-compatible, Anthropic, Gemini and Azure; controls
require actual capability metadata or official model documentation. Ollama uses
its advertised thinking values. Live OpenAI High and Ollama Off/On were checked;
other API keys, LM Studio/vLLM inference, Smart reasoning and native/Windows
qualification remain separate work. Unknown metadata keeps Default.
Provider settings is a separate explicit menu action. Recording
shows real PCM levels and duration; final transcription shows its own elapsed
timer, cancellation and errors. Root KPI and Unit share one row in the editor
chat context; Period is omitted.
Context has no repeated Current brief label. The Settings dialog shares the
neutral editor theme, with a light sidebar, grouped controls, segmented execution
tabs, dark-filled Protocol/Gateway choices with white text and accessible checked
states in place of checkmarks, and horizontal navigation in narrow windows.
Enter/Shift + Enter, IME handling, a running-state Stop control and a collapsed
real-event Work log are wired to the existing chat actions. This UI work does
not qualify live inference, voice engines or packaged desktop releases.

Implemented locally: the composer names the selected KPI and unit. New chat
starts capture the current selection, and follow-up instructions receive a
bounded definition from the current graph, including selection changes queued
during inference. This context propagation does not qualify model response
quality or packaged desktop execution.

Selected-KPI context can be dismissed with × or an empty-canvas click. The
composer retains its draft and sends whole-tree scope until the next deliberate
KPI selection. Explicit clearing is carried through ordinary starts, follow-ups
and restarts of fenced runs.

## Project file library

Implemented for local alpha: project-wide uploads before a first VDT, file search,
display labels, original downloads, archive/restore and explicit per-tree
attachments. The project **Files** tab and editor **Files** dialog share the same
immutable sources. The builder offers existing project data and saves/attaches on
selection before analysis. Existing scoped `data.*` agent tools receive attached
sources. Detach/archive preserve historical reads and do not permanently erase
data. Hosted authentication, retention/secure deletion, encryption and parser
isolation remain open; supported parsing/calculation limits are unchanged.

## Explicit Smart estimates (2026-10-22)

Implemented locally: proposal-backed Smart drafts offer missing-input estimates
marked **≈**, optional strict entry through Use estimates, assumption provenance
for edited estimates and dependent values, an explicit estimated-reference flag,
and pinned recovery validation of numbers and provenance. Baseline equality and
known-source protection remain required. The reported test GPS branch was saved
as 200 km / 1000 trips = 0.2 km/trip, with the 138600 t root unchanged. These are
illustrative values, not a source refresh, benchmark or semantic certification.

## Smart numeric baseline preservation (2026-10-21)

Implemented locally: numeric fields in the compact incoming panel, materialized
finite new inputs, unique last-input derivation, baseline equality before Add,
explicit reference entry for an unknown parent, and pinned numeric recovery
evidence. Existing empty primitive references can be filled through the same
accepted formula transaction. No automatic source binding/refresh, arbitrary
numeric estimates or migration of previously saved unknown nodes is claimed.

## Minimal incoming panel and planned input type repair (2026-10-21)

Implemented: selected KPI rows/readable formula/Add by default, with advanced
editing and details under Edit. New Add atomically restores a formula-free
Calculated node declared as a plan Input when it has no mathematical children.
Values, sources and context links are preserved; full hierarchy checks, immutable
replay, checkpoint Undo and existing release/provider limitations remain.

## Paused agent Cancel repair (2026-10-21)

Implemented: terminal cancellation for a still-owned expired current epoch,
retry of an aborted controller's failed status projection, retryable UI errors
and scoped cleanup confirmation before Smart Add. Cancellation preserves edited
graphs and fences late callbacks. Controller-loss recovery and the full durable
lease/heartbeat/takeover coordinator remain open; release status is unchanged.

## Formula and mixed incoming revision (2026-10-20)

Contracts/compiler/one-call preparation/v2 journal and selected-entry boundaries
have independent source approval. UI edits selected+own rows and an explicit
formula with local no-provider previews; real stored Add/recovery/Undo and affected
manual/root/focus cases passed. Four prepared 30-sample cells meet p95≤1 s, with
Library200 at 279.8 ms; the 200 ms goal is not met on the 200-node fixtures. The final
coordinated record belongs to the [revision log](implementation/SMART_KPI_FORMULA_MIXED_LOG.md).
Source baselines remain reference/checkpoint evidence, future parents become
calculated, and old v1 receipts replay exactly. File calculated types/accepted-plan
delta and mandatory AI target formulas are implemented and reviewed. Full-tree
agent policy, release NO-GO and native/live-provider qualifications are unchanged.

## Smart incoming KPI suggestions — local browser evidence

SK-01/02 domain contracts, explicit canonical recipes and full-project one-layer
compiler have independent approval. Real one-completion API/Codex/local transports,
stable credential identity and bounded persistent cache/workspace scheduling are
independently approved at the preparation boundary. Revision-CAS apply/Undo,
same-hover controls, actual scope/recipe provenance and native metadata IPC are
implemented; bounded state/native review passed. Local Chrome browser fixtures
passed real persistence/recovery and 240 prepared activations, with maximum
p95 172.9 ms. Final integrated status belongs to the
[plan](implementation/SMART_KPI_SUGGESTIONS_PLAN.md) and execution log. Live model
speed/quality, native builds and wider platform qualification remain open; see
[measured evidence](PRODUCTION_READINESS.md#smart-kpi-validation). These measurements predate the formula/mixed UI; they do not certify its latency.

## Hierarchy consistency correction (experimental)

Implemented locally: explicit agent-authored plans, factor-layer frontier enforcement, atomic branch reparenting, bounded hierarchy diagnostics and a full-tree Supervisor finish gate shared by CLI and API execution. Remaining: scenario-specific autonomous acceptance and business-scope/semantic correctness, including reliable use of source-derived factors. Structural validity must not be presented as business certification or promotion of a provider. Fresh model-run evidence must identify model, initial state, errors, timing and operator involvement separately.

## Source-aware agent follow-up (2026-10-17)

Implemented experimentally: shared retained-file tools, deterministic full-data aggregates, guarded query-to-input writes, bounded source/citation context, explicit ephemeral OpenAI research and stricter Codex response framing. Still required: model-specific autonomous task evaluation, reliable semantic source use and weighted rates, refresh, general joins/layout handling, authenticated hosted boundaries, parser hardening and production qualification. Retain failed/cancelled runs separately from successful completion timings.


Last reviewed against the working tree: **2026-08-10**.

This roadmap is the operational summary of the authoritative [`VDT_STUDIO_CORRECTIVE_IMPLEMENTATION_PLAN.md`](VDT_STUDIO_CORRECTIVE_IMPLEMENTATION_PLAN.md). It is ordered by dependency and risk and replaces the older phase list that treated SQLite and data mapping as entirely future work. Both now exist as partial implementations and must be corrected before expansion. [`ADR-003`](adr/ADR-003-single-copy-skills-and-agent-owned-resolution.md) freezes the Gate A skill/actor/migration/flag target; [`VDT_CORRECTIVE_EXECUTION_LOG.md`](implementation/VDT_CORRECTIVE_EXECUTION_LOG.md) records actual progress and evidence.

## Current Foundation

Implemented at alpha level:

- project/VDT workspace and local SQLite revision storage, with Home/back links that wait for save confirmation and synchronize browser Back/Forward selection. Identical snapshots reuse the current revision. A conflict preserves the open draft and requires an explicit reload of the saved revision before further saves;
- compact Projects home with consistent-width cards in one to four columns, a revealable search across project field values, and modal creation that saves name/client/site/year together;
- immediate cached-project/home rendering with scoped background refresh, direct VDT loading without a project-library fetch, stale-response guards and preserved form drafts; cold-route loading and retryable errors remain;
- SQL-only summary counters without an AI-run counter, and bounded immutable-backup verification retention for ready-state opens; migration/recovery still verifies backup bytes in full;
- complete-project deletion with scoped AI-history cleanup, transaction rollback and unchanged legacy migration hash verification; individual-VDT audit cleanup and secure erasure remain open ([ADR-009](adr/ADR-009-project-deletion-with-agent-history.md));
- editable left-to-right canvas, basic formula engine, scenarios and trace;
- Scenario Mode with Settings-style rounded neutral surfaces, larger summary totals, an initially collapsed calculation trace using the inspector toggle icon, Baseline-matched comma-grouped/decimal-dot resting values independent of browser locale, full-precision editing with grouped-number paste and keyboard stepping, and saved per-scenario KPI action comments that survive override reset and copy with scenario cloning; Export to Excel includes the selected scenario's comments in a wrapped Comment column for drivers and additional overrides, independently of numeric changes;
- a unified Versions side panel with readable/named checkpoints, before/after KPI/formula comparison, automatic pre-restore backups and session Undo guarded against later edits; the existing 20-snapshot FIFO and W0.5 persistence limitations remain;
- editable Excel, JSON and Markdown export in the editor and JSON/Markdown output in the CLI;
- a simplified node inspector with Properties/Warnings and direct edits, with AI work in the chat and node-card incoming-KPI action;
- bounded provider contracts, local runner and desktop private-pipe sidecar foundation;
- local whisper.cpp dictation with incremental editable drafts and confirmed model downloads; native Windows and packaged microphone qualification remain open ([voice input](VOICE_INPUT.md));
- in-app ChatGPT Pro and Business API credit setup and an explicitly consented fixed sample in the default-off OpenAI preview. Live API voice, split conversation and subscription entitlement retain separate qualification gates. [Voice input](VOICE_INPUT.md#openai-voice-and-api-credits)
- provider-owned model discovery for supported subscription CLIs and BYOK OpenAI-compatible, Anthropic and Gemini APIs, with explicit manual fallback and no static availability catalog;
- trusted-local development CLI session starts, with immutable Codex model bindings from the authenticated host catalog and composer binding checks before Send; external isolation and production qualification remain open;
- automatic selected-CLI and chat-binding checks from app startup/Projects, reused across VDT navigation, with visible-tab transient retry and stale-access recovery on window/network return; no saved-ready shortcut or automatic login;
- trusted-local Ollama/LM Studio/vLLM Model Agent starts with server-owned installed-model bindings and schema-constrained local turns; native packaging, quality and performance remain unqualified;
- structured Model Agent limits repeated tool/schema failures to three attempts and identical successful operations without graph progress to four; counters survive supported checkpoints. Local steps receive a bounded current graph, Ollama uses bounded streaming, a skill-read prerequisite and schema-constrained sibling batches for new trees; assumption-enabled runs are instructed to fill estimates directly. Explicit same-session turn-budget continuation, backoff and other profiles' retry limits remain unfinished;
- managed Cursor CLI authentication through a fixed manifest command, provider browser confirmation, post-login verification and automatic rescan;
- encrypted origin-local BYOK key retention across reload/reopen, provider/endpoint isolation, replacement/deletion and storage failure/retry status; browser-profile limits and native qualification remain explicit in [ADR-007](adr/ADR-007-encrypted-browser-api-keys.md);
- separate CLI, Local models and API keys settings with saved category choices and inline readiness actions and reversible browser-local subscription removal; Undo/Add back, explicit chat fallback feedback, and legacy preference cleanup survive rescans and reloads;
- real agent decision/tool/feedback loop with local skill retrieval;
- guarded one-click incoming-KPI decomposition that stops after the selected node's immediate child layer;
- 20 registered task schemas, 19 exposed product tasks and phase-gate drift checks;
- [Experimental local file workflows](implementation/VDT_FILES_TASK_2026-12-17.md)
  include scoped chat requests, reviewed branch changes, period and class
  selection, source inspection and XLSX copies with a formula-based check.
  Live provider, native desktop and Excel compatibility checks remain open.
- alpha packaging, checksum/SBOM and provider-certification metadata.

This foundation is not production-ready. Current blockers are recorded in `PRODUCTION_READINESS.md`.

## Gate A — Preflight And Contract Freeze

Priority: **required before Wave 0**.

Status: **complete — independent `GO` on 2026-07-23**. Evidence: [`VDT_CORRECTIVE_EXECUTION_LOG.md`](implementation/VDT_CORRECTIVE_EXECUTION_LOG.md#gate-a-2026-07-23). Gate A did not make the product production-ready.

- Record the worktree inventory, ownership and pre-existing changes.
- Freeze server-issued actor/authorization, single-copy skill, selection, revision, migration and feature-flag contracts.
- Add executable known-defect regression baselines without changing V1 behavior.
- Reconcile operational and normative documents and record evidence in the corrective execution log.
- Keep every corrective feature flag server-owned, fail-closed and default OFF.

Exit: independent review confirms the contracts, regression matrix, exact gate evidence and rollback plan. Gate A documentation is not evidence that any V2 schema, migration or runtime path is live.

## Wave 0 — Preserve Data And Stop Silent Errors

Priority: **P0**.

Status: **in progress**. W0.1 is complete with independent implementation/test `GO`;
the W0.2 design contract is accepted with independent contract-only `GO`, while
Gate R1 SQL-only code has independent code-only `GO` with zero blockers.
The three Sequence 3 byte-level contracts have independent contract-only `GO`.
The exact 13-file inert artifact freeze has independent artifact-freeze `GO`
with zero blockers, including fresh build and no-wiring proof.
W0.2 runtime and W0.3–W0.5 remain open. All V2 flags remain OFF and
production/release remains `NO-GO`. Windows durability is unverified.
Evidence: [W0.1](implementation/VDT_CORRECTIVE_EXECUTION_LOG.md#w0-1-go-2026-07-24);
[W0.2 contract](implementation/VDT_CORRECTIVE_EXECUTION_LOG.md#w0-2-contract-go-2026-07-24);
[Gate R1 code](implementation/VDT_CORRECTIVE_EXECUTION_LOG.md#gate-r1-code-go-2026-07-24);
[Sequence 3 byte contracts](implementation/VDT_CORRECTIVE_EXECUTION_LOG.md#sequence-3-byte-contracts-go-2026-07-31);
[Sequence 3 artifact freeze](implementation/VDT_CORRECTIVE_EXECUTION_LOG.md#sequence-3-artifact-freeze-go-2026-07-31).

- [x] W0.1: make revision reservation/file write atomic and revision-CAS aware through one strict domain commit boundary, `O_CREAT | O_EXCL` publication and migrated manual/create/agent callers.
- [ ] W0.2: serialize agent attempts per run and merge manual changes by
  operation/revision. The working tree now contains partial/default-off
  Supervisor, Gateway, Sequence 4 receipt/event/checkpoint authority and narrow
  stale-revision reconciliation. Public UI adoption, provider-native
  continuation, complete restart/finish recovery, operation-level merge and
  live qualification remain open; this is not a W0.2 `GO`.
- [ ] W0.3: the 4096-byte preview/source defect is fixed in the working tree and truncated tables cannot materialize category Baselines; separate original/parsed/sample counts across every adapter remain open.
- [ ] W0.4: scoped discovery now enforces trusted local mode and project/VDT/path/hash ownership; remove high-severity upload/image dependencies and add streaming limits, parser isolation, lifecycle and authenticated hosted boundaries.
- [ ] W0.5: make SQLite the durable owner, complete dirty-navigation/metadata reconciliation and enforce sticky runtime generation with no mixed V1/V2 writes.

Gate R1 SQL-only code status: **independent code-only `GO` with zero blockers**.

Sequence 3 is production-wired locally. Runtime migration verifies the exact
manifest, SQL, WASM and ABI plus the frozen vector identity/checksum without
opening the 121,310,783-byte registry; the 55 ABI and 204 host vectors remain
offline certification evidence. W0.2 agent runtime remains incomplete and
unauthorized, and all V2 flags remain OFF. Windows durability, native crash evidence and source-to-
bundle equality remain unverified, so production/release remains `NO-GO`.
Large-file delivery also remains `STOP`: the offline vector artifact exceeds
GitHub's normal 100 MiB limit and this checkout has no `.gitattributes`/Git LFS
transport decision. Do not compress, omit or regenerate the frozen file.

Exit: concurrency, crash, large-file and security tests pass without lost revisions or silent partial calculations.

## Wave 1A — Canonical KPI And Factor-Tree Core

Priority: **P1**. Depends on Wave 0.

- Introduce versioned `MetricDefinition` and `BaselineObservation`.
- Freeze strict `MetricDefinitionDraftV1`, `FormulaASTV1`, `RequiredInputSpecV1` and `RecipeASTV1` schemas in Wave 1A.1.
- Add typed unit/dimensional algebra, percentage scale and time-grain rules.
- Reconcile mathematical formula references with visual edges.
- Separate structural, dimensional, calculation, evidence and approval gates.
- Route user, agent and import changes through one revision-aware command/change-set pipeline.
- Make SQLite revisions the durable source; keep localStorage for UI preferences/recoverable draft only.

Exit: wrong units, visual cycles, hidden dependencies and root-without-value block approval.

## Wave 1B — Versioned Single-Copy Skill Repository

Priority: **P1**. Repository work may overlap non-conflicting Wave 1A work, but publishable recipe artifacts depend on Wave 1A.1 strict schemas.

- Store exactly one immutable canonical artifact per `skillId + versionId`; content may be authored in any language.
- Add canonical hashing, immutable versions, lineage, grants, tombstones and security revocation.
- Enforce repository ACLs inside the service boundary using server-issued actor context.
- Add bounded catalog cards and selection-neutral, idempotent reads that append a per-run exact-version/hash receipt.
- Pin recipe artifact/hash/schema/validator only after strict Wave 1A.1 validation.

Exit: canonical serialization, ACL, version/revocation, pinning and replay tests pass without translated copies or mixed ownership.

## Wave 2 — Orchestrator V2 And Agent-Owned Skill Resolution

Priority: **P1**. Depends on Waves 0, 1A and the Wave 1B repository contracts.

- Preserve the original-language request and let the model inspect bounded accessible catalog cards and candidate content.
- Treat multilingual semantic retrieval as recall-only; similarity and rank never select a skill.
- Make `skill.read` selection-neutral with an append-only exact-version receipt, and make `skill.select` the only selection mutation.
- Guard selection with run-state CAS, idempotency, catalog snapshot/hash, read-before-select, ACL and revocation checks.
- Record an explicit no-applicable-skill gap; do not select a generic skill automatically.
- Generate complete JSON Schemas and examples for every tool.
- Use one strict decision protocol for BYOK and local-runner providers.
- Extend Model Agent per-error retry budgets to legacy/external loops; add backoff, same-session Model Agent budget continuation, run leases and restart recovery.
- Apply risk-based approval to existing-project formula/root/delete changes.
- Show compact skills, sources, assumptions and unresolved gaps in the normal UI.

Exit: a multilingual golden corpus produces the same explicit canonical selection or gap across equivalent requests; stale/revoked/CAS-conflicting selections make no state change; a recipe without executable closure cannot be complete.

## Wave 3 — Evidence And Benchmarks

Priority: **P1**. Depends on Wave 1A and the Wave 2 coordinator.

- Add research `search -> open -> extract -> verify` tools.
- Store immutable source snapshots and claim-to-source links.
- Add `BenchmarkObservation` with definition, unit, period, geography, cohort, methodology and applicability.
- Prefer primary/authoritative sources and require corroboration where appropriate.
- Add citation/evidence validation and explicit authenticated-human acceptance.
- Add web-content prompt-injection isolation and outbound privacy policy.

Exit: a benchmark cannot become a baseline without opened evidence, applicability fields and authenticated user confirmation.

## Wave 4 — Production Factor-Tree Workflow

Priority: **P1**. Depends on Waves 1A–3.

- Route user, agent, benchmark and later import mutations through one typed revision-aware command pipeline.
- Enforce formula/unit/dependency/calculation/evidence gates before approval.
- Persist immutable run build basis, actor attribution and acceptance linkage.
- Add safe rebase/merge UX, calculation trace and compact sources/assumptions/gaps.
- Keep autonomous mutations default OFF until leases, CAS and approval gates pass.

Exit: accepted factor trees replay from pinned inputs and cannot bypass calculation, evidence, actor or revision gates.

## Wave 5 — Data-To-KPI MVP For CSV And XLSX

Priority: **P1**. Depends on Waves 0, 1A and the Wave 2–4 coordinator/contracts.

- Extend the local immutable project-source foundation into version/lifecycle policy and isolated parsers.
- Preserve source counts and full-vs-sample evidence.
- Add locale-aware numbers/dates/units, table/grain/key discovery and DQ rules.
- Compile typed `MetricBinding` plans.
- Execute baselines on full data with a local analytical engine.
- Reconcile result, coverage and control totals before review.
- Bind to existing KPI definitions and support refresh/version/staleness.
- Integrate data analysis as a specialized run of the main coordinator.

Exit: golden CSV/XLSX baselines equal reference SQL and include complete lineage.

## Wave 6 — Reports, Connectors And Output Expansion

Priority: **P2**. Depends on a certified Wave 5.

1. Complex XLSX and several tables per sheet.
2. XLSB only if confirmed by user inputs.
3. Digital PDF tables.
4. Scanned PDF/OCR with confidence and mandatory reconciliation.
5. Database/API connectors, scheduled refresh and multi-file joins.
6. PowerPoint summary and PDF report output.
7. Project-workspace archive export and import containing project data, VDTs and attached source files. Portable JSON import of a single VDT is available in the workspace.

Editable Excel calculation export is implemented independently of this wave. It replaces image export with a full left-to-right VDT workbook, live Baseline/selected-scenario Potential formulas and native cell-border connectors. The filename follows the VDT display name. Visible sheets are ordered Scenario Mode, VDT, Source, Guide. Numbers display at most two decimals and space-separated thousands while preserving full calculation precision. An editable Source table owns numeric inputs, and compact Scenario Mode mirrors selected-scenario totals, isolated input-driver effects and the interaction residual with live formulas. Unconfigured scenario values link to the same-row Baseline cells; changing scenario values updates VDT Potential, including non-main scenarios and scratch analysis. Workbook import/synchronization and external source refresh remain outside the implemented export scope.

Scenario Mode parity boundaries remain explicit in the product contract: duplicate imported overrides normalize to one final value per driver, and unchanged/scratch analysis has a zero residual rather than an omitted readout. The workbook does not reproduce the application's duplicate-count interaction artifact.

Each input/output adapter requires its own conformance corpus and explicit unsupported behavior.

## Wave 7 — Production And Native Release

Priority: **P1/P2**.

- Complete credentialed live-provider certification and quality evaluation.
- Replace the Node runtime bundle with a self-contained sidecar binary.
- Pass native Tauri build, signing, installer and clean-machine macOS/Windows E2E.
- Close threat-model findings and complete an independent security review.
- Add backup/restore/migration and audit-export tests.
- Publish latency/cost/correctness SLOs and documentation/release governance.

## Quality Metrics

Track at each release candidate:

- skill selection recall by language/domain;
- formula and dimensional correctness;
- tool first-call validity and repair iterations;
- benchmark citation/applicability completeness;
- data mapping exactness and baseline error vs reference SQL;
- sample/full-data disclosure;
- run latency, calls and cost;
- revision conflicts, recovery success and lost-update count;
- manual correction rate and questions per accepted tree.

Local structured-turn reliability now includes a bounded current-graph/input backlog, existing-ID grammar grounding, one-shot filling of missing numeric leaves, normalized-ID collision rejection and a derived-root gate for new trees. These are implemented safeguards; autonomous model quality and resource/performance qualification still require live evidence and the unchanged certification program.

Experimental complete library topologies: a local Model Agent may explicitly select `mining.load_and_haul` through `skill.seed_topology`, accept individually named illustrative defaults, fill supplied facts, and use the normal calculation/finish gates. The single canonical skill artifact contains the annual joint excavation/haulage formulas; defaults are editable assumptions, not site facts or verified benchmarks. Seeding preserves the existing root and cannot replace existing drivers. A fresh local `qwen3.5:4b-q4_K_M` run on 2026-10-17 completed this library workflow with 35 calculable nodes in 10 turns, without operator formula/value edits. See [the live evidence and its limits](AI_HARNESS.md#local-library-completion-evidence-2026-10-17); production/provider qualification is unchanged.

Implemented experimentally for direct OpenAI: explicit session-key/model admission, modern reasoning-model completion parameters, exact response-schema guidance in JSON fallback, and original-brief/admitted-read/current-graph retention. A fresh `gpt-6-luna` library-backed tree completed in 145.436 seconds (35 nodes, 10 turns), without manual formula/value edits. Earlier integration failures remain in the timing inventory. Repeated cold/warm samples, arbitrary tree quality, restart recovery, other API gateways and production certification remain separate work; see [evidence](AI_HARNESS.md#openai-api-model-agent-evidence-2026-10-17).

## Personalisation (2026-10-26)

Implemented locally: Personalisation contains only Your instructions as compact
preview rows. New and row/Edit open a separate text/Enabled dialog with Save and
Cancel; the row menu provides Enable/Disable and Delete with Undo. The earlier
single text migrates to one entry. Project-rule editors/application are removed;
stored legacy project metadata is retained but inactive. Active entries are
combined for chat, Suggested KPI and tree analysis. Preparation v12 invalidates
Smart state when active instruction content/order changes. Automatic learning,
account sync, general semantic obedience across models and packaged-native/
Windows qualification remain open. See
[ADR-011](adr/ADR-011-personalisation-and-project-rules.md).
