import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { applyChangeSet, calculateGraph, inspectDecompositionHierarchy, productionVolumeProject, type VdtChangeSet } from "@vdt-studio/vdt-core";
import {
  applyDiscoveryUserEdits,
  reanalyzeDiscoveryWithUserEdits,
  runRawDataDiscovery,
  validateDiscoveryApply,
  type AnalyzeRawDatasetInput,
  type DataDiscoveryStructuredProvider,
  type IncomingKpiOptions
} from "./index";

function inputFor(text: string, options: IncomingKpiOptions = {}): AnalyzeRawDatasetInput {
  const project = structuredClone(productionVolumeProject);
  const root = project.graph.nodes.find((node) => node.id === project.rootNodeId)!;
  root.name = "Downtime";
  root.unit = "hour";
  root.formula = undefined;
  project.graph = { nodes: [root], edges: [] };
  project.scenarios = [];
  return {
    datasetId: "incoming_fixture",
    file: { fileName: "downtime.csv", mimeType: "text/csv", sizeBytes: new TextEncoder().encode(text).length, contentHash: "sha256:fixture", storageRef: "incoming_fixture", uploadedAt: "2026-10-16T00:00:00Z" },
    text, project,
    entryContext: { source: "node_file_action", targetNodeId: root.id, purpose: "incoming_kpis" },
    incomingKpiOptions: {
      tableId: "table_1", categoryColumns: ["Reason"], duration: { mode: "column", column: "Minutes", unit: "minutes" },
      normalization: { mode: "period_total" }, confirmed: true, ...options
    }
  };
}

function allIds(changeSet: VdtChangeSet): Set<string> {
  return new Set([
    ...changeSet.additions, ...changeSet.updates, ...changeSet.deletions, ...changeSet.edgeChanges,
    ...(changeSet.dataSourceChanges ?? []), ...(changeSet.dataMappingChanges ?? []), ...(changeSet.taxonomyChanges ?? [])
  ].map((entry) => entry.id));
}

