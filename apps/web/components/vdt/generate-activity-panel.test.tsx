import { AgentRunStore, type AgentArtifact } from "@vdt-studio/vdt-agent-runtime";
import { productionVolumeProject } from "@vdt-studio/vdt-core";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VdtAgentRunSnapshot } from "@/lib/agent-client";
import { workspaceDraftBase } from "@/lib/vdt-storage-client";
import { checkAgentSave } from "./agent-activity-result";
import {
  formatActiveElapsed,
  GenerateActivityPanel,
  isWaitingForUser,
  syncElapsedTracker
} from "./generate-activity-panel";
import { useVdtStudioStore, type GenerateActivityState, type VdtStudioState } from "./vdt-store";

const editor = vi.hoisted(() => ({ state: undefined as VdtStudioState | undefined }));
vi.mock("./vdt-store", async importOriginal => {
  const actual = await importOriginal<typeof import("./vdt-store")>();
  const useStore = actual.useVdtStudioStore;
  return { ...actual, useVdtStudioStore: Object.assign(
    (select: (state: VdtStudioState) => unknown) => editor.state ? select(editor.state) : useStore(select),
    useStore
  ) };
});
afterEach(() => { editor.state = undefined; });

function activity(overrides: Partial<GenerateActivityState> = {}): GenerateActivityState {
  return {
    runId: "run-activity-123456789",
    requestId: "backend-request-123456789",
    status: "running",
    phase: "waiting_provider",
    phaseStartedAt: "2026-06-24T10:00:01.000Z",
    startedAt: "2026-06-24T10:00:00.000Z",
    updatedAt: "2026-06-24T10:00:03.000Z",
    providerId: "local_runner",
    providerLabel: "Cursor Agent",
    backendId: "cursor_subscription",
    backendLabel: "Cursor Agent",
    schemaId: "generate-tree-v1",
    outputBytes: 2048,
    schemaValid: true,
    repairAttempted: true,
    repairSucceeded: true,
    model: "auto",
    appMode: "desktop",
    canCancel: true,
    cancelRequested: false,
    timeoutMs: 120_000,
    agentRun: {
      runId: "agent-run-1",
      status: "running",
      phase: "generating_graph",
      request: {
        rootKpi: "Ore mined",
        industry: "Mining"
      },
      selectedSkills: [
        {
          id: "mining.production_volume",
          path: "packages/vdt-agent/skills/mining/production-volume.md",
          reason: "Matched ore mined production context."
        },
        {
          id: "mining.haulage_truck_cycle",
          path: "packages/vdt-agent/skills/mining/haulage-truck-cycle.md",
          reason: "Matched haulage throughput driver patterns."
        }
      ],
      events: [
        {
          id: "evt-classification",
          timestamp: "2026-06-24T10:00:01.000Z",
          type: "classification",
          title: "Classified request",
          message: "Classified request as mining / production throughput.",
          metadata: { domain: "mining" }
        },
        {
          id: "evt-skill-selected",
          timestamp: "2026-06-24T10:00:02.000Z",
          type: "skill_selected",
          title: "Selected skills",
          message: "Selected mining.production_volume and mining.haulage_truck_cycle."
        }
      ]
    },
    details: [
      {
        id: "provider-request",
        label: "Provider request running for generate-tree-v1.",
        status: "running",
        updatedAt: "2026-06-24T10:00:03.000Z"
      }
    ],
    agentChatMessages: [
      {
        id: "agent-run-1:chat:1",
        runId: "agent-run-1",
        role: "user",
        kind: "instruction",
        text: "Build an excavation model. I have 5 excavators.",
        createdAt: "2026-06-24T10:00:00.000Z"
      },
      {
        id: "agent-run-1:chat:2",
        runId: "agent-run-1",
        role: "assistant",
        kind: "assistant_message",
        text: "I will build this from the visible brief and avoid changing the scope without asking.",
        createdAt: "2026-06-24T10:00:01.000Z"
      }
    ],
    publicStatus: {
      phase: "planning_model",
      message: "Planning the VDT from your request.",
      updatedAt: "2026-06-24T10:00:03.000Z"
    },
    ...overrides
  };
}

