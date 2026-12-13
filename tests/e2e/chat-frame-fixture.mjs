import { layoutGraph } from "../../packages/vdt-core/src/index.ts";

// Same four-way additive shape and comparison scenario as quick-edit-scale.
export function tree(size) {
  const dates = { createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
  const id = n => ["north_volume", "east_volume", "west_volume"][n - size + 3] ?? "item_" + n;
  const nodes = Array.from({ length: size }, (_, i) => {
    const children = [1, 2, 3, 4].map(j => i * 4 + j).filter(j => j < size);
    return { ...dates, id: id(i), name: ["North Volume", "East Volume", "West Volume"][i - size + 3] ?? "Item " + i,
      status: "ai_suggested", unit: "units/month", aiGenerated: false, ...(children.length
        ? { type: i ? "calculated" : "root_kpi", formula: children.map(id).join(" + ") }
        : { type: "input", baselineValue: 10, valueStatus: "user_provided_value",
          valueSource: { sourceTier: "user_input", note: "Original baseline" } }) };
  });
  const edges = nodes.slice(1).map((n, i) => ({ id: "edge_" + i, sourceNodeId: id(Math.floor(i / 4)), targetNodeId: n.id,
    aiGenerated: false, relation: "additive_component" }));
  const graph = { nodes, edges };
  const positions = layoutGraph(graph, id(0)).positions;
  const offset = positions.get(id(0)).y - 160;
  for (const node of nodes) {
    const { x, y } = positions.get(node.id);
    node.position = { x, y: y - offset };
  }
  return { ...dates, id: "tree_" + size, name: "Monthly volume", rootNodeId: id(0), graph,
    aiSettings: { defaultProviderId: "mock" }, dataSources: [], versions: [], scenarios: [{ ...dates, id: "reference",
      name: "Comparison", isMain: true, overrides: [{ nodeId: id(size - 4), value: 7, reason: "Separate comparison" }] }] };
}

export const history = Array.from({ length: 203 }, (_, i) => ({
  runId: "prior", id: "prior_" + i, createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
  role: i % 2 ? "assistant" : "user", kind: i % 2 ? "assistant_message" : "instruction",
  text: (i % 2 ? "I checked the monthly total " : "Check the monthly total ") + i + "."
}));

export function summarize(rows) {
  const stats = key => {
    const sorted = rows.map(row => row[key]).filter(Number.isFinite).sort((a, b) => a - b);
    const p = share => sorted[Math.ceil(sorted.length * share) - 1] ?? null;
    return { observed: sorted.length, p50: p(.5), p95: p(.95), max: p(1) };
  };
  const savedInTime = rows.filter(row => row.correct && Number.isFinite(row.savedFrameMs) && row.savedFrameMs <= 10_000).length;
  const feedbackInTime = rows.filter(row => Number.isFinite(row.feedbackMs) && row.feedbackMs <= 150).length;
  return {
    attempts: rows.length, errors: rows.filter(row => row.error).length,
    correct: rows.filter(row => row.correct).length, savedInTime, feedbackInTime,
    meetsFixtureTargets: rows.length >= 30 && rows.every(row => row.correct && !row.error)
      && savedInTime >= .95 * rows.length && feedbackInTime >= .95 * rows.length,
    ...Object.fromEntries(["feedbackMs", "savedFrameMs", "commentMs", "first-saved-update",
      "snapshotTransferMs", "afterTransferMs", "renderMs", "sqliteMs", "validationMs", "serializeMs",
      "snapshotBytes", "heapBytes", "serverRssBytes", "browserProcesses"].map(key => [key, stats(key)]))
  };
}