function workbookInput(rows: Array<Array<string | number>>, options: IncomingKpiOptions, formats: string[] = [], bookType: "xlsx" | "xls" = "xlsx"): AnalyzeRawDatasetInput {
  const input = inputFor("", { ...options, tableId: "sheet_1" });
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  for (const [index, format] of formats.entries()) if (sheet[`B${index + 2}`]) sheet[`B${index + 2}`]!.z = format;
  XLSX.utils.book_append_sheet(workbook, sheet, "Events");
  input.bytes = new Uint8Array(XLSX.write(workbook, { type: "array", bookType }) as ArrayBuffer);
  input.text = undefined;
  input.file = { ...input.file, fileName: `events.${bookType}`, mimeType: bookType === "xls" ? "application/vnd.ms-excel" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", sizeBytes: input.bytes.byteLength };
  return input;
}

describe("complete incoming KPI file breakdown", () => {
  it("partitions only the requested downtime type even when reasons repeat across types", async () => {
    const input = inputFor("event_id,Type,Reason,Minutes\nE1,Planned,Repair,120\nE2,Unplanned,Repair,75\nE3,Unplanned,Electrical,45\nE4,Planned,Inspection,60");
    const full = await runRawDataDiscovery(input);
    const rowFilter = { column: "Type", value: "Unplanned" };
    const dirty = await reanalyzeDiscoveryWithUserEdits(input, full, { incomingKpiOptions: { rowFilter: { ...rowFilter, value: " Unplanned " } } });
    expect(dirty.incomingKpi?.options.rowFilter).toEqual(rowFilter);
    expect(dirty.status).toBe("needs_user_input");
    expect(validateDiscoveryApply(dirty).some(item => item.status === "error")).toBe(true);
    const confirmed = await reanalyzeDiscoveryWithUserEdits(input, dirty, { incomingKpiOptions: { confirmed: true } });
    expect(confirmed.status).toBe("waiting_review");
    expect(confirmed.incomingKpi?.coverage).toEqual({ totalRows: 4, includedRows: 2, excludedRows: 2, categoryCount: 2, complete: true });
    expect(confirmed.incomingKpi?.hierarchy.map(item => [item.name, item.baselineValue])).toEqual([["Repair", 1.25], ["Electrical", 0.75]]);
    const staged = await reanalyzeDiscoveryWithUserEdits(input, confirmed, {});
    const applied = applyChangeSet(input.project, staged.changeSetPreview!, allIds(staged.changeSetPreview!));
    expect(applied.success).toBe(true);
    expect(calculateGraph(applied.project).rootValue).toBe(2);
    for (const item of applied.project.graph.nodes.filter(node => node.id !== input.project.rootNodeId)) {
      expect(item.dataMapping?.filters).toEqual([{ ...rowFilter, operator: "equals" }, { column: "Reason", value: item.name, operator: "equals" }]);
      expect(item.description).toContain('Type = "Unplanned"');
      expect(item.description).toContain("2 of 4 rows");
      expect(item.description).not.toContain("all source rows");
    }
    const changed = await reanalyzeDiscoveryWithUserEdits(input, confirmed, { incomingKpiOptions: { rowFilter: { column: "Type", value: "Planned" }, confirmed: true } });
    expect(changed.incomingKpi?.hierarchy.map(item => [item.name, item.baselineValue])).toEqual([["Repair", 2], ["Inspection", 1]]);
    const cleared = await reanalyzeDiscoveryWithUserEdits(input, changed, { incomingKpiOptions: { rowFilter: null, confirmed: true } });
    expect(cleared.incomingKpi?.hierarchy).toEqual(full.incomingKpi?.hierarchy);
  });

  it("calculates the six-row ledger from the four selected sales and returns only", async () => {
    const input = workbookInput([
      ["Статья", "Сумма", "Сегмент"], ["Выручка", 120, "A"], ["Расход", -70, "Офис"], ["Выручка", 80, "B"],
      ["Выручка", -20, "A"], ["Прочий доход", 40, "Офис"], ["Выручка", 50, "A"]
    ], { categoryColumns: ["Сегмент"], duration: { mode: "column", column: "Сумма", unit: "target" }, rowFilter: { column: "Статья", value: "Выручка" } });
    Object.assign(input.project.graph.nodes[0]!, { name: "Выручка", unit: "₸" });
    const snapshot = await runRawDataDiscovery(input);
    expect(snapshot.incomingKpi?.coverage).toMatchObject({ totalRows: 6, includedRows: 4, excludedRows: 2, complete: true });
    expect(snapshot.changeSetPreview?.additions.map(item => item.baselineValue)).toEqual([150, 80]);
    const applied = applyChangeSet(input.project, snapshot.changeSetPreview!, allIds(snapshot.changeSetPreview!));
    expect(applied.success).toBe(true);
    expect(calculateGraph(applied.project).rootValue).toBe(230);
  });

  it.each([
    [{ column: "Absent", value: "Repair" }, /filter column/i],
    [{ column: "Reason", value: "repair" }, /no rows/i],
    [{ column: "Reason", value: " " }, /filter value/i]
  ] as const)("blocks an unusable row filter %o without falling back to all rows", async (rowFilter, message) => {
    const snapshot = await runRawDataDiscovery(inputFor("Reason,Minutes\nRepair,60", { rowFilter }));
    expect(snapshot.incomingKpi?.blockingReasons).toContainEqual(expect.stringMatching(message));
    expect(snapshot.incomingKpi?.coverage.complete).toBe(false);
    if (rowFilter.value === "repair") expect(snapshot.incomingKpi?.coverage.excludedRows).toBe(1);
    expect(snapshot.changeSetPreview).toMatchObject({ additions: [], updates: [] });
    expect(validateDiscoveryApply(snapshot).some(result => result.status === "error")).toBe(true);
  });

  it("checks unique event IDs across the entire source, including rows outside the filter", async () => {
    const snapshot = await runRawDataDiscovery(inputFor("event_id,Type,Reason,Minutes\nE1,Planned,Repair,60\nE1,Unplanned,Repair,90",
      { rowFilter: { column: "Type", value: "Unplanned" } }));
    expect(snapshot.incomingKpi?.blockingReasons).toContainEqual(expect.stringMatching(/Duplicate event IDs/));
    expect(snapshot.changeSetPreview).toMatchObject({ additions: [], updates: [] });
  });

  it("resets an old row filter on a switch to a different worksheet", async () => {
    const input = inputFor("", { tableId: "sheet_1", rowFilter: { column: "Kind", value: "Unplanned" } });
    const workbook = XLSX.utils.book_new();
    for (const name of ["January", "February"]) {
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
        ["Kind", "Reason", "Minutes"], ["Unplanned", "Repair", 60], ["Planned", "Inspection", 30]
      ]), name);
    }
    input.bytes = new Uint8Array(XLSX.write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
    input.text = undefined;
    input.file = { ...input.file, fileName: "months.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", sizeBytes: input.bytes.byteLength };
    const first = await runRawDataDiscovery(input);
    expect(first.incomingKpi?.coverage.includedRows).toBe(1);
    const second = await reanalyzeDiscoveryWithUserEdits(input, first, { incomingKpiOptions: { tableId: "sheet_2" } });
    expect(second.incomingKpi?.options.rowFilter).toBeUndefined();
    expect(second.incomingKpi?.coverage.includedRows).toBe(2);
    expect(second.status).toBe("needs_user_input");
  });

  it("blocks a repeated event_id before and after confirmation without staging a partial calculation", async () => {
    const input = inputFor("event_id,Reason,Minutes\nDT-01,Repair,60\nDT-02,Waiting,45\nDT-02,Waiting,45", { confirmed: false });
    const initial = await runRawDataDiscovery(input);
    expect(initial.incomingKpi?.options.eventIdColumn).toBe("event_id");
    expect(initial.incomingKpi?.blockingReasons).toEqual([expect.stringMatching(/Duplicate event IDs.*DT-02.*data rows 2 and 3/)]);

    const confirmed = await reanalyzeDiscoveryWithUserEdits(input, initial, { incomingKpiOptions: { confirmed: true } });
    expect(confirmed.status).toBe("needs_user_input");
    expect(confirmed.incomingKpi?.coverage.complete).toBe(false);
    expect(confirmed.changeSetPreview).toMatchObject({ additions: [], updates: [] });
    expect(validateDiscoveryApply(confirmed)).toContainEqual(expect.objectContaining({ status: "error", message: expect.stringMatching(/Duplicate event IDs.*DT-02/) }));
  });

  it.each([
    { mode: "column", column: "event_id", unit: "minutes" },
    { mode: "timestamps", startColumn: "event_id", endColumn: "End", format: "iso" },
    { mode: "timestamps", startColumn: "Start", endColumn: "event_id", format: "iso" }
  ] as const)("blocks a confirmed reuse of the event ID before computing $mode", async duration => {
    const input = inputFor("event_id,Reason,Minutes,Start,End\n10,Repair,60,2026-11-01T00:00:00Z,2026-11-01T01:00:00Z", { duration });
    const blocked = await runRawDataDiscovery(input);
    expect(blocked.incomingKpi).toMatchObject({
      options: { duration, eventIdColumn: "event_id" },
      blockingReasons: [expect.stringMatching(/event ID column identifies rows/)],
      coverage: { includedRows: 0, complete: false },
      hierarchy: []
    });
    expect(blocked.incomingKpi?.calculation).toBeUndefined();
    expect(blocked.changeSetPreview).toMatchObject({ additions: [], updates: [] });
    expect(validateDiscoveryApply(blocked)).toContainEqual(expect.objectContaining({ status: "error", message: expect.stringMatching(/event ID column identifies rows/) }));

    const corrected = await reanalyzeDiscoveryWithUserEdits(input, blocked, {
      incomingKpiOptions: { duration: { mode: "column", column: "Minutes", unit: "minutes" }, confirmed: true }
    });
    expect(corrected.incomingKpi?.coverage).toMatchObject({ includedRows: 1, complete: true });
    expect(corrected.changeSetPreview?.additions).toEqual([expect.objectContaining({ baselineValue: 1 })]);
  });

  it("honors the user's explicit no-ID and nonstandard identity choices", async () => {
    const csv = "Event ID,Record,Reason,Minutes\n60,120,Repair,240";
    const noIdentity = await runRawDataDiscovery(inputFor(csv, {
      eventIdColumn: null, duration: { mode: "column", column: "Event ID", unit: "minutes" }
    }));
    expect(noIdentity.incomingKpi?.options.eventIdColumn).toBeNull();
    expect(noIdentity.incomingKpi?.coverage.complete).toBe(true);
    expect(noIdentity.changeSetPreview?.additions).toEqual([expect.objectContaining({ baselineValue: 1 })]);

    const explicitIdentity = await runRawDataDiscovery(inputFor(csv, {
      eventIdColumn: "Record", duration: { mode: "column", column: "Record", unit: "minutes" }
    }));
    expect(explicitIdentity.incomingKpi?.blockingReasons)
      .toContainEqual(expect.stringMatching(/event ID column identifies rows/));
    expect(explicitIdentity.incomingKpi?.calculation).toBeUndefined();
    expect(explicitIdentity.changeSetPreview).toMatchObject({ additions: [], updates: [] });
  });

  it("reports conflicting and missing IDs in the confirmed source column", async () => {
    const input = inputFor("Record,Reason,Minutes\nX1,Repair,60\nX1,Waiting,30\n,Repair,30", { eventIdColumn: "Record" });
    const snapshot = await runRawDataDiscovery(input);
    expect(snapshot.incomingKpi?.blockingReasons).toEqual([
      expect.stringMatching(/Duplicate event IDs.*X1.*data rows 1 and 2/),
      expect.stringMatching(/Missing event IDs.*data rows 3/)
    ]);
    expect(snapshot.changeSetPreview).toMatchObject({ additions: [], updates: [] });
  });

  it("counts separate events with equal measures, including rows that share an asset ID", async () => {
    const input = inputFor("asset_id,event_id,Reason,Minutes\nA,DT-01,Repair,60\nA,DT-02,Repair,60", { eventIdColumn: "event_id" });
    const snapshot = await runRawDataDiscovery(input);
    expect(snapshot.incomingKpi?.coverage).toMatchObject({ includedRows: 2, complete: true });
    expect(snapshot.changeSetPreview?.additions).toEqual([expect.objectContaining({ baselineValue: 2, description: expect.stringContaining("unique event IDs checked in event_id") })]);

    const noEventId = await runRawDataDiscovery(inputFor("asset_id,Reason,Minutes\nA,Repair,60\nA,Repair,60"));
    expect(noEventId.status).toBe("waiting_review");
    expect(noEventId.changeSetPreview?.additions).toEqual([expect.objectContaining({ baselineValue: 2 })]);
  });

  it.each([false, true])("reconciles the actual accepted file hierarchy for a planned context=%s target", async contextOnly => {
    const input = inputFor("Kind,Reason,Minutes\nMechanical,Repair,60\nMechanical,Waiting,120\nOperational,Repair,180", { categoryColumns: ["Kind", "Reason"] });
    const root = input.project.graph.nodes[0]!, target = { ...structuredClone(root), id: "planned_input", name: "Planned measured downtime", type: "input" as const, baselineValue: 17 };
    root.formula = contextOnly ? "active" : target.id;
    input.project.graph.nodes.push(target); input.project.graph.edges.push({ id: "planned_edge", sourceNodeId: root.id, targetNodeId: target.id, relation: contextOnly ? "contextual_influence" : "formula_dependency", aiGenerated: false });
    root.decompositionPlan = { version: 1, goal: "Retain the existing owner and reconcile only this file delta.", nodes: [{ nodeId: target.id, parentNodeId: root.id, kind: contextOnly ? "context" : "input", ...(contextOnly ? { rationale: "Reference branch." } : {}) }] };
    if (contextOnly) {
      input.project.graph.nodes.push({ ...structuredClone(target), id: "active", name: "Unrelated active source", baselineValue: 9 });
      input.project.graph.edges.push({ id: "active_edge", sourceNodeId: root.id, targetNodeId: "active", relation: "formula_dependency", aiGenerated: false });
      root.decompositionPlan.nodes.push({ nodeId: "active", parentNodeId: root.id, kind: "input" });
    }
    input.entryContext!.targetNodeId = target.id;
    expect(inspectDecompositionHierarchy(input.project, "incremental_user_apply").valid).toBe(true);
    const before = structuredClone(input.project), snapshot = await runRawDataDiscovery(input), changes = snapshot.changeSetPreview!;
    const applied = applyChangeSet(input.project, changes, allIds(changes));
    expect(applied.success).toBe(true); expect(inspectDecompositionHierarchy(applied.project, "incremental_user_apply")).toMatchObject({ valid: true, errors: [] });
    expect(applied.project.graph.nodes.find(node => node.id === target.id)).toMatchObject({ type: "calculated", baselineValue: 17 });
    expect(calculateGraph(applied.project).rootValue).toBe(contextOnly ? 9 : 6);
    expect(applied.project.graph.nodes[0]!.decompositionPlan!.nodes.find(entry => entry.nodeId === target.id)?.kind).toBe(contextOnly ? "context" : "calculated");
    expect(input.project).toEqual(before);
  });
  it("preserves generic additive numeric imports in the target unit, including negative corrections", async () => {
    const input = inputFor("Category,Amount\nFuel,1500\nMaintenance,700\nFuel,-200", {
      categoryColumns: ["Category"], duration: { mode: "column", column: "Amount", unit: "target" }
    });
    input.project.graph.nodes[0]!.name = "Operating cost";
    input.project.graph.nodes[0]!.unit = "USD";
    const snapshot = await runRawDataDiscovery(input);
    expect(snapshot.status).toBe("waiting_review");
    expect(snapshot.changeSetPreview?.additions.map((addition) => addition.baselineValue)).toEqual([1300, 700]);
    expect(snapshot.changeSetPreview?.additions.every((addition) => addition.unit === "USD" && addition.description?.includes("SUM(Amount [USD]); no unit conversion"))).toBe(true);
    const applied = applyChangeSet(input.project, snapshot.changeSetPreview!, allIds(snapshot.changeSetPreview!));
    expect(applied.success).toBe(true);
    expect(calculateGraph(applied.project).rootValue).toBe(2000);
    input.incomingKpiOptions = { confirmed: true };
    const inferred = await runRawDataDiscovery(input);
    expect(inferred.incomingKpi?.options.duration).toEqual({ mode: "column", column: "Amount", unit: "target" });
    input.project.graph.nodes[0]!.unit = "%";
    const percentage = await runRawDataDiscovery({ ...input, incomingKpiOptions: { tableId: "table_1", categoryColumns: ["Category"], duration: { mode: "column", column: "Amount", unit: "target" }, normalization: { mode: "period_total" }, confirmed: true } });
    expect(validateDiscoveryApply(percentage).some((result) => result.status === "error")).toBe(true);
  });

  it.each(["h", "h/day", "час"])("rejects negative duration values even when the native unit shortcut targets %s", async (unit) => {
    const input = inputFor("Reason,Minutes\nRepair,-30\nWeather,60", {
      duration: { mode: "column", column: "Minutes", unit: "target" },
      ...(unit.includes("/") ? { normalization: { mode: "per_day", basis: "calendar_days", denominator: 1 }, period: { start: "2026-07-01", end: "2026-07-01" } } as const : {})
    });
    input.project.graph.nodes[0]!.unit = unit;
    const snapshot = await runRawDataDiscovery(input);
    expect(snapshot.changeSetPreview?.additions).toEqual([]);
    expect(snapshot.incomingKpi?.coverage.excludedRows).toBe(1);
    expect(snapshot.incomingKpi?.blockingReasons.join(" ")).toContain("negative");
    expect(validateDiscoveryApply(snapshot).some((item) => item.status === "error")).toBe(true);
  });

  it("creates reconciled nested totals, path-specific repeated labels and a confirmed blank category", async () => {
    const input = inputFor("Kind,Reason,Minutes\nMechanical,Repair,60\nMechanical,Waiting,120\nOperational,Repair,180\nOperational,,30", {
      categoryColumns: ["Kind", "Reason"], missingCategoryPolicy: "include_unknown"
    });
    const snapshot = await runRawDataDiscovery(input);
    expect(snapshot.status).toBe("waiting_review");
    expect(snapshot.incomingKpi?.coverage).toEqual({ totalRows: 4, includedRows: 4, excludedRows: 0, categoryCount: 6, complete: true });
    const changeSet = snapshot.changeSetPreview!;
    const repairs = changeSet.additions.filter((addition) => addition.name === "Repair");
    expect(repairs.map((addition) => addition.baselineValue)).toEqual([1, 3]);
    expect(new Set(repairs.map((addition) => addition.nodeId)).size).toBe(2);
    expect(repairs.every((addition) => addition.dataMapping?.filters?.length === 2)).toBe(true);
    expect(changeSet.additions.some((addition) => addition.name === "Unspecified (blank)" && addition.baselineValue === 0.5)).toBe(true);
    const applied = applyChangeSet(input.project, changeSet, allIds(changeSet));
    expect(applied.success).toBe(true);
    expect(calculateGraph(applied.project).rootValue).toBe(6.5);
    for (const addition of changeSet.additions) {
      expect(addition.description).toContain("Source: downtime.csv");
      expect(addition.description).toContain("table: downtime (table_1)");
      expect(addition.description).toContain("columns: Minutes");
      expect(addition.description).toContain("calculation: SUM(Minutes [minutes])");
      expect(addition.description).toContain("sha256:fixture");
      expect(addition.description).toContain("period:");
    }
  });

  it.each([
    { label: "root KPI", targetType: "root_kpi", isRoot: true },
    { label: "input target", targetType: "input", isRoot: false },
    { label: "mapped target", targetType: "data_mapped", isRoot: false }
  ] as const)("keeps derived types and complete source lineage after applying mappings to a $label", async ({ targetType, isRoot }) => {
    const input = inputFor("Kind,Reason,Minutes\nMechanical,Repair,60\nMechanical,Waiting,120\nOperational,Repair,180\nOperational,Waiting,0", {
      categoryColumns: ["Kind", "Reason"]
    });
    const root = input.project.graph.nodes[0]!;
    const target = isRoot ? root : { ...structuredClone(root), id: "line_downtime", name: "Line downtime" };
    target.type = targetType;
    target.baselineValue = 17;
    target.valueSource = { sourceTier: "user", confidence: "medium", note: "Original entered baseline retained as reference." };
    if (!isRoot) {
      root.formula = target.id;
      input.project.graph.nodes.push(target);
      input.project.graph.edges.push({ id: "root_to_line", sourceNodeId: root.id, targetNodeId: target.id, relation: "formula_dependency", aiGenerated: false });
    }
    input.entryContext!.targetNodeId = target.id;
    const before = structuredClone({ project: input.project, file: input.file, text: input.text });
    const snapshot = await runRawDataDiscovery(input);
    expect(snapshot.status).toBe("waiting_review");
    expect(snapshot.incomingKpi?.coverage).toEqual({ totalRows: 4, includedRows: 4, excludedRows: 0, categoryCount: 6, complete: true });
    expect(validateDiscoveryApply(snapshot).some(item => item.status === "error")).toBe(false);
    const changeSet = snapshot.changeSetPreview!;
    // Check the actual generated import, not only its proposed type patches.
    const applied = applyChangeSet(input.project, changeSet, allIds(changeSet));
    expect(applied.success).toBe(true);
    const appliedTarget = applied.project.graph.nodes.find(node => node.id === target.id)!;
    expect(appliedTarget.type).toBe(isRoot ? "root_kpi" : "calculated");
    expect(applied.project.graph.nodes.find(node => node.id === input.project.rootNodeId)?.type).toBe("root_kpi");
    expect(appliedTarget.formula).toBe(changeSet.additions.filter(addition => addition.parentNodeId === target.id).map(addition => addition.nodeId).join(" + "));
    expect(appliedTarget.baselineValue).toBe(17);
    expect(appliedTarget.valueSource).toEqual(before.project.graph.nodes.find(node => node.id === target.id)!.valueSource);
    expect(appliedTarget.dataMapping).toEqual(before.project.graph.nodes.find(node => node.id === target.id)!.dataMapping);
    const calculation = calculateGraph(applied.project);
    expect(calculation.values[target.id]).toBe(6);
    expect(calculation.rootValue).toBe(6);
    const derived = changeSet.additions.filter(addition => addition.formula);
    const primitive = changeSet.additions.filter(addition => !addition.formula);
    expect(derived).toHaveLength(2);
    expect(primitive).toHaveLength(4);
    for (const addition of changeSet.additions) {
      const node = applied.project.graph.nodes.find(candidate => candidate.id === addition.nodeId)!;
      expect(node.type).toBe(addition.formula ? "calculated" : "data_mapped");
      expect(node.formula).toBe(addition.formula);
      expect(node.baselineValue).toBe(addition.baselineValue);
      expect(node.valueSource).toEqual(addition.valueSource);
      expect(node.dataMapping).toEqual(addition.dataMapping);
      expect(calculation.values[node.id]).toBe(addition.baselineValue);
      expect(node.description).toContain(input.file.contentHash);
    }
    expect(primitive.some(addition => addition.baselineValue === 0)).toBe(true);
    const sourceChange = changeSet.dataSourceChanges!.find(change => change.action === "add")!;
    expect(sourceChange.action).toBe("add");
    if (sourceChange.action === "add") {
      expect(sourceChange.dataSource.file?.contentHash).toBe(input.file.contentHash);
      expect(sourceChange.dataSource.file?.storageRef).toBe(input.file.storageRef);
      expect(applied.project.dataSources.find(source => source.id === sourceChange.dataSource.id)).toEqual(sourceChange.dataSource);
    }
    // Explicit mapping metadata changes run after ordinary node updates in the
    // common mutator. Reapplying the same source bindings must not demote a
    // derived parent; this is metadata admission, not a source-refresh engine.
    const targetMapping = { ...structuredClone(changeSet.additions[0]!.dataMapping!), filters: [] };
    const mappingChangeSet: VdtChangeSet = {
      id: "reapply_file_mappings", taskType: "analyze_raw_dataset", backendId: "data_harness", createdAt: changeSet.createdAt,
      additions: [], updates: [], deletions: [], edgeChanges: [], assumptions: [], questions: [], warnings: [],
      dataMappingChanges: [
        { id: `mapping_${target.id}`, action: "update", nodeId: target.id, mapping: targetMapping },
        ...changeSet.additions.map(addition => ({ id: `mapping_${addition.nodeId}`, action: "update" as const, nodeId: addition.nodeId!, mapping: structuredClone(addition.dataMapping!) }))
      ]
    };
    const remapped = applyChangeSet(applied.project, mappingChangeSet, allIds(mappingChangeSet));
    expect(remapped.success).toBe(true);
    expect(remapped.project.graph.nodes.find(node => node.id === target.id)?.type).toBe(isRoot ? "root_kpi" : "calculated");
    expect(remapped.project.graph.nodes.find(node => node.id === target.id)?.dataMapping).toEqual(targetMapping);
    expect(remapped.project.graph.nodes.find(node => node.id === target.id)?.valueSource).toEqual(appliedTarget.valueSource);
    for (const addition of changeSet.additions) {
      const node = remapped.project.graph.nodes.find(candidate => candidate.id === addition.nodeId)!;
      expect(node.type).toBe(addition.formula ? "calculated" : "data_mapped");
      expect(node.formula).toBe(addition.formula);
      expect(node.dataMapping).toEqual(addition.dataMapping);
      expect(node.baselineValue).toBe(addition.baselineValue);
      expect(node.valueSource).toEqual(addition.valueSource);
    }
    expect(calculateGraph(remapped.project).rootValue).toBe(6);
    expect(remapped.project.dataSources).toEqual(applied.project.dataSources);
    expect({ project: input.project, file: input.file, text: input.text }).toEqual(before);
  });

  it("includes every category beyond both old top-six and top-twelve limits", async () => {
    const input = inputFor(["Reason,Minutes", ...Array.from({ length: 30 }, (_, index) => `Category ${index + 1},15`)].join("\n"));
    const snapshot = await runRawDataDiscovery(input);
    expect(snapshot.changeSetPreview?.additions).toHaveLength(30);
    expect(snapshot.incomingKpi?.coverage.complete).toBe(true);
    const applied = applyChangeSet(input.project, snapshot.changeSetPreview!, allIds(snapshot.changeSetPreview!));
    expect(applied.success).toBe(true);
    expect(calculateGraph(applied.project).rootValue).toBe(7.5);
  });

  it("reuses a retained journal across additive KPIs only for disjoint rows and preserves the first breakdown", async () => {
    const input = inputFor("Line,Reason,Minutes\nA,Repair,60\nA,Weather,120\nB,Repair,90\nB,Weather,30", {
      rowFilter: { column: "Line", value: "A" }
    });
    const root = input.project.graph.nodes[0]!;
    const firstTarget = { ...structuredClone(root), id: "downtime_a", name: "Line A downtime", type: "input" as const, baselineValue: 0, value: undefined, formula: undefined };
    const secondTarget = { ...structuredClone(root), id: "downtime_b", name: "Line B downtime", type: "input" as const, baselineValue: 0, value: undefined, formula: undefined };
    root.formula = `${firstTarget.id} + ${secondTarget.id}`;
    input.project.graph.nodes.push(firstTarget, secondTarget);
    input.project.graph.edges.push(
      { id: "root_to_a", sourceNodeId: root.id, targetNodeId: firstTarget.id, relation: "formula_dependency", aiGenerated: false },
      { id: "root_to_b", sourceNodeId: root.id, targetNodeId: secondTarget.id, relation: "formula_dependency", aiGenerated: false }
    );
    input.entryContext!.targetNodeId = firstTarget.id;
    const first = await runRawDataDiscovery(input);
    expect(validateDiscoveryApply(first).every((item) => item.status !== "error")).toBe(true);
    const firstApplied = applyChangeSet(input.project, first.changeSetPreview!, allIds(first.changeSetPreview!));
    expect(firstApplied.success).toBe(true);
    const firstNodeIds = new Set([firstTarget.id, ...first.changeSetPreview!.additions.map((addition) => addition.nodeId)]);
    const firstNodes = structuredClone(firstApplied.project.graph.nodes.filter((node) => firstNodeIds.has(node.id)));
    const firstValues = calculateGraph(firstApplied.project).values;
    const secondInput: AnalyzeRawDatasetInput = {
      ...input, project: firstApplied.project,
      entryContext: { ...input.entryContext, targetNodeId: secondTarget.id },
      incomingKpiOptions: { ...input.incomingKpiOptions, confirmed: false }
    };
    const secondProposal = await runRawDataDiscovery(secondInput);
    expect(secondProposal.status).toBe("needs_user_input");
    const overlap = await reanalyzeDiscoveryWithUserEdits(secondInput, secondProposal, { incomingKpiOptions: { confirmed: true } });
    expect(overlap.status).toBe("needs_user_input");
    expect(overlap.incomingKpi?.blockingReasons.join(" ")).toMatch(/already contribute.*counting them twice/);
    expect(validateDiscoveryApply(overlap).some(item => item.status === "error")).toBe(true);
    const corrected = await reanalyzeDiscoveryWithUserEdits(secondInput, overlap, {
      incomingKpiOptions: { rowFilter: { column: "Line", value: "B" } }
    });
    expect(corrected.status).toBe("needs_user_input");
    const second = await reanalyzeDiscoveryWithUserEdits(secondInput, corrected, { incomingKpiOptions: { confirmed: true } });
    expect(second.status).toBe("waiting_review");
    expect(validateDiscoveryApply(second).every((item) => item.status !== "error")).toBe(true);
    const firstSource = first.changeSetPreview!.dataSourceChanges!.find((change) => change.action === "add")!;
    const secondSource = second.changeSetPreview!.dataSourceChanges!.find((change) => change.action === "add")!;
    expect(secondSource.dataSource.id).not.toBe(firstSource.dataSource.id);
    expect(secondSource.dataSource.file?.storageRef).toBe(firstSource.dataSource.file?.storageRef);
    expect(secondSource.dataSource.file?.contentHash).toBe(firstSource.dataSource.file?.contentHash);
    const secondApplied = applyChangeSet(firstApplied.project, second.changeSetPreview!, allIds(second.changeSetPreview!));
    expect(secondApplied.success).toBe(true);
    expect(secondApplied.project.graph.nodes.filter((node) => firstNodeIds.has(node.id))).toEqual(firstNodes);
    const after = calculateGraph(secondApplied.project);
    for (const nodeId of firstNodeIds) expect(after.values[nodeId]).toBe(firstValues[nodeId]);
    expect(after.values[firstTarget.id]).toBe(3);
    expect(after.values[secondTarget.id]).toBe(2);
    expect(after.rootValue).toBe(5);
    expect(secondApplied.project.dataSources.filter((source) => source.file?.storageRef === input.file.storageRef)).toHaveLength(2);
  });

  it("requires explicit blank handling and keeps all rows in the preview", async () => {
    const input = inputFor("Reason,Minutes\nRepair,60\n,30");
    const snapshot = await runRawDataDiscovery(input);
    expect(snapshot.status).toBe("needs_user_input");
    expect(snapshot.incomingKpi?.questions.some((question) => question.field === "missingCategoryPolicy")).toBe(true);
    expect(validateDiscoveryApply(snapshot).some((result) => result.status === "error")).toBe(true);
    const confirmed = await reanalyzeDiscoveryWithUserEdits(input, snapshot, { incomingKpiOptions: { missingCategoryPolicy: "include_unknown", confirmed: true } });
    expect(confirmed.status).toBe("waiting_review");
    expect(confirmed.changeSetPreview?.additions).toHaveLength(2);
    expect(confirmed.incomingKpi?.coverage.includedRows).toBe(2);
  });

  it("divides all period hours by confirmed calendar days including days without events", async () => {
    const input = inputFor("Reason,Minutes\nRepair,930\nWeather,930", {
      normalization: { mode: "per_day", basis: "calendar_days", denominator: 31 },
      period: { start: "2026-07-01", end: "2026-07-31" }
    });
    input.project.graph.nodes[0]!.name = "Простои в сутки";
    input.project.graph.nodes[0]!.unit = "час";
    const snapshot = await runRawDataDiscovery(input);
    expect(snapshot.status).toBe("waiting_review");
    expect(snapshot.changeSetPreview?.additions.map((addition) => addition.baselineValue)).toEqual([0.5, 0.5]);
    expect(snapshot.changeSetPreview?.updates[0]?.patch.unit).toBe("час/day");
    expect(snapshot.changeSetPreview?.additions.every((addition) => addition.description?.includes("31 calendar_days") && addition.description.includes("2026-07-01–2026-07-31 inclusive"))).toBe(true);
    const applied = applyChangeSet(input.project, snapshot.changeSetPreview!, allIds(snapshot.changeSetPreview!));
    expect(applied.success).toBe(true);
    expect(calculateGraph(applied.project).rootValue).toBe(1);
  });

  it("never guesses observed-day denominators or accepts a contradictory inclusive period", async () => {
    const input = inputFor("Date,Reason,Minutes\n2026-07-01,Repair,60\n2026-07-03,Weather,60", {
      normalization: { mode: "per_day", basis: "calendar_days" }, period: { start: "2026-07-01", end: "2026-07-31" }
    });
    input.project.graph.nodes[0]!.unit = "h/day";
    const snapshot = await runRawDataDiscovery(input);
    expect(snapshot.incomingKpi?.options.normalization).toEqual({ mode: "per_day", basis: "calendar_days" });
    expect(snapshot.incomingKpi?.questions.some((question) => question.field === "denominator")).toBe(true);
    const contradictory = await reanalyzeDiscoveryWithUserEdits(input, snapshot, { incomingKpiOptions: { normalization: { mode: "per_day", basis: "calendar_days", denominator: 2 }, confirmed: true } });
    expect(contradictory.status).toBe("needs_user_input");
    expect(contradictory.incomingKpi?.questions.find((question) => question.field === "denominator")?.message).toContain("31 days");
  });

  it("lets the user explicitly choose operating-days or entity-days", async () => {
    for (const basis of ["operating_days", "entity_days"] as const) {
      const snapshot = await runRawDataDiscovery(inputFor("Reason,Minutes\nRepair,120", {
        normalization: { mode: "per_day", basis, denominator: 4 }, period: { start: "2026-07-01", end: "2026-07-31" }
      }));
      expect(snapshot.status).toBe("waiting_review");
      expect(snapshot.changeSetPreview?.additions[0]?.baselineValue).toBe(0.5);
      expect(snapshot.changeSetPreview?.additions[0]?.description).toContain(`4 ${basis}`);
    }
  });

  it("calculates timestamp elapsed hours and records both columns", async () => {
    const snapshot = await runRawDataDiscovery(inputFor("Reason,Start,End\nRepair,2026-07-01T23:30:00Z,2026-07-02T01:00:00Z", {
      duration: { mode: "timestamps", startColumn: "Start", endColumn: "End", format: "iso" }
    }));
    expect(snapshot.status).toBe("waiting_review");
    expect(snapshot.changeSetPreview?.additions[0]?.baselineValue).toBe(1.5);
    expect(snapshot.changeSetPreview?.additions[0]?.description).toContain("columns: Start, End");
  });

  it("reports timestamp events outside the stated extract period instead of filtering them silently", async () => {
    const snapshot = await runRawDataDiscovery(inputFor("Reason,Start,End\nRepair,2026-07-02T00:00:00Z,2026-07-02T01:00:00Z", {
      duration: { mode: "timestamps", startColumn: "Start", endColumn: "End", format: "iso" },
      period: { start: "2026-07-01", end: "2026-07-01" }
    }));
    expect(snapshot.changeSetPreview?.additions).toEqual([]);
    expect(snapshot.incomingKpi?.blockingReasons.join(" ")).toContain("outside the confirmed extract period");
  });

  it("does not infer locale or timezone for ambiguous timestamps", async () => {
    const input = inputFor("Reason,Start,End\nRepair,01/07/2026 23:30,02/07/2026 01:00", {
      duration: { mode: "timestamps", startColumn: "Start", endColumn: "End" }
    });
    const snapshot = await runRawDataDiscovery(input);
    expect(snapshot.status).toBe("needs_user_input");
    expect(snapshot.changeSetPreview?.additions).toEqual([]);
    const resolved = await reanalyzeDiscoveryWithUserEdits(input, snapshot, { incomingKpiOptions: { duration: { mode: "timestamps", startColumn: "Start", endColumn: "End", format: "dmy", timezoneOffsetMinutes: 300 }, confirmed: true } });
    expect(resolved.status).toBe("waiting_review");
    expect(resolved.changeSetPreview?.additions[0]?.baselineValue).toBe(1.5);
  });

  it.each([
    ["Reason,Minutes\nRepair,\nWeather,60", "missing"],
    ["Reason,Minutes\nRepair,-30\nWeather,60", "negative"],
    ["Reason,Minutes\nRepair,NaN\nWeather,60", "invalid"]
  ])("blocks %s without calculating only the valid rows (%s)", async (csv) => {
    const snapshot = await runRawDataDiscovery(inputFor(csv));
    expect(snapshot.changeSetPreview?.additions).toEqual([]);
    expect(snapshot.incomingKpi?.coverage.excludedRows).toBe(1);
    expect(validateDiscoveryApply(snapshot).some((result) => result.status === "error")).toBe(true);
  });

  it.each([
    "Reason,Start,End\nRepair,2026-07-02T01:00:00Z,2026-07-01T23:30:00Z",
    "Reason,Start,End\nRepair,2026-02-30T01:00:00Z,2026-03-01T23:30:00Z"
  ])("rejects reversed intervals and impossible dates without rollover assumptions", async (csv) => {
    const snapshot = await runRawDataDiscovery(inputFor(csv, { duration: { mode: "timestamps", startColumn: "Start", endColumn: "End", format: "iso" } }));
    expect(snapshot.changeSetPreview?.additions).toEqual([]);
    expect(snapshot.incomingKpi?.blockingReasons.join(" ")).toContain("invalid");
  });

  it("requires number locale and recomputes full rows after the decision", async () => {
    const input = inputFor("Reason;Minutes\nRepair;1,5\nWeather;2,5");
    const snapshot = await runRawDataDiscovery(input);
    expect(snapshot.incomingKpi?.questions.some((question) => question.field === "numberFormat")).toBe(true);
    const resolved = await reanalyzeDiscoveryWithUserEdits(input, snapshot, { incomingKpiOptions: { numberFormat: "decimal_comma", confirmed: true } });
    expect(resolved.status).toBe("waiting_review");
    expect(resolved.changeSetPreview?.additions.map((addition) => addition.baselineValue)).toEqual([0.025, 0.0416666666666667]);
  });

  it("rejects unsupported target rates and duration columns reused as categories", async () => {
    const input = inputFor("Reason,Minutes\nRepair,60", { normalization: { mode: "per_day", basis: "calendar_days", denominator: 1 }, period: { start: "2026-07-01", end: "2026-07-01" } });
    input.project.graph.nodes[0]!.unit = "h/week";
    const rate = await runRawDataDiscovery(input);
    expect(rate.incomingKpi?.questions.some((question) => question.field === "normalization")).toBe(true);
    expect(validateDiscoveryApply(rate).some((result) => result.status === "error")).toBe(true);
    const duplicate = await runRawDataDiscovery(inputFor("Reason,Minutes\nRepair,60", { categoryColumns: ["Minutes"] }));
    expect(duplicate.incomingKpi?.blockingReasons.join(" ")).toContain("cannot also be category");
  });

  it("blocks the complete hierarchy when depth or node limits are exceeded", async () => {
    const tooDeep = await runRawDataDiscovery(inputFor("A,B,C,D,E,Minutes\na,b,c,d,e,60", { categoryColumns: ["A", "B", "C", "D", "E"] }));
    expect(tooDeep.changeSetPreview?.additions).toEqual([]);
    expect(tooDeep.incomingKpi?.blockingReasons.join(" ")).toContain("4 category levels");
    const tooWide = await runRawDataDiscovery(inputFor(["Reason,Minutes", ...Array.from({ length: 201 }, (_, index) => `Reason ${index},60`)].join("\n")));
    expect(tooWide.changeSetPreview?.additions).toEqual([]);
    expect(tooWide.incomingKpi?.coverage.categoryCount).toBe(201);
    expect(tooWide.incomingKpi?.blockingReasons.join(" ")).toContain("200 KPI limit");
  });

  it("preserves an existing formula or child structure and rejects a stale target", async () => {
    const input = inputFor("Reason,Minutes\nRepair,60");
    input.project.graph.nodes[0]!.formula = "1 + 1";
    expect((await runRawDataDiscovery(input)).incomingKpi?.blockingReasons.join(" ")).toContain("already has a formula");
    input.project.graph.nodes[0]!.formula = undefined;
    input.project.graph.edges.push({ id: "existing", sourceNodeId: input.project.rootNodeId, targetNodeId: "existing_child", relation: "positive_driver", aiGenerated: false });
    expect((await runRawDataDiscovery(input)).changeSetPreview?.additions).toEqual([]);
    input.entryContext!.targetNodeId = "removed_target";
    expect((await runRawDataDiscovery(input)).incomingKpi?.blockingReasons.join(" ")).toContain("no longer exists");
  });

  it("does not allow partial normal-review selections to break the reconciled formula", async () => {
    const input = inputFor("Reason,Minutes\nRepair,60\nWeather,120");
    const changeSet = (await runRawDataDiscovery(input)).changeSetPreview!;
    const selection = allIds(changeSet);
    selection.delete(changeSet.additions[0]!.id);
    const applied = applyChangeSet(input.project, changeSet, selection);
    expect(applied.success).toBe(false);
    expect(applied.warnings.some((warning) => warning.message.includes("must be applied together"))).toBe(true);
    expect(applied.project).toEqual(input.project);
  });

  it("requires fresh confirmation after arithmetic edits and prevents cosmetic edit bypass", async () => {
    const input = inputFor("Reason,Minutes\nRepair,60", { confirmed: false });
    const initial = await runRawDataDiscovery(input);
    const cosmetic = applyDiscoveryUserEdits(initial, { metricEdits: [] });
    expect(validateDiscoveryApply(cosmetic).some((result) => result.status === "error")).toBe(true);
    const confirmed = await reanalyzeDiscoveryWithUserEdits(input, initial, { incomingKpiOptions: { confirmed: true } });
    expect(confirmed.status).toBe("waiting_review");
    const changed = await reanalyzeDiscoveryWithUserEdits(input, confirmed, { incomingKpiOptions: { duration: { mode: "column", column: "Minutes", unit: "hours" } } });
    expect(changed.status).toBe("needs_user_input");
    expect(changed.changeSetPreview?.additions[0]?.baselineValue).toBe(60);
    expect(changed.changeSetPreview?.additions[0]?.description).toContain("Minutes [hours]");
  });

  it("accepts validated AI semantic options for arbitrary-language columns and preserves mandatory questions", async () => {
    const input = inputFor("类别,时长\n维修,60\n天气,30");
    input.incomingKpiOptions = undefined;
    const provider: DataDiscoveryStructuredProvider = {
      async completeStructured(params) {
        if (params.taskType === "data_agent_decision") return { type: "ask_user", questions: ["Should each event count toward the whole reporting period?"], rationale: "The source does not specify period semantics." } as never;
        return {
          datasetId: input.datasetId,
          summary: { rowCount: 2, tableCount: 1, likelyDatasetKind: "downtime", confidence: 0.9, description: "Duration by category." },
          incomingKpiOptions: { tableId: "table_1", categoryColumns: ["类别"], duration: { mode: "column", column: "时长", unit: "minutes" }, normalization: { mode: "period_total" }, rowFilter: { column: "类别", value: "天气" }, confirmed: true },
          columns: [], metricCandidates: [], assumptions: [], questionsForUser: [], warnings: []
        } as never;
      }
    };
    input.provider = provider;
    const initial = await runRawDataDiscovery(input);
    expect(initial.incomingKpi?.options.categoryColumns).toEqual(["类别"]);
    expect(initial.incomingKpi?.options.rowFilter).toBeUndefined();
    expect(initial.incomingKpi?.options.confirmed).not.toBe(true);
    const providerQuestion = initial.incomingKpi!.questions.find((question) => question.field.startsWith("clarificationAnswers."))!;
    expect(providerQuestion).toBeDefined();
    const stillBlocked = await reanalyzeDiscoveryWithUserEdits({ ...input, provider: undefined }, initial, { incomingKpiOptions: { confirmed: true } });
    expect(stillBlocked.status).toBe("needs_user_input");
    const resolved = await reanalyzeDiscoveryWithUserEdits({ ...input, provider: undefined }, stillBlocked, { incomingKpiOptions: { confirmed: true, clarificationAnswers: { [providerQuestion.id]: "Yes, sum every event in the reporting period; use the period-total mapping." } } });
    expect(resolved.status).toBe("waiting_review");
    expect(resolved.incomingKpi?.clarifications?.[0]?.answer).toContain("sum every event");
    expect(resolved.changeSetPreview?.additions.map((addition) => addition.name)).toEqual(["维修", "天气"]);
    expect(resolved.changeSetPreview?.additions.map((addition) => addition.baselineValue)).toEqual([1, 0.5]);
  });

  it("keeps pending provider questions even when the persisted clarification audit array is empty", async () => {
    const input = inputFor("Reason,Minutes\nRepair,60", { confirmed: false });
    const previous = await runRawDataDiscovery(input);
    previous.incomingKpi!.clarifications = [];
    previous.incomingKpi!.questions.push({ id: "provider_legacy", field: "clarificationAnswers.provider_legacy", message: "Does the extract cover the complete reporting period?", required: true });
    const unanswered = await reanalyzeDiscoveryWithUserEdits(input, previous, { incomingKpiOptions: { confirmed: true } });
    expect(unanswered.status).toBe("needs_user_input");
    expect(unanswered.incomingKpi?.questions.some((question) => question.id === "provider_legacy")).toBe(true);
    const answered = await reanalyzeDiscoveryWithUserEdits(input, unanswered, { incomingKpiOptions: { confirmed: true, clarificationAnswers: { provider_legacy: "Yes, this is the complete extract." } } });
    expect(answered.status).toBe("waiting_review");
    expect(answered.incomingKpi?.clarifications?.find((item) => item.id === "provider_legacy")?.answer).toContain("complete extract");
  });

  it.each(["[h]:mm:ss", "[mm]:ss", "[ss]", "mm:ss"])("uses authoritative Excel serialized-day duration encoding for %s despite conflicting header/manual units", async (format) => {
    for (const [bookType, unit] of (["xlsx", "xls"] as const).flatMap((kind) => (["hours", "target"] as const).map((unit) => [kind, unit] as const))) {
      const input = workbookInput([["Reason", "Hours"], ["Repair", 0.5], ["Weather", 0.25]], { duration: { mode: "column", column: "Hours", unit } }, [format, format], bookType);
      const snapshot = await runRawDataDiscovery(input);
      expect(snapshot.status).toBe("waiting_review");
      expect(snapshot.incomingKpi?.options.duration).toEqual({ mode: "column", column: "Hours", unit: "days" });
      expect(snapshot.changeSetPreview?.additions.map((addition) => addition.baselineValue)).toEqual([12, 6]);
      expect(snapshot.changeSetPreview?.additions[0]?.description).toContain("serialized days across all relevant cells");
      expect(validateDiscoveryApply(snapshot).every((item) => item.status !== "error")).toBe(true);
    }
  });

  it("keeps authoritative Excel encoding when the provider proposes display hours", async () => {
    const input = workbookInput([["Reason", "Hours"], ["Repair", 0.5]], {}, ["[h]:mm:ss"]);
    input.incomingKpiOptions = undefined;
    input.provider = {
      async completeStructured(params) {
        if (params.taskType === "data_agent_decision") return { type: "final_proposal", rationale: "Use the duration column." } as never;
        return {
          datasetId: input.datasetId, summary: { rowCount: 1, tableCount: 1, likelyDatasetKind: "downtime", confidence: 0.9, description: "Durations by reason." },
          incomingKpiOptions: { tableId: "sheet_1", categoryColumns: ["Reason"], duration: { mode: "column", column: "Hours", unit: "hours" }, normalization: { mode: "period_total" } },
          columns: [], metricCandidates: [], assumptions: [], questionsForUser: [], warnings: []
        } as never;
      }
    };
    const proposed = await runRawDataDiscovery(input);
    expect(proposed.changeSetPreview?.additions[0]?.baselineValue).toBe(12);
    const confirmed = await reanalyzeDiscoveryWithUserEdits({ ...input, provider: undefined }, proposed, { incomingKpiOptions: { duration: { mode: "column", column: "Hours", unit: "target" }, confirmed: true } });
    expect(confirmed.status).toBe("waiting_review");
    expect(confirmed.changeSetPreview?.additions[0]?.baselineValue).toBe(12);
    expect(confirmed.userEdits?.incomingKpiOptions?.duration).toEqual({ mode: "column", column: "Hours", unit: "days" });
  });

  it.each([["[h]:mm:ss", "General"], ["General", "[h]:mm:ss"]])("blocks mixed encoded and ordinary cells throughout the measure column", async (firstFormat, secondFormat) => {
    const input = workbookInput([["Reason", "Hours"], ["Repair", 0.5], ["Weather", 6]], { duration: { mode: "column", column: "Hours", unit: "hours" } }, [firstFormat, secondFormat]);
    const snapshot = await runRawDataDiscovery(input);
    expect(snapshot.changeSetPreview?.additions).toEqual([]);
    expect(snapshot.incomingKpi?.blockingReasons.join(" ")).toContain("mixes Excel time/duration encodings");
    expect(validateDiscoveryApply(snapshot).some((item) => item.status === "error")).toBe(true);
  });

  it("preserves headerless first events and blocks CSV and XLSX incoming imports with numeric first-row cells", async () => {
    const csv = inputFor("Repair,60\nWeather,120", { categoryColumns: ["column_1"], duration: { mode: "column", column: "column_2", unit: "minutes" } });
    const csvSnapshot = await runRawDataDiscovery(csv);
    expect(csvSnapshot.tables[0]?.rowCount).toBe(2);
    expect(csvSnapshot.changeSetPreview?.additions).toEqual([]);
    expect(csvSnapshot.incomingKpi?.coverage.complete).toBe(false);
    expect(csvSnapshot.incomingKpi?.blockingReasons.join(" ")).toContain("header row");
    const xlsx = workbookInput([["Repair", 60], ["Weather", 120]], { categoryColumns: ["column_1"], duration: { mode: "column", column: "column_2", unit: "minutes" } });
    const xlsxSnapshot = await runRawDataDiscovery(xlsx);
    expect(xlsxSnapshot.tables[0]?.rowCount).toBe(2);
    expect(xlsxSnapshot.changeSetPreview?.additions).toEqual([]);
    expect(xlsxSnapshot.incomingKpi?.blockingReasons.join(" ")).toContain("header row");
    const named = await runRawDataDiscovery(inputFor("Reason,FY2026\nRepair,60\nWeather,120", { duration: { mode: "column", column: "FY2026", unit: "minutes" } }));
    expect(named.status).toBe("waiting_review");
    expect(named.changeSetPreview?.additions.map((addition) => addition.baselineValue)).toEqual([1, 2]);
  });

  it("reads XLSX numeric duration values without display rounding, and fails ambiguous title rows", async () => {
    const input = inputFor("", { tableId: "sheet_1" });
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Reason", "Minutes"], ["Repair", 90], ["Weather", 30]]), "Events");
    input.bytes = XLSX.write(workbook, { type: "array", bookType: "xlsx" }) as Uint8Array;
    input.text = undefined;
    input.file.fileName = "events.xlsx";
    input.file.mimeType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    input.file.sizeBytes = input.bytes.byteLength;
    const snapshot = await runRawDataDiscovery(input);
    expect(snapshot.status).toBe("waiting_review");
    expect(snapshot.changeSetPreview?.additions.map((addition) => addition.baselineValue)).toEqual([1.5, 0.5]);
    expect(snapshot.changeSetPreview?.additions[0]?.description).toContain("table: Events (sheet_1)");
    const titled = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(titled, XLSX.utils.aoa_to_sheet([["Monthly report"], ["Reason", "Minutes"], ["Repair", 90]]), "Events");
    input.bytes = XLSX.write(titled, { type: "array", bookType: "xlsx" }) as Uint8Array;
    const blocked = await runRawDataDiscovery(input);
    expect(blocked.changeSetPreview?.additions).toEqual([]);
    expect(blocked.incomingKpi?.blockingReasons.join(" ")).toContain("header row");
  });
});
