import { parseRetainedDataset } from "@vdt-studio/data-harness";
import { AgentToolError, type AgentDatasetProvider, type AgentToolContext } from "@vdt-studio/vdt-agent-runtime";
import { readDataOwner } from "../../data/request-context";
import { listDatasetFiles, withRetainedDatasetForAnalysis } from "../../data/store";

function owner(context:AgentToolContext) {
  const workspace=context.getRun().request.workspace;
  return readDataOwner({projectId:workspace?.projectId,vdtId:workspace?.vdtId})!;
}
export const retainedDatasetProvider:AgentDatasetProvider={
  async list(context) {
    const requested = context.getRun().request.input?.fileRequest;
    return (await listDatasetFiles(owner(context)))
      .filter(file => !requested || file.datasetId === requested.datasetId)
      .map(file => ({ datasetId: file.datasetId, fileName: file.metadata.fileName, contentHash: file.metadata.contentHash }));
  },
  async read(context,datasetId) {
    const scope = owner(context);
    const requested = context.getRun().request.input?.fileRequest;
    if ((requested && requested.datasetId !== datasetId)
      || !(await listDatasetFiles(scope)).some(source => source.datasetId === datasetId)) {
      throw new AgentToolError("DATA_SOURCE_NOT_FOUND", "Choose a currently attached file in this request.");
    }
    return withRetainedDatasetForAnalysis(datasetId, scope, context.signal, async (file) => {
      if(!file) throw new AgentToolError("DATA_SOURCE_NOT_FOUND","This source is not owned by the current VDT.");
      const project=context.builder?.getProject()??context.getRun().draftProject??context.getRun().project;
      if(!project) throw new AgentToolError("NO_DRAFT_PROJECT","Save a draft before reading its sources.");
      const parsed=await parseRetainedDataset({datasetId,file:file.metadata,bytes:file.bytes,project,
        entryContext:{purpose:"incoming_kpis"},signal:context.signal});
      if(parsed.warnings.some(w=>w.severity==="error") || parsed.tables.length===0 || parsed.warnings.some(w=>/truncat|sampled at/.test(w.message))) throw new AgentToolError("DATA_SOURCE_INCOMPLETE","The complete retained source could not be parsed within the supported limits.");
      return {datasetId,fileName:file.metadata.fileName,contentHash:file.metadata.contentHash,tables:parsed.tables};
    });
  }
};
