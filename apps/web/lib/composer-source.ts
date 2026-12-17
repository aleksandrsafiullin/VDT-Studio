import type { ProjectFileSource } from "./project-files-client";
import type { VdtAgentStartRequest } from "./agent-client";

export type ComposerSource = {
  projectId: string;
  vdtId: string;
  datasetId: string;
  displayName: string;
  intent: "build" | "ask";
  targetNodeId?: string;
};

// The chip belongs to one unsent message. Clearing it never detaches the
// retained project source or exposes it to a different VDT.
const listeners = new Set<() => void>();
let source: ComposerSource | undefined;
function publish(next?: ComposerSource) {
  source = next;
  for (const listener of listeners) listener();
}

export function setComposerSource(projectId: string, vdtId: string, file: ProjectFileSource, intent: ComposerSource["intent"] = "build") {
  publish({ projectId, vdtId, datasetId: file.datasetId, displayName: file.displayName, intent });
}

export function subscribeComposerSource(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function currentComposerSource(projectId?: string, vdtId?: string) {
  return source && source.projectId === projectId && source.vdtId === vdtId ? source : undefined;
}

export function changeComposerSource(current: ComposerSource, intent: ComposerSource["intent"], targetNodeId?: string) {
  if (current !== source) return;
  const { projectId, vdtId, datasetId, displayName } = current;
  publish({ projectId, vdtId, datasetId, displayName, intent, ...(intent === "build" && targetNodeId ? { targetNodeId } : {}) });
}

export function clearComposerSource(current: ComposerSource) {
  if (source === current) publish();
}

export function sourceRequestOptions(current: ComposerSource): {
  fileRequest: NonNullable<VdtAgentStartRequest["input"]["fileRequest"]>;
  outcome?: "answer";
} {
  const { datasetId, intent, targetNodeId } = current;
  return {
    fileRequest: { datasetId, intent, ...(targetNodeId ? { targetNodeId } : {}) },
    ...(intent === "ask" ? { outcome: "answer" } : {})
  };
}
