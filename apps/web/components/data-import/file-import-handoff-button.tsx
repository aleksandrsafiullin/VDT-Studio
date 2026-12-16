"use client";

import { proposedMapping, type FileSuggestion } from "@/lib/agent-file-branch";
import type { EditorHandoffAttempt } from "@/lib/editor-handoff-controller";
import { Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useVdtStudioStore } from "@/components/vdt/vdt-store";
import { requestIncomingKpisFromFile } from "./import-context";

export function FileImportHandoffButton({ nodeId, startHandoff, suggestion }: { suggestion?: FileSuggestion | undefined; nodeId?: string | undefined; startHandoff?: ((nodeId: string) => EditorHandoffAttempt | undefined) | undefined }) {
  const target = useVdtStudioStore((state) => {
    const targetId = nodeId ?? state.selectedNodeId ?? state.project.rootNodeId;
    return state.project.graph.nodes.find((node) => node.id === targetId);
  });

  if (!target) return <p className="text-xs text-muted">The target KPI is no longer available.</p>;

  const mapping = suggestion?.mapping;
  if (suggestion?.preview) {
    return <p className="max-w-full break-words text-xs" data-testid="file-preview-summary">{suggestion.preview.summary}</p>;
  }
  const review = mapping ? {
    datasetId: mapping.datasetId, proposedOptions: proposedMapping(mapping), explanation: mapping.explanation
  } : undefined;
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      icon={<Paperclip className="h-4 w-4" />}
      aria-haspopup="dialog"
      data-testid="agent-file-import-handoff"
      onClick={() => {
        const handoff = startHandoff?.(target.id);
        if (startHandoff && !handoff) return;
        if (!requestIncomingKpisFromFile(target.id, "agent_composer_attachment", handoff, review)) handoff?.cancel();
      }}
    >
      {mapping ? (suggestion?.existing ? "Compare branches for " : "Review file for ") : "Choose source for "}{target.name}
    </Button>
  );
}