function openingTagForTestId(html: string, testId: string): string | undefined {
  const pattern = new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`, "i");
  return html.match(pattern)?.[0];
}

function isDisabledOpeningTag(tag: string | undefined): boolean {
  return tag ? /\sdisabled(?:=""|\s|>|$)/.test(tag) : false;
}

function editedRun(): VdtAgentRunSnapshot {
  const store = new AgentRunStore();
  const { runId } = store.createRun({
    providerId: "mock", mode: "continue_project", outcome: "calculated_baseline",
    input: { project: structuredClone(productionVolumeProject) },
    workspace: {
      projectId: "project", vdtId: "tree",
      expectedRevision: {
        expectedActiveRevisionId: "before", expectedCommitGeneration: 1,
        expectedRuntimeGeneration: "v1", expectedGenerationVersion: 1,
        expectedActiveContentIdentity: { scheme: "vdt_revision_payload_hash.v1", hash: `sha256:${"a".repeat(64)}` }
      }
    }
  });
  const draftProject = structuredClone(productionVolumeProject);
  draftProject.graph.nodes.find(node => node.id === "nominal_rate")!.baselineValue = 240;
  return {
    ...store.getSnapshot(runId), status: "running", draftProject, project: undefined,
    workspaceRevision: {
      runtime: { runtimeGeneration: "v1", generationVersion: 1 },
      head: {
        schemaVersion: "vdt_revision_head.v2", projectId: "project", vdtId: "tree",
        activeRevisionId: "after", pendingRevisionId: null, commitGeneration: 2,
        activeContentIdentity: { scheme: "vdt_revision_payload_hash.v1", hash: `sha256:${"b".repeat(64)}` }
      }
    }
  };
}

function renderRun(run: VdtAgentRunSnapshot, overrides: Partial<GenerateActivityState> = {}) {
  return renderToStaticMarkup(<GenerateActivityPanel
    activity={activity({ runId: run.runId, runtimeAgentRun: run, agentEvents: [], ...overrides })}
    onCancel={() => {}}
  />);
}

describe("Skill decision in the conversation", () => {
  it("retains the selected version and reason once, without exposing other status messages", () => {
    const run = editedRun();
    const reason = "Объём зависит от времени работы экскаватора.";
    run.request.skillResolution = { selectionRevision: 2, outcome: "selected" };
    run.selectedSkills = [{ id: "mining.excavation", title: "Excavation", path: "mining/excavation.md",
      version: 18, reason, source: "agent", score: 100, matchedTerms: [] }];
    const html = renderRun(run, { status: "ready", agentChatMessages: [
      { id: "s", runId: run.runId, role: "assistant", kind: "status", text: reason, createdAt: run.createdAt },
      { id: "p", runId: run.runId, role: "assistant", kind: "status", text: "internal progress", createdAt: run.createdAt }
    ] });
    expect(html).toContain("Agent’s selected skill · Excavation · v18");
    expect(html.split(reason)).toHaveLength(2);
    expect(html).not.toContain("internal progress");
    expect(renderRun(run, { runId: "another-run" })).not.toContain('data-testid="agent-skill-decision"');
    run.request.skillResolution = { selectionRevision: 2 };
    expect(renderRun(run)).not.toContain('data-testid="agent-skill-decision"');
  });

  it("displays a reported gap from this run even if a suggestion exists", () => {
    const run = editedRun();
    run.request.skillResolution = { selectionRevision: 1, outcome: "no_applicable_skill" };
    run.selectedSkills = [{ id: "default", title: "Preliminary selection", source: "auto", version: 1,
      score: 1, matchedTerms: [], reason: "Suggestion only", path: "generic.md" }];
    run.events = [{ id: "gap", runId: run.runId, phase: "retrieving_skills", seq: 1, timestamp: run.createdAt,
      type: "skill_search", title: "No applicable skill", message: "No method covers archive checks.",
      metadata: { toolName: "skill.report_gap", outcome: "no_applicable_skill" } }];
    const html = renderRun(run);
    expect(html).toContain("No skill selected for this request.");
    expect(html).toContain("No method covers archive checks.");
    expect(html).not.toContain("Preliminary selection");
    run.events = [];
    expect(renderRun(run)).toContain("No skill selected for this request.");
  });
});

describe("Agent progress and verified changes", () => {
  it("shows the saved input and its recalculated effect while the final message is still pending", () => {
    const html = renderRun(editedRun());
    expect(html).toContain("Saved revision 2");
    expect(html).toContain("Nominal Rate");
    expect(html).toContain("220 → 240 tonnes/hour");
    expect(html).toContain("Production Volume");
    expect(html).toContain("138,240 tonnes/month (+11,520)");
    expect(html).not.toContain("Average Productivity");
    expect(html).not.toContain("Show Nominal Rate in the inspector");
  });

  it("links to the inspector only while the saved tree and its revision are open", () => {
    const run = editedRun();
    const { head, runtime } = run.workspaceRevision!;
    const state = useVdtStudioStore.getInitialState();
    const base = workspaceDraftBase(head, { schemaVersion: "project_runtime_cas.v1", ...runtime });
    editor.state = {
      ...state, project: run.draftProject!, generateActivity: activity({ runId: run.runId, runtimeAgentRun: run }),
      workspace: { ...state.workspace, activeProjectId: head.projectId, activeVdtId: head.vdtId, draftRevisionBase: base }
    };
    const html = renderRun(run);
    expect(html).toContain("Show Nominal Rate in the inspector");
    expect(html).toContain("Show Production Volume in the inspector");
    base.expectedHead.commitGeneration++;
    expect(renderRun(run)).not.toContain("Show Nominal Rate in the inspector");
    base.expectedHead.commitGeneration--;
    editor.state.workspace.activeVdtId = "other-tree";
    expect(renderRun(run)).not.toContain("Show Nominal Rate in the inspector");
  });

  it("distinguishes a saved zero from a missing input and omits unverified calculations", () => {
    const run = editedRun();
    const rate = run.draftProject!.graph.nodes.find(node => node.id === "nominal_rate")!;
    rate.baselineValue = 0;
    const zero = renderRun(run);
    expect(zero).toContain("220 → 0 tonnes/hour");
    expect(zero).toContain("0 tonnes/month (-126,720)");
    delete rate.baselineValue;
    const missing = renderRun(run);
    expect(missing).toContain("220 → Not set");
    expect(missing).not.toContain("agent-baseline-effect");
  });

  it("withholds the effect when the reported result disagrees with the saved graph", () => {
    const run = editedRun();
    run.finishOutcome = { outcome: "calculated_baseline", state: "final_persisted",
      policyVersion: "v1", projectRevision: 2, projectHash: "hash", rootValue: 1 };
    expect(renderRun(run)).not.toContain("agent-baseline-effect");
  });

  it("distinguishes interruption after a save, an unchanged revision and a missing receipt", () => {
    const run = editedRun();
    run.status = "cancelled";
    expect(renderRun(run, { status: "cancelled" })).toContain("Saved revision 2");
    const head = run.workspaceRevision!.head;
    const expected = run.request.workspace!.expectedRevision!;
    head.activeRevisionId = expected.expectedActiveRevisionId;
    head.activeContentIdentity = expected.expectedActiveContentIdentity;
    head.commitGeneration = expected.expectedCommitGeneration;
    run.draftProject = run.request.input.project;
    expect(renderRun(run, { status: "cancelled" })).toContain("The saved tree is unchanged");
    run.status = "running";
    expect(renderRun(run, { status: "error" })).toContain("Saving could not be confirmed");
    run.workspaceRevision = undefined;
    run.status = "failed";
    expect(renderRun(run, { status: "error" })).toContain("Saving could not be confirmed");
  });

  it("never attributes a pending, stale or unrelated revision to this command", () => {
    const run = editedRun();
    const { head, runtime } = run.workspaceRevision!;
    for (const mismatch of [{ vdtId: "other" }, { projectId: "other" }, { pendingRevisionId: "pending" },
      { activeContentIdentity: null }, { commitGeneration: 1 }]) {
      expect(renderRun({ ...run, workspaceRevision: { runtime, head: { ...head, ...mismatch } } }))
        .not.toContain("agent-saved-changes");
    }
    expect(renderRun(run, { runId: "other" })).not.toContain("agent-saved-changes");
    runtime.generationVersion++;
    expect(renderRun(run)).not.toContain("agent-saved-changes");
  });

  it("separates a verified save from a missing final comment, a file and an unverified save", () => {
    const run = editedRun();
    run.request.artifactIntent = { kind: "excel_workbook" };
    run.status = "recovery_required";
    run.executionSummary = { finishState: "verified" } as VdtAgentRunSnapshot["executionSummary"];
    const status = { status: "recovery_required", retryableError: { code: "RECOVERY_REQUIRED",
      message: "Unexpected field in final response.", retryCount: 0, createdAt: run.updatedAt } } as const;
    const saved = renderRun(run, status);
    expect(saved).toContain("Changes saved. The final comment was not received.");
    expect(saved).toContain("View saved revision 2");
    expect(saved).toContain("Excel workbook delivery could not be confirmed.");
    expect(saved).toContain("End interrupted run");
    expect(saved).not.toContain("Recovery needed");
    expect(saved).not.toContain("Retry last step");
    expect(saved).not.toContain("agent-check-save");
    // If the root changed too, the verified absolute result is still known.
    run.request.input.project!.graph.nodes.find(node => node.id === run.request.input.project!.rootNodeId)!.formula = undefined;
    const built = renderRun(run, status);
    expect(built).toContain("138,240 tonnes/month");
    expect(built).not.toContain("(+11,520)");
    const unknown = renderRun({ ...run, workspaceRevision: undefined }, status);
    expect(unknown).toContain("Check save");
    expect(unknown).toContain("Saving could not be confirmed");
    expect(unknown).not.toContain("agent-missing-final");
    expect(unknown).not.toContain("agent-saved-changes");
  });

  it("keeps the last confirmed revision visible while delivery of later progress is uncertain", () => {
    const html = renderRun(editedRun(), { status: "error" });
    expect(html).toContain("Saved revision 2");
    expect(html).toContain("The request may still be running.");
    expect(html).toContain("agent-check-save");
    expect(html).not.toContain("agent-missing-final");
    expect(html).not.toContain("agent-saved-interrupted");
  });

  it("keeps a local draft warning visible next to the successful server commit", () => {
    const html = renderRun({ ...editedRun(), status: "succeeded" }, {
      status: "error", message: "Your local draft is still on the canvas."
    });
    expect(html).toContain("Needs attention");
    expect(html).toContain("Saved revision 2");
    expect(html).toContain("agent-hard-error");
    expect(html).toContain("Your local draft is still on the canvas.");
    expect(html).not.toContain("Interruption details");
    expect(html).not.toContain("VDT ready");
  });

  it("shows a proven commit after process loss without suggesting a repeat or claiming completion", () => {
    const run = editedRun();
    run.status = "recovery_required";
    run.executionSummary = { finishState: null, recoveryStatus: "recovery_required" } as VdtAgentRunSnapshot["executionSummary"];
    const html = renderRun(run, {
      status: "recovery_required", canCancel: true,
      publicStatus: { phase: "retryable_error", message: "Retry the whole request.", updatedAt: run.updatedAt },
      agentChatMessages: [{
        id: "retry", runId: run.runId, role: "assistant", kind: "retryable_error",
        text: "Send the same command again.", createdAt: run.updatedAt
      }]
    });
    expect(html).toContain("Changes saved. Work was interrupted.");
    expect(html).toContain("View saved revision 2");
    expect(html).toContain("End interrupted run");
    expect(html).not.toContain("Retry the whole request");
    expect(html).not.toContain("Send the same command again");
    expect(html).not.toContain("Recovery needed");
    expect(html).not.toContain("agent-missing-final");
    expect(html).not.toContain("agent-check-save");
    expect(html).not.toContain("agent-retryable-error");
    expect(html).not.toContain("VDT ready");
  });

  it("reads only the original command and rejects a response from a different run, chat, VDT or base", async () => {
    const run = editedRun();
    run.request.conversationId = "chat";
    run.executionSummary = { sessionEpoch: 1 } as VdtAgentRunSnapshot["executionSummary"];
    const workspace = run.request.workspace!;
    for (const next of [
      { ...run, runId: "other" },
      { ...run, updatedAt: "2000-01-01T00:00:00.000Z" },
      { ...run, executionSummary: { ...run.executionSummary, sessionEpoch: 2 } },
      { ...run, request: { ...run.request, conversationId: "different" } },
      { ...run, request: { ...run.request, workspace: { ...workspace, projectId: "other" } } },
      { ...run, request: { ...run.request, workspace: { ...workspace, vdtId: "other" } } },
      { ...run, request: { ...run.request, workspace: { ...workspace,
        expectedRevision: { ...workspace.expectedRevision!, expectedCommitGeneration: 99 } } } }
    ]) {
      const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ok: true, snapshot: next }));
      expect(await checkAgentSave(run, fetcher)).toBeUndefined();
      expect(fetcher).toHaveBeenCalledOnce();
      const [url, options] = fetcher.mock.calls[0]!;
      expect(url).toBe("/api/agent/runs/" + run.runId);
      expect(options?.method ?? "GET").toBe("GET");
      expect(options?.cache).toBe("no-store");
      expect(options?.body).toBeUndefined();
    }
  });

  it("uses fresh tool events for progress, never a proposal or draft update as proof of saving", () => {
    const run = editedRun();
    run.workspaceRevision = undefined;
    const start = { id: "check", title: "Start", message: "", type: "model_call_started" as const,
      timestamp: "2026-06-24T10:00:04.000Z", metadata: { toolName: "vdt.calculate" } };
    expect(renderRun(run, { agentEvents: [start] })).toContain("Recalculating the tree");
    const review = { ...start, type: "graph_validation" as const, metadata: { review: "started" } };
    expect(renderRun(run, { agentEvents: [review] })).toContain("Checking the draft against your request");
    const passed = renderRun(run, { agentEvents: [{ ...review, metadata: { review: "pass" } }] });
    expect(passed).toContain("Draft verified");
    expect(passed).not.toContain("agent-saved-changes");
    expect(renderRun(run, { agentEvents: [start], cancelRequested: true })).not.toContain("Recalculating the tree");
    expect(renderRun(run, { agentEvents: [{ ...start, timestamp: "2026-06-24T10:00:02.000Z" }] }))
      .not.toContain("Recalculating the tree");
    const events: NonNullable<GenerateActivityState["agentEvents"]> = [
      { ...start, metadata: { toolName: "vdt.update_input_values_batch" } },
      { ...start, id: "preview", type: "mutation_proposed",
        metadata: { validationValid: true, selectedChangeIds: ["a", "b", "c"] } }
    ];
    expect(renderRun(run, { agentEvents: events })).toContain("Checked 3 input values");
    events.push({ ...start, id: "applied", type: "mutation_applied" });
    const applied = renderRun(run, { agentEvents: events });
    expect(applied).not.toContain("Checked 3 input values");
    expect(applied).not.toContain("agent-saved-changes");
  });

  it("follows the supervisor through connection and final delivery without guessing a saved result", () => {
    const run = editedRun();
    run.request.outcome = "answer";
    run.executionSummary = {
      sessionStatus: "bound", pendingOperation: null, updatedAt: "2026-06-24T10:00:06.000Z"
    } as VdtAgentRunSnapshot["executionSummary"];
    expect(renderRun(run)).toContain("Connecting to the model");
    run.executionSummary = { ...run.executionSummary!, pendingOperation: "engine_exchange" };
    expect(renderRun(run)).toContain("Waiting for the model");
    run.executionSummary = { ...run.executionSummary, pendingOperation: "final_message" };
    const finalizing = renderRun(run, { agentEvents: [{
      id: "old", title: "", message: "", timestamp: "2026-06-24T10:00:04.000Z",
      type: "model_call_started", metadata: { toolName: "vdt.calculate" }
    }] });
    expect(finalizing).toContain("Preparing the response");
    expect(finalizing).not.toContain("Recalculating the tree");
    expect(finalizing).not.toContain("agent-saved-changes");
    run.finishOutcome = { outcome: "answer", state: "final_persisted",
      policyVersion: "v1", projectRevision: 1, projectHash: "hash" };
    expect(renderRun({ ...run, status: "succeeded" }, { status: "ready" })).toContain("Answer ready");
  });
});

describe("GenerateActivityPanel", () => {
  it("renders only the current run’s same-origin saved workbook link", () => {
    const store = new AgentRunStore();
    const { runId } = store.createRun({ providerId: "mock", mode: "continue_project", input: {} });
    const revisionId = "revision_saved";
    const url = `/api/agent/runs/${runId}/excel-workbook?revisionId=${revisionId}`;
    const artifact: AgentArtifact = {
      id: "excel_recovery", runId, type: "excel_workbook", summary: "Recovery.xlsx",
      createdAt: "2026-06-24T10:00:00.000Z",
      payload: { downloadUrl: url, filename: "Recovery.xlsx", revisionId }
    };
    const markup = renderToStaticMarkup(<GenerateActivityPanel
      activity={activity({
        runtimeAgentRun: {
          ...store.getSnapshot(runId), status: "succeeded", artifacts: [
            artifact,
            { ...artifact, id: "wrong-run", runId: "another-run" },
            { ...artifact, id: "external", payload: { filename: "Recovery.xlsx", revisionId, downloadUrl: "https://example.invalid/file" } }
          ]
        }
      })}
      onCancel={() => {}}
    />);
    expect(markup.match(/data-testid="agent-excel-workbook"/g)).toHaveLength(1);
    expect(markup).toContain(`href="${url}"`);
    expect(markup).toContain('download="Recovery.xlsx"');
    expect(markup).toContain(revisionId);
  });

  it("renders the chat transcript and hides diagnostics by default", () => {
    const base = activity();
    const html = renderToStaticMarkup(
      <GenerateActivityPanel
        activity={activity({
          agentChatMessages: [
            ...(base.agentChatMessages ?? []),
            {
              id: "agent-run-1:chat:status",
              runId: "agent-run-1",
              role: "system",
              kind: "status",
              text: "Planning the VDT from your request.",
              status: {
                phase: "planning_model",
                message: "Planning the VDT from your request.",
                updatedAt: "2026-06-24T10:00:03.000Z"
              },
              createdAt: "2026-06-24T10:00:03.000Z"
            }
          ]
        })}
        onCancel={() => undefined}
      />
    );

    expect(html).toContain('data-testid="generate-activity-panel"');
    expect(html).toContain('data-testid="agent-chat-thread"');
    expect(html).toContain("Build an excavation model. I have 5 excavators.");
    expect(html).toContain("I will build this from the visible brief");
    expect(html).toContain("Planning the VDT from your request.");
    expect(html.match(/Planning the VDT from your request\./g)?.length).toBe(1);
    expect(html).toContain('data-testid="agent-current-status"');
    expect(html).not.toContain('data-testid="agent-message-agent-run-1:chat:status"');
    expect(html).not.toContain('data-testid="generate-agent-events"');
    expect(html).not.toContain('data-testid="generate-selected-skills"');
    expect(html).not.toContain('data-testid="generate-run-details"');
    expect(html).not.toContain("Model " + "is thinking");
    expect(html).not.toContain("Reason" + "ing");
    expect(html).not.toContain("The model " + "is deciding");
    expect(html).not.toContain("I&#x27;m treating");
    expect(html).not.toContain("Next I");
    expect(html).toContain('data-testid="cancel-generate"');
  });

  it("shows a native web search runtime notice in the chat thread", () => {
    const html = renderToStaticMarkup(
      <GenerateActivityPanel
        activity={activity({
          agentChatMessages: [
            ...(activity().agentChatMessages ?? []),
            {
              id: "agent-run-1:chat:search",
              runId: "agent-run-1",
              role: "system",
              kind: "assistant_message",
              text: "Native web search used once. Queries: \"haulage cycle time\". Results were not captured through research.search_web.",
              createdAt: "2026-06-24T10:00:04.000Z"
            }
          ]
        })}
        onCancel={() => undefined}
      />
    );
    expect(html).toContain("Native web search used once");
    expect(html).toContain("haulage cycle time");
    expect(html).toContain(">Update</span>");
    expect(html).not.toContain('data-testid="generate-agent-events"');
  });

  it("keeps technical diagnostics available in debug mode", () => {
    const html = renderToStaticMarkup(
      <GenerateActivityPanel activity={activity()} onCancel={() => undefined} diagnostics />
    );

    expect(html).toContain('data-testid="generate-agent-events"');
    expect(html).toContain('data-testid="generate-selected-skills"');
    expect(html).toContain('data-testid="generate-run-details"');
    expect(html).toContain("Classified request as mining / production throughput.");
    expect(html).toContain("mining.production_volume");
  });

  it("shows terminal final report without the cancel action", () => {
    const html = renderToStaticMarkup(
      <GenerateActivityPanel
        activity={activity({
          status: "ready",
          phase: "ready",
          canCancel: false,
          finalReport: "Validation result: Graph validation passed. Applied graph to canvas.",
          completedAt: "2026-06-24T10:00:05.000Z",
          agentRun: {
            ...activity().agentRun!,
            status: "succeeded",
            phase: "reporting",
            finalReport: "Validation result: Graph validation passed. Applied graph to canvas."
          },
          agentChatMessages: []
        })}
        onCancel={() => undefined}
      />
    );

    expect(html).toContain("VDT ready");
    expect(html).toContain("Validation result: Graph validation passed.");
    expect(html).not.toContain('data-testid="cancel-generate"');
  });

  it.each(["TIMEOUT", "MAX_STEPS_EXCEEDED"] as const)("renders only bounded recovery actions for an interrupted %s run", (code) => {
    const html = renderToStaticMarkup(
      <GenerateActivityPanel
        activity={activity({
          status: "recovery_required",
          canCancel: true,
          retryableError: {
            code,
            message: "The agent step could not finish.",
            retryCount: 0,
            createdAt: "2026-06-24T10:00:05.000Z"
          },
          runtimeAgentRun: {
            status: "recovery_required"
          } as GenerateActivityState["runtimeAgentRun"],
          agentRun: {
            ...activity().agentRun!,
            status: "recovery_required",
            phase: "reporting"
          },
          agentChatMessages: []
        })}
        onCancel={() => undefined}
        onAnswer={() => undefined}
        onContinueRun={() => undefined}
        onSavedCopy={() => undefined}
      />
    );

    expect(html).toContain("Recovery needed");
    expect(html).toContain("The agent step could not finish.");
    expect(html).toContain("End interrupted run");
    expect(html).toContain("Continue from saved copy");
    expect(html.match(/data-testid="cancel-generate"/g)).toHaveLength(1);
    expect(html).toContain('data-testid="agent-retryable-error"');
    expect(html).not.toContain('data-testid="retry-agent"');
    expect(html).not.toContain('data-testid="continue-agent-smaller-step"');
    expect(html).not.toContain('data-testid="continue-agent-run"');
    expect(html).not.toContain('data-testid="agent-hard-error"');
    expect(html).not.toContain("animate-spin");
  });

  it("renders questions for needs_user_input status", () => {
    const html = renderToStaticMarkup(
      <GenerateActivityPanel
        activity={activity({
          status: "needs_user_input",
          questionsForUser: ["What is the rated truck payload?"],
          agentRun: {
            ...activity().agentRun!,
            status: "needs_user_input",
            phase: "asking_clarifying_questions",
            questionsForUser: ["What is the rated truck payload?"]
          },
          agentChatMessages: []
        })}
        onCancel={() => undefined}
      />
    );

    expect(html).toContain("Needs input");
    expect(html).toContain('data-testid="generate-questions"');
    expect(html).toContain("What is the rated truck payload?");
    expect(html).toContain('data-testid="agent-answer-field-question_1-answer"');
    expect(html).not.toContain('data-testid="agent-answer-freeform"');
  });

  it("renders one authoritative answer card for the legacy and canonical projections of the current question", () => {
    const store = new AgentRunStore();
    const { runId } = store.createRun({ providerId: "mock", mode: "continue_project", input: {} });
    const transcript = { id: "skill_scope", question: "Does the same flow pass through every stage?",
      reason: "The flow determines the capacity formula.", required: true, expectedAnswerType: "text" as const,
      answerKind: "text" as const, freeTextAllowed: true, placeholder: "Add details or provide a custom answer..." };
    const pending = { expectedAnswerType: "text" as const, id: transcript.id, question: transcript.question,
      reason: transcript.reason, required: true };
    store.appendChatMessage(runId, { role: "assistant", kind: "question", questions: [transcript] });
    store.appendEvent(runId, { type: "clarifying_questions", title: "Clarifying questions", message: transcript.question,
      questions: [transcript] });
    store.appendEvent(runId, { type: "clarifying_questions", title: "Clarifying questions", message: transcript.question,
      questions: [pending], metadata: { eventV2Id: "run:40", questionSetId: "questions-exchange-1-5:call" } });
    store.updateRun(runId, { status: "needs_user_input", pendingQuestions: [pending] });
    const snapshot = store.getSnapshot(runId);
    const current = activity({ runId, status: "needs_user_input", runtimeAgentRun: snapshot, agentChatMessages: snapshot.chatMessages });

    const html = renderToStaticMarkup(<GenerateActivityPanel activity={current} onCancel={() => undefined} onAnswer={() => undefined} />);
    expect(html.match(/data-testid="generate-questions"/g)).toHaveLength(1);
    const input = html.match(/<input[^>]*data-testid="agent-answer-field-skill_scope-answer"[^>]*>/)?.[0];
    expect(input).toBeDefined();
    expect(input).not.toContain('disabled=""');
    expect(html).toContain("Send answer");
    expect(html).not.toContain(transcript.placeholder);
  });

  it("keeps an earlier answered occurrence with identical wording in history as the current transcript catches up", () => {
    let now = "2026-11-26T07:40:40.700Z";
    const store = new AgentRunStore({ now: () => now });
    const { runId } = store.createRun({ providerId: "mock", mode: "continue_project", input: {} });
    const question = { id: "basis", question: "Which scope applies?", reason: "Needed for the capacity rule.", required: true,
      expectedAnswerType: "text" as const };
    store.appendChatMessage(runId, { role: "assistant", kind: "question", questions: [question] });
    store.appendEvent(runId, { type: "clarifying_questions", title: "Clarifying questions", message: question.question,
      questions: [question], metadata: { questionSetId: "previous" } });
    now = "2026-11-26T07:40:41.000Z";
    store.appendChatMessage(runId, { role: "user", kind: "answer", text: "The previous scope." });
    now = "2026-11-26T07:40:42.000Z";
    store.updateRun(runId, { status: "needs_user_input", pendingQuestions: [question] });
    store.appendEvent(runId, { type: "clarifying_questions", title: "Clarifying questions", message: question.question,
      questions: [question], metadata: { questionSetId: "current" } });

    const render = () => {
      const snapshot = store.getSnapshot(runId);
      const current = activity({ runId, status: "needs_user_input", runtimeAgentRun: snapshot, agentChatMessages: snapshot.chatMessages });
      return renderToStaticMarkup(<GenerateActivityPanel activity={current} onCancel={() => undefined} onAnswer={() => undefined} />);
    };
    const before = render();
    store.appendChatMessage(runId, { role: "assistant", kind: "question", questions: [question] });
    const after = render();
    for (const html of [before, after]) {
      const inputs = html.match(/<input[^>]*data-testid="agent-answer-field-basis-answer"[^>]*>/g) ?? [];
      expect(inputs).toHaveLength(2);
      expect(isDisabledOpeningTag(inputs[0])).toBe(true);
      expect(isDisabledOpeningTag(inputs[1])).toBe(false);
      expect(html.match(/Previous question/g)).toHaveLength(1);
      expect(html.match(/Send answer/g)).toHaveLength(1);
    }
  });

  it("keeps only the exact pending typed form active when the transcript is behind or an approval is pending", () => {
    const store = new AgentRunStore();
    const { runId } = store.createRun({ providerId: "mock", mode: "continue_project", input: {} });
    const prior = { id: "basis", question: "Earlier question?", required: true, reason: "Old context.", answerKind: "text" as const };
    const pending = { ...prior, question: "How many shifts are in scope?", reason: "Current context.", answerKind: "field_group" as const,
      freeTextAllowed: false, fields: [{ id: "shifts", label: "Shifts", kind: "number" as const, required: true }] };
    store.appendChatMessage(runId, { role: "assistant", kind: "question", questions: [prior] });
    store.updateRun(runId, { status: "needs_user_input", pendingQuestions: [pending] });
    const snapshot = store.getSnapshot(runId);
    const current = activity({ runId, status: "needs_user_input", runtimeAgentRun: snapshot, agentChatMessages: snapshot.chatMessages });

    const html = renderToStaticMarkup(<GenerateActivityPanel activity={current} onCancel={() => undefined} onAnswer={() => undefined} />);
    const oldInput = html.match(/<input[^>]*data-testid="agent-answer-field-basis-answer"[^>]*>/)?.[0];
    const currentInput = html.match(/<input[^>]*data-testid="agent-answer-field-basis-shifts"[^>]*>/)?.[0];
    expect(oldInput).toContain('disabled=""');
    expect(currentInput).toBeDefined();
    expect(currentInput).not.toContain('disabled=""');
    expect(html).toContain("How many shifts are in scope?");

    const approval = renderToStaticMarkup(<GenerateActivityPanel activity={{ ...current,
      runtimeAgentRun: { ...snapshot, status: "waiting_approval" } }} onCancel={() => undefined} onAnswer={() => undefined} />);
    expect(approval).not.toContain('data-testid="agent-answer-field-basis-shifts"');
    expect(approval.match(/<input[^>]*data-testid="agent-answer-field-basis-answer"[^>]*>/)?.[0]).toContain('disabled=""');
  });

  it("keeps cancelled question history without claiming the agent is still working", () => {
    const html = renderToStaticMarkup(<GenerateActivityPanel
      activity={activity({ status: "cancelled", canCancel: false, agentChatMessages: [{
        id: "question-message", runId: "run-activity-123456789", role: "assistant", kind: "question", createdAt: "2026-10-21T10:00:00Z",
        questions: [{ id: "basis", question: "Which basis?", reason: "Required.", required: true }]
      }] })}
      onCancel={() => undefined}
    />);
    expect(html).toContain("Which basis?");
    expect(html).toContain("Cancelled");
    expect(html).not.toContain("Working...");
    expect(isDisabledOpeningTag(openingTagForTestId(html, "continue-agent"))).toBe(true);
    expect(html).not.toContain('data-testid="cancel-generate"');
  });

  it("renders structured question fields separately", () => {
    const html = renderToStaticMarkup(
      <GenerateActivityPanel
        activity={activity({
          status: "needs_user_input",
          agentQuestions: [
            {
              id: "fleet_in_scope",
              question: "What fleet is in scope?",
              reason: "Fleet counts determine available loading and hauling capacity.",
              required: true,
              answerKind: "field_group",
              freeTextAllowed: false,
              fields: [
                {
                  id: "excavator_count",
                  label: "Excavators",
                  kind: "number",
                  unit: "units",
                  required: true
                },
                {
                  id: "haul_truck_count",
                  label: "Haul trucks",
                  kind: "number",
                  unit: "units",
                  required: true
                }
              ]
            },
            {
              id: "shift_pattern",
              question: "How many shifts does the fleet work?",
              reason: "Shift pattern determines annual available operating hours.",
              required: true,
              answerKind: "field_group",
              freeTextAllowed: true,
              fields: [
                {
                  id: "shifts_per_day",
                  label: "Shifts per day",
                  kind: "number",
                  unit: "shifts/day",
                  required: true
                }
              ]
            }
          ],
          agentChatMessages: []
        })}
        onCancel={() => undefined}
      />
    );

    expect(html).toContain("What fleet is in scope?");
    expect(html).toContain("How many shifts does the fleet work?");
    expect(html).toContain('data-testid="agent-answer-field-fleet_in_scope-excavator_count"');
    expect(html).toContain('data-testid="agent-answer-field-fleet_in_scope-haul_truck_count"');
    expect(html).toContain('data-testid="agent-answer-field-shift_pattern-shifts_per_day"');
  });

  it("shows the delivery error when the server transcript still says it is waiting", () => {
    const previous = "2026-06-24T10:00:00.000Z";
    const html = renderToStaticMarkup(
      <GenerateActivityPanel
        activity={activity({
          status: "needs_user_input",
          publicStatus: { phase: "waiting_user", message: "Could not send answer", updatedAt: "2026-06-24T10:00:01.000Z" },
          agentChatMessages: [{ id: "old", runId: "history", role: "system", kind: "status", createdAt: previous,
            status: { phase: "waiting_user", message: "Waiting for your answer", updatedAt: previous } }]
        })}
        onCancel={() => undefined}
      />
    );
    expect(html).toContain("Could not send answer");
    expect(html).not.toContain("Waiting for your answer");
  });

  it("renders stored answers with their own labels and units, including options and zeroes", () => {
    const run = { runId: "history", createdAt: "2026-10-21T10:00:00Z" };
    const html = renderToStaticMarkup(
      <GenerateActivityPanel
        activity={activity({
          agentChatMessages: [
            { ...run, id: "question", kind: "question", role: "assistant", questions: [{
              id: "period", question: "What period?", reason: "Set baseline.", required: true, answerKind: "single_choice",
              options: [{ id: "d", value: "d", label: "Day", revealsFields: [
                { id: "lost", label: "Downtime", unit: "h", kind: "number" }
              ] }]
            }] },
            { ...run, id: "answer", kind: "answer", role: "user", text: "User answered the pending Model Agent questions.",
              answers: [{ questionId: "period", selectedOptionIds: ["d"], fields: { lost: 0 }, freeText: "First shift" }] }
          ]
        })}
        onCancel={() => undefined}
      />
    );
    expect(html).toContain("What period?\nDay\nDowntime: 0 h\nFirst shift");
    expect(html).not.toContain("User answered the pending");
  });

  it("keeps a custom answer textarea available for option-only questions", () => {
    const html = renderToStaticMarkup(
      <GenerateActivityPanel
        activity={activity({
          status: "needs_user_input",
          agentQuestions: [
            {
              id: "root_kpi_definition",
              question: "What should New VDT measure?",
              reason: "The placeholder root KPI needs a business outcome.",
              required: true,
              answerKind: "single_choice",
              freeTextAllowed: true,
              options: [
                { id: "monthly_production", label: "Monthly production", value: "monthly_production" },
                { id: "unit_mining_cost", label: "Unit mining cost", value: "unit_mining_cost" }
              ]
            }
          ],
          agentChatMessages: []
        })}
        onCancel={() => undefined}
      />
    );

    expect(html).toContain("What should New VDT measure?");
    expect(html).toContain("Monthly production");
    expect(html).toContain("Unit mining cost");
    expect(html).toContain('data-testid="agent-answer-freeform"');
    expect(html).toContain("Custom answer or additional context");
  });

  it("renders retry controls when a retryable error is present", () => {
    const html = renderToStaticMarkup(
      <GenerateActivityPanel
        activity={activity({
          status: "needs_user_input",
          retryableError: {
            code: "TIMEOUT",
            message: "The agent step timed out before finishing.",
            retryCount: 1,
            createdAt: "2026-06-24T10:00:05.000Z"
          },
          agentChatMessages: []
        })}
        onCancel={() => undefined}
        onAnswer={() => undefined}
      />
    );

    expect(html).toContain('data-testid="agent-retryable-error"');
    expect(html).toContain('data-testid="retry-agent"');
    expect(html).toContain('data-testid="continue-agent-smaller-step"');
    expect(html).toContain('data-testid="cancel-generate"');
    expect(html).toContain("sticky bottom-0 z-10");
    expect(isDisabledOpeningTag(openingTagForTestId(html, "continue-agent-smaller-step"))).toBe(false);
    expect(isDisabledOpeningTag(openingTagForTestId(html, "retry-agent"))).toBe(false);
  });

  it("disables retry actions when onAnswer is missing", () => {
    const html = renderToStaticMarkup(
      <GenerateActivityPanel
        activity={activity({
          status: "needs_user_input",
          retryableError: {
            code: "TIMEOUT",
            message: "The agent step timed out before finishing.",
            retryCount: 1,
            createdAt: "2026-06-24T10:00:05.000Z"
          },
          agentChatMessages: []
        })}
        onCancel={() => undefined}
      />
    );

    expect(isDisabledOpeningTag(openingTagForTestId(html, "continue-agent-smaller-step"))).toBe(true);
    expect(isDisabledOpeningTag(openingTagForTestId(html, "retry-agent"))).toBe(true);
  });

  it("renders the structured continuation action for a max-step pause", () => {
    const html = renderToStaticMarkup(
      <GenerateActivityPanel
        activity={activity({
          status: "needs_user_input",
          retryableError: {
            code: "MAX_STEPS_EXCEEDED",
            message: "The current VDT draft was saved.",
            retryCount: 1,
            createdAt: "2026-08-26T00:00:00.000Z"
          },
          agentChatMessages: []
        })}
        onCancel={() => undefined}
        onContinueRun={() => undefined}
      />
    );

    expect(html).toContain('data-testid="continue-agent-run"');
    expect(html).not.toContain('data-testid="retry-agent"');
    expect(html).not.toContain('data-testid="continue-agent-smaller-step"');
    expect(isDisabledOpeningTag(openingTagForTestId(html, "continue-agent-run"))).toBe(false);
  });

  it("renders pending mutation preview and approval actions", () => {
    const html = renderToStaticMarkup(
      <GenerateActivityPanel
        activity={activity({
          status: "running",
          runtimeAgentRun: {
            runId: "agent-run-1",
            status: "waiting_approval",
            phase: "previewing_mutation",
            request: {
              mode: "generate_vdt",
              input: { rootKpi: "Production Volume" },
              providerId: "mock"
            },
            selectedSkills: [],
            events: [],
            chatMessages: [],
            pendingMutationProposal: {
              id: "agent-run-1:mutation:1",
              runId: "agent-run-1",
              projectId: "project_1",
              vdtId: "production_volume",
              baseRevisionId: "revision_1",
              baseRevision: 1,
              source: "agent",
              title: "Add Working time layer",
              summary: "Add Working time as a direct driver before decomposing downtime.",
              changeSet: {
                id: "changeset_working_time",
                taskType: "generate_tree",
                backendId: "mock",
                createdAt: "2026-06-24T10:00:02.000Z",
                additions: [
                  {
                    id: "add_working_time",
                    nodeId: "working_time",
                    parentNodeId: "production_volume",
                    relation: "multiplicative_driver",
                    name: "Working time"
                  }
                ],
                updates: [],
                deletions: [],
                edgeChanges: [],
                assumptions: [],
                questions: [],
                warnings: []
              },
              selectedChangeIds: ["add_working_time"],
              previewProject: { id: "project_1", name: "Production Volume", rootNodeId: "production_volume", graph: { nodes: [], edges: [] } },
              validation: { valid: true, errors: [], warnings: [] },
              status: "proposed",
              policy: {
                autoApply: false,
                askBeforeFirstPatch: true,
                requireApprovalForGraphStructure: true,
                requireApprovalForFormulaChanges: true,
                requireApprovalForDelete: true
              },
              createdAt: "2026-06-24T10:00:02.000Z"
            },
            createdAt: "2026-06-24T10:00:00.000Z",
            updatedAt: "2026-06-24T10:00:02.000Z"
          } as unknown as NonNullable<GenerateActivityState["runtimeAgentRun"]>
        })}
        onCancel={() => undefined}
        onApproval={() => undefined}
      />
    );

    expect(html).toContain("Needs approval");
    expect(html).toContain('data-testid="mutation-preview"');
    expect(html).toContain("Add Working time layer");
    expect(html).toContain("Add Working time under production_volume");
    expect(html).toContain('data-testid="approve-mutation"');
    expect(html).toContain('data-testid="reject-mutation"');
  });
});

describe("isWaitingForUser", () => {
  it("returns true for needs_user_input", () => {
    expect(isWaitingForUser({ status: "needs_user_input" })).toBe(true);
  });

  it("returns true for waiting_approval even when status is running", () => {
    expect(isWaitingForUser({
      status: "running",
      runtimeAgentRun: { status: "waiting_approval" } as GenerateActivityState["runtimeAgentRun"]
    })).toBe(true);
  });

  it("returns false for active running without approval wait", () => {
    expect(isWaitingForUser({
      status: "running",
      runtimeAgentRun: { status: "running" } as GenerateActivityState["runtimeAgentRun"]
    })).toBe(false);
  });
});

describe("formatActiveElapsed", () => {
  const startedAt = "2026-06-24T10:00:00.000Z";

  it("counts wall time when not paused", () => {
    const now = Date.parse("2026-06-24T10:01:30.000Z");
    expect(formatActiveElapsed(startedAt, undefined, 0, null, now)).toBe("1:30");
  });

  it("freezes elapsed time while paused", () => {
    const pauseStartedAt = Date.parse("2026-06-24T10:00:45.000Z");
    const now = Date.parse("2026-06-24T10:20:00.000Z");
    expect(formatActiveElapsed(startedAt, undefined, 0, pauseStartedAt, now)).toBe("0:45");
  });

  it("subtracts accumulated pause time across resume cycles", () => {
    const pausedMs = 15 * 60 * 1000;
    const now = Date.parse("2026-06-24T10:17:30.000Z");
    expect(formatActiveElapsed(startedAt, undefined, pausedMs, null, now)).toBe("2:30");
  });

  it("uses completedAt for terminal activities", () => {
    const completedAt = "2026-06-24T10:00:05.000Z";
    expect(formatActiveElapsed(startedAt, completedAt, 0, null)).toBe("0:05");
  });
});

describe("syncElapsedTracker", () => {
  const startedAt = "2026-06-24T10:00:00.000Z";
  const runId = "run-activity-123456789";

  function trackerActivity(
    overrides: Partial<GenerateActivityState> = {}
  ): Pick<GenerateActivityState, "runId" | "status" | "runtimeAgentRun" | "updatedAt" | "startedAt" | "completedAt"> {
    return {
      runId,
      status: "running",
      startedAt,
      updatedAt: startedAt,
      ...overrides
    };
  }

  it("freezes elapsed time while waiting for user input", () => {
    let state = initTrackerForTest(runId, trackerActivity({
      status: "needs_user_input",
      updatedAt: "2026-06-24T10:00:45.000Z"
    }));

    const paused = syncElapsedTracker(
      state,
      trackerActivity({ status: "needs_user_input", updatedAt: "2026-06-24T10:00:45.000Z" }),
      Date.parse("2026-06-24T10:20:00.000Z")
    );
    state = paused.state;
    expect(paused.elapsed).toBe("0:45");
  });

  it("freezes elapsed time while waiting for approval", () => {
    let state = initTrackerForTest(runId, trackerActivity({
      status: "running",
      updatedAt: "2026-06-24T10:01:20.000Z",
      runtimeAgentRun: { status: "waiting_approval" } as GenerateActivityState["runtimeAgentRun"]
    }));

    const paused = syncElapsedTracker(
      state,
      trackerActivity({
        status: "running",
        updatedAt: "2026-06-24T10:01:20.000Z",
        runtimeAgentRun: { status: "waiting_approval" } as GenerateActivityState["runtimeAgentRun"]
      }),
      Date.parse("2026-06-24T10:30:00.000Z")
    );
    state = paused.state;
    expect(paused.elapsed).toBe("1:20");
  });

  it("resumes counting after user input and supports multiple pause cycles", () => {
    let state = initTrackerForTest(runId, trackerActivity({
      status: "needs_user_input",
      updatedAt: "2026-06-24T10:00:30.000Z"
    }));

    const resumed = syncElapsedTracker(
      state,
      trackerActivity({ status: "running", updatedAt: "2026-06-24T10:10:00.000Z" }),
      Date.parse("2026-06-24T10:10:00.000Z")
    );
    state = resumed.state;
    expect(resumed.elapsed).toBe("0:30");

    const working = syncElapsedTracker(
      state,
      trackerActivity({ status: "running", updatedAt: "2026-06-24T10:10:00.000Z" }),
      Date.parse("2026-06-24T10:10:15.000Z")
    );
    state = working.state;
    expect(working.elapsed).toBe("0:45");

    const pausedAgain = syncElapsedTracker(
      state,
      trackerActivity({
        status: "needs_user_input",
        updatedAt: "2026-06-24T10:10:15.000Z"
      }),
      Date.parse("2026-06-24T10:10:15.000Z")
    );
    state = pausedAgain.state;
    expect(pausedAgain.elapsed).toBe("0:45");

    const stillPaused = syncElapsedTracker(
      state,
      trackerActivity({
        status: "needs_user_input",
        updatedAt: "2026-06-24T10:10:15.000Z"
      }),
      Date.parse("2026-06-24T10:40:00.000Z")
    );
    expect(stillPaused.elapsed).toBe("0:45");
  });

  it("renders hard error text when failed snapshot keeps reading_request publicStatus", () => {
    const persistError = "Workspace VDT vdt_1e25bc3e does not belong to project project_ore_shipped_by_dump_trucks.";
    const html = renderToStaticMarkup(
      <GenerateActivityPanel
        activity={activity({
          status: "error",
          completedAt: "2026-06-24T10:00:05.000Z",
          message: persistError,
          publicStatus: {
            phase: "reading_request",
            message: "Agent is reading your request...",
            updatedAt: "2026-06-24T10:00:01.000Z"
          },
          runtimeAgentRun: {
            runId: "agent-run-1",
            status: "failed",
            phase: "planning_decomposition",
            request: {
              mode: "continue_project",
              input: { rootKpi: "Ore mined", industry: "Mining" },
              providerId: "local_runner"
            },
            selectedSkills: [],
            events: [],
            chatMessages: [],
            visibleContext: {
              threadId: "agent-run-1",
              visibleTitle: "Ore mined",
              brief: {
                rootKpi: "Ore mined",
                industry: "Mining"
              },
              visibleMessages: []
            },
            createdAt: "2026-06-24T10:00:00.000Z",
            updatedAt: "2026-06-24T10:00:05.000Z",
            error: {
              code: "AGENT_DECISION_LOOP_FAILED",
              message: persistError
            },
            publicStatus: {
              phase: "reading_request",
              message: "Agent is reading your request...",
              updatedAt: "2026-06-24T10:00:01.000Z"
            }
          },
          agentChatMessages: []
        })}
        onCancel={() => undefined}
      />
    );

    expect(html).toContain('data-testid="agent-hard-error"');
    expect(html).toContain(persistError);
    expect(html).not.toContain("Agent is reading your request...");
    expect(html).toContain("Needs attention");
  });

  it("caps pause accumulation at completedAt on terminal transition", () => {
    const state = initTrackerForTest(runId, trackerActivity({
      status: "needs_user_input",
      updatedAt: "2026-06-24T10:00:30.000Z"
    }));

    const terminal = syncElapsedTracker(
      state,
      trackerActivity({
        status: "ready",
        completedAt: "2026-06-24T10:00:40.000Z",
        updatedAt: "2026-06-24T10:00:40.000Z"
      }),
      Date.parse("2026-06-24T10:05:00.000Z")
    );

    // 30s active before pause; without completedAt cap, late effect would subtract 5m pause → 0:00
    expect(terminal.elapsed).toBe("0:30");
  });

  it("resets tracking when runId changes", () => {
    const first = syncElapsedTracker(
      initTrackerForTest(runId, trackerActivity({
        status: "needs_user_input",
        updatedAt: "2026-06-24T10:00:30.000Z"
      })),
      trackerActivity({
        runId: "run-activity-next",
        status: "needs_user_input",
        updatedAt: "2026-06-24T10:02:00.000Z"
      }),
      Date.parse("2026-06-24T10:05:00.000Z")
    );

    expect(first.elapsed).toBe("2:00");
    expect(first.state.runId).toBe("run-activity-next");
    expect(first.state.pausedMs).toBe(0);
  });
});

function initTrackerForTest(
  runId: string,
  activity: Pick<GenerateActivityState, "status" | "runtimeAgentRun" | "updatedAt">
) {
  return syncElapsedTracker(
    { runId, pausedMs: 0, pauseStartedAt: null },
    { runId, startedAt: "2026-06-24T10:00:00.000Z", updatedAt: activity.updatedAt, status: activity.status, runtimeAgentRun: activity.runtimeAgentRun }
  ).state;
}
