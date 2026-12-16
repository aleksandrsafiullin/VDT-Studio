/** Only record identifiers, operations and counts for a successful, typed
 * source tool. Keep samples, row values, filter literals and free text out
 * of the additional event metadata. The saved KPI holds the full query. */
export function fileOperationMetadata(name: string, input: unknown, output: unknown) {
  if (!["data.inspect", "data.read_rows", "data.aggregate", "data.write_inputs",
    "data.open_file_import", "data.apply_file_branch"].includes(name)) return {};
  const request = record(input);
  const result = record(output);
  const datasetId = result.datasetId ?? request.datasetId;
  if (typeof datasetId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(datasetId)
      || typeof result.contentHash !== "string" || !/^sha256:[0-9a-f]{64}$/.test(result.contentHash)
      || (request.datasetId !== undefined && request.datasetId !== datasetId)) return {};
  const steps: string[] = [];
  if (typeof request.tableId === "string") steps.push(`Table · ${request.tableId.slice(0, 160)}`);
  if (Array.isArray(result.tables)) steps.push(`Inspected ${result.tables.length} table${result.tables.length === 1 ? "" : "s"}`);
  if (name === "data.read_rows" && Array.isArray(result.rows)) {
    steps.push(`Read ${result.rows.length} row${result.rows.length === 1 ? "" : "s"}, offset ${Number(result.offset) || 0}`);
  }
  if (Array.isArray(request.groupBy)) steps.push(`Grouped by ${request.groupBy.slice(0, 3).join(", ")}`);
  if (Array.isArray(request.filters) && request.filters.length) {
    steps.push(`Filtered by ${request.filters.slice(0, 8).map(filter => record(filter).column).join(", ")}`);
  }
  if (Array.isArray(request.metrics)) for (const metric of request.metrics.slice(0, 12)) {
    const { operation, column, denominatorColumn, scale } = record(metric);
    steps.push(`${operation}(${column ?? "rows"}${denominatorColumn ? ` / ${denominatorColumn}` : ""})${typeof scale === "number" ? ` × ${scale}` : ""}`);
  }
  if (typeof result.matchedRows === "number" && typeof result.totalRows === "number") {
    steps.push(`${result.matchedRows} of ${result.totalRows} rows matched`);
  }
  if (name === "data.write_inputs" && Array.isArray(request.bindings)) {
    steps.push(`${request.bindings.length} input binding${request.bindings.length === 1 ? "" : "s"} · ${record(result.mutationProposal).status === "applied" ? "applied" : "proposed"}`);
  }
  if (name === "data.open_file_import") {
    if (Array.isArray(request.categoryColumns)) steps.push(`Categories · ${request.categoryColumns.slice(0, 4).join(" → ")}`);
    if (typeof request.valueColumn === "string") steps.push(`Sum ${request.valueColumn} · ${request.unit ?? "source units"}`);
    if (typeof request.basis === "string") steps.push(`${request.basis.replaceAll("_", " ")}${typeof request.denominator === "number" ? " · " + request.denominator : ""}`);
    if (typeof request.dateColumn === "string") steps.push(`Reporting date · ${request.dateColumn}`);
    const filter = record(request.rowFilter);
    if (typeof filter.column === "string") steps.push(`Filtered by ${filter.column}`);
    const mapping = record(request.classification);
    if (typeof mapping.column === "string" && Array.isArray(mapping.entries)) steps.push(`Classified ${mapping.column} · ${mapping.entries.length} mapping${mapping.entries.length === 1 ? "" : "s"}`);
    steps.push(result.status === "file_preview_ready" ? "Prepared a preview" : "Requested editor review");
  }
  if (name === "data.apply_file_branch") steps.push(result.applied === true ? "Applied to working tree" : "Proposed for review");
  return { fileOperation: { datasetId, contentHash: result.contentHash, steps: steps.map(step => step.slice(0, 500)) } };
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}
