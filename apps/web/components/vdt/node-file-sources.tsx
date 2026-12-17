"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Rows3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SourceRef } from "@/lib/file-inspection";
import { FileInspectionView } from "./file-inspection-view";
import { useVdtStudioStore } from "./vdt-store";

export function NodeFileSources({ projectId, vdtId, nodeId, sources }: {
  projectId: string; vdtId: string; nodeId: string; sources: SourceRef[];
}) {
  const [selected, setSelected] = useState<SourceRef>();
  const dialog = useRef<HTMLDialogElement>(null);
  const revision = useVdtStudioStore(state => state.workspace.draftRevisionBase?.expectedHead.activeRevisionId);
  useEffect(() => {
    const current = dialog.current;
    if (!selected || !current) return;
    current.showModal();
    return () => current.close();
  }, [selected]);
  const close = () => setSelected(undefined);
  return (
    <section aria-label="KPI sources" className="space-y-1">
      {sources.map(source => (
        <Button key={source.datasetId} size="sm" className="w-full justify-start" aria-haspopup="dialog"
          icon={<Rows3 size={14} className="shrink-0" />} onClick={() => setSelected(source)}
          title={source.name} data-testid="trace-kpi-source">
          <span className="truncate">View source rows · {source.name}</span>
        </Button>
      ))}
      {selected && createPortal(
        <dialog ref={dialog} aria-label="KPI source rows" className="m-auto max-h-[90dvh] w-[96vw] max-w-5xl overflow-auto rounded-2xl border border-line bg-white p-4 shadow-xl backdrop:bg-slate-950/30 sm:p-6"
          onCancel={close}>
          <FileInspectionView projectId={projectId} source={selected} initialVdtId={vdtId}
            initialNodeId={nodeId} initialRevisionId={revision ?? undefined} onBack={close} onOpen={close} />
        </dialog>, document.body
      )}
    </section>
  );
}
