# VDT Studio Documentation Map

## Local harness integration (2026-11-02)

[Harness connections](HARNESS_CONNECTIONS.md) is the current setup/adapter contract; [ADR-012](adr/ADR-012-declarative-local-harness-connections.md) records the registry and shared-transport decision.

Last reviewed against the working tree: **2026-08-26**.

This page defines which documents are current, normative, historical or generated. Use it before planning or implementing repository changes.

## Source-Of-Truth Order

For claims about what the application currently does, use this order:

1. executable code, schemas and tests;
2. generated manifests and canonical metadata such as `release/provider-certification.json`;
3. current operational documentation listed below;
4. normative target specifications;
5. historical plans, migration notes and prompts.

The previously referenced `Technical Specification for Codex.docx` is not present in this checkout. Current Markdown specifications and the implementation are therefore the auditable repository sources. If the DOCX is restored later, add its path, version and hash here before treating it as authoritative.

## Current Operational Documentation

[Desktop subscription chat and dictation](implementation/DESKTOP_CHAT_AND_VOICE_2026-12-13.md)
covers the packaged Claude Code and Codex path, the local recognizer and
the scope of current tests.

[P1 results for the two installations](implementation/AI_FIRST_P1_2026-12-13.md)
separate installed connections from development checks, synthetic dictation
and workbook verification. The [consultant pilot](implementation/CONSULTANT_PILOT_P1_2026-12-13.md)
has separate task cards and an observer checklist.

[Joint desktop release plan and alpha.3 results](implementation/AI_FIRST_PRE_RELEASE_2026-12-13.md) covers the CI failures at `15bee60`, crash recovery, end-to-end latency and acceptance of the installed macOS and Windows applications.

[AI-first implementation and remaining gates](implementation/AI_FIRST_DELIVERY_2026-12-13.md) records the current behavior for the staged rollout.

[AI-first beta plan, 13 December 2026](implementation/AI_FIRST_RELEASE_PLAN_2026-12-13.md) prioritizes the remaining work, including safe writes, first launch, Apple model choices and installed acceptance. [Earlier remediation and evidence](implementation/AI_FIRST_REMEDIATION_2026-12-13.md) distinguishes the browser load test, grouped input edits, live provider runs and older installed builds.

