import { expect, type Page } from "@playwright/test";
import { calculateGraph } from "../../packages/vdt-core/src/formula/calculate";
import { calculateScenarioGraph } from "../../packages/vdt-core/src/scenario/scenario";
import type { VdtNode, VdtProject } from "../../packages/vdt-core/src/types";
import type { KpiSuggestionModelOutput } from "../../packages/vdt-core/src/suggestions/model-output";
import { createSmartBrowserFixture } from "./smart-kpi-fixture";

// SMART-01 and SMART-02 in eval/open-alpha. Two different units make a swapped value detectable.
const date = "2026-01-01T00:00:00.000Z";
const common = { createdAt: date, updatedAt: date, status: "accepted" as const, aiGenerated: false };
const targetNodeId = "returns";
const input = (id: string, name: string, baselineValue: number, unit: string, y: number): VdtNode => ({
  ...common, id, name, type: "input", position: { x: 355, y }, baselineValue, unit,
  valueStatus: "user_provided_value", valueSource: { sourceTier: "user_input", note: name + " from the monthly statement" }
});
const inputs = [
  input("quantity", "Items sold", 120, "item", -180),
  input("price", "Unit price", 50, "USD/item", 0),
  input("discount", "Discount", .1, "fraction", 180),
  input(targetNodeId, "Returns", 500, "USD", 360)
];
const project: VdtProject = {
  id: "net_revenue_tree", name: "Net revenue", rootNodeId: "net_revenue",
  businessContext: "Monthly retail sales in USD. Returns are deducted after discounts. The returns ledger tracks the count of refunds and the mean USD amount per refund.",
  graph: { nodes: [
    { ...common, id: "net_revenue", name: "Net revenue", type: "root_kpi", unit: "USD",
      formula: "quantity * price * (1 - discount) - returns" },
    ...inputs
  ], edges: inputs.map(node => ({ id: "edge_" + node.id, sourceNodeId: "net_revenue", targetNodeId: node.id,
    relation: "formula_dependency", aiGenerated: false })) },
  scenarios: [{ id: "price_sensitivity", name: "Higher price", isMain: true, overrides: [{ nodeId: "price", value: 60 }],
    createdAt: date, updatedAt: date }],
  dataSources: [], versions: [], aiSettings: { defaultProviderId: "mock" }, createdAt: date, updatedAt: date
};

const suggestion: KpiSuggestionModelOutput = {
  status: "ready", rationale: "The refund count times the average refund gives total returns.", limitations: [],
  groups: [{ id: "return_amount", title: "Refunds", recipeId: null, selectionMode: "all", requiredKeys: ["count", "average"],
    formula: "count * average", limitations: [], children: [
      { key: "count", name: "Refund count", conceptKey: "refund_count", unit: "refund", existingNodeId: null, description: null },
      { key: "average", name: "Average refund", conceptKey: "average_refund", unit: "USD/refund", existingNodeId: null, description: null }
    ] }]
};

export const createReturnsFixture = (page: Page, configureExecution = true) => createSmartBrowserFixture(page, "formula", 1, {
  configureExecution, scenario: { project, suggestion, targetNodeId }
});

export async function savedTree(page: Page, id: string) {
  const response = await page.request.get(`/api/vdt/vdts/${id}`, { timeout: 60_000 });
  expect(response.ok()).toBeTruthy();
  return await response.json() as { activeProject: VdtProject; revisions: { id: string }[] };
}

export function checkRetailTree(before: VdtProject, after: VdtProject, returns: number) {
  expect(calculateGraph(after).values.returns).toBe(returns);
  expect(calculateGraph(after).rootValue).toBe(5400 - returns);
  expect(calculateScenarioGraph(after, after.scenarios[0]!).rootValue).toBe(6480 - returns);
  expect(after.scenarios).toEqual(before.scenarios);
  expect(after.dataSources).toEqual(before.dataSources);
  // Add runs auto-layout. Only coordinates and the edit timestamp may move on existing nodes.
  const semanticFields = ({ position, updatedAt, ...rest }: VdtNode) => rest;
  for (const original of before.graph.nodes.filter(n => n.id !== targetNodeId)) {
    const current = after.graph.nodes.find(n => n.id === original.id);
    expect(current && semanticFields(current)).toEqual(semanticFields(original));
  }
  expect(after.graph.edges).toEqual(expect.arrayContaining(before.graph.edges));
}
