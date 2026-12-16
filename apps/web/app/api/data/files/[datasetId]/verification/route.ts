import { EXCEL_MIME_TYPE } from "@vdt-studio/vdt-core";
import { readProofRevision } from "../../../file-revision";
import { verificationWorkbook } from "../../../verification-sheet";
import { dataApiErrorResponse, ownerQuery, readDataOwner, requireLocalFileRequest } from "../../../request-context";
import { checkAnalysisCancellation, DataApiError, listDatasetFiles, requireDataId, withRetainedDatasetForAnalysis } from "../../../store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ datasetId: string }> }) {
  try {
    requireLocalFileRequest(request);
    const owner = readDataOwner(ownerQuery(request))!;
    const datasetId = requireDataId((await params).datasetId, "datasetId");
    const query = new URL(request.url).searchParams;
    const expected = requireDataId(query.get("revisionId"), "revisionId");
    const hash = query.get("hash");
    if (!hash || !/^sha256:[a-f0-9]{64}$/.test(hash)) throw new DataApiError("A source hash is required.");
    const revision = readProofRevision(owner, expected);
    return await withRetainedDatasetForAnalysis(datasetId, owner, request.signal, async file => {
      if (!file) throw new DataApiError("Source file not found.", 404, "DATASET_NOT_FOUND");
      if (hash !== file.metadata.contentHash) throw new DataApiError("The source version changed. Reload the file.", 409, "DATA_SOURCE_CHANGED");
      const bytes = await verificationWorkbook(file, revision, request.signal);
      checkAnalysisCancellation(request.signal);
      if (!(await listDatasetFiles(owner)).some(item => item.datasetId === datasetId && item.metadata.contentHash === hash)) {
        throw new DataApiError("The file is no longer attached to this tree.", 409, "DATA_SOURCE_CHANGED");
      }
      readProofRevision(owner, expected);
      const name = file.metadata.fileName.replace(/\.xlsx$/i, "").replace(/[\x00-\x1f/\\]/g, "_");
      const encodedName = encodeURIComponent(`${name} - VDT ${revision.revisionNo}.xlsx`).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
      return new Response(new Uint8Array(bytes), { headers: {
        "content-type": EXCEL_MIME_TYPE,
        "content-disposition": `attachment; filename="VDT-verification.xlsx"; filename*=UTF-8''${encodedName}`,
        "content-length": String(bytes.byteLength),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      } });
    });
  } catch (error) { return dataApiErrorResponse(error); }
}
