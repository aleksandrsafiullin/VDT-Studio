import { productionVolumeProject } from "@vdt-studio/vdt-core";
import { modelAgentStructuredTurnSchema } from "@vdt-studio/vdt-agent-runtime";
import { describe, expect, it } from "vitest";
import { LocalModelKnowledge } from "./local-model-knowledge";
import { localModelWorkingContext } from "./local-model-context";
import { toProviderJsonSchema } from "./provider-json-schema";
import { groundExistingIds, LocalModelOutputSchema } from "./local-model-output-schema";

const envelope = toProviderJsonSchema(modelAgentStructuredTurnSchema);
const addSchema = { type: "object", properties: { parentNodeId: { type: "string" }, name: { type: "string" } }, required: ["parentNodeId", "name"], additionalProperties: false };
const initial = JSON.stringify({ delta: { type: "initial_context", context: { tools: [{ name: "vdt.add_driver", inputJsonSchema: addSchema }] } } });
function calls(schema: unknown) {
  const value = schema as { properties: { action: { anyOf: Array<{ properties: { batch?: { properties: { calls: { maxItems: number; items: { anyOf: Array<{ properties: { toolName: { const: string }; args: typeof addSchema } }> } } } } } }> } } };
  return value.properties.action.anyOf.find((option) => option.properties.batch)!.properties.batch!.properties.calls;
}

function allCalls(schema: unknown): Array<ReturnType<typeof calls>> {
  const value = schema as { properties: { action: { anyOf: Array<{ properties: { batch?: { properties: { calls: ReturnType<typeof calls> } } } }> } } };
  return value.properties.action.anyOf.flatMap((option) => option.properties.batch ? [option.properties.batch.properties.calls] : []);
}

function names(schema: unknown) {
  return allCalls(schema).flatMap((batch) => batch.items.anyOf.map((tool) => tool.properties.toolName.const)).sort();
}