| Document | Purpose |
|---|---|
| [`README.md`](../README.md) | Product overview, setup, capability boundary and entry links |
| [`PRODUCT_SPEC.md`](PRODUCT_SPEC.md) | Current product contract and capability status |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | Current package, runtime, persistence and data-flow architecture |
| [`AI_HARNESS.md`](AI_HARNESS.md) | Model backends, agent runtime, tools, skills and research behavior |
| [`AGENT_EVALUATION.md`](AGENT_EVALUATION.md) | Natural business cases, isolated evaluator expectations and limits of guided/mock evidence |
| [`FORMULA_ENGINE.md`](FORMULA_ENGINE.md) | Supported formula/calculation contract and known unit limitations |
| [`SMART_KPI_INCOMING_CONTRACT.md`](architecture/SMART_KPI_INCOMING_CONTRACT.md) | Formula/mixed draft, local compiler/unit rules, source lineage, v2 journal and legacy incoming-path boundary |
| [`DATA_INGESTION.md`](DATA_INGESTION.md) | Raw-data discovery, supported formats, limitations and target baseline flow |
| [File workflows](implementation/VDT_FILES_TASK_2026-12-17.md) | Source selection, scope, reviewed changes, saved row tracing and the verification workbook |
| [`DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md) | Analytical workspace and evidence/status UX rules |
| [`VOICE_INPUT.md`](VOICE_INPUT.md) | Local whisper.cpp dictation, confirmed installation, runtime/storage boundaries and platform limitations |
| [`PRODUCTION_READINESS.md`](PRODUCTION_READINESS.md) | Verified gates, open blockers and release rule |
| [`ROADMAP.md`](ROADMAP.md) | Prioritized implementation sequence |
| [`LOCAL_RUNNER.md`](LOCAL_RUNNER.md) | Standalone loopback runner and security contract |
| [`provider-compatibility.md`](provider-compatibility.md) | Provider status mirrored from certification metadata |
| [`RELEASE.md`](RELEASE.md) and [`release-checklist.md`](release-checklist.md) | Alpha packaging and required gates |
| [`OPEN_ALPHA_PLAN.md`](OPEN_ALPHA_PLAN.md) | Mac open-alpha plan, live provider matrix and executable QA cases |
| [`Open alpha assessment`](implementation/OPEN_ALPHA_READINESS_2026-11-13.md) and [`remediation assignments`](implementation/OPEN_ALPHA_REMEDIATION_PLAN_2026-11-13.md) | 13 November GitHub + Mac + Windows review, consolidated findings and agent acceptance plan |
| [`Remediation execution`](implementation/OPEN_ALPHA_EXECUTION_2026-11-13.md) and [`independent review`](implementation/OPEN_ALPHA_INDEPENDENT_REVIEW_2026-11-13.md) | Current implementation ownership, evidence and acceptance decisions |
| [`Candidate acceptance matrix`](implementation/OPEN_ALPHA_ACCEPTANCE_MATRIX_2026-11-13.md) | Pending source, native installation, upgrade and live-provider acceptance for both OS families |
| [`GitHub delivery`](release/github-delivery.md) | Prepare accepted Mac/Windows assets, public evidence and release body without publishing |
| [`desktop-installation.md`](desktop-installation.md) | Desktop support boundary and native blockers |
| [`architecture/desktop-local-execution.md`](architecture/desktop-local-execution.md) | Tauri command and sidecar host boundary |
| [`architecture/runtime-protocol.md`](architecture/runtime-protocol.md) | Private framed sidecar protocol |
| [`development/standalone-runner.md`](development/standalone-runner.md) | Development/headless loopback runner usage |
| [`security/local-ai-threat-model.md`](security/local-ai-threat-model.md) | Current Local AI and data-ingestion threat boundary |

## Active Corrective Program

The active implementation authority is [`VDT_STUDIO_CORRECTIVE_IMPLEMENTATION_PLAN.md`](VDT_STUDIO_CORRECTIVE_IMPLEMENTATION_PLAN.md). Gate A and full W0.1 are complete with independent `GO`. W0.1 includes strict atomic revision commits, no-clobber publication, combined initial creation, migrated manual/agent callers and client CAS/idempotency handling. The W0.2 design contract is accepted with independent contract-only `GO`, and Gate R1 SQL-only code has independent code-only `GO` with zero blockers, but no W0.2 agent-runtime task is complete. The three Sequence 3 byte-level contracts retain their independent contract-only `GO`; the exact 13-file inert artifact freeze retains its independent artifact-freeze `GO` with zero blockers, recorded at [`sequence-3-artifact-freeze-go-2026-07-31`](implementation/VDT_CORRECTIVE_EXECUTION_LOG.md#sequence-3-artifact-freeze-go-2026-07-31). Their historical identities remain verifier raw SHA-256 `817a090c48ba580fb5145ae0958f61e7be2255126f3dba17fcb65359f737c7ec`, freeze-record raw SHA-256 `6d5497733df9d1a184be34897ee20bba09355192239cdb904088b452d0b5dc73`, framed freeze-record hash `sha256:6aca44eded3fe69cac16f30fd0f4419523e49507ac6be099ec64d2e53efa6e7a` and V2 manifest hash `sha256:791fc7c7cce9abd11b2509ddaa6ba9e92e469178a3d1add6803b083295c849e8`. Sequence 3 is now production-wired locally. Production verifies manifest/SQL/WASM/ABI integrity and the frozen vector identity without loading the 121,310,783-byte registry; the 55 ABI and 204 host vectors remain offline certification evidence. W0.2 agent runtime remains incomplete and unauthorized; all V2 flags remain OFF; Windows durability, native crash evidence, package equality and large-file transport remain unverified; production/release remains `NO-GO`.

| Artifact | Purpose |
|---|---|
| [`VDT_STUDIO_CORRECTIVE_IMPLEMENTATION_PLAN.md`](VDT_STUDIO_CORRECTIVE_IMPLEMENTATION_PLAN.md) | Ordered Gate A and Wave 0–7 implementation program |
| [AI-first workspace implementation plan](implementation/AI_FIRST_WORKSPACE_PLAN_2026-11-24.md) | Proposed Astra and Sol work packages for editor and chat parity, structural drafts, conversation continuity, shared validation and business evaluation |
| [AI-first workspace execution](implementation/AI_FIRST_WORKSPACE_EXECUTION_2026-11-24.md) | Ticket dependencies, integration status and evidence |
| [Apple on-device AI, voice and factor-tree authoring](implementation/APPLE_LOCAL_AI_VOICE_WORKSPACE_PLAN_2026-11-25.md) and [orchestrator prompt](implementation/APPLE_LOCAL_AI_VOICE_ORCHESTRATOR_PROMPT_2026-11-25.md) | Proposed implementation tickets and acceptance cases for the Apple first-install default, automatic Skill selection, local model performance, voice and workspace architecture fixes |
| [Apple local AI and voice execution](implementation/APPLE_LOCAL_AI_VOICE_EXECUTION_2026-11-25.md) | Ticket ownership, verification evidence and release decisions |
| [Apple Foundation Models SDK](implementation/APPLE_FOUNDATION_MODELS_SDK_2026-11-25.md) and [private transport](implementation/APPLE_FOUNDATION_MODELS_TRANSPORT_2026-11-25.md) | Native feasibility, transport contract and direct helper evidence |
| [Apple analytical preview](implementation/APPLE_FOUNDATION_MODELS_ANALYTICS_2026-11-25.md) | Per-surface authority, live route outcomes and recovery |
| [Apple Suggested KPI preview](implementation/APPLE_FOUNDATION_MODELS_SMART_2026-11-25.md) | Guided proposal, exact selection cache and normal-route results |
| [Ollama baseline](implementation/APPLE_LOCAL_AI_OLLAMA_BASELINE_2026-11-25.md), [context budget](implementation/APPLE_LOCAL_AI_OLLAMA_CONTEXT_2026-11-25.md) and [residency](implementation/APPLE_LOCAL_AI_OLLAMA_RESIDENCY_2026-11-25.md) | Matched baseline attempts, context measurements and isolated offline transport evidence |
| [`ADR-003`](adr/ADR-003-single-copy-skills-and-agent-owned-resolution.md) | Accepted single-copy skill, actor, selection, migration and default-off flag contract |
| [`ADR-004`](adr/ADR-004-atomic-revision-commit-and-legacy-migration-adoption.md) | Accepted and implemented W0.1 atomic revision, strict payload, leased recovery and legacy adoption decision |
| [`ADR-005`](adr/ADR-005-durable-run-coordination-and-manual-reconciliation.md) | Accepted W0.2 durable command/lease, bounded-turn, manual reconciliation and retry design contract; contract-only `GO` plus separate Gate R1 code-only `GO`, no runtime authority |
| [`CORRECTIVE_GATE_A_CONTRACT_SCHEMAS.md`](architecture/CORRECTIVE_GATE_A_CONTRACT_SCHEMAS.md) | Exact accepted Gate A/W0.1/W0.2 design fields, byte framing, idempotency and state transitions; not executable runtime schemas |
| [`SEQUENCE_3_SQL_FREEZE_CONTRACT.md`](architecture/SEQUENCE_3_SQL_FREEZE_CONTRACT.md) | Accepted contract-only Sequence 3 SQL byte contract; no artifact or runtime authority |
| [`LEGACY_AGENT_RUN_ADOPTION_TRANSFORM_CONTRACT.md`](architecture/LEGACY_AGENT_RUN_ADOPTION_TRANSFORM_CONTRACT.md) | Accepted contract-only transform, ABI and golden-vector contract; no artifact or runtime authority |
| [`SEQUENCE_3_MANIFEST_PACKAGING_AND_FAULT_CONTRACT.md`](architecture/SEQUENCE_3_MANIFEST_PACKAGING_AND_FAULT_CONTRACT.md) | Accepted contract-only manifest, packaging, fence and fault contract; no artifact or runtime authority |
| [`VDT_CORRECTIVE_EXECUTION_LOG.md`](implementation/VDT_CORRECTIVE_EXECUTION_LOG.md) | Slice ownership, evidence, gate results, blockers and reviewer verdicts |

The corrective target keeps exactly one canonical artifact per `skillId + versionId`, preserves the original-language request and makes the agent responsible for explicit selection. It does not use translated skill copies, language aliases, keyword/marker routing or an automatic generic fallback as substitutes for agent understanding. These behaviors remain unimplemented until their owning waves pass.

## Normative Target Specifications

These documents define intended behavior. They do not by themselves prove implementation:

| Document | Status |
|---|---|
| [`AGENTIC_VDT_RUNTIME_SPEC.md`](AGENTIC_VDT_RUNTIME_SPEC.md) | Active target contract; partially implemented |
| [`VDT_Agent_Harness_TZ.md`](VDT_Agent_Harness_TZ.md) | Detailed agent-harness requirements; reference specification |
| [`VDT_AgentDecision_ToolLoop_TZ.md`](VDT_AgentDecision_ToolLoop_TZ.md) | Decision/tool-loop requirements; reference specification |

Implementation gaps are recorded in `PRODUCTION_READINESS.md`, `ROADMAP.md`, the corrective execution log and the [2026-07-23 critical review](CRITICAL_ARCHITECTURE_AND_AGENT_REVIEW_2026-07-23.md).

## Architecture Decisions

| ADR | Status |
|---|---|
| [`ADR-001`](adr/ADR-001-model-backends-not-agent-orchestration.md) | Superseded in part by ADR-002 and ADR-006; retained shell/repository/filesystem and provider-authority boundary |
| [`ADR-002`](adr/ADR-002-bounded-in-product-agent-runtime.md) | Accepted for the ADR-006 `model_agent` profile; no longer the universal execution architecture |
| [`ADR-003`](adr/ADR-003-single-copy-skills-and-agent-owned-resolution.md) | Accepted target contract; implementation not started |
| [`ADR-004`](adr/ADR-004-atomic-revision-commit-and-legacy-migration-adoption.md) | Accepted and implemented for W0.1; independent implementation/test `GO` |
| [`ADR-005`](adr/ADR-005-durable-run-coordination-and-manual-reconciliation.md) | Accepted W0.2 durable authority; ADR-006 amends bounded attempts without weakening SQLite, fence or receipt requirements |
| [`ADR-006`](adr/ADR-006-bounded-dual-profile-agent-execution.md) | Accepted dual-profile target architecture; tested foundations are implemented, public Supervisor/storage wiring is partial, external execution remains default-off and unqualified |
| [`ADR-007`](adr/ADR-007-encrypted-browser-api-keys.md) | Implemented encrypted origin-local BYOK key retention and deletion; browser-profile security boundary; native qualification open |
| [`ADR-008`](adr/ADR-008-smart-kpi-preparation-and-explicit-apply.md) | Bounded Smart preparation/apply, direction-restricted Suggested components, baseline reconciliation, illustrative estimates and quota-aware lossless editor recovery; local Chrome storage/replay evidence is separate from live model semantic/WebView/native package qualification |
| [`ADR-009`](adr/ADR-009-project-deletion-with-agent-history.md) | Scoped complete-project deletion with AI history, preserved migration hash evidence and rollback; secure erasure and individual-VDT audit cleanup remain separate |
| [`ADR-010`](adr/ADR-010-local-skill-library-and-context-selection.md) | Local V1 unified on-disk skills, editable supplied seed, Context and Skill Author; V2 and native qualification remain separate |
| [`ADR-011`](adr/ADR-011-personalisation-and-project-rules.md) | One browser-local list of user instructions, legacy migration and chat/Smart/review propagation; local V1, semantic/native qualification separate |
| [`ADR-012`](adr/ADR-012-declarative-local-harness-connections.md) | Declarative current harness catalog, shared ACP and host-owned custom profiles; live/native qualification separate |
| [`ADR-013`](adr/ADR-013-independent-suggested-kpi-execution-settings.md) | Independent Suggested KPI model and explicit Off-by-default reasoning; provider mappings, immutable preparation and qualification boundary |
| [`ADR-014`](adr/ADR-014-tree-to-skill-review-and-updates.md) | Dedicated tree-to-skill draft review and selective versioned updates; implementation/review status and evidence are tracked in the execution plan |
| [`ADR-015`](adr/ADR-015-ai-first-workspace-operations.md) | AI-first project operations, goal-specific validation and conversation continuity contract |
| [`ADR-016`](adr/ADR-016-host-execution-admission.md) | Host execution identity, task admission and compatibility boundaries |
| [`ADR-017`](adr/ADR-017-prestarted-cli-sessions.md) | Experimental CLI prestart, process reuse, isolation and recovery |
| [`ADR-018`](adr/ADR-018-semantic-review-before-save.md) | Accepted design for separate, read-only review of complex edits before saving. Partial implementation and live development checks |
| [`ADR-019`](adr/ADR-019-local-skill-markdown-editor.md) | Local Markdown editor, imports, working files and immutable tree selections. See [library](implementation/SKILL_LIBRARY_EDITOR_2026-12-17.md), [selection](implementation/VDT_SKILLS_RUNTIME_2026-12-17.md) and [chat review](implementation/SKILL_CHAT_AUTHORING_2026-12-17.md). |

Smart suggestions follow the [plan](implementation/SMART_KPI_SUGGESTIONS_PLAN.md),
[response-contract repair](implementation/AI_RESPONSE_CONTRACT_2026-11-11.md),
[selected-Skill integration and expanded-layer contract](implementation/SMART_KPI_SELECTED_SKILL_2026-11-03.md),
[execution log](implementation/SMART_KPI_SUGGESTIONS_LOG.md) and
[independent review](implementation/SMART_KPI_SUGGESTIONS_REVIEW.md). The
[2026-11-02 latency investigation](implementation/SMART_KPI_LATENCY_2026-11-02.md)
separates cold CLI/model generation, foreground queue/cancellation and prepared
browser controls. The
[initial quality evaluation](implementation/SMART_KPI_QUALITY_EVALUATION_2026-10-25.md)
is historical; its global excavation-guidance approach was withdrawn. The current
[all-level audit](implementation/SMART_KPI_FULL_DEPTH_EVALUATION_2026-10-25.md)
covers all 33 Ore Excavation reference nodes across six levels, cross-domain
controls and the persisted seven-level browser extension. It distinguishes
physical validity from reference fidelity and records remaining contract limits.
These checks do not change the corrective program's release or W0.2 authority.

## Historical And Reference-Only Documents

- `RUNTIME_MIGRATION.md`: completed 2026-06 migration record.
- `AGENT_PLANS.md`: historical phase record plus current documentation-maintenance rule.
- `VDT_SKILL_LIBRARY_SEED_PROMPT.md`: historical seed prompt; the current skill registry is the implementation source.
- `CRITICAL_ARCHITECTURE_AND_AGENT_REVIEW_2026-07-23.md`: point-in-time audit and roadmap input, not a living capability claim.

## Generated Markdown

`apps/desktop/src-tauri/sidecars/vdt-agent-skills/` is generated from `packages/vdt-agent/skills/`. Do not edit generated copies manually. Run:

```bash
pnpm desktop:sidecar:prepare
pnpm desktop:sidecar:verify
```

## Maintenance Rule

Repository agents must follow [`AGENTS.md`](../AGENTS.md). Material changes are incomplete until documentation impact is reviewed, affected documents are updated and `pnpm docs:verify` passes.
