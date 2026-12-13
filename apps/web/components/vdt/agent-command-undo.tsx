"use client";

import { useState } from "react";
import { Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { canUndoAgentCommand, useVdtStudioStore } from "./vdt-store";
import { VdtComparisonPanel } from "./vdt-comparison-panel";

/** Keep comparison available after later edits, even when the write is blocked. */
export function AgentCommandUndo({ runId }: { runId?: string | undefined }) {
  const command = useVdtStudioStore(state => {
    const undo = state.agentCommandUndo;
    return undo && (!runId || undo.runId === runId) && undo.afterBase.projectId === state.workspace.activeProjectId
      && undo.afterBase.vdtId === state.workspace.activeVdtId ? undo : undefined;
  });
  const canUndo = useVdtStudioStore(canUndoAgentCommand);
  const undo = useVdtStudioStore(state => state.undoAgentCommand);
  const [comparison, setComparison] = useState<string>();
  if (!command) return null;
  const open = comparison === command.runId;
  return (
    <div className="space-y-2 text-xs leading-5" data-testid="agent-command-undo">
      <div className="flex flex-wrap items-center gap-2">
        {command.status !== "undone" && <Button type="button" size="sm" variant="secondary"
          icon={<Undo2 className="h-3.5 w-3.5" />} disabled={!canUndo}
          onClick={() => void undo(command.runId)}>
          {command.status === "saving" ? "Undoing…" : command.status === "retry" ? "Retry undo" : "Undo command"}
        </Button>}
        <Button type="button" size="sm" variant="ghost" aria-expanded={open}
          onClick={() => setComparison(open ? undefined : command.runId)}>
          {open ? "Hide changes" : "Compare changes"}
        </Button>
      </div>
      <p role="status" className="text-muted">{command.message ?? (canUndo
        ? "Undo restores the tree before this command. A copy of the result stays in Versions."
        : command.status === "saving" ? "Saving the restored tree…" : "Undo is unavailable after another edit or while the tree is busy.")}</p>
      {open && <div className="max-h-80 overflow-auto rounded-lg border border-line bg-white p-3">
        <p className="mb-2 text-xs text-muted">Command only · revisions {command.before.base.expectedHead.commitGeneration} → {command.afterBase.expectedHead.commitGeneration}</p>
        <VdtComparisonPanel scope="command" before={command.before.project} current={command.after} />
      </div>}
    </div>
  );
}