describe("native local tool argument constraints", () => {
  it("keeps unrelated catalog cards out of an unpinned structural search decision", () => {
    const context = new LocalModelOutputSchema();
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { tools:
      ["skill.list", "skill.read", "skill.search", "skill.select", "skill.report_gap"].map(name => ({
        name, inputJsonSchema: { type: "object", properties: { skillId: { type: "string" } } }
      }))
    } } });
    const resolution = { catalogBrowsed: true, gapAvailable: true, gapReported: false, readReceipts: [] };
    const observation = { constructingTree: true, needsStructure: true, readinessPurpose: "structural_model",
      discoveredSkillIds: ["catalog_only", "scoped"] };
    expect(names(context.forPrompt(envelope, prompt, { ...observation, skillResolution: resolution })))
      .toEqual(["skill.search"]);
    expect(names(context.forPrompt(envelope, prompt, { ...observation, skillResolution: { ...resolution, searchCandidateIds: [] } })))
      .toEqual(["skill.report_gap"]);
    const scoped = context.forPrompt(envelope, prompt, { ...observation, skillResolution: { ...resolution, searchCandidateIds: ["scoped"] } });
    expect(names(scoped)).toEqual(["skill.read"]);
    expect(scoped).toMatchObject({ properties: { action: { anyOf: expect.arrayContaining([
      expect.objectContaining({ properties: expect.objectContaining({ type: { type: "string", const: "question" } }) })
    ]) } } });
    const read = allCalls(scoped).flatMap(batch => batch.items.anyOf).find(tool => tool.properties.toolName.const === "skill.read");
    expect(read?.properties.args).toMatchObject({ properties: { skillId: { enum: ["scoped"] } } });
  });

  it.each(["explicit", "automatic"] as const)("requires successful current scoped discovery and exact reads before a structural gap (%s)", selection => {
    const context = new LocalModelOutputSchema();
    const knowledge = new LocalModelKnowledge();
    const searchNames = ["skill.list", "skill.read", "skill.search", "skill.select", "skill.report_gap", "run.propose_outcome"];
    const tools = searchNames.map(name => ({ name, inputJsonSchema: { type: "object", properties: { skillId: { type: "string" } } } }));
    const brief = { skillResolution: "agent_semantic", ...(selection === "explicit"
      ? { outcome: "structural_model" } : { outcomeSelection: "automatic" }) };
    const format = (delta: object, extra = {}) => {
      const prompt = JSON.stringify({ delta });
      knowledge.observePrompt(prompt);
      return names(context.forPrompt(envelope, prompt, { constructingTree: true, needsStructure: true,
        readinessPurpose: "structural_model", discoveredSkillIds: knowledge.discoveredSkillIds(), skillResolution: knowledge.skillResolution(), ...extra }));
    };
    let call = 0;
    const succeeded = (toolName: string, output: object, status = "succeeded", resultCode = "OK", identified = true) => format({
      type: "tool_results", results: [{ toolName, status, resultCode, ...(identified ? { externalCallId: `call-${++call}` } : {}), payload: { output } }]
    });
    const skill = { id: "current.measurement_method", version: 2, contentHash: `sha256:${"e".repeat(64)}` };
    expect(format({ type: "initial_context", context: { brief, tools } })).toEqual(["skill.list"]);
    if (selection === "automatic") succeeded("run.propose_outcome", { outcome: "structural_model" });
    expect(succeeded("skill.list", { skills: [skill], nextOffset: 16 })).toEqual(["skill.list", "skill.search"]);
    expect(succeeded("skill.list", { skills: [], nextOffset: null })).toEqual(["skill.search"]);
    expect(succeeded("skill.search", { candidates: [] }, "failed")).toEqual(["skill.search"]);
    expect(succeeded("skill.search", { candidates: [] }, "succeeded", "NOT_OK")).toEqual(["skill.search"]);
    expect(succeeded("skill.search", { candidates: [] }, "succeeded", "OK", false)).toEqual(["skill.search"]);
    expect(succeeded("skill.search", { candidates: [skill] }, "succeeded", "OK", false)).toEqual(["skill.search"]);
    expect(succeeded("skill.search", { candidates: [{ id: skill.id }] })).toEqual(["skill.search"]);
    expect(succeeded("skill.search", { candidates: [skill] })).toEqual(["skill.read"]);
    expect(succeeded("skill.search", { candidates: [] })).toEqual(["skill.read"]);
    expect(succeeded("skill.read", { ...skill, version: 1, readReceiptId: "old-read" })).toEqual(["skill.read", "skill.search"]);
    const failedRead = { toolName: "skill.read", status: "failed", resultCode: "SKILL_NOT_FOUND", externalCallId: "failed-read",
      payload: { error: { code: "SKILL_NOT_FOUND" } } };
    expect(format({ type: "checkpoint_inputs", inputs: [], checkpointDelta: { type: "tool_results", results: [failedRead] } }))
      .toEqual(["skill.read", "skill.search"]);
    expect(succeeded("skill.search", { candidates: [skill] })).toEqual(["skill.read"]);
    expect(succeeded("skill.read", {})).toEqual(["skill.read", "skill.search"]);
    expect(format({ type: "checkpoint_inputs", inputs: [], checkpointDelta: { type: "tool_results", results: [{
      toolName: "skill.read", status: "succeeded", resultCode: "OK", externalCallId: "misdirected-read",
      payload: { output: { ...skill, id: "other.method", readReceiptId: "unrelated-read" } }
    }] } })).toEqual(["skill.read", "skill.search"]);
    expect(succeeded("skill.read", { ...skill, readReceiptId: "exact-read" })).toEqual(["skill.report_gap", "skill.select"]);
    const nextCandidate = { ...skill, id: "other.current_method" };
    expect(succeeded("skill.search", { candidates: [skill, nextCandidate] })).toEqual(["skill.read"]);
    expect(succeeded("skill.read", { ...skill, readReceiptId: "repeat-read" })).toEqual(["skill.read", "skill.search"]);
    expect(succeeded("skill.read", { ...nextCandidate, readReceiptId: "second-exact-read" })).toEqual(["skill.report_gap", "skill.select"]);
    expect(format({ type: "human_inputs", inputs: [{ type: "user_instruction", text: "Change the measurement boundary." }] }))
      .toEqual(["skill.search"]);
    expect(succeeded("skill.search", { candidates: [] }, "replayed")).toEqual(["skill.search"]);
    expect(succeeded("skill.search", { candidates: [] })).toEqual(["skill.report_gap"]);
    expect(format({ type: "tool_results", results: [] }, { skillMethodConfirmationRequired: true })).toEqual(["skill.report_gap"]);
    const general = { ...skill, id: "generic.logical_kpi_decomposition", readReceiptId: "review-general", excerpt: "Choose a mathematical family." };
    expect(succeeded("skill.report_gap", { ...general, outcome: "confirmation_required", catalogOutcome: "no_applicable_skill" }))
      .toEqual(["skill.search", "skill.select"]);
    expect(knowledge.skillResolution()?.selectedSkillId).toBeUndefined();
  });

  it("narrows the version command to restore for an explicitly selected saved ID", () => {
    const branch = (kind: string) => ({ type: "object", properties: { kind: { type: "string", const: kind }, versionId: { type: "string" } } });
    const schema = { anyOf: [branch("save"), branch("restore")] };
    expect(groundExistingIds("version.edit", schema, { requestedRestoreVersionId: "saved_revision" })).toMatchObject({
      properties: { kind: { const: "restore" }, versionId: { const: "saved_revision" } }
    });
    expect(groundExistingIds("version.edit", schema)).toBe(schema);
  });

  it("uses the Gateway's ready layer and factor kinds for structural additions", () => {
    const context = new LocalModelOutputSchema();
    const driver = { ...addSchema, properties: { ...addSchema.properties, nodeId: { type: "string" }, type: { type: "string" } } };
    const tools = [
      { name: "vdt.add_driver", inputJsonSchema: driver },
      { name: "vdt.add_drivers_batch", inputJsonSchema: { type: "object", properties: { drivers: { type: "array", items: driver } } } },
      { name: "vdt.set_formula", inputJsonSchema: { type: "object" } }
    ];
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { brief: { mode: "continue_project" }, tools } } });
    const constructionPlan = { additions: [{ parentNodeId: "root", nodeIds: ["subtotal"] }],
      plannedKinds: { subtotal: "calculated" }, calculatedIds: [] };
    const stage = context.forPrompt(envelope, prompt, { constructingTree: true, readinessPurpose: "structural_model", constructionPlan });
    expect(names(stage)).toEqual(["vdt.add_driver"]);
    expect(calls(stage).items.anyOf[0]?.properties.args).toMatchObject({ properties: {
      parentNodeId: { const: "root" }, nodeId: { enum: ["subtotal"] }, type: { const: "calculated" }
    } });
  });

  it("advances the named workbook delivery after each verified result", () => {
    const context = new LocalModelOutputSchema();
    const branch = (kind: string) => ({ type: "object", properties: { kind: { type: "string", const: kind }, name: { type: "string" } } });
    const tools = ["scenario.save", "version.edit", "export.excel", "run.request_finish"].map(name => ({
      name, inputJsonSchema: name === "version.edit" ? { anyOf: [branch("save"), branch("rename")] } : { type: "object" }
    }));
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { brief: { mode: "continue_project" }, tools } } });
    const scope = (nextTool: string) => ({ constructingTree: false, namedWorkbookDelivery: { versionName: "Management review", nextTool } });
    const save = context.forPrompt(envelope, prompt, scope("version.edit"));
    expect(names(save)).toEqual(["version.edit"]);
    expect(calls(save).items.anyOf[0]?.properties.args).toMatchObject({
      properties: { kind: { const: "save" }, name: { const: "Management review" } }
    });
    const delta = JSON.stringify({ delta: { type: "tool_results", results: [] } });
    expect(names(context.forPrompt(envelope, delta, scope("export.excel")))).toEqual(["export.excel"]);
    expect(names(context.forPrompt(envelope, delta, scope("run.request_finish")))).toEqual(["run.request_finish"]);
    expect(names(context.forPrompt(envelope, delta, { constructingTree: false }))).toContain("version.edit");
    const rejected = JSON.stringify({ delta: { type: "tool_results", results: [{ toolName: "export.excel", status: "failed" }] } });
    expect(names(context.forPrompt(envelope, rejected, scope("export.excel")))).toContain("scenario.save");
  });

  it("binds the workbook selector to a resolved user target while keeping it optional", () => {
    const schema = { type: "object", properties: { scenarioId: { type: "string" }, scenarioName: { type: "string" } }, additionalProperties: false };
    const scope = { requestedWorkbookScenario: { id: "saved_target", name: "Plan A" } };
    expect(groundExistingIds("export.excel", schema, scope)).toEqual({
      ...schema,
      properties: { scenarioId: { type: "string", const: "saved_target" }, scenarioName: { type: "string", const: "Plan A" } }
    });
    expect(groundExistingIds("export.excel", schema)).toBe(schema);
    expect(groundExistingIds("scenario.compare", schema, scope)).toBe(schema);
  });

  it("grounds exact comparison IDs only when every scenario is present", () => {
    const comparison = { type: "object", properties: { scenarioId: { type: "string" } }, required: ["scenarioId"], additionalProperties: false };
    const baseline = { ...productionVolumeProject.scenarios[0]!, id: "baseline" };
    const recovery = { ...baseline, id: `scenario_${"ab".repeat(32)}`, name: "Recovery", isMain: false };
    const complete = localModelWorkingContext({ ...productionVolumeProject, scenarios: [baseline, recovery] }, 7);
    expect(groundExistingIds("scenario.compare", comparison, complete)).toEqual({
      ...comparison, properties: { scenarioId: { type: "string", enum: ["baseline", recovery.id] } }
    });
    const nameOnly = { ...comparison, properties: { scenarioName: { type: "string" } }, required: ["scenarioName"] };
    expect(groundExistingIds("scenario.compare", nameOnly, complete)).toStrictEqual(nameOnly);
    const scenarios = Array.from({ length: 13 }, (_, index) => ({ ...recovery, id: `scenario_${index}` }));
    const truncated = localModelWorkingContext({ ...productionVolumeProject, scenarios }, 7);
    expect(truncated).toMatchObject({ scenarios: Array.from({ length: 12 }, (_, index) => expect.objectContaining({ id: `scenario_${index}` })), scenariosTruncated: true });
    expect(groundExistingIds("scenario.compare", comparison, truncated)).toStrictEqual(comparison);
  });

  it("grounds dataset, table and column identities only in successful source observations", () => {
    const context = new LocalModelOutputSchema();
    const query = { type: "object", properties: {
      datasetId: { type: "string" }, tableId: { type: "string" },
      groupBy: { type: "array", items: { type: "string" } },
      metrics: { type: "array", items: { type: "object", properties: { column: { type: "string" }, denominatorColumn: { type: "string" } } } },
      filters: { type: "array", items: { type: "object", properties: { column: { type: "string" } } } }
    } };
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { tools:
      ["data.list_sources", "data.inspect", "data.read_rows", "data.aggregate", "data.write_inputs"].map((name) => ({ name, inputJsonSchema: query }))
    } } });
    const delta = (toolName: string, output: unknown, status = "succeeded") => JSON.stringify({ delta: { type: "tool_results", results: [{ toolName, status, payload: { output } }] } });
    expect(names(context.forPrompt(envelope, prompt))).toEqual(["data.list_sources"]);
    const listed = { sources: [{ datasetId: "dataset_real" }] };
    expect(names(context.forPrompt(envelope, delta("data.list_sources", listed, "failed")))).toEqual(["data.list_sources"]);
    const schema = context.forPrompt(envelope, delta("data.list_sources", listed));
    const args = (value: unknown, name: string) => allCalls(value).flatMap((batch) => batch.items.anyOf).find((tool) => tool.properties.toolName.const === name)!.properties.args;
    expect(names(schema)).toEqual(["data.inspect"]);
    expect(args(schema, "data.inspect")).toMatchObject({ properties: { datasetId: { const: "dataset_real" } } });
    const inspected = { datasetId: "dataset_real", tables: [{ tableId: "table_real", columns: ["Distance", "Minutes"] }] };
    expect(names(context.forPrompt(envelope, delta("data.inspect", inspected, "failed")))).not.toContain("data.aggregate");
    const grounded = context.forPrompt(envelope, delta("data.inspect", inspected));
    expect(args(grounded, "data.aggregate")).toMatchObject({ properties: {
      datasetId: { const: "dataset_real" }, tableId: { const: "table_real" },
      groupBy: { items: { enum: ["Distance", "Minutes"] } },
      metrics: { items: { properties: { column: { enum: ["Distance", "Minutes"] }, denominatorColumn: { enum: ["Distance", "Minutes"] } } } },
      filters: { items: { properties: { column: { enum: ["Distance", "Minutes"] } } } }
    } });
    expect(names(context.forPrompt(envelope, delta("data.inspect", inspected), { unfilledInputCount: 0 }))).not.toContain("data.write_inputs");
    const other = new LocalModelOutputSchema();
    expect(names(other.forPrompt(envelope, prompt))).toEqual(["data.list_sources"]);
  });

  it("offers complete topology seeding only after a confirmed read and lets the model select offered defaults", () => {
    const context = new LocalModelOutputSchema();
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { tools: [{ name: "skill.seed_topology", inputJsonSchema: {
      type: "object", properties: { skillId: { type: "string" }, defaults: { type: "object" } }, required: ["skillId", "defaults"], additionalProperties: false
    } }] } } });
    const observation = { constructingTree: true, needsStructure: true, hasReadSkill: true, discoveredSkillIds: ["actual.recipe"] };
    expect(names(context.forPrompt(envelope, prompt, observation))).toEqual([]);
    const observed = { ...observation, readTopologyDefinitions: [{ skillId: "actual.recipe", defaultInputIds: ["calendar_days", "payload"] }] };
    const projected = calls(context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [] } }), observed));
    expect(projected.items.anyOf[0]!.properties.args).toMatchObject({ anyOf: [{ properties: {
      skillId: { const: "actual.recipe" }, defaults: { additionalProperties: false, properties: {
        calendar_days: { const: true }, payload: { const: true }
      } }
    } }] });
    expect(names(context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [] } }), { ...observed, needsStructure: false }))).toEqual([]);
  });

  it("permits reading a broader discovered skill before construction without repeating a confirmed read", () => {
    const context = new LocalModelOutputSchema();
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { tools: [{ name: "skill.read", inputJsonSchema: {
      type: "object", properties: { skillId: { type: "string" } }
    } }] } } });
    const observed = { constructingTree: true, needsStructure: true, hasReadSkill: true,
      discoveredSkillIds: ["narrow", "broader"], readSkillIds: ["narrow"] };
    expect(calls(context.forPrompt(envelope, prompt, observed)).items.anyOf[0]!.properties.args).toMatchObject({ properties: { skillId: { enum: ["broader"] } } });
    expect(names(context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [] } }), { ...observed, readSkillIds: ["narrow", "broader"] }))).toEqual([]);
  });

  it("enables only the verified final after a finish receipt and invalidates it on new work", () => {
    const context = new LocalModelOutputSchema();
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { tools: ["run.request_finish", "vdt.update_node"].map((name) => ({ name, inputJsonSchema: { type: "object" } })) } } });
    const actions = (value: unknown) => (value as { properties: { action: { anyOf: Array<{ properties: { type: { const: string }; finishReceiptId?: { const: string } } }> } } }).properties.action.anyOf;
    expect(actions(context.forPrompt(envelope, prompt)).some((option) => option.properties.type.const === "final")).toBe(false);
    const receipt = { toolName: "run.request_finish", status: "failed", payload: { receiptId: "verified-receipt", receiptHash: `sha256:${"a".repeat(64)}` } };
    const delta = (results: unknown[]) => JSON.stringify({ delta: { type: "tool_results", results } });
    expect(actions(context.forPrompt(envelope, delta([receipt]))).some((option) => option.properties.type.const === "final")).toBe(false);
    const verified = actions(context.forPrompt(envelope, delta([{ ...receipt, status: "succeeded" }])));
    expect(verified).toHaveLength(1);
    expect(verified[0]!.properties).toMatchObject({ type: { const: "final" }, finishReceiptId: { const: "verified-receipt" } });
    expect(actions(context.forPrompt(envelope, delta([{ toolName: "vdt.update_node", status: "succeeded", payload: { projectChanged: true } }]))).some((option) => option.properties.type.const === "final")).toBe(false);
    context.forPrompt(envelope, delta([{ ...receipt, status: "replayed" }]));
    const human = JSON.stringify({ delta: { type: "checkpoint_inputs", inputs: [{ type: "user_instruction", text: "New work" }], checkpointDelta: { type: "tool_results", results: [] } } });
    expect(actions(context.forPrompt(envelope, human)).some((option) => option.properties.type.const === "final")).toBe(false);
  });

  it("keeps new-tree structure behind an actual skill read and defers editing a saved hierarchy", () => {
    const context = new LocalModelOutputSchema();
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { tools: [
      { name: "tools.describe", inputJsonSchema: { type: "object" } }, { name: "vdt.add_driver", inputJsonSchema: addSchema },
      ...["skill.list", "skill.search", "skill.read"].map((name) => ({ name, inputJsonSchema: { type: "object" } }))
    ] } } });
    expect(names(context.forPrompt(envelope, prompt, { constructingTree: true, needsStructure: true, hasReadSkill: false, discoveredSkillIds: [] }))).toEqual(["skill.list", "skill.search"]);
    expect(names(context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [] } }), { constructingTree: true, needsStructure: true, hasReadSkill: false, discoveredSkillIds: ["real_skill"] }))).toEqual(["skill.read"]);
    expect(names(context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [] } }), { constructingTree: true, needsStructure: true, hasReadSkill: true }))).toEqual(["tools.describe", "vdt.add_driver"]);
    expect(names(context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [] } }), { constructingTree: false, needsStructure: false, hasReadSkill: false }))).toEqual(["skill.list", "skill.read", "skill.search", "tools.describe"]);
  });

  it("grounds native selection in exact read receipts and allows ordinary construction after a catalog gap", () => {
    const context = new LocalModelOutputSchema();
    const skillId = { type: "string" };
    const skillTool = { type: "object", properties: { skillId }, required: ["skillId"] };
    const select = {
      type: "object", properties: { skillId, readReceiptId: { type: "string" }, reason: { type: "string" } },
      required: ["skillId", "reason"]
    };
    const tools = [
      ...["tools.describe", "run.request_finish", "skill.search", "skill.report_gap", "excavation.seed_topology"]
        .map((name) => ({ name, inputJsonSchema: { type: "object" } })),
      { name: "skill.list", inputJsonSchema: { type: "object", properties: { offset: { type: "integer" } } } },
      ...["skill.read", "skill.compile_recipe", "skill.seed_topology", "skill.seed_draft_from_recipe"]
        .map((name) => ({ name, inputJsonSchema: skillTool })),
      { name: "skill.select", inputJsonSchema: select }, { name: "vdt.add_driver", inputJsonSchema: addSchema }
    ];
    const original = JSON.stringify({ delta: { type: "initial_context", context: { tools } } });
    const later = JSON.stringify({ delta: { type: "tool_results", results: [] } });
    const unresolved = { catalogBrowsed: false, gapAvailable: false, gapReported: false, readReceipts: [] };
    const observation = { constructingTree: true, needsStructure: true, projectReadyForFinish: false };
    const format = (skillResolution: Record<string, unknown>, extra = {}) =>
      context.forPrompt(envelope, later, { ...observation, ...extra, skillResolution });
    const args = (schema: unknown, toolName: string) => allCalls(schema)
      .flatMap((batch) => batch.items.anyOf).find((tool) => tool.properties.toolName.const === toolName)!.properties.args;
    const start = context.forPrompt(envelope, original, { ...observation, skillResolution: unresolved });
    expect(names(start)).toEqual(["skill.list"]);
    expect(args(start, "skill.list")).toMatchObject({ properties: { offset: { const: 0 } } });
    const pinned = format({ ...unresolved, pinnedSkillId: "exact.pin" });
    expect(names(pinned)).toEqual(["skill.read"]);
    expect(args(pinned, "skill.read")).toMatchObject({ properties: { skillId: { enum: ["exact.pin"] } } });

    const catalog = { ...unresolved, catalogBrowsed: true, gapAvailable: true };
    const discovered = { discoveredSkillIds: ["actual.first", "actual.second"] };
    const firstPage = format({ ...catalog, nextCatalogOffset: 16, gapAvailable: false }, discovered);
    expect(names(firstPage)).toEqual(["skill.list", "skill.read", "skill.search"]);
    expect(args(firstPage, "skill.list")).toMatchObject({ properties: { offset: { const: 16 } }, required: ["offset"] });
    expect(names(format(catalog, discovered))).toEqual(["skill.read", "skill.report_gap", "skill.search"]);
    const suppliedDraft = { ...discovered, needsStructure: false, projectReadyForFinish: true };
    expect(names(format(catalog, suppliedDraft))).toEqual(["skill.read", "skill.report_gap", "skill.search"]);
    expect(names(format({ ...catalog, gapReported: true }, suppliedDraft))).toContain("run.request_finish");
    const receipts = [
      { skillId: "actual.first", readReceiptId: "receipt-first" },
      { skillId: "actual.second", readReceiptId: "receipt-second" }
    ];
    const pending = format({ ...catalog, readReceipts: receipts }, { ...discovered, hasReadSkill: true });
    expect(names(pending)).toEqual(["skill.report_gap", "skill.search", "skill.select"]);
    expect(args(pending, "skill.select")).toMatchObject({ anyOf: [
      { properties: { skillId: { const: "actual.first" }, readReceiptId: { const: "receipt-first" } }, required: ["skillId", "reason", "readReceiptId"] },
      { properties: { skillId: { const: "actual.second" }, readReceiptId: { const: "receipt-second" } }, required: ["skillId", "reason", "readReceiptId"] }
    ] });
    const topology = (skillId: string) => ({ skillId, defaultInputIds: ["duration"] });
    const readTopologyDefinitions = ["actual.first", "actual.second"].map(topology);
    const selected = format({ ...catalog, readReceipts: receipts, selectedSkillId: "actual.first" },
      { ...discovered, readTopologyDefinitions });
    expect(names(selected)).toContain("vdt.add_driver");
    expect(names(selected)).not.toContain("excavation.seed_topology");
    expect(names(format({ ...catalog, selectedSkillId: "mining.excavation" }))).toContain("excavation.seed_topology");
    expect(args(selected, "skill.compile_recipe")).toMatchObject({ properties: { skillId: { const: "actual.first" } } });
    expect(args(selected, "skill.seed_topology")).toMatchObject({ anyOf: [{ properties: { skillId: { const: "actual.first" } } }] });
    expect(names(format({ ...catalog, gapReported: true }, { readTopologyDefinitions }))).toEqual(["tools.describe", "vdt.add_driver"]);
    const continuation = context.forPrompt(envelope, later, { constructingTree: false, needsStructure: false });
    expect(names(continuation)).not.toContain("vdt.add_driver");
    expect(names(continuation)).not.toContain("skill.report_gap");
  });

  it("uses returned skill IDs for read/compile arguments without inventing a library selection", () => {
    const context = new LocalModelOutputSchema();
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { tools: [{ name: "skill.read", inputJsonSchema: {
      type: "object", properties: { skillId: { type: "string" } }, required: ["skillId"]
    } }] } } });
    const native = calls(context.forPrompt(envelope, prompt, { discoveredSkillIds: ["actual.first", "actual.second"] }));
    expect(native.items.anyOf[0]!.properties.args).toMatchObject({ properties: { skillId: { enum: ["actual.first", "actual.second"] } } });
  });

  it("allows a material scope question before or during Skill discovery for structural and numerical outcomes", () => {
    const context = new LocalModelOutputSchema();
    const input = { delta: { type: "initial_context", context: { tools: ["skill.search", "skill.read"].map((name) => ({ name, inputJsonSchema: { type: "object" } })) } } };
    const observation = { constructingTree: true, needsStructure: true, hasReadSkill: false, discoveredSkillIds: ["actual.skill"] };
    const kinds = (value: unknown) => (value as { properties: { action: { anyOf: Array<{ properties: { type: { const: string } } }> } } }).properties.action.anyOf.map((option) => option.properties.type.const);
    expect(kinds(context.forPrompt(envelope, JSON.stringify(input), observation))).toContain("question");
    expect(kinds(context.forPrompt(envelope, JSON.stringify(input), { ...observation, readinessPurpose: "calculated_baseline" }))).toContain("question");
    const later = JSON.stringify({ delta: { type: "tool_results", results: [] } });
    expect(kinds(context.forPrompt(envelope, later, observation))).toContain("question");
    expect(kinds(context.forPrompt(envelope, later, { ...observation, readinessPurpose: "structural_model" }))).toContain("question");
    expect(kinds(context.forPrompt(envelope, later, { ...observation, hasReadSkill: true }))).toContain("question");
    expect(kinds(context.forPrompt(envelope, later, { ...observation, constructingTree: false }))).toContain("question");
  });

  it("offers workspace operations directly and learns structural writes when the model requests their schemas", () => {
    const context = new LocalModelOutputSchema();
    const workspace = { constructingTree: false, projectReadyForFinish: true };
    const initialTools = ["tools.describe", "scenario.list", "scenario.save", "scenario.compare", "version.edit",
      "export.excel", "vdt.probe_factor", "scenario.edit", "vdt.add_driver", "vdt.update_node"];
    const tools = initialTools.map(name => ({ name, inputJsonSchema: addSchema }));
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { brief: { mode: "continue_project" }, tools } } });
    // A valid existing tree can still require changes to an already populated input.
    expect(names(context.forPrompt(envelope, prompt, workspace))).toEqual([...initialTools.slice(0, -3), "vdt.update_node"].sort());
    const discovery = JSON.stringify({ delta: { type: "tool_results", results: [{ toolName: "tools.describe", status: "succeeded",
      payload: { output: { tools: [...tools.slice(-3), { name: "vdt.create_draft", inputJsonSchema: addSchema }] } } }] } });
    expect(names(context.forPrompt(envelope, discovery, workspace))).toEqual(initialTools.sort());
  });

  it("keeps questions available while narrowing one baseline edit, then offers finish on the updated graph", () => {
    const schema = new LocalModelOutputSchema();
    const target = { nodeId: "metric", current: 1, requested: 2, quote: "to 2" };
    const observation = { constructingTree: false, projectReadyForFinish: true, focusedBaselineEdit: target };
    const tools = ["run.request_finish", "version.edit", "vdt.probe_factor", "vdt.update_node"].map(name => ({
      name, inputJsonSchema: { type: "object", properties: { nodeId: { type: "string" }, patch: { type: "object" } } }
    }));
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { brief: { mode: "continue_project" }, tools } } });
    const projected = schema.forPrompt(envelope, prompt, observation);
    expect(names(projected)).toEqual(["vdt.update_node"]);
    expect(actionsForFocus(projected)).toContain("question");
    expect(calls(projected).maxItems).toBe(1);
    expect(calls(projected).items.anyOf[0]?.properties.args).toMatchObject({ properties: {
      nodeId: { const: "metric" }, patch: { required: ["baselineValue", "valueSource"], additionalProperties: false,
        properties: { valueSource: { required: ["sourceTier", "note"], properties: {
          note: { const: "to 2" }, sourceTier: { const: "user_input" }
        } } }
      }
    } });
    const next = JSON.stringify({ delta: { type: "tool_results", results: [] } });
    expect(names(schema.forPrompt(envelope, next, { ...observation, focusedBaselineEdit: { ...target, current: 2 } })))
      .toEqual(["run.request_finish"]);

    function actionsForFocus(value: unknown) {
      return (value as typeof envelope & { properties: { action: { anyOf: { properties: { type: { const: string } } }[] } } })
        .properties.action.anyOf.map(action => action.properties.type.const);
    }
  });

  it("lets the model choose a current parent but constrains every batch item to that same parent", () => {
    const context = new LocalModelOutputSchema();
    const schema = { type: "object", properties: { drivers: { type: "array", minItems: 2, maxItems: 8, items: addSchema } } };
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { tools: [{ name: "vdt.add_drivers_batch", inputJsonSchema: schema }] } } });
    const native = calls(context.forPrompt(envelope, prompt, { constructingTree: true, truncated: false, nodeColumns: ["id"], nodes: [["root"], ["branch"]] }));
    const args = native.items.anyOf[0]!.properties.args as unknown as { anyOf: Array<{ properties: { drivers: { items: { properties: { parentNodeId: unknown } } } } }> };
    expect(args.anyOf.map((option) => option.properties.drivers.items.properties.parentNodeId)).toEqual([
      { type: "string", enum: ["root"], const: "root" }, { type: "string", enum: ["branch"], const: "branch" }
    ]);
    const partial = calls(context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [] } }), { constructingTree: true, truncated: true, nodeColumns: ["id"], nodes: [["root"]] }));
    expect(partial.items.anyOf[0]!.properties.args).not.toHaveProperty("anyOf");
  });

  it("bounds a new-tree structural batch and requires model-authored formula identifiers", () => {
    const context = new LocalModelOutputSchema();
    const driver = { ...addSchema, properties: { ...addSchema.properties, nodeId: { type: "string" }, description: { type: "string", maxLength: 1000 }, formula: { type: "string" }, baselineValue: { type: "number" } } };
    const schema = { type: "object", properties: { drivers: { type: "array", minItems: 2, maxItems: 20, items: driver }, parentFormula: { type: "string" } } };
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { tools: [{ name: "vdt.add_drivers_batch", inputJsonSchema: schema }] } } });
    const native = calls(context.forPrompt(envelope, prompt, { constructingTree: true }));
    expect(native.maxItems).toBe(1);
    expect(native.items.anyOf[0]!.properties.args).toMatchObject({ properties: { drivers: { minItems: 2, maxItems: 4, items: {
      required: ["parentNodeId", "name", "nodeId"], properties: { nodeId: { pattern: "^[a-z][a-z0-9_]*$" }, description: { maxLength: 160 } }
    } } } });
    expect(native.items.anyOf[0]!.properties.args).not.toHaveProperty("properties.drivers.items.properties.formula");
    expect(native.items.anyOf[0]!.properties.args).not.toHaveProperty("properties.drivers.items.properties.baselineValue");
    expect(native.items.anyOf[0]!.properties.args).not.toHaveProperty("properties.parentFormula");
    expect(schema.properties.drivers.maxItems).toBe(20);
    const existing = context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [] } }), { constructingTree: false });
    expect(calls(existing).items.anyOf[0]!.properties.args).toEqual(schema);
  });

  it("binds user provenance to exact literal number/quote pairs while leaving target choice and estimates to the model", () => {
    const context = new LocalModelOutputSchema();
    const schema = { type: "object", properties: { values: { type: "array", items: { type: "object", properties: {
      nodeId: { type: "string" }, value: { type: "number" }, provenance: { type: "string" }, note: { type: "string", minLength: 4, maxLength: 160 }
    }, required: ["nodeId", "value", "provenance", "note"], additionalProperties: false } } } };
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { tools: [{ name: "vdt.fill_input_values_batch", inputJsonSchema: schema }] } } });
    const observation = { constructingTree: true, needsStructure: false, literalUserQuantities: [{ value: 4, quote: "4 excavators" }],
      truncated: false, nodeColumns: ["id"], nodes: [["root"], ["count"], ["days"]], inputLeafIds: ["count", "days"], unfilledInputLeafIds: ["count", "days"] };
    const constrained = context.forPrompt(envelope, prompt, observation);
    const args = calls(constrained).items.anyOf[0]!.properties.args as unknown as { properties: { values: { items: { anyOf: Array<{ properties: Record<string, unknown> }> } } } };
    expect(args.properties.values.items.anyOf).toEqual([
      expect.objectContaining({ properties: expect.objectContaining({ provenance: { type: "string", const: "default_assumption" }, value: { type: "number" } }) }),
      expect.objectContaining({ properties: expect.objectContaining({ provenance: { type: "string", const: "user_provided_value" }, value: { type: "number", const: 4 },
        note: { type: "string", minLength: 4, maxLength: 160, enum: ["4 excavators"] }, nodeId: { type: "string", enum: ["count", "days"] } }) })
    ]);
    const relaxed = context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [] } }), { ...observation, literalUserQuantities: undefined });
    expect(calls(relaxed).items.anyOf[0]!.properties.args).not.toHaveProperty("properties.values.items.anyOf");
    const mapped = context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [] } }), { ...observation,
      nativeInputBatch: { schemaVersion: "values_by_node_id.v1", batches: [["count", "days"]] } });
    expect(calls(mapped).items.anyOf[0]!.properties.args).toMatchObject({ properties: { values: { anyOf: [{
      properties: { count: { anyOf: [expect.any(Object), { properties: { value: { const: 4 }, note: { enum: ["4 excavators"] } } }] } }
    }] } } });
  });

  it("moves a read skill toward structure while preserving discovery access for an existing tree", () => {
    const context = new LocalModelOutputSchema();
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { tools: [
      { name: "skill.read", inputJsonSchema: { type: "object" } }, { name: "skill.search", inputJsonSchema: { type: "object" } },
      { name: "vdt.add_driver", inputJsonSchema: addSchema }
    ] } } });
    expect(names(context.forPrompt(envelope, prompt, { constructingTree: true, needsStructure: true, hasReadSkill: true }))).toEqual(["vdt.add_driver"]);
    expect(names(context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [] } }), { constructingTree: true, needsStructure: false, hasReadSkill: true }))).toEqual(["skill.read", "skill.search", "vdt.add_driver"]);
    expect(names(context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [] } }), { constructingTree: false, hasReadSkill: true }))).toEqual(["skill.read", "skill.search", "vdt.add_driver"]);
  });

  it("namespaces opaque IDs by exchange and tuple position without changing model-authored tool arguments", () => {
    const context = new LocalModelOutputSchema();
    const input = JSON.parse(initial);
    const first = context.forPrompt(envelope, JSON.stringify({ ...input, exchangeId: "exchange-1-1" })) as { properties: { turnId: { const: string } } };
    expect(first.properties.turnId.const).toBe("exchange-1-1");
    const items = calls(first).items as unknown as Array<{ anyOf: Array<{ properties: { externalCallId: { const: string }; args: unknown } }> }>;
    expect(items).toHaveLength(3);
    expect(items.map((item) => item.anyOf[0]!.properties.externalCallId.const)).toEqual(["exchange-1-1:call:1", "exchange-1-1:call:2", "exchange-1-1:call:3"]);
    expect(items[0]!.anyOf[0]!.properties.args).toEqual(addSchema);
    const next = context.forPrompt(envelope, JSON.stringify({ exchangeId: "exchange-1-2", delta: { type: "tool_results", results: [] } }));
    const nextItems = calls(next).items as unknown as typeof items;
    expect(nextItems[0]!.anyOf[0]!.properties.externalCallId.const).toBe("exchange-1-2:call:1");
  });

  it("defers new-tree checks until calculation is ready without imposing construction gates on review", () => {
    const context = new LocalModelOutputSchema();
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { tools:
      ["tools.describe", "vdt.validate", "vdt.calculate", "run.request_finish", "excavation.seed_topology"].map((name) => ({ name, inputJsonSchema: { type: "object" } }))
    } } });
    context.forPrompt(envelope, prompt);
    const described = JSON.stringify({ delta: { type: "tool_results", results: [{ toolName: "tools.describe", status: "succeeded", payload: { output: { tools:
      ["vdt.validate", "vdt.calculate", "excavation.seed_topology"].map((name) => ({ name, inputJsonSchema: { type: "object" } }))
    } } }] } });
    expect(names(context.forPrompt(envelope, described, { constructingTree: true, needsStructure: true, projectReadyForFinish: false }))).toEqual(["excavation.seed_topology", "tools.describe"]);
    expect(names(context.forPrompt(envelope, described, { constructingTree: true, needsStructure: false, projectReadyForFinish: false }))).toEqual(["tools.describe"]);
    expect(names(context.forPrompt(envelope, described, { constructingTree: true, needsStructure: false, projectReadyForFinish: true }))).toEqual(["run.request_finish", "tools.describe", "vdt.calculate", "vdt.validate"]);
    expect(names(context.forPrompt(envelope, described, { constructingTree: false, projectReadyForFinish: false }))).toEqual(["excavation.seed_topology", "tools.describe", "vdt.calculate", "vdt.validate"]);
  });

  it("runs available checks before completion or clarification and still requires the canonical finish receipt", () => {
    const context = new LocalModelOutputSchema();
    const checks = ["vdt.validate", "vdt.calculate", "vdt.inspect_hierarchy"];
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { tools:
      ["tools.describe", ...checks, "run.request_finish"].map((name) => ({ name, inputJsonSchema: { type: "object" } }))
    } } });
    const observation = { revision: 3, constructingTree: true, needsStructure: false, projectReadyForFinish: true, hasReadSkill: true };
    const kinds = (value: unknown) => (value as { properties: { action: { anyOf: Array<{ properties: { type: { const: string } } }> } } }).properties.action.anyOf.map((option) => option.properties.type.const);
    const first = context.forPrompt(envelope, prompt, observation);
    // No tools.describe round trip is needed to validate or calculate.
    expect(names(first)).toEqual(["tools.describe", ...checks].sort());
    expect(kinds(first)).not.toContain("question");
    expect(kinds(first)).not.toContain("final");
    const receiptHash = `sha256:${"b".repeat(64)}`;
    const checked = context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: checks.map((toolName) => ({
      toolName, status: "succeeded", resultHash: receiptHash, payload: { output: toolName === "vdt.calculate" ? { rootValue: 2000, errors: [] } : { valid: true, errors: [] } }
    })) } }), observation);
    expect(names(checked)).toEqual(["run.request_finish", "tools.describe"]);
    expect(kinds(checked)).toContain("question"); // Genuine business questions remain possible after the checks.
    expect(kinds(checked)).not.toContain("final");
    const changed = context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [] } }), { ...observation, revision: 4 });
    expect(names(changed)).not.toContain("run.request_finish");
    expect(names(changed)).toContain("vdt.calculate");
    const final = context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [{
      toolName: "run.request_finish", status: "succeeded", payload: { receiptId: "actual-finish-receipt", receiptHash }
    }] } }), observation);
    expect(kinds(final)).toEqual(["final"]);
    expect(final).toHaveProperty("properties.action.anyOf.0.properties.finishReceiptId.const", "actual-finish-receipt");
  });

  it("grounds existing target IDs and makes value writes unavailable before a placeholder has drivers", () => {
    const context = new LocalModelOutputSchema();
    const update = { type: "object", properties: { nodeId: { type: "string" }, patch: { type: "object" } } };
    const batch = { type: "object", properties: { values: { type: "array", items: { type: "object", properties: { nodeId: { type: "string" } } } } } };
    const prompt = JSON.stringify({ delta: { type: "initial_context", context: { tools: [
      { name: "tools.describe", inputJsonSchema: { type: "object" } },
      { name: "vdt.update_node", inputJsonSchema: update },
      { name: "vdt.fill_input_values_batch", inputJsonSchema: batch }
    ] } } });
    const empty = context.forPrompt(envelope, prompt, { needsStructure: true, writableInputCount: 0, truncated: false, nodeColumns: ["id"], nodes: [["root"]], inputLeafIds: [] });
    expect(names(empty)).toEqual(["tools.describe"]);
    const graph = { needsStructure: false, writableInputCount: 1, truncated: false, nodeColumns: ["id"], nodes: [["root"], ["input_1"]], inputLeafIds: ["input_1"] };
    const next = context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [] } }), graph);
    const tools = allCalls(next).flatMap((option) => option.items.anyOf);
    expect(tools.find((tool) => tool.properties.toolName.const === "vdt.update_node")!.properties.args).toMatchObject({ properties: { nodeId: { enum: ["root", "input_1"] } } });
    expect(tools.find((tool) => tool.properties.toolName.const === "vdt.fill_input_values_batch")!.properties.args).toMatchObject({ properties: { values: { items: { properties: { nodeId: { enum: ["input_1"] } } } } } });
    const truncated = context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [] } }), { ...graph, truncated: true });
    expect(allCalls(truncated).flatMap((option) => option.items.anyOf).find((tool) => tool.properties.toolName.const === "vdt.update_node")!.properties.args).toEqual(update);
  });

  it("keeps core value/formula updates callable upfront and suppresses redundant continuation prose", () => {
    const context = new LocalModelOutputSchema();
    const first = context.forPrompt(envelope, JSON.stringify({ delta: { type: "initial_context", context: { tools: [
      { name: "tools.describe", inputJsonSchema: { type: "object" } },
      { name: "vdt.update_node", inputJsonSchema: addSchema },
      { name: "vdt.fill_input_values_batch", inputJsonSchema: { type: "object" } },
      { name: "vdt.add_driver", inputJsonSchema: addSchema }
    ] } } }));
    expect(names(first)).toEqual(["tools.describe", "vdt.add_driver", "vdt.fill_input_values_batch", "vdt.update_node"]);
    expect((first as { properties: { assistantMessage: { anyOf: Array<{ type: string }> } } }).properties.assistantMessage.anyOf.some((option) => option.type === "null")).toBe(false);
    const next = context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [] } })) as { properties: { assistantMessage: unknown; sessionState: { maxLength: number } } };
    expect(next.properties.assistantMessage).toEqual({ type: "null" });
    expect(next.properties.sessionState.maxLength).toBe(512);
  });

  it("requires schema discovery and cannot re-admit draft replacement in a continuation run", () => {
    const context = new LocalModelOutputSchema();
    const first = context.forPrompt(envelope, JSON.stringify({ delta: { type: "initial_context", context: {
      brief: { mode: "continue_project" }, tools: [
        { name: "tools.describe", inputJsonSchema: { type: "object" } },
        { name: "run.request_finish", inputJsonSchema: { type: "object" } },
        { name: "vdt.add_driver", inputJsonSchema: addSchema },
        { name: "vdt.create_draft", inputJsonSchema: { type: "object" } }
      ]
    } } }));
    expect(names(first)).toEqual(["run.request_finish", "tools.describe", "vdt.add_driver"]);
    const next = context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [{
      toolName: "tools.describe", status: "succeeded", payload: { output: { tools: [
        { name: "vdt.add_driver", inputJsonSchema: addSchema },
        { name: "vdt.create_draft", inputJsonSchema: { type: "object" } },
        { name: "hidden.exec", inputJsonSchema: { type: "object" } }
      ] } }
    }] } }));
    expect(names(next)).toEqual(["run.request_finish", "tools.describe", "vdt.add_driver"]);
  });

  it("requires seed/control calls to stand alone before planning against their returned node IDs", () => {
    const context = new LocalModelOutputSchema();
    const format = context.forPrompt(envelope, JSON.stringify({ delta: { type: "initial_context", context: { tools: [
      { name: "vdt.add_driver", inputJsonSchema: addSchema },
      { name: "excavation.seed_topology", inputJsonSchema: { type: "object" } },
      { name: "run.request_finish", inputJsonSchema: { type: "object" } }
    ] } } }));
    const options = allCalls(format);
    const seed = options.find((batch) => batch.items.anyOf.some((tool) => tool.properties.toolName.const === "excavation.seed_topology"))!;
    expect(seed.maxItems).toBe(1);
    expect(seed.items.anyOf.map((tool) => tool.properties.toolName.const)).not.toContain("vdt.add_driver");
    expect(calls(format).maxItems).toBe(3);
    expect(calls(format).items.anyOf.map((tool) => tool.properties.toolName.const)).toEqual(["vdt.add_driver"]);
  });

  it("requires the real parentNodeId and retains tool schemas after an invalid call checkpoint", () => {
    const context = new LocalModelOutputSchema();
    const original = JSON.stringify(envelope);
    const format = context.forPrompt(envelope, initial);
    expect(calls(format).maxItems).toBe(3);
    expect(calls(format).items.anyOf).toHaveLength(1);
    expect(calls(format).items.anyOf[0]!.properties).toMatchObject({ toolName: { const: "vdt.add_driver" }, args: addSchema });
    const next = context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [{ toolName: "vdt.add_driver", payload: { error: { code: "INVALID_TOOL_ARGS" } } }] } }));
    expect(calls(next).items).toEqual(calls(format).items);
    expect(JSON.stringify(envelope)).toBe(original);
  });

  it("refines known schemas from Gateway introspection without admitting hidden tools or replacing the initial catalog", () => {
    const context = new LocalModelOutputSchema();
    context.forPrompt(envelope, initial);
    const refined = { ...addSchema, properties: { ...addSchema.properties, name: { type: "string", minLength: 1 } } };
    const next = context.forPrompt(envelope, JSON.stringify({ delta: { type: "checkpoint_inputs", inputs: [], checkpointDelta: { type: "tool_results", results: [{ toolName: "tools.describe", status: "succeeded", payload: { output: { tools: [
      { name: "vdt.add_driver", inputJsonSchema: refined }, { name: "hidden.exec", inputJsonSchema: {} }
    ] } } }] } } }));
    expect(calls(next).items.anyOf.map((tool) => tool.properties.toolName.const)).toEqual(["vdt.add_driver"]);
    expect(calls(next).items.anyOf[0]!.properties.args).toEqual(refined);
    const failed = context.forPrompt(envelope, JSON.stringify({ delta: { type: "tool_results", results: [{ toolName: "tools.describe", status: "failed", payload: { output: { tools: [
      { name: "vdt.add_driver", inputJsonSchema: { type: "object", properties: { parentId: { type: "string" } } } }
    ] } } }] } }));
    expect(calls(failed).items).toEqual(calls(next).items);
    const rebound = context.forPrompt(envelope, JSON.stringify({ delta: { type: "initial_context", context: { tools: [{ name: "hidden.exec", inputJsonSchema: {} }] } } }));
    expect(calls(rebound).items).toEqual(calls(next).items);
    expect(calls(new LocalModelOutputSchema().forPrompt(envelope, "plain text")).items).not.toHaveProperty("anyOf");
  });
});
