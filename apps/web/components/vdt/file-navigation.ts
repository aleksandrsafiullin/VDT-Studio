import type { SourceInspection } from "@/lib/file-inspection";
import { setComposerSource } from "@/lib/composer-source";
import { updateProjectFile, type ProjectFileSource } from "@/lib/project-files-client";
import { useVdtStudioStore } from "./vdt-store";

type Tree = NonNullable<SourceInspection["tree"]>;

/** Re-check the bound head after the asynchronous load. Selecting a same-named
 * node from a different revision would misrepresent the file calculation. */
export async function openFileKpi(projectId: string, tree: Tree, nodeId: string) {
  const state = useVdtStudioStore.getState();
  if (state.workspace.activeProjectId !== projectId || state.workspace.isMutating || state.workspace.isLoading || state.isGenerating) {
    throw new Error("Finish the current operation before opening this KPI.");
  }
  const alreadyOpen = state.workspace.activePanel === "vdt" && state.workspace.activeVdtId === tree.vdtId;
  if (!alreadyOpen && !await state.selectWorkspaceVdt(tree.vdtId, { expectedProjectId: projectId })) {
    throw new Error(useVdtStudioStore.getState().workspace.error ?? "Could not open the saved tree.");
  }
  const { workspace, project, selectNode, ui } = useVdtStudioStore.getState();
  if (workspace.activeProjectId !== projectId || workspace.activeVdtId !== tree.vdtId ||
      workspace.draftRevisionBase?.expectedHead.activeRevisionId !== tree.revisionId ||
      !project.graph.nodes.some(node => node.id === nodeId)) {
    throw new Error("The selected tree changed. Reopen the file and choose the current version.");
  }
  selectNode(nodeId);
  useVdtStudioStore.setState({ selectedPanelTab: "properties", ui: { ...ui, rightPanelCollapsed: false } });
}

/** Attachment is deliberately separate from graph creation. We never start a
 * model or run a mapping as a side effect of choosing a source. */
export async function attachSourceToNewTree(projectId: string, file: ProjectFileSource) {
  const { workspace } = useVdtStudioStore.getState();
  const vdtId = workspace.activeVdtId;
  if (workspace.activeProjectId !== projectId || !vdtId || workspace.activePanel !== "vdt") return;
  const stillOpen = () => {
    const current = useVdtStudioStore.getState().workspace;
    return current.activeProjectId === projectId && current.activeVdtId === vdtId && current.activePanel === "vdt";
  };
  try {
    await updateProjectFile(projectId, file.datasetId, { action: "attach", vdtId });
    if (stillOpen()) setComposerSource(projectId, vdtId, file, "build");
  } catch (error) {
    if (stillOpen()) useVdtStudioStore.setState({
      aiError: `Tree created, but the file could not be attached. ${error instanceof Error ? error.message : "Reopen Files to try again."}`
    });
  }
}
