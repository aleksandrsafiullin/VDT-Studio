"use client";

import { editorHandoffView, type EditorHandoffAttempt } from "@/lib/editor-handoff-controller";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  buildKpiSuggestionContext, fingerprintKpiProject, kpiCanonicalJson,
  type IncomingKpiBatchInput, type IncomingKpiBatchPreview, type KpiSuggestionContext, type VdtProject
} from "@vdt-studio/vdt-core";
import { SmartKpiScheduler, type SmartKpiNodeSnapshot } from "@/lib/smart-kpi-scheduler";
import { SMART_KPI_FAILURE_REASONS } from "@/lib/smart-kpi-errors";
import type { SmartKpiPreparedSelection } from "@/lib/smart-kpi-client";
import { resolveCurrentSmartKpiSelection, smartKpiUsesApple } from "@/lib/smart-kpi-transaction";
import { getSmartKpiLibraryProposal, recordSmartKpiDecision } from "@/lib/smart-kpi-decisions";
import { resolveSmartKpiScope } from "@/lib/smart-kpi-scope";
import { loadSmartKpiSkill } from "@/lib/smart-kpi-skill";
import { smartKpiTargetIds } from "@/lib/smart-kpi-targets";
import { useApiKeyStorage } from "./api-key-storage";
import { appleRecoveryMessage } from "@/lib/apple-first-launch";
import { resolveSmartKpiSettings } from "@/lib/smart-kpi-settings";
import { resolveExecutionSettings } from "@/lib/execution-mode-resolver";
import { useVdtStudioStore } from "./vdt-store";

export interface SmartKpiActivation { targetNodeId: string; rail: HTMLElement; trigger: HTMLButtonElement; mode: "smart" | "manual"; reveal: boolean; returnFocus?: HTMLButtonElement; handoff?: EditorHandoffAttempt | undefined }
type Admission = { status: "preparing" | "ready" | "unavailable" | "blocked"; selection?: SmartKpiPreparedSelection; reason?: string };
const initialSnapshot: SmartKpiNodeSnapshot = { targetNodeId: "", state: { status: "idle" }, stale: false, refreshAvailable: false, canApply: false };
const runtimeActive = (status?: string) => ["queued", "running", "needs_user_input", "waiting_approval", "recovery_required"].includes(status ?? "");
export function smartKpiAgentIsActive(state: { isGenerating: boolean; agentRun?: { runId: string; status: string } | undefined;
  generateActivity?: { runId: string; status: string } | undefined; smartKpiFencedRunIds: readonly string[];
  agentConnectionStatus: string; agentPendingQuestions?: readonly unknown[] | undefined }): boolean {
  const detached = state.smartKpiFencedRunIds.includes(state.agentRun?.runId ?? state.generateActivity?.runId ?? "");
  return state.isGenerating || !detached && (state.agentConnectionStatus === "connecting" || Boolean(state.agentPendingQuestions?.length)
    || runtimeActive(state.agentRun?.status) || ["running", "needs_user_input", "recovery_required"].includes(state.generateActivity?.status ?? ""));
}

