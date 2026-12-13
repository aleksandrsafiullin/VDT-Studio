import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  buildKpiSuggestionContext, buildRecipeKpiSuggestions, fingerprintKpiProject,
  KPI_SUGGESTION_RECIPES as catalog, KPI_SUGGESTION_SCHEMA, KPI_SUGGESTION_VALIDATOR,
  type KpiSuggestionContext, type KpiSuggestionExecutionIdentity, type KpiSuggestionSet
} from "@vdt-studio/vdt-core";
import { createSmartKpiMeasuredFixture } from "../../../packages/vdt-core/src/suggestions/fixtures";
import { SmartKpiCache } from "./smart-kpi-cache";
import { confirmSmartKpiTerminalCleanup, SMART_KPI_SCHEDULER_LIMITS, SmartKpiScheduler, type SmartKpiPreparationResult, type SmartKpiWorkspace } from "./smart-kpi-scheduler";

const fixtureTarget = "measured_input";
const now = Date.parse("2026-10-19T00:00:00.000Z");
const execution: KpiSuggestionExecutionIdentity = { mode: "api", backendId: "fixture", modelId: "fixture-model", bindingVersion: "v1", credentialEpoch: "epoch1" };
let workspaceSequence = 0;
const schedulers: SmartKpiScheduler[] = [];
afterEach(() => { for (const scheduler of schedulers.splice(0)) scheduler.dispose(); vi.useRealTimers(); });
const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
function workspace(children = 0): SmartKpiWorkspace {
  const project = createSmartKpiMeasuredFixture();
  project.graph.nodes.push({ ...project.graph.nodes[0]!, id: fixtureTarget, type: "input" });
  project.graph.nodes[0]!.formula = fixtureTarget;
  project.graph.edges.push({ id: "measured_input_edge", sourceNodeId: project.rootNodeId, targetNodeId: fixtureTarget, relation: "formula_dependency", aiGenerated: false });
  for (let i = 0; i < children; i++) {
    project.graph.nodes.push({ id: `child_${i}`, name: `Fixture ${i}`, unit: "fraction", type: "input", status: "accepted", aiGenerated: false, createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() });
    project.graph.edges.push({ id: `edge_${i}`, sourceNodeId: project.rootNodeId, targetNodeId: `child_${i}`, relation: "contextual_influence", aiGenerated: false });
  }
  return { workspaceId: `scheduler_fixture_${++workspaceSequence}`, project, vdtId: "saved_vdt", period: { key: "2026-10", grain: "month" }, execution };
}
function proposal(context: KpiSuggestionContext, exec = execution, id = "proposal"): KpiSuggestionSet {
  return { schemaVersion: KPI_SUGGESTION_SCHEMA, validatorVersion: KPI_SUGGESTION_VALIDATOR, catalogVersion: catalog.version,
    proposalId: id, targetNodeId: context.targetNodeId, contextHash: context.contextHash,
    createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 86400_000).toISOString(),
    origin: { kind: "model", requestId: "request_fixture", execution: exec }, rationale: "QA independent explanatory child.", limitations: [],
    groups: [{ id: "context", title: "Explanatory inputs", selectionMode: "independent", requiredKeys: [], limitations: [],
      children: [{ key: "availability", conceptKey: "availability", name: "Availability", unit: "fraction" },
        { key: "yield", conceptKey: "yield", name: "Yield", unit: "fraction" }] }] };
}
function local(context: KpiSuggestionContext): KpiSuggestionSet | undefined {
  const recipe = catalog.recipes.find(r => r.id === "production.time_rate")!;
  return buildRecipeKpiSuggestions(context, [{ binding: { id: "decision", recipeId: recipe.id, recipeHash: recipe.recipeHash, skillHash: recipe.skillHash,
    targetRole: recipe.targetRole, contextHash: context.contextHash, basis: "selected_skill", sourceRef: "qa_selection", rationale: "QA explicit applicability." } }], { now: new Date(now).toISOString(), proposalId: "local_recipe" });
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject };
}
function controlled() {
  const calls: Array<{ context: KpiSuggestionContext; execution: KpiSuggestionExecutionIdentity; signal: AbortSignal; result: ReturnType<typeof deferred<SmartKpiPreparationResult>> }> = [];
  let concurrent = 0, maxConcurrent = 0;
  const prepare = vi.fn(async (input: { context: KpiSuggestionContext; execution: KpiSuggestionExecutionIdentity; signal: AbortSignal }) => {
    concurrent++; maxConcurrent = Math.max(maxConcurrent, concurrent); const result = deferred<SmartKpiPreparationResult>(); calls.push({ ...input, result });
    try { return await result.promise; } finally { concurrent--; }
  });
  return { calls, prepare, maxConcurrent: () => maxConcurrent, resolve: (i: number, id = `proposal_${i}`) => { const call = calls[i]!; call.result.resolve(proposal(call.context, call.execution, id)); } };
}
function create(options: ConstructorParameters<typeof SmartKpiScheduler>[0], background = true): SmartKpiScheduler {
  // Exercise the bounded prefetch algorithm with explicitly authorised fixture
  // transports. The editor supplies no permission, including for local proxies.
  const scheduler = new SmartKpiScheduler({ cache: new SmartKpiCache({ storage: null, now: () => now }), now: () => now,
    ...(background ? { allowBackgroundPreparation: () => true } : {}), ...options });
  schedulers.push(scheduler);
  return scheduler;
}