/** Exactly one scheduler for the active canvas owner; no provider work in cards. */
export function useSmartKpi() {
  const project = useVdtStudioStore(state => state.project);
  const targets = useMemo(() => smartKpiTargetIds({ graph: project.graph }), [project.graph]);
  const workspace = useVdtStudioStore(state => state.workspace);
  const selectedNodeId = useVdtStudioStore(state => state.selectedNodeId);
  const executionSettings = useVdtStudioStore(state => state.executionSettings);
  const appleLaunch = useVdtStudioStore(state => state.appleFirstLaunch);
  const applePreview = useVdtStudioStore(state => state.appleNativePreview?.settings === state.executionSettings
    ? state.appleNativePreview.binding : undefined);
  const usesApple = useVdtStudioStore(smartKpiUsesApple);
  const runnerPairingToken = useVdtStudioStore(state => state.runnerPairingToken);
  const personalisation = useVdtStudioStore(state => state.personalisation);
  const skillState = useVdtStudioStore(state => state.smartKpiSkill);
  const apiKeyStorageStatus = useApiKeyStorage(state => state.status);
  const fullAgentActive = useVdtStudioStore(smartKpiAgentIsActive);
  const mutation = useVdtStudioStore(state => state.smartKpiMutation);
  const mutationBusy = ["applying", "undoing", "reconciling"].includes(mutation.status);
  const mutationBusyRef = useRef(mutationBusy); mutationBusyRef.current = mutationBusy;
  const mutationBlockedReason = useVdtStudioStore(state => state.smartKpiBlockedReason);
  const scope = useMemo(() => resolveSmartKpiScope({ project, workspace, personalisation, smartKpiSkill: skillState }), [project, workspace, personalisation, skillState]);
  // A restored Undo has no suggestion context or target node. Identify it by
  // the journal and its owning canvas, even when no suggestions panel is open.
  const undoRecovery = useVdtStudioStore(state => {
    const status = state.smartKpiMutation.status;
    if (status !== "reconciling" && status !== "conflict") return undefined;
    const operation = status === "conflict" ? state.smartKpiConflictOperation : state.smartKpiOperation;
    return operation?.kind === "undo" && operation.phase === "committing" && operation.workspaceId === scope.workspaceId
      && operation.vdtId === scope.vdtId && operation.projectId === project.id ? status : undefined;
  });
  const guidanceReady = !scope.vdtId || Boolean(scope.selectedSkill);
  const guidanceReadyRef = useRef(guidanceReady); guidanceReadyRef.current = guidanceReady;
  const [skillRevision, refreshSkill] = useReducer(value => value + 1, 0);
  const rootName = project.graph.nodes.find(node => node.id === project.rootNodeId)?.name ?? project.name;
  useEffect(() => {
    const projectId = workspace.activeProjectId, vdtId = workspace.activeVdtId;
    if (!projectId || !vdtId) return;
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const previous = useVdtStudioStore.getState().smartKpiSkill;
    if (previous?.workspaceId !== projectId || previous.vdtId !== vdtId)
      useVdtStudioStore.setState({ smartKpiSkill: { workspaceId: projectId, vdtId, status: "loading" } });

    const refresh = () => {
      clearTimeout(timer);
      if (request) return;
      request = new AbortController();
      const { signal } = request;
      void loadSmartKpiSkill(projectId, vdtId, rootName, signal).then(skill => {
        if (signal.aborted) return;
        const before = useVdtStudioStore.getState().smartKpiSkill;
        if (before?.status === "ready" && before.workspaceId === projectId && before.vdtId === vdtId && kpiCanonicalJson(before.skill) === kpiCanonicalJson(skill)) return;
        useVdtStudioStore.setState({ smartKpiSkill: { workspaceId: projectId, vdtId, status: "ready", skill } });
      }).catch(error => {
        if (!signal.aborted) useVdtStudioStore.setState({ smartKpiSkill: { workspaceId: projectId, vdtId, status: "unavailable", reason: error instanceof Error ? error.message : "Choose a current skill in Context." } });
      }).finally(() => {
        if (signal.aborted) return;
        request = undefined;
        timer = setTimeout(poll, 10_000);
      });
    };

    function poll() {
      if (document.visibilityState === "hidden") timer = setTimeout(poll, 10_000);
      else refresh();
    }
    window.addEventListener("vdt:skills-changed", refreshSkill);
    window.addEventListener("focus", refresh);
    refresh();
    return () => {
      request?.abort();
      clearTimeout(timer);
      window.removeEventListener("vdt:skills-changed", refreshSkill);
      window.removeEventListener("focus", refresh);
    };
  }, [workspace.activeProjectId, workspace.activeVdtId, rootName, skillRevision]);
  const scopeKey = useMemo(() => kpiCanonicalJson(scope), [scope]);
  const ownerKey = kpiCanonicalJson([scope.workspaceId, scope.vdtId, project.id]);
  const [admission, setAdmission] = useState<Admission>({ status: "preparing" });
  const admissionRef = useRef(admission); admissionRef.current = admission;
  const [active, setActive] = useState<SmartKpiActivation | null>(null);
  const activeRef = useRef(active); activeRef.current = active;
  const applyingHandoff = useRef<EditorHandoffAttempt | undefined>(undefined);
  const pendingHandoffCommit = useRef<{
    attempt: EditorHandoffAttempt;
    operationId: string;
    targetNodeId: string;
  } | undefined>(undefined);
  const [feedback, setFeedback] = useState<string>();
  const [currentContext, setCurrentContext] = useState<KpiSuggestionContext>();
  const [contextPending, setContextPending] = useState(false);
  const [contextError, setContextError] = useState<string>();
  const [contextRevision, refreshContext] = useReducer(value => value + 1, 0);
  const [replaying, setReplaying] = useState(false);
  const replayingRef = useRef(false);
  const [metadataRetry, retryMetadata] = useReducer(value => value + 1, 0);
  const [, update] = useReducer(value => value + 1, 0);
  const scheduler = useRef<SmartKpiScheduler | undefined>(undefined);
  const contexts = useRef(new Map<string, KpiSuggestionContext>());
  const fingerprints = useRef(new WeakMap<VdtProject, Promise<string>>());
  const visible = useRef<string[]>([]);
  const closed = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const railInside = useRef(false), panelInside = useRef(false);
  const dismissedHover = useRef<{ targetNodeId: string; rect: DOMRect } | undefined>(undefined);
  const restoringFocus = useRef(false), focusFrame = useRef<number | undefined>(undefined);
  const previousProject = useRef<VdtProject | undefined>(undefined);
  const requestedPreparation = useRef<{ targetNodeId: string; ownerKey: string } | undefined>(undefined);
  const foregroundPreparation = useRef<{ target: string; controller: AbortController } | undefined>(undefined);
  const ownerRef = useRef(ownerKey); ownerRef.current = ownerKey;

  const cancelClose = useCallback(() => { if (closed.current) clearTimeout(closed.current); closed.current = undefined; }, []);
  const cancelPreparation = useCallback(() => {
    requestedPreparation.current = undefined;
    const pending = foregroundPreparation.current;
    if (!pending) return;
    foregroundPreparation.current = undefined;
    pending.controller.abort();
    scheduler.current?.cancelForeground(pending.target);
  }, []);
  const close = useCallback((restoreFocus = false) => {
    cancelClose();
    cancelPreparation();
    const current = activeRef.current;
    if (!current) return;
    if (current.handoff !== applyingHandoff.current) current.handoff?.cancel();
    if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current);
    if (restoreFocus) dismissedHover.current = { targetNodeId: current.targetNodeId, rect: current.rail.getBoundingClientRect() };
    if (current) scheduler.current?.releaseDisplay(current.targetNodeId);
    railInside.current = false; panelInside.current = false; activeRef.current = null; setActive(null);
    if (restoreFocus) {
      if (current.returnFocus?.isConnected) {
        current.returnFocus.focus({ preventScroll: true });
        return;
      }
      let attempts = 0;
      const restore = () => {
        const trigger = document.querySelector<HTMLButtonElement>(`.react-flow__node[data-id="${CSS.escape(current.targetNodeId)}"] [data-smart-trigger]`);
        if (trigger?.isConnected && !trigger.disabled && getComputedStyle(trigger).visibility !== "hidden") {
          restoringFocus.current = true; trigger.focus({ preventScroll: true });
          if (document.activeElement === trigger) { queueMicrotask(() => { restoringFocus.current = false; }); focusFrame.current = undefined; return; }
          restoringFocus.current = false;
        }
        // Controlled ReactFlow nodes can briefly await their measurements.
        if (++attempts < 30 && !activeRef.current) focusFrame.current = requestAnimationFrame(restore);
        else focusFrame.current = undefined;
      };
      focusFrame.current = requestAnimationFrame(restore);
    }
  }, [cancelClose, cancelPreparation]);
  useEffect(() => {
    const moved = (event: PointerEvent) => {
      const dismissed = dismissedHover.current;
      if (dismissed && (event.clientX < dismissed.rect.left || event.clientX > dismissed.rect.right || event.clientY < dismissed.rect.top || event.clientY > dismissed.rect.bottom)) dismissedHover.current = undefined;
    };
    document.addEventListener("pointermove", moved, true);
    return () => document.removeEventListener("pointermove", moved, true);
  }, []);
  const scheduleClose = useCallback(() => {
    cancelClose();
    // Canvas previews stay available while the user explores or pans the tree.
    // Outside click, Escape, Close or another activation dismisses them.
    if (mutationBusyRef.current || activeRef.current?.mode === "smart") return;
    closed.current = setTimeout(() => {
      closed.current = undefined;
      if (mutationBusyRef.current) return;
      const current = activeRef.current, focused = document.activeElement;
      const inRail = !!(current && focused && current.rail.contains(focused));
      const inPanel = focused instanceof Element && !!focused.closest('[data-testid="smart-kpi-panel"]');
      if (!railInside.current && !panelInside.current && !inRail && !inPanel) close();
    }, 200);
  }, [cancelClose, close]);
  useEffect(() => { if (mutationBusy) cancelClose(); }, [mutationBusy, cancelClose]);

  // Settings metadata admission is separate from model preparation and hover.
  const smartProvider = resolveExecutionSettings(resolveSmartKpiSettings(executionSettings)).providerId;
  const credentialStatus = usesApple || smartProvider === "local_runner" ? "local" : apiKeyStorageStatus;
  // A click pending metadata checks cannot authorise a different provider.
  useEffect(() => { cancelPreparation(); }, [executionSettings, runnerPairingToken, usesApple, applePreview, cancelPreparation]);
  useEffect(() => {
    const controller = new AbortController();
    setAdmission({ status: "preparing" });
    if (credentialStatus === "saving" || credentialStatus === "loading") return;
    if (usesApple && !applePreview) {
      if (appleLaunch?.status !== "checking") setAdmission({ status: "unavailable", reason: appleRecoveryMessage(appleLaunch) });
      return;
    }
    const prepareSelection = () => resolveCurrentSmartKpiSelection(useVdtStudioStore.getState, { signal: controller.signal });
    const timer = setTimeout(() => { void prepareSelection()
      .then(selection => { if (!controller.signal.aborted) setAdmission({ status: "ready", selection }); })
      .catch(error => { if (!controller.signal.aborted) setAdmission({ status: error?.code === "CLEANUP_UNCONFIRMED" ? "blocked" : "unavailable",
        reason: error?.code === "CLEANUP_UNCONFIRMED" ? "The host must confirm previous process cleanup before preparing more suggestions."
          : error?.code === "REASONING_UNSUPPORTED" ? "This model cannot use the selected Suggested KPI reasoning setting. Choose another model or explicitly select Provider default in Execution mode."
          : error?.code === "CREDENTIAL_IDENTITY_UNVERIFIED" ? "This host cannot verify the CLI credential source. Recheck the CLI sign-in or choose another connection."
          : SMART_KPI_FAILURE_REASONS[error?.code] ?? "Choose a supported execution backend and model in Execution mode to prepare this KPI." }); }); }, 150);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [executionSettings, runnerPairingToken, metadataRetry, credentialStatus, usesApple, applePreview, appleLaunch]);

  useEffect(() => {
    const instance = new SmartKpiScheduler({
      library: getSmartKpiLibraryProposal,
      prepare: async input => {
        const selected = admissionRef.current.selection;
        if (!selected || !guidanceReadyRef.current) throw Object.assign(new Error("Selected execution or modelling skill is not admitted."), { code: "SUGGESTIONS_UNAVAILABLE" });
        const proposal = await selected.prepare(input);
        if (proposal && !("status" in proposal)) { try { recordSmartKpiDecision(input.context, proposal); } catch { /* Rebuildable Library metadata cannot invalidate a valid preparation. */ } }
        return proposal;
      },
      fingerprint: currentProject => {
        let fingerprint = fingerprints.current.get(currentProject);
        if (!fingerprint) { fingerprint = fingerprintKpiProject(currentProject); fingerprints.current.set(currentProject, fingerprint); }
        return fingerprint;
      },
      buildContext: async (currentProject, options) => {
        const context = await buildKpiSuggestionContext(currentProject, options);
        contexts.current.set(context.contextHash, context);
        while (contexts.current.size > 64) contexts.current.delete(contexts.current.keys().next().value!);
        return context;
      }
    });
    scheduler.current = instance;
    const unsubscribe = instance.subscribe(update);
    update();
    return () => {
      unsubscribe(); instance.dispose(); if (scheduler.current === instance) scheduler.current = undefined;
      if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current);
      cancelClose(); previousProject.current = undefined; contexts.current.clear();
    };
  }, [scope.workspaceId, cancelClose]);

  const executionKey = admission.selection ? kpiCanonicalJson(admission.selection.execution) : "";
  useEffect(() => { requestedPreparation.current = undefined; setFeedback(undefined); close(); }, [scope.workspaceId, scope.vdtId, project.id, close]);
  useEffect(() => { if (active?.mode === "smart" && !targets.has(active.targetNodeId)) close(); }, [active, targets, close]);
  useEffect(() => {
    if (!active) { setCurrentContext(undefined); return; }
    let current = true;
    setContextPending(true); setContextError(undefined);
    // The local context port does not admit a provider or prepare suggestions.
    void useVdtStudioStore.getState().buildIncomingKpiContext(active.targetNodeId)
      .then((context: KpiSuggestionContext) => { if (current) setCurrentContext(context); })
      .catch((error: unknown) => { if (current) { setCurrentContext(undefined); setContextError(error instanceof Error ? error.message : "Refresh the KPI context."); } })
      .finally(() => { if (current) setContextPending(false); });
    return () => { current = false; };
  }, [active?.targetNodeId, ownerKey, project, contextRevision, scopeKey]);
  useEffect(() => {
    const instance = scheduler.current;
    if (!instance) return;
    let current = true;
    const before = previousProject.current; previousProject.current = project;
    const existing = new Set(before?.graph.nodes.map(node => node.id));
    const newIds = new Set(project.graph.nodes.filter(node => !existing.has(node.id)).map(node => node.id));
    const owningParents = [...new Set(project.graph.edges.filter(edge => newIds.has(edge.targetNodeId) && !newIds.has(edge.sourceNodeId)).map(edge => edge.sourceNodeId))];
    const newParent = before && newIds.size ? before.id !== project.id ? project.rootNodeId : owningParents.length === 1 ? owningParents[0] : project.rootNodeId : undefined;
    void instance.setWorkspace({ project, workspaceId: scope.workspaceId, vdtId: scope.vdtId, period: scope.period,
      ...(scope.selectedSkill ? { selectedSkill: scope.selectedSkill } : {}),
      ...(scope.personalisation ? { personalisation: scope.personalisation } : {}),
      ...(scope.goal ? { goal: scope.goal } : {}), ...(admission.selection && guidanceReady ? { execution: admission.selection.execution } : {}) })
      .then(async () => {
        if (!current || scope.blockedReason || !guidanceReady) return;
        const requested = requestedPreparation.current;
        if (requested && requested.ownerKey === ownerKey && admission.selection) {
          requestedPreparation.current = undefined;
          // Explicit refresh re-admits current metadata before bypassing the
          // positive/negative cache. It cannot retry with an obsolete closure.
          instance.releaseDisplay(requested.targetNodeId);
          const controller = admission.selection.ollamaForegroundMs ? new AbortController() : undefined;
          if (controller) foregroundPreparation.current = { target: requested.targetNodeId, controller };
          await instance.retry(requested.targetNodeId, controller?.signal);
          if (controller?.signal.aborted) return;
          if (!current) return;
          if (activeRef.current?.targetNodeId === requested.targetNodeId) instance.refreshDisplay(requested.targetNodeId);
          update();
        }
        const currentActive = activeRef.current;
        if (currentActive && currentActive.mode !== "manual") {
          // No checked list exists yet. A metadata/cold-context transition may
          // replace an empty status; only a displayed proposal stays frozen.
          if (!instance.getSnapshot(currentActive.targetNodeId).proposal) instance.releaseDisplay(currentActive.targetNodeId);
          await instance.request(currentActive.targetNodeId, { priority: "hover" });
          if (!current) return;
          if (activeRef.current === currentActive) instance.freezeDisplay(currentActive.targetNodeId);
        }
        await instance.prewarm(useVdtStudioStore.getState().selectedNodeId || null, visible.current);
        if (newParent) await instance.prepareImmediateChildren(newParent);
        update();
      }).catch(() => { if (current) setFeedback("The KPI context could not be prepared. Refresh the workspace and try again."); });
    return () => { current = false; };
  }, [project, scopeKey, executionKey, scope.workspaceId, guidanceReady]); // Semantic work is shared here, never on mouse movement.

  useEffect(() => { scheduler.current?.setFullAgentActive(fullAgentActive); }, [fullAgentActive, scope.workspaceId]);
  useEffect(() => {
    if (!scope.blockedReason && guidanceReady) void scheduler.current?.prewarm(selectedNodeId || null, visible.current);
  }, [selectedNodeId, scope.blockedReason, guidanceReady]);
  useEffect(() => {
    if (!active) return;
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || active.rail.contains(target) || target instanceof Element && target.closest('[data-testid="smart-kpi-panel"], [data-smart-kpi-bridge]')) return;
      close();
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); close(true); } };
    document.addEventListener("pointerdown", outside, true); document.addEventListener("keydown", escape, true);
    return () => { document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", escape, true); };
  }, [active, close]);

  const activate = useCallback((targetNodeId: string, rail: HTMLElement, trigger: HTMLButtonElement, source: "pointer" | "focus" | "click" | "manual" = "pointer", returnFocus?: HTMLButtonElement, handoff?: EditorHandoffAttempt) => {
    if (source !== "manual" && !smartKpiTargetIds(useVdtStudioStore.getState().project).has(targetNodeId)) return;
    if (source === "focus" && restoringFocus.current || source === "pointer" && dismissedHover.current?.targetNodeId === targetNodeId) return;
    // Moving the camera can carry another rail under the pointer. An open
    // draft changes target only through an intentional click/keyboard action.
    if (source === "pointer" && activeRef.current && activeRef.current.targetNodeId !== targetNodeId) return;
    dismissedHover.current = undefined;
    if (focusFrame.current !== undefined) { cancelAnimationFrame(focusFrame.current); focusFrame.current = undefined; }
    cancelClose(); if (source === "pointer") railInside.current = true;
    // The bulb stops propagation to the canvas. Keep the inspector and the
    // chat on the clicked KPI even when hover has already opened its preview.
    if (source === "click" && !returnFocus) useVdtStudioStore.getState().selectNode(targetNodeId);
    const old = activeRef.current;
    if (old?.targetNodeId === targetNodeId && old.rail === rail && source !== "manual" && (source !== "click" || old.mode === "smart")) {
      if (source !== "pointer" && (!old.reveal || returnFocus)) { if (handoff) old.handoff?.cancel(); const next = { ...old, reveal: true, ...(returnFocus ? { returnFocus } : {}), ...(handoff ? { handoff } : {}) }; activeRef.current = next; setActive(next); }
      return;
    }
    if (old) {
      cancelPreparation();
      scheduler.current?.releaseDisplay(old.targetNodeId);
      if (old.handoff !== applyingHandoff.current) old.handoff?.cancel();
    }
    const next: SmartKpiActivation = { targetNodeId, rail, trigger, mode: source === "manual" ? "manual" : "smart", reveal: source !== "pointer", ...(returnFocus ? { returnFocus } : {}), ...(handoff ? { handoff } : {}) };
    activeRef.current = next; setActive(next); setFeedback(undefined);
    const instance = scheduler.current;
    if (instance?.getSnapshot(targetNodeId).proposal) instance.freezeDisplay(targetNodeId); else instance?.releaseDisplay(targetNodeId);
    if (source !== "manual" && !resolveSmartKpiScope(useVdtStudioStore.getState()).blockedReason) void instance?.request(targetNodeId, { priority: "hover" }).then(() => {
      if (activeRef.current === next) { instance.freezeDisplay(targetNodeId); update(); }
    });
  }, [cancelClose, cancelPreparation]);
  const activateManual = useCallback((targetNodeId: string, rail: HTMLElement, trigger: HTMLButtonElement) => activate(targetNodeId, rail, trigger, "manual"), [activate]);
  const openReview = useCallback((targetNodeId: string, rail: HTMLElement, trigger: HTMLButtonElement, returnFocus: HTMLButtonElement, handoff?: EditorHandoffAttempt) => {
    activate(targetNodeId, rail, trigger, "click", returnFocus, handoff);
  }, [activate]);
  const leaveRail = useCallback(() => { railInside.current = false; scheduleClose(); }, [scheduleClose]);
  const enterPanel = useCallback(() => { panelInside.current = true; cancelClose(); }, [cancelClose]);
  const leavePanel = useCallback(() => { panelInside.current = false; scheduleClose(); }, [scheduleClose]);
  const prewarmVisible = useCallback((ids: string[]) => {
    visible.current = ids.slice(0, 6);
    const state = useVdtStudioStore.getState();
    if (!resolveSmartKpiScope(state).blockedReason) void scheduler.current?.prewarm(state.selectedNodeId || null, visible.current);
  }, []);
  const refresh = useCallback(() => {
    const current = activeRef.current;
    if (!current || !scheduler.current) return;
    if (current.mode === "smart") useVdtStudioStore.getState().selectNode(current.targetNodeId);
    requestedPreparation.current = { targetNodeId: current.targetNodeId, ownerKey: ownerRef.current };
    setFeedback(undefined);
    refreshSkill();
    retryMetadata();
  }, []);
  const retry = refresh;
  const preview = useCallback((input: IncomingKpiBatchInput): Promise<IncomingKpiBatchPreview> => useVdtStudioStore.getState().previewIncomingKpiBatch(input), []);
  const apply = useCallback(async (input: IncomingKpiBatchInput) => {
    const current = activeRef.current, state = useVdtStudioStore.getState();
    if (!current || input.draft.targetNodeId !== current.targetNodeId || state.smartKpiBlockedReason || resolveSmartKpiScope(state).blockedReason) return;
    if (current.mode === "smart" && !smartKpiTargetIds(state.project).has(current.targetNodeId)) return;
    const owner = ownerRef.current;
    const before = editorHandoffView(state);
    const handoff = current.handoff;
    if (handoff && !handoff.matchesOrigin(before)) {
      handoff.cancel();
      setFeedback("The draft changed. Reopen Suggested KPIs from the current VDT.");
      return;
    }
    applyingHandoff.current = handoff;
    let result;
    try {
      result = await (handoff ? state.applySmartKpiSuggestion(input, handoff) : state.applySmartKpiSuggestion(input));
    } finally {
      applyingHandoff.current = undefined;
    }
    const after = useVdtStudioStore.getState();
    if (result.ok) {
      pendingHandoffCommit.current = undefined;
      handoff?.complete(before, editorHandoffView(after), { kind: "smart", nodeId: result.targetNodeId, durability: result.durability });
    } else if (handoff && after.smartKpiOperation?.kind === "add" && after.smartKpiOperation.context?.targetNodeId === current.targetNodeId) {
      pendingHandoffCommit.current = { attempt: handoff, operationId: after.smartKpiOperation.id, targetNodeId: current.targetNodeId };
    } else if (activeRef.current?.handoff !== handoff) handoff?.cancel();
    if (result.code === "STALE_EXECUTION" && ownerRef.current === owner) retryMetadata();
    if (result.code === "STALE_SKILL" && ownerRef.current === owner) refreshSkill();
    if (activeRef.current?.targetNodeId === current.targetNodeId && ownerRef.current === owner) setFeedback(result.ok ? result.addedNodeIds.length
      ? `${result.addedNodeIds.length} KPI${result.addedNodeIds.length === 1 ? "" : "s"} added${result.durability === "draft" ? " to this draft" : " and saved"}.`
      : `KPI values updated${result.durability === "draft" ? " in this draft" : " and saved"}.`
      : result.reason ?? "The KPI could not be added. Review the status and try again.");
    return result;
  }, []);
  const undo = useCallback(async () => {
    const owner = ownerRef.current, target = activeRef.current?.targetNodeId;
    const ok = await useVdtStudioStore.getState().undoSmartKpiSuggestion();
    const mutation = useVdtStudioStore.getState().smartKpiMutation;
    if (ownerRef.current === owner && activeRef.current?.targetNodeId === target) {
      if (ok) setFeedback("Smart addition undone.");
      else if (target && mutation.targetNodeId === target) setFeedback(mutation.message ?? "Undo could not be completed.");
    }
  }, []);
  const reconcile = useCallback(async () => {
    if (replayingRef.current) return;
    const owner = ownerRef.current, target = activeRef.current?.targetNodeId;
    const state = useVdtStudioStore.getState();
    const before = editorHandoffView(state);
    const pending = pendingHandoffCommit.current;
    const handoff = pending && state.smartKpiOperation?.id === pending.operationId ? pending.attempt : undefined;
    applyingHandoff.current = handoff;
    replayingRef.current = true; setReplaying(true); setFeedback(undefined);
    try {
      const ok = await state.reconcilePendingSmartKpiCommit();
      const next = useVdtStudioStore.getState();
      const mutation = next.smartKpiMutation;
      if (ok && pending && handoff && mutation.targetNodeId === pending.targetNodeId) {
        handoff.complete(before, editorHandoffView(next), { kind: "smart", nodeId: pending.targetNodeId, durability: "stored" });
        pendingHandoffCommit.current = undefined;
      }
      if (!ok && target && ownerRef.current === owner && activeRef.current?.targetNodeId === target && mutation.targetNodeId === target)
        setFeedback(mutation.message ?? "The save could not be reconciled. Review its status and retry.");
    }
    finally { applyingHandoff.current = undefined; replayingRef.current = false; setReplaying(false); }
  }, []);
  const snapshot = active ? scheduler.current?.getSnapshot(active.targetNodeId) ?? initialSnapshot : initialSnapshot;
  const latestContext = currentContext && currentContext.targetNodeId === active?.targetNodeId && currentContext.workspaceId === scope.workspaceId
    && currentContext.projectId === project.id && currentContext.vdtId === scope.vdtId ? currentContext : undefined;
  const context = snapshot.proposal ? contexts.current.get(snapshot.proposal.contextHash) : latestContext;
  const blockedReason = scope.blockedReason ?? mutationBlockedReason ?? (fullAgentActive ? "Finish or cancel the active agent run before adding KPIs." : undefined);
  const effectiveAdmission: Admission = guidanceReady ? admission : { status: skillState?.status === "unavailable" ? "unavailable" : "preparing", reason: skillState?.reason ?? "Loading the selected modelling skill…" };
  return { active, targets, snapshot, context, latestContext, contextPending, contextError, contextScopeKey: scopeKey, ownerKey, project, admission: effectiveAdmission, mutation, undoRecovery, blockedReason, feedback, replaying, activate, activateManual, openReview, leaveRail, enterPanel, leavePanel,
    focusPanel: cancelClose, blurPanel: scheduleClose, close, cancelPreparation, refresh, refreshContext, retry, preview, apply, undo, reconcile, prewarmVisible };
}
export type SmartKpiController = ReturnType<typeof useSmartKpi>;