describe("Smart KPI bounded scheduling", () => {
  it.each([
    ["api", "openai_compatible"], ["cli", "codex_subscription"],
    ["local_model", "ollama"], ["local_model", "apple_foundation_models"]
  ] as const)("requires explicit preparation on a cold %s/%s connection by default", async (mode, backendId) => {
    const transport = controlled(), scheduler = create({ prepare: transport.prepare }, false);
    const owner = workspace(1), selected = { ...execution, mode, backendId };
    await scheduler.setWorkspace({ ...owner, execution: selected });
    await scheduler.prewarm(fixtureTarget, ["child_0"]);
    await scheduler.prepareImmediateChildren(owner.project.rootNodeId);
    await scheduler.request(fixtureTarget, { priority: "hover" });
    expect(scheduler.freezeDisplay(fixtureTarget).state.status).toBe("idle");
    expect(scheduler.diagnostics()).toMatchObject({ started: 0, queued: 0, speculativeAttempts: 0 });
    expect(transport.prepare).not.toHaveBeenCalled();

    await scheduler.retry(fixtureTarget);
    await vi.waitFor(() => expect(transport.calls[0]?.context.targetNodeId).toBe(fixtureTarget));
    expect(transport.calls[0]?.execution).toEqual(selected);
    transport.resolve(0);
    await scheduler.whenSettled();
    expect(scheduler.getSnapshot(fixtureTarget)).toMatchObject({ canApply: true, state: { status: "ready" } });
    scheduler.releaseDisplay(fixtureTarget);
    await scheduler.prewarm(fixtureTarget, ["child_0"]);
    expect(scheduler.getSnapshot(fixtureTarget).state).toMatchObject({ status: "ready", source: "cache" });
    const changed = structuredClone(owner);
    changed.project.businessContext = "Changed process boundary";
    await scheduler.setWorkspace({ ...changed, execution: selected });
    await scheduler.prewarm(fixtureTarget, ["child_0"]);
    await scheduler.whenSettled();
    expect(transport.prepare).toHaveBeenCalledOnce();
    expect(scheduler.diagnostics()).toMatchObject({ started: 1, queued: 0, speculativeAttempts: 0 });
  });

  it("reserves the Apple inference lane for explicit Smart preparation", async () => {
    const transport = controlled(), scheduler = create({ prepare: transport.prepare });
    const apple = { ...execution, mode: "local_model" as const, backendId: "apple_foundation_models" };
    const owner = workspace(1);
    await scheduler.setWorkspace({ ...owner, execution: apple });
    await scheduler.prewarm(fixtureTarget, ["child_0"]);
    await scheduler.prepareImmediateChildren(owner.project.rootNodeId);
    await scheduler.request(fixtureTarget, { priority: "hover" });
    await scheduler.whenSettled();
    expect(transport.prepare).not.toHaveBeenCalled();

    await scheduler.retry(fixtureTarget);
    await vi.waitFor(() => expect(transport.calls).toHaveLength(1));
    expect(transport.calls[0]?.execution).toEqual(apple);
    transport.resolve(0);
    await scheduler.whenSettled();
  });

  it("offers first preparation after cold Apple admission without staling an unopened proposal", async () => {
    const transport = controlled(), scheduler = create({ prepare: transport.prepare });
    const apple = { ...execution, mode: "local_model" as const, backendId: "apple_foundation_models" };
    const cold = workspace(1);
    delete cold.execution;
    await scheduler.setWorkspace(cold);
    expect(scheduler.freezeDisplay(fixtureTarget).state.status).toBe("idle");
    await scheduler.request("child_0");
    expect(scheduler.freezeDisplay("child_0").state.status).toBe("unavailable");

    await scheduler.setWorkspace({ ...cold, execution: apple });
    await scheduler.request(fixtureTarget, { priority: "hover" });
    await scheduler.request("child_0", { priority: "hover" });
    expect(scheduler.getSnapshot(fixtureTarget)).toMatchObject({ state: { status: "idle" }, stale: false });
    expect(scheduler.getSnapshot("child_0")).toMatchObject({ state: { status: "idle" }, stale: false });
    expect(transport.prepare).not.toHaveBeenCalled();

    await scheduler.retry(fixtureTarget);
    await vi.waitFor(() => expect(transport.calls).toHaveLength(1));
    expect(transport.calls[0]?.execution).toEqual(apple);
    transport.resolve(0);
    await scheduler.whenSettled();
    expect(scheduler.getSnapshot(fixtureTarget)).toMatchObject({ state: { status: "ready" }, canApply: true });

    await scheduler.setWorkspace({ ...cold, execution: { ...apple, modelId: "other-model" } });
    expect(scheduler.getSnapshot(fixtureTarget)).toMatchObject({ stale: true, canApply: false, proposal: { proposalId: "proposal_0" } });
    expect(transport.prepare).toHaveBeenCalledTimes(1);
  });

  it("changes context/cache generation when only the selected skill pin changes", async () => {
    const transport = controlled(), s = create({ prepare: transport.prepare }), w = workspace();
    const pin = (version: number) => { const content = `# Service method\nVersion ${version}: disjoint service causes.`; return { id: "custom.service", title: "Service method", version, content,
      contentHash: `sha256:${createHash("sha256").update(content).digest("hex")}` }; };
    await s.setWorkspace({ ...w, selectedSkill: pin(1) }); await s.request(fixtureTarget); await vi.waitFor(() => expect(transport.calls).toHaveLength(1));
    transport.resolve(0); await s.whenSettled();
    const before = transport.calls[0]!.context;
    expect(before.selectedSkill?.version).toBe(1);
    await s.setWorkspace({ ...w, selectedSkill: pin(2) });
    expect(s.getSnapshot(fixtureTarget)).toMatchObject({ stale: true, canApply: false });
    await s.request(fixtureTarget); await vi.waitFor(() => expect(transport.calls).toHaveLength(2));
    expect(transport.calls[1]!.context.selectedSkill?.version).toBe(2);
    expect(transport.calls[1]!.context.contextHash).not.toBe(before.contextHash);
    transport.resolve(1); await s.whenSettled();
  });
  it.each(["hover", "selected"] as const)("gives a fresh %s the lane before background grace expires", async intent => {
    vi.useFakeTimers();
    const transport = controlled(), s = create({ prepare: transport.prepare }); await s.setWorkspace(workspace(1));
    await s.prewarm(null, ["child_0"]); await tick();
    expect(transport.calls).toHaveLength(0);
    await s.request(fixtureTarget, { priority: intent }); await tick();
    expect(transport.calls[0]?.context.targetNodeId).toBe(fixtureTarget);
    transport.resolve(0); await tick();
    await vi.advanceTimersByTimeAsync(SMART_KPI_SCHEDULER_LIMITS.backgroundGraceMs);
    expect(transport.calls[1]?.context.targetNodeId).toBe("child_0");
    transport.resolve(1); await s.whenSettled();
    expect(transport.maxConcurrent()).toBe(1); expect(s.diagnostics().speculativeAttempts).toBe(2);
  });
  it.each(["visible", "new_child"] as const)("promotes the same queued %s target without waiting or spending an extra attempt", async queuedPriority => {
    vi.useFakeTimers();
    const transport = controlled(), s = create({ prepare: transport.prepare }); await s.setWorkspace(workspace());
    await s.request(fixtureTarget, { priority: queuedPriority }); await tick();
    expect(transport.calls).toHaveLength(0);
    await s.request(fixtureTarget, { priority: "hover" }); await tick();
    expect(transport.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(SMART_KPI_SCHEDULER_LIMITS.backgroundGraceMs);
    expect(transport.calls[0]!.signal.aborted).toBe(false);
    expect(s.diagnostics()).toMatchObject({ started: 1, deduplicated: 1, speculativeAttempts: 1 });
    transport.resolve(0); await s.whenSettled();
  });
  it("wakes deferred background work on its original deadline despite repeated prewarm", async () => {
    vi.useFakeTimers();
    const transport = controlled(), s = create({ prepare: transport.prepare }); await s.setWorkspace(workspace(1));
    await s.prewarm(null, ["child_0"]);
    await vi.advanceTimersByTimeAsync(200); await s.prewarm(null, ["child_0"]);
    await vi.advanceTimersByTimeAsync(SMART_KPI_SCHEDULER_LIMITS.backgroundGraceMs - 201);
    expect(transport.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(transport.calls[0]?.context.targetNodeId).toBe("child_0");
    transport.resolve(0); await s.whenSettled();
  });
  it.each(["stop", "dispose", "scope"])("clears the background wake before %s without starting a request", async action => {
    vi.useFakeTimers();
    const transport = controlled(), w = workspace(1), s = create({ prepare: transport.prepare }); await s.setWorkspace(w);
    await s.prewarm(null, ["child_0"]); await tick();
    if (action === "stop") s.stop();
    else if (action === "dispose") s.dispose();
    else { const changed = structuredClone(w); changed.project.id = "replacement"; await s.setWorkspace(changed); }
    await vi.advanceTimersByTimeAsync(SMART_KPI_SCHEDULER_LIMITS.backgroundGraceMs);
    expect(transport.calls).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("shares one wake timer with whenSettled and releases it immediately on stop", async () => {
    vi.useFakeTimers();
    const prepare = vi.fn(async () => undefined), s = create({ prepare }); await s.setWorkspace(workspace(1));
    await s.prewarm(null, ["child_0"]);
    const settled = s.whenSettled(); await tick();
    expect(vi.getTimerCount()).toBe(1);
    s.stop(); await settled;
    expect(vi.getTimerCount()).toBe(0); expect(prepare).not.toHaveBeenCalled();
  });
  it("cancels background preparation for hover but retains the lane until terminal acknowledgement", async () => {
    vi.useFakeTimers();
    const transport = controlled(), s = create({ prepare: transport.prepare }); await s.setWorkspace(workspace(1));
    await s.prewarm(null, ["child_0"]); await vi.advanceTimersByTimeAsync(SMART_KPI_SCHEDULER_LIMITS.backgroundGraceMs);
    expect(transport.calls[0]?.context.targetNodeId).toBe("child_0");
    await s.request(fixtureTarget); await tick();
    expect(transport.calls).toHaveLength(1); expect(transport.calls[0]!.signal.aborted).toBe(true);
    expect(s.getSnapshot("child_0")).toMatchObject({ state: { status: "stale" }, canApply: false });
    await vi.advanceTimersByTimeAsync(1000); expect(transport.calls).toHaveLength(1);
    transport.resolve(0); await tick();
    expect(transport.calls[1]?.context.targetNodeId).toBe(fixtureTarget);
    transport.resolve(1); await s.whenSettled(); expect(transport.maxConcurrent()).toBe(1);
  });
  it.each(["hover", "selected", "explicit"])("keeps active %s work protected from another hover", async kind => {
    const transport = controlled(), s = create({ prepare: transport.prepare }); await s.setWorkspace(workspace(1));
    await s.request("child_0", kind === "explicit" ? { priority: "visible", explicit: true } : { priority: kind as "hover" | "selected" }); await tick();
    await s.request(fixtureTarget); await tick();
    expect(transport.calls).toHaveLength(1); expect(transport.calls[0]!.signal.aborted).toBe(false);
    transport.resolve(0); await tick(); expect(transport.calls[1]?.context.targetNodeId).toBe(fixtureTarget);
    transport.resolve(1); await s.whenSettled(); expect(transport.maxConcurrent()).toBe(1);
  });
  it.each(["hover", "selected", "explicit"])("makes active same-key %s promotion sticky without another attempt", async kind => {
    vi.useFakeTimers();
    const transport = controlled(), s = create({ prepare: transport.prepare }); await s.setWorkspace(workspace(1));
    await s.request("child_0", { priority: "visible" }); await vi.advanceTimersByTimeAsync(SMART_KPI_SCHEDULER_LIMITS.backgroundGraceMs);
    await s.request("child_0", kind === "explicit" ? { explicit: true, priority: "visible" } : { priority: kind as "hover" | "selected" });
    await s.prewarm(null, ["child_0"]); // Lower-priority repeats cannot undo the promotion.
    await s.request(fixtureTarget); await tick();
    expect(transport.calls).toHaveLength(1); expect(transport.calls[0]!.signal.aborted).toBe(false);
    expect(s.diagnostics()).toMatchObject({ started: 1, speculativeAttempts: 1, deduplicated: 2 });
    transport.resolve(0); await tick(); transport.resolve(1); await s.whenSettled();
  });
  it.each(["hidden", "agent"])("does not abort background work for a %s-ineligible hot request", async gate => {
    vi.useFakeTimers(); let hidden = false, notify = () => {};
    const transport = controlled(), s = create({ prepare: transport.prepare, visibility: { isHidden: () => hidden, subscribe: listener => { notify = listener; return () => {}; } } });
    await s.setWorkspace(workspace(1)); await s.prewarm(null, ["child_0"]); await vi.advanceTimersByTimeAsync(SMART_KPI_SCHEDULER_LIMITS.backgroundGraceMs);
    if (gate === "hidden") { hidden = true; notify(); } else s.setFullAgentActive(true);
    await s.request(fixtureTarget); await tick();
    expect(transport.calls[0]!.signal.aborted).toBe(false); expect(transport.calls).toHaveLength(1);
    transport.resolve(0); await s.whenSettled(); expect(transport.calls).toHaveLength(1);
    hidden = false; notify(); s.setFullAgentActive(false); await tick();
    expect(transport.calls[1]?.context.targetNodeId).toBe(fixtureTarget); transport.resolve(1); await s.whenSettled();
  });
  it.each(["cache", "negative", "library"])("does not cancel an active background job for a %s hit", async kind => {
    vi.useFakeTimers();
    const w = workspace(1), transport = controlled(), cache = new SmartKpiCache({ storage: null, now: () => now });
    const context = await buildKpiSuggestionContext(w.project, { workspaceId: w.workspaceId, vdtId: w.vdtId, targetNodeId: fixtureTarget, period: w.period });
    if (kind === "cache") await cache.put({ context, execution }, proposal(context));
    if (kind === "negative") cache.setNegative({ context, execution }, "empty", "No supported extra factors.");
    const s = create({ cache, prepare: transport.prepare, ...(kind === "library" ? { library: (ctx: KpiSuggestionContext) => ctx.targetNodeId === fixtureTarget ? local(ctx) : undefined } : {}) });
    await s.setWorkspace(w); await s.prewarm(null, ["child_0"]); await vi.advanceTimersByTimeAsync(SMART_KPI_SCHEDULER_LIMITS.backgroundGraceMs);
    await s.request(fixtureTarget); await tick();
    expect(s.getSnapshot(fixtureTarget).state.status).toBe(kind === "negative" ? "empty" : "ready");
    expect(transport.calls).toHaveLength(1); expect(transport.calls[0]!.signal.aborted).toBe(false);
    transport.resolve(0); await s.whenSettled();
  });
  it("quarantines the preempted execution when cleanup is unknown and does not start the hot request", async () => {
    vi.useFakeTimers();
    const transport = controlled(), s = create({ prepare: transport.prepare }); await s.setWorkspace(workspace(1));
    await s.prewarm(null, ["child_0"]); await vi.advanceTimersByTimeAsync(SMART_KPI_SCHEDULER_LIMITS.backgroundGraceMs);
    await s.request(fixtureTarget); expect(transport.calls[0]!.signal.aborted).toBe(true);
    transport.calls[0]!.result.reject(Object.assign(new Error("Unknown cleanup"), { code: "CLEANUP_UNCONFIRMED" })); await s.whenSettled();
    expect(transport.calls).toHaveLength(1); expect(s.getSnapshot(fixtureTarget)).toMatchObject({ state: { status: "blocked" }, canApply: false });
    expect(s.diagnostics()).toMatchObject({ blocked: true, speculativeAttempts: 1, started: 1 });
  });
  it.each(["scope", "dispose"])("retains preemption cleanup quarantine after %s changes", async change => {
    vi.useFakeTimers();
    const w = workspace(1), transport = controlled(), old = create({ prepare: transport.prepare }); await old.setWorkspace(w);
    await old.prewarm(null, ["child_0"]); await vi.advanceTimersByTimeAsync(SMART_KPI_SCHEDULER_LIMITS.backgroundGraceMs);
    await old.request(fixtureTarget); expect(transport.calls[0]!.signal.aborted).toBe(true);
    const next = change === "dispose" ? create({ prepare: transport.prepare }) : old;
    if (change === "dispose") old.dispose();
    const current = structuredClone(w); current.project.id = "replacement"; await next.setWorkspace(current); await next.request(fixtureTarget);
    transport.calls[0]!.result.reject(Object.assign(new Error("Unknown cleanup"), { code: "CLEANUP_UNCONFIRMED" })); await tick(); await next.whenSettled();
    expect(transport.calls).toHaveLength(1); expect(next.getSnapshot(fixtureTarget)).toMatchObject({ state: { status: "blocked" }, canApply: false });
  });
  it("does not abort another controller's active background request in the shared lane", async () => {
    vi.useFakeTimers();
    const w = workspace(1), transport = controlled(), first = create({ prepare: transport.prepare }), second = create({ prepare: transport.prepare });
    await first.setWorkspace(w); await first.prewarm(null, ["child_0"]); await vi.advanceTimersByTimeAsync(SMART_KPI_SCHEDULER_LIMITS.backgroundGraceMs);
    await second.setWorkspace(w); await second.request(fixtureTarget); await tick();
    expect(transport.calls).toHaveLength(1); expect(transport.calls[0]!.signal.aborted).toBe(false);
    transport.resolve(0); await tick(); expect(transport.calls[1]?.context.targetNodeId).toBe(fixtureTarget);
    transport.resolve(1); await first.whenSettled(); await second.whenSettled(); expect(transport.maxConcurrent()).toBe(1);
  });
  it("does not preempt when the nonexplicit hot request has no remaining speculative budget", async () => {
    vi.useFakeTimers(); let finish!: (result: KpiSuggestionSet) => void;
    const signals: AbortSignal[] = [];
    const prepare = vi.fn(async ({ context, execution: exec, signal }) => {
      if (context.targetNodeId === "child_7") { signals.push(signal); return new Promise<KpiSuggestionSet>(resolve => { finish = resolve; }); }
      return proposal(context, exec);
    });
    const w = workspace(9), s = create({ prepare }); await s.setWorkspace(w);
    for (let index = 0; index < 7; index++) { await s.request(`child_${index}`); await s.whenSettled(); }
    await s.request("child_7", { priority: "visible" }); await vi.advanceTimersByTimeAsync(SMART_KPI_SCHEDULER_LIMITS.backgroundGraceMs);
    await s.request("child_8"); await tick(); expect(signals[0]?.aborted).toBe(false);
    const context = await buildKpiSuggestionContext(w.project, { workspaceId: w.workspaceId, vdtId: w.vdtId, targetNodeId: "child_7", period: w.period });
    finish(proposal(context)); await s.whenSettled(); expect(prepare).toHaveBeenCalledTimes(8);
    expect(s.diagnostics().speculativeAttempts).toBe(8); expect(s.getSnapshot("child_8").state.status).toBe("unavailable");
    await s.retry("child_8"); await s.whenSettled(); expect(prepare).toHaveBeenCalledTimes(9); expect(s.diagnostics().speculativeAttempts).toBe(8);
  });
  it.each(["cache", "negative"])("serves a warm %s hit without a speculative delay or provider call", async kind => {
    vi.useFakeTimers();
    const w = workspace(), cache = new SmartKpiCache({ storage: null, now: () => now });
    const context = await buildKpiSuggestionContext(w.project, { workspaceId: w.workspaceId, vdtId: w.vdtId, targetNodeId: fixtureTarget, period: w.period });
    if (kind === "cache") await cache.put({ context, execution }, proposal(context));
    else cache.setNegative({ context, execution }, "empty", "No supported extra factors.");
    const prepare = vi.fn(async () => undefined), s = create({ cache, prepare }); await s.setWorkspace(w);
    await s.request(fixtureTarget, { priority: "visible" });
    expect(s.getSnapshot(fixtureTarget).state.status).toBe(kind === "cache" ? "ready" : "empty");
    expect(prepare).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
  });
  it("shows an actionable reasoning incompatibility without treating it as an empty proposal", async () => {
    const prepare = vi.fn(async () => { throw Object.assign(new Error("unsupported"), { code: "REASONING_UNSUPPORTED" }); });
    const scheduler = create({ prepare }); await scheduler.setWorkspace(workspace());
    await scheduler.request(fixtureTarget); await scheduler.whenSettled();
    const result = scheduler.getSnapshot(fixtureTarget);
    expect(result).toMatchObject({ state: { status: "unavailable" }, canApply: false });
    expect("reason" in result.state && result.state.reason).toContain("Provider default");
    expect(result.proposal).toBeUndefined();
    expect(prepare).toHaveBeenCalledOnce();
  });
  it("cancels obsolete personalized preparation and prevents its result from being applied", async () => {
    const transport = controlled(), w = workspace(), scheduler = create({ prepare: transport.prepare });
    await scheduler.setWorkspace({ ...w, personalisation: { userInstructions: "Use Russian labels." } });
    await scheduler.request(fixtureTarget); await tick();
    expect(transport.calls[0]!.context.personalisation).toEqual({ userInstructions: "Use Russian labels." });
    await scheduler.setWorkspace({ ...w, personalisation: { userInstructions: "Use English labels." } });
    expect(transport.calls[0]!.signal.aborted).toBe(true);
    transport.resolve(0, "obsolete-instructions"); await scheduler.whenSettled();
    expect(scheduler.getSnapshot(fixtureTarget).canApply).toBe(false);
    expect(scheduler.getSnapshot(fixtureTarget).proposal?.proposalId).not.toBe("obsolete-instructions");
  });
  it("keeps a fresh explicit attempt visible when background prewarm finds an older cached result", async () => {
    const transport = controlled(), w = workspace(), scheduler = create({ prepare: transport.prepare });
    await scheduler.setWorkspace(w); await scheduler.request(fixtureTarget); await tick(); transport.resolve(0, "old"); await scheduler.whenSettled();
    scheduler.releaseDisplay(fixtureTarget); await scheduler.retry(fixtureTarget); await tick(); scheduler.freezeDisplay(fixtureTarget);
    await scheduler.prewarm(fixtureTarget, [fixtureTarget]);
    expect(scheduler.getSnapshot(fixtureTarget).state.status).toBe("preparing");
    transport.resolve(1, "refreshed"); await scheduler.whenSettled();
    expect(scheduler.getSnapshot(fixtureTarget).proposal?.proposalId).toBe("refreshed");
    expect(transport.prepare).toHaveBeenCalledTimes(2);
  });

  it("queues a fresh attempt when re-admission returns the same identity while old cleanup is pending", async () => {
    const transport = controlled(), w = workspace(), scheduler = create({ prepare: transport.prepare });
    await scheduler.setWorkspace(w); await scheduler.request(fixtureTarget); await tick();
    const unadmitted = { ...w }; delete unadmitted.execution;
    await scheduler.setWorkspace(unadmitted); expect(transport.calls[0]!.signal.aborted).toBe(true);
    await scheduler.setWorkspace(w); await scheduler.retry(fixtureTarget); await tick();
    expect(scheduler.diagnostics().queued).toBe(1);
    transport.resolve(0, "obsolete"); await tick();
    expect(transport.calls).toHaveLength(2);
    transport.resolve(1, "readmitted"); await scheduler.whenSettled();
    expect(scheduler.getSnapshot(fixtureTarget).proposal?.proposalId).toBe("readmitted");
  });

  it("rejects sibling reuse before display and permits Retry with independent components", async () => {
    let unsafe = true;
    const prepare = vi.fn(async ({ context, execution: exec }) => {
      const output = proposal(context, exec);
      if (unsafe) output.groups[0]!.children[0]!.existingNodeId = "child_0";
      return output;
    });
    const w = workspace(1), scheduler = create({ prepare }); await scheduler.setWorkspace(w);
    await scheduler.request(fixtureTarget); await scheduler.whenSettled();
    const rejected = scheduler.getSnapshot(fixtureTarget);
    expect(rejected).toMatchObject({ state: { status: "failed" }, canApply: false });
    expect(rejected.proposal).toBeUndefined();
    expect("reason" in rejected.state && rejected.state.reason).toContain("own lower-level components");
    unsafe = false; await scheduler.retry(fixtureTarget); await scheduler.whenSettled();
    expect(scheduler.getSnapshot(fixtureTarget)).toMatchObject({ state: { status: "ready" }, canApply: true });
  });
  it("rejects a singleton rename and permits an explicit retry with a complete decomposition", async () => {
    let singleton = true;
    const prepare = vi.fn(async ({ context, execution: exec }) => {
      const output = proposal(context, exec);
      if (singleton) output.groups[0]!.children.pop();
      return output;
    });
    const w = workspace(), scheduler = create({ prepare }); await scheduler.setWorkspace(w);
    await scheduler.request(fixtureTarget); await scheduler.whenSettled();
    const rejected = scheduler.getSnapshot(fixtureTarget);
    expect(rejected).toMatchObject({ state: { status: "failed" }, canApply: false });
    expect(rejected.proposal).toBeUndefined();
    expect("reason" in rejected.state && rejected.state.reason).toContain("at least two components");
    singleton = false;
    await scheduler.retry(fixtureTarget); await scheduler.whenSettled();
    expect(scheduler.getSnapshot(fixtureTarget)).toMatchObject({ state: { status: "ready" }, canApply: true });
    expect(prepare).toHaveBeenCalledTimes(2);
  });
  it("rejects non-Input targets and existing layers before context, cache, Library or model preparation", async () => {
    const w = workspace(2), parent = w.project.graph.nodes.find(node => node.id === "child_0")!;
    w.project.graph.edges.push({ id: "existing_layer", sourceNodeId: parent.id, targetNodeId: "child_1", relation: "contextual_influence", aiGenerated: false });
    const prepare = vi.fn(async ({ context, execution: exec }) => proposal(context, exec));
    const library = vi.fn(() => undefined), buildContext = vi.fn(buildKpiSuggestionContext);
    const s = create({ prepare, library, buildContext }); await s.setWorkspace(w);
    for (const id of [w.project.rootNodeId, parent.id]) {
      await s.request(id); await s.retry(id); s.freezeDisplay(id); s.refreshDisplay(id);
      expect(s.getSnapshot(id)).toMatchObject({ state: { status: "unavailable" }, canApply: false });
      expect(s.getSnapshot(id).proposal).toBeUndefined();
    }
    expect(buildContext).not.toHaveBeenCalled(); expect(library).not.toHaveBeenCalled(); expect(prepare).not.toHaveBeenCalled();
    await s.prewarm(w.project.rootNodeId, [parent.id, "child_1"]); await s.whenSettled();
    expect(prepare.mock.calls.map(call => call[0].context.targetNodeId)).toEqual(["child_1"]);
  });

  it("drops a frozen suggestion and cancels its owned preparation when an Input acquires a driver", async () => {
    const w = workspace(), transport = controlled(), cache = new SmartKpiCache({ storage: null, now: () => now });
    const s = create({ prepare: transport.prepare, cache }); await s.setWorkspace(w); await s.request(fixtureTarget); await tick();
    const old = transport.calls[0]!;
    const changed = structuredClone(w);
    changed.project.graph.nodes.push({ ...changed.project.graph.nodes[1]!, id: "new_driver", name: "New driver" });
    changed.project.graph.edges.push({ id: "new_layer", sourceNodeId: fixtureTarget, targetNodeId: "new_driver", relation: "contextual_influence", aiGenerated: false });
    await s.setWorkspace(changed);
    expect(old.signal.aborted).toBe(true);
    await s.retry(fixtureTarget); expect(transport.calls).toHaveLength(1);
    transport.resolve(0); await s.whenSettled();
    expect(s.getSnapshot(fixtureTarget)).toMatchObject({ state: { status: "unavailable" }, canApply: false });
    expect(cache.peek({ context: old.context, execution })).toBeUndefined();
    await s.prepareImmediateChildren(fixtureTarget); await tick();
    await vi.waitFor(() => expect(transport.calls).toHaveLength(2));
    expect(transport.calls[1]?.context.targetNodeId).toBe("new_driver");
    transport.resolve(1); await s.whenSettled();
  });

  it("does not expose a cached or frozen ready proposal after an Input becomes Calculated", async () => {
    const w = workspace(), prepare = vi.fn(async ({ context, execution: exec }) => proposal(context, exec)), s = create({ prepare });
    await s.setWorkspace(w); await s.request(fixtureTarget); await s.whenSettled(); s.freezeDisplay(fixtureTarget);
    expect(s.getSnapshot(fixtureTarget).canApply).toBe(true);
    const changed = structuredClone(w); changed.project.graph.nodes.find(node => node.id === fixtureTarget)!.type = "calculated";
    await s.setWorkspace(changed); await s.request(fixtureTarget); await s.retry(fixtureTarget);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(s.getSnapshot(fixtureTarget)).toMatchObject({ state: { status: "unavailable" }, canApply: false });
    expect(s.getSnapshot(fixtureTarget).proposal).toBeUndefined();
  });

  it("deduplicates full keys and runs hover, selected, new-child then visible with exactly one callback at a time", async () => {
    const w = workspace(4), transport = controlled(), s = create({ prepare: transport.prepare }); await s.setWorkspace(w); s.setFullAgentActive(true);
    await s.request("child_0", { priority: "visible" }); await s.request("child_1", { priority: "new_child" });
    await s.request("child_2", { priority: "selected" }); await s.request("child_3", { priority: "hover" }); await s.request("child_3");
    expect(s.diagnostics()).toMatchObject({ queued: 4, deduplicated: 1, started: 0 });
    s.setFullAgentActive(false); await tick();
    for (const [index, id] of ["child_3", "child_2", "child_1", "child_0"].entries()) {
      await vi.waitFor(() => expect(transport.calls[index]?.context.targetNodeId).toBe(id));
      expect(transport.calls[index]?.context.targetNodeId).toBe(id); transport.resolve(index); await tick();
    }
    await s.whenSettled(); expect(transport.maxConcurrent()).toBe(1); expect(s.diagnostics().completed).toBe(4);
  });

  it("caps the queue at twelve, promotes an active hover and never refills beyond eight speculative requests", async () => {
    const w = workspace(20), prepare = vi.fn(async ({ context, execution: exec }) => proposal(context, exec)), s = create({ prepare });
    await s.setWorkspace(w); s.setFullAgentActive(true);
    for (let i = 0; i < 18; i++) await s.request(`child_${i}`, { priority: "visible" });
    expect(s.diagnostics().queued).toBe(12); await s.request("child_19", { priority: "hover" }); expect(s.diagnostics().queued).toBe(12);
    s.setFullAgentActive(false); await s.whenSettled(); expect(prepare).toHaveBeenCalledTimes(8);
    expect(prepare.mock.calls[0]![0].context.targetNodeId).toBe("child_19");
    for (let i = 0; i < 18; i++) await s.request(`child_${i}`);
    await s.whenSettled(); expect(prepare).toHaveBeenCalledTimes(8);
    await s.retry("child_18"); await s.whenSettled(); expect(prepare).toHaveBeenCalledTimes(9); expect(s.diagnostics().speculativeAttempts).toBe(8);
  });

  it("prewarms selected plus at most six visible targets and only six immediate children after an add", async () => {
    const w = workspace(10);
    w.project.graph.nodes.push({ ...w.project.graph.nodes[1]!, id: "grandchild", name: "Grandchild" });
    w.project.graph.edges.push({ id: "grandchild_edge", sourceNodeId: "child_0", targetNodeId: "grandchild", relation: "contextual_influence", aiGenerated: false });
    const prepare = vi.fn(async ({ context, execution: exec }) => proposal(context, exec)), s = create({ prepare });
    await s.setWorkspace(w); s.setFullAgentActive(true);
    await s.prewarm(fixtureTarget, Array.from({ length: 10 }, (_, i) => `child_${i}`)); expect(s.diagnostics().queued).toBe(7);
    s.setFullAgentActive(false); await s.whenSettled(); expect(prepare).toHaveBeenCalledTimes(7);
    const other = create({ prepare }); await other.setWorkspace({ ...w, workspaceId: `${w.workspaceId}_children` });
    await other.prepareImmediateChildren(w.project.rootNodeId); await other.whenSettled();
    // Independent context hashes can resolve in a different order; the direct
    // child set and its cap are the guarantee for equal-priority preparation.
    expect(prepare.mock.calls.slice(7).map(call => call[0].context.targetNodeId).sort()).toEqual(["child_1", "child_2", "child_3", "child_4", "child_5", fixtureTarget].sort());
    expect(prepare.mock.calls.some(call => call[0].context.targetNodeId === "grandchild")).toBe(false);
  });

  it("pauses all nonexplicit queued work including old hovers while hidden, and yields to a full agent", async () => {
    let hidden = true, notify = () => {};
    const visibility = { isHidden: () => hidden, subscribe: (listener: () => void) => { notify = listener; return () => {}; } };
    const w = workspace(1), prepare = vi.fn(async ({ context, execution: exec }) => proposal(context, exec)), s = create({ prepare, visibility });
    await s.setWorkspace(w); await s.request(fixtureTarget); await s.request("child_0", { priority: "visible" }); await s.whenSettled(); expect(prepare).not.toHaveBeenCalled();
    hidden = false; s.setFullAgentActive(true); notify(); await s.whenSettled(); expect(prepare).not.toHaveBeenCalled();
    s.setFullAgentActive(false); await s.whenSettled(); expect(prepare).toHaveBeenCalledTimes(2);
    hidden = true; await s.retry(fixtureTarget); await s.whenSettled(); expect(prepare).toHaveBeenCalledTimes(3);
  });

  it("shares context/fingerprint work across hover and numeric/layout/scenario updates without another model request", async () => {
    const w = workspace(), fingerprint = vi.fn(fingerprintKpiProject), buildContext = vi.fn(buildKpiSuggestionContext);
    const prepare = vi.fn(async ({ context, execution: exec }) => proposal(context, exec)), s = create({ prepare, fingerprint, buildContext });
    await s.setWorkspace({ ...w, semanticGeneration: "semantics_1" }); await s.request(fixtureTarget); await s.whenSettled();
    for (let i = 0; i < 15; i++) await s.request(fixtureTarget);
    const numeric = structuredClone(w); numeric.project.graph.nodes[0]!.baselineValue = 0; numeric.project.graph.nodes[0]!.position = { x: 100, y: 100 }; numeric.project.scenarios[0]!.overrides[0]!.value = 0;
    await s.setWorkspace({ ...numeric, semanticGeneration: "semantics_1" }); await s.request(fixtureTarget); await s.whenSettled();
    expect(fingerprint).toHaveBeenCalledTimes(1); expect(buildContext).toHaveBeenCalledTimes(1); expect(buildContext.mock.calls[0]![1].graphFingerprint).toMatch(/^sha256:/);
    expect(prepare).toHaveBeenCalledTimes(1);
    numeric.project.businessContext = "Different QA business boundary.";
    await s.setWorkspace({ ...numeric, semanticGeneration: "semantics_2" }); await s.request(fixtureTarget); await s.whenSettled();
    expect(fingerprint).toHaveBeenCalledTimes(2); expect(prepare).toHaveBeenCalledTimes(2);
  });

  it("does not spend model work when a new numeric snapshot hashes to the same semantic identity", async () => {
    const w = workspace(), prepare = vi.fn(async ({ context, execution: exec }) => proposal(context, exec)), s = create({ prepare });
    await s.setWorkspace(w); await s.request(fixtureTarget); await s.whenSettled();
    const numeric = structuredClone(w); numeric.project.graph.nodes[0]!.baselineValue = 1;
    await s.setWorkspace(numeric); await s.request(fixtureTarget); await s.whenSettled(); expect(prepare).toHaveBeenCalledTimes(1);
  });

  it("uses validated warm memory/reloaded cache and explicit local bindings without invoking transport", async () => {
    const w = workspace(), prepare = vi.fn(async () => undefined), cache = new SmartKpiCache({ storage: null, now: () => now });
    const context = await buildKpiSuggestionContext(w.project, { workspaceId: w.workspaceId, vdtId: w.vdtId, targetNodeId: fixtureTarget, period: w.period });
    await cache.put({ context, execution }, proposal(context));
    const s = create({ cache, prepare }, false); await s.setWorkspace(w); await s.request(fixtureTarget); expect(s.getSnapshot(fixtureTarget).state).toMatchObject({ status: "ready", source: "cache" });
    const withoutExecution = { ...w }; delete withoutExecution.execution;
    const recipe = create({ prepare, library: local }, false); await recipe.setWorkspace({ ...withoutExecution, workspaceId: `${w.workspaceId}_recipe` });
    await recipe.request(fixtureTarget); expect(recipe.getSnapshot(fixtureTarget).state).toMatchObject({ status: "ready", source: "library" }); expect(prepare).not.toHaveBeenCalled();
  });

  it("holds the lane until terminal cancellation acknowledgement and rejects stale project completion", async () => {
    const w = workspace(), transport = controlled(), s = create({ prepare: transport.prepare }); await s.setWorkspace(w); await s.request(fixtureTarget); await tick();
    const replacement = structuredClone(w); replacement.project.id = "replacement_project";
    await s.setWorkspace(replacement); expect(transport.calls[0]!.signal.aborted).toBe(true);
    await s.request(fixtureTarget); await tick(); expect(transport.calls).toHaveLength(1);
    transport.resolve(0); await tick(); expect(transport.calls).toHaveLength(2); expect(s.getSnapshot(fixtureTarget).canApply).toBe(false);
    transport.resolve(1); await s.whenSettled(); expect(s.getSnapshot(fixtureTarget).state).toMatchObject({ status: "ready", proposal: { proposalId: "proposal_1" } });
    expect(s.diagnostics().stale).toBe(1); expect(transport.maxConcurrent()).toBe(1);
  });

  it("rejects out-of-order project-context initialization instead of reviving an older project", async () => {
    const first = workspace(), second = { ...first, project: { ...first.project, id: "newer_project" } };
    const oldHash = await fingerprintKpiProject(first.project), newHash = await fingerprintKpiProject(second.project);
    const oldGate = deferred<string>(), newGate = deferred<string>(), prepare = vi.fn(async ({ context, execution: exec }) => proposal(context, exec));
    const s = create({ prepare, fingerprint: p => p.id === first.project.id ? oldGate.promise : newGate.promise });
    const initializeOld = s.setWorkspace(first), initializeNew = s.setWorkspace(second); newGate.resolve(newHash); await initializeNew;
    await s.request(fixtureTarget); await s.whenSettled(); oldGate.resolve(oldHash); await initializeOld;
    await s.request(fixtureTarget); await s.whenSettled(); expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls[0]![0].context.projectId).toBe("newer_project"); expect(s.getSnapshot(fixtureTarget).canApply).toBe(true);
  });

  it("cancels deleted targets, and stale outputs never enter the ready cache", async () => {
    const w = workspace(2), transport = controlled(), cache = new SmartKpiCache({ storage: null, now: () => now }), s = create({ cache, prepare: transport.prepare });
    await s.setWorkspace(w); await s.request("child_0"); await tick(); const old = transport.calls[0]!;
    const changed = structuredClone(w); changed.project.graph.nodes = changed.project.graph.nodes.filter(n => n.id !== "child_0"); changed.project.graph.edges = changed.project.graph.edges.filter(e => e.targetNodeId !== "child_0");
    await s.setWorkspace(changed); await s.request("child_1"); expect(old.signal.aborted).toBe(true);
    transport.resolve(0); await tick(); expect(cache.peek({ context: old.context, execution })).toBeUndefined();
    await vi.waitFor(() => expect(transport.calls).toHaveLength(2));
    transport.resolve(1); await s.whenSettled(); expect(s.getSnapshot("child_0").state.status).toBe("stale"); expect(s.getSnapshot("child_1").canApply).toBe(true);
  });

  it("waits for semantic typing to settle before speculative preparation, with explicit Retry immediately available", async () => {
    const w = workspace(), prepare = vi.fn(async ({ context, execution: exec }) => proposal(context, exec)), s = create({ prepare });
    await s.setWorkspace(w);
    vi.useFakeTimers();
    for (let index = 0; index < 20; index++) {
      const edited = structuredClone(w); edited.project.graph.nodes[1]!.description = "Sales definition ".repeat(index + 1);
      await s.setWorkspace(edited); await s.request(fixtureTarget, { priority: "selected" }); await s.request(fixtureTarget, { priority: "hover" });
      await vi.advanceTimersByTimeAsync(50);
      expect(prepare).not.toHaveBeenCalled();
    }
    await vi.advanceTimersByTimeAsync(SMART_KPI_SCHEDULER_LIMITS.backgroundGraceMs); await tick();
    expect(prepare).toHaveBeenCalledTimes(1);
    const edited = structuredClone(w); edited.project.graph.nodes[1]!.description = "A final edited definition";
    await s.setWorkspace(edited); await s.retry(fixtureTarget); await tick();
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it("quarantines unknown cleanup across disposal/recreation and ignores retry/cooldown until host confirmation", async () => {
    const w = workspace(), transport = controlled(), old = create({ prepare: transport.prepare }); await old.setWorkspace(w); await old.request(fixtureTarget); await tick(); old.dispose();
    const fresh = create({ prepare: transport.prepare }); await fresh.setWorkspace(w); await fresh.request(fixtureTarget); await tick(); expect(transport.calls).toHaveLength(1);
    transport.calls[0]!.result.reject(Object.assign(new Error("unknown child cleanup"), { code: "CLEANUP_UNCONFIRMED" })); await tick();
    expect(fresh.diagnostics().blocked).toBe(true); expect(fresh.getSnapshot(fixtureTarget).state.status).toBe("blocked");
    await fresh.retry(fixtureTarget); await tick(); expect(transport.calls).toHaveLength(1);
    confirmSmartKpiTerminalCleanup({ workspaceId: w.workspaceId, execution, terminalCleanupConfirmedByHost: true });
    await fresh.retry(fixtureTarget); await tick(); expect(transport.calls).toHaveLength(2);
    transport.resolve(1); await fresh.whenSettled(); expect(fresh.getSnapshot(fixtureTarget).canApply).toBe(true);
  });

  it("permits an actual explicit execution replacement while keeping the unresolved old execution quarantined", async () => {
    const w = workspace(), transport = controlled(), s = create({ prepare: transport.prepare }); await s.setWorkspace(w); await s.request(fixtureTarget); await tick();
    transport.calls[0]!.result.reject(Object.assign(new Error("unknown cleanup"), { code: "CLEANUP_UNCONFIRMED" })); await s.whenSettled();
    await s.setWorkspace({ ...w, execution: { ...execution, backendId: "replacement_backend" } }); await s.request(fixtureTarget); await tick(); expect(transport.calls).toHaveLength(2);
    transport.resolve(1); await s.whenSettled(); await s.setWorkspace(w); await s.request(fixtureTarget); expect(s.getSnapshot(fixtureTarget).state.status).toBe("blocked");
    confirmSmartKpiTerminalCleanup({ workspaceId: w.workspaceId, execution, terminalCleanupConfirmedByHost: true });
  });

  it("keeps frozen proposal and checked selection stable, marks context stale, and refreshes only explicitly", async () => {
    const w = workspace(), prepare = vi.fn(async ({ context, execution: exec }) => proposal(context, exec, `proposal_${prepare.mock.calls.length}`)), s = create({ prepare });
    await s.setWorkspace(w); await s.request(fixtureTarget); await s.whenSettled(); s.freezeDisplay(fixtureTarget);
    const selection = { groupId: "context", childKeys: ["availability"], mode: "contextual" as const }; expect(s.setSelection(fixtureTarget, selection)).toBe(true);
    await s.retry(fixtureTarget); await s.whenSettled();
    expect(s.getSnapshot(fixtureTarget)).toMatchObject({ proposal: { proposalId: "proposal_1" }, selection, refreshAvailable: true, canApply: true });
    s.refreshDisplay(fixtureTarget); expect(s.getSnapshot(fixtureTarget)).toMatchObject({ proposal: { proposalId: "proposal_2" }, refreshAvailable: false }); expect(s.getSnapshot(fixtureTarget).selection).toBeUndefined();
    const semantic = structuredClone(w); semantic.project.graph.nodes[0]!.name = "Different semantic metric"; await s.setWorkspace(semantic);
    expect(s.getSnapshot(fixtureTarget)).toMatchObject({ stale: true, canApply: false, proposal: { proposalId: "proposal_2" } }); expect(s.setSelection(fixtureTarget, selection)).toBe(false);
    await s.request(fixtureTarget); await s.whenSettled(); expect(s.getSnapshot(fixtureTarget).stale).toBe(true);
    s.refreshDisplay(fixtureTarget); expect(s.getSnapshot(fixtureTarget)).toMatchObject({ stale: false, canApply: true, proposal: { proposalId: "proposal_3" } });
  });

  it("disables a frozen ready list after TTL expiry or controller disposal", async () => {
    let clock = now; const w = workspace(), s = create({ now: () => clock, prepare: async ({ context, execution: exec }) => proposal(context, exec) });
    await s.setWorkspace(w); await s.request(fixtureTarget); await s.whenSettled(); s.freezeDisplay(fixtureTarget);
    clock += 86400_000; expect(s.getSnapshot(fixtureTarget)).toMatchObject({ stale: true, canApply: false });
    const other = create({ prepare: async ({ context, execution: exec }) => proposal(context, exec) }); await other.setWorkspace(w);
    await other.request(fixtureTarget); await other.whenSettled(); expect(other.getSnapshot(fixtureTarget).canApply).toBe(true);
    other.dispose(); expect(other.getSnapshot(fixtureTarget).canApply).toBe(false);
  });

  it.each(["scope", "dispose"])("rejects an asynchronously delayed local cache hit after %s change", async change => {
    const w = workspace(), gate = deferred<boolean>(), cache = new SmartKpiCache({ storage: null, now: () => now });
    vi.spyOn(cache, "put").mockImplementationOnce(async () => gate.promise);
    const s = create({ cache, prepare: async () => undefined, library: local }); await s.setWorkspace(w);
    const request = s.request(fixtureTarget); await tick();
    if (change === "scope") { const changed = structuredClone(w); changed.project.id = "replacement"; await s.setWorkspace(changed); }
    else s.dispose();
    gate.resolve(true); await request; expect(s.getSnapshot(fixtureTarget).canApply).toBe(false); expect(s.getSnapshot(fixtureTarget).state.status).not.toBe("ready");
  });

  it("cancels only the requested foreground target and holds the lane until cleanup", async () => {
    const w = workspace();
    const attempts: { signal: AbortSignal; foreground?: boolean }[] = [];
    let release = () => {};
    const s = create({ prepare: async input => {
      attempts.push(input);
      if (attempts.length === 1) await new Promise<void>(resolve => { release = resolve; });
      return undefined;
    } }, false);
    await s.setWorkspace(w);
    await s.request(fixtureTarget);
    await s.retry(fixtureTarget, AbortSignal.abort());
    expect(attempts).toHaveLength(0);
    await s.retry(fixtureTarget); await tick();
    expect(attempts[0]?.foreground).toBe(true);
    s.cancelForeground("other");
    expect(attempts[0]?.signal.aborted).toBe(false);
    s.cancelForeground(fixtureTarget);
    expect(attempts[0]?.signal.aborted).toBe(true);
    expect(s.getSnapshot(fixtureTarget).state.status).toBe("idle");
    await s.retry(fixtureTarget); await tick();
    expect(attempts).toHaveLength(1);
    release(); await s.whenSettled();
    expect(attempts).toHaveLength(2);
    expect(s.getSnapshot(fixtureTarget).state.status).toBe("empty");
  });

  it("exposes honest timeout/empty/unavailable/failed states and only explicit retry spends another attempt", async () => {
    let clock = now; const w = workspace(), prepare = vi.fn(async () => { throw Object.assign(new Error("transport timeout after cleanup"), { code: "TIMEOUT" }); });
    const s = create({ cache: new SmartKpiCache({ storage: null, now: () => clock }), now: () => clock, prepare }); await s.setWorkspace(w); await s.request(fixtureTarget); await s.whenSettled();
    expect(s.getSnapshot(fixtureTarget).state).toMatchObject({ status: "timeout", reason: expect.stringContaining("No KPIs were added") });
    await s.request(fixtureTarget); expect(prepare).toHaveBeenCalledTimes(1);
    clock += 30_001; await s.request(fixtureTarget); await s.whenSettled(); expect(prepare).toHaveBeenCalledTimes(1);
    await s.retry(fixtureTarget); await s.whenSettled(); expect(prepare).toHaveBeenCalledTimes(2);
    for (const [result, status] of [[undefined, "empty"], [{ status: "unavailable", reason: "Selected adapter unavailable" }, "unavailable"], [{ status: "ready", proposal: { groups: [] } }, "failed"]] as const) {
      const target = workspace(), other = create({ prepare: async () => result }); await other.setWorkspace(target); await other.request(fixtureTarget); await other.whenSettled(); expect(other.getSnapshot(fixtureTarget).state.status).toBe(status);
    }
  });

  it("keeps a genuine model-empty explanation and limitations visible through a cooldown hit", async () => {
    const w = workspace(), reason = "The measured travel speed has no defensible additional direct inputs in this supplied context.";
    const limitations = ["No road-gradient or road-condition measurements were supplied."];
    const prepare = vi.fn(async () => ({ status: "empty" as const, reason, limitations })), s = create({ prepare });
    await s.setWorkspace(w); await s.request(fixtureTarget); await s.whenSettled();
    expect(s.getSnapshot(fixtureTarget)).toMatchObject({ state: { status: "empty", reason, limitations }, canApply: false });
    limitations[0] = "mutated after preparation";
    await s.request(fixtureTarget); expect(prepare).toHaveBeenCalledTimes(1);
    expect(s.getSnapshot(fixtureTarget).state).toMatchObject({ status: "empty", reason, limitations: ["No road-gradient or road-condition measurements were supplied."] });
    await s.retry(fixtureTarget); await s.whenSettled(); expect(prepare).toHaveBeenCalledTimes(2);
  });

  it.each([
    { limitations: Array(7).fill("too many") }, { limitations: [" "] }, { limitations: ["x".repeat(301)] }, { limitations: [4] },
    { limitations: [], rawResponse: "untrusted extra field" }
  ])("rejects malformed negative metadata rather than presenting a model-empty success: %j", async metadata => {
    const w = workspace(), s = create({ prepare: async () => ({ status: "empty", reason: "No suitable child inputs.", ...metadata } as unknown as SmartKpiPreparationResult) });
    await s.setWorkspace(w); await s.request(fixtureTarget); await s.whenSettled();
    expect(s.getSnapshot(fixtureTarget).state.status).toBe("failed"); expect(s.diagnostics().failed).toBe(1);
    expect(s.getSnapshot(fixtureTarget).canApply).toBe(false);
  });

  it("stops/disposes without prematurely releasing owned running work or starting queued jobs", async () => {
    const w = workspace(2), transport = controlled(), s = create({ prepare: transport.prepare }); await s.setWorkspace(w);
    await s.request("child_0"); await s.request("child_1"); await tick(); s.stop(); expect(transport.calls[0]!.signal.aborted).toBe(true); expect(s.diagnostics().queued).toBe(0);
    transport.calls[0]!.result.reject(Object.assign(new Error("terminal cancellation"), { code: "CANCELLED" })); await s.whenSettled(); expect(transport.calls).toHaveLength(1);
    await s.retry("child_1"); await tick(); expect(transport.calls).toHaveLength(1); s.resume(); await tick(); expect(transport.calls).toHaveLength(2);
    s.dispose(); expect(transport.calls[1]!.signal.aborted).toBe(true); transport.resolve(1); await s.whenSettled(); expect(s.getSnapshot("child_1").canApply).toBe(false);
  });
});
