import { applyPendingMutationProposal } from "./mutation-pipeline";
import type { MutationProposal, VdtAgentRunState } from "./types";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { VdtBuilderSession, type VdtNode } from "@vdt-studio/vdt-core";
import { AgentRunStore } from "./run-store";
import { ToolRegistry, type AgentToolContext } from "./tool-registry";
import { SCHEMA_ISSUE_SUMMARY_MAX_CHARS } from "./schema-issue-summary";
import { createDefaultToolRegistry } from "./tools";
import { excavationDowntimeCoverage, excludedExcavationSkillIds } from "./construction-source-facts";

describe("ToolRegistry", () => {
  it("looks up one tool without rebuilding the catalog at each Gateway check", () => {
    const registry = createDefaultToolRegistry();
    const expected = registry.listSpecs().find(tool => tool.name === "skill.read");
    const list = vi.spyOn(registry, "list");
    expect(registry.getSpec("skill.read")).toEqual(expected);
    expect(registry.getSpec("absent")).toBeUndefined();
    expect(list).not.toHaveBeenCalled();
  });

  it("publishes the same argument bounds and required fields that built-in tools enforce", () => {
    const registry = createDefaultToolRegistry();
    const read = registry.getSpec("skill.read")!.inputJsonSchema as { properties: Record<string, unknown>; required: string[] };
    expect(read.properties.skillId).toMatchObject({ type: "string", minLength: 1, maxLength: 160 });
    expect(read.properties.maxChars).toMatchObject({ type: "integer", minimum: 200, maximum: 10000 });
    expect(read.required).toContain("skillId"); expect(read.required).not.toContain("maxChars");
    expect(registry.list().every(tool => registry.getSpec(tool.name)!.inputJsonSchema)).toBe(true);
    expect(registry.getSpec("skill.seed_topology")!.inputJsonSchema).toMatchObject({ properties: { defaults: { maxProperties: 24 } } });
  });
  it("publishes nested enums, array limits, nullable values and strict object boundaries", () => {
    const registry = new ToolRegistry();
    registry.register({ name: "qa.nested", description: "QA", inputSchema: z.object({ rows: z.array(z.object({ mode: z.enum(["total", "rate"]), value: z.number().positive().nullable() }).strict()).min(1).max(2) }).strict(), outputSchema: z.unknown(), run: () => null });
    expect(registry.getSpec("qa.nested")!.inputJsonSchema).toMatchObject({ additionalProperties: false, required: ["rows"], properties: { rows: { minItems: 1, maxItems: 2,
      items: { required: ["mode", "value"], additionalProperties: false, properties: { mode: { enum: ["total", "rate"] }, value: { anyOf: [{ type: "number", exclusiveMinimum: 0 }, { type: "null" }] } } } } } });
  });
  it("rejects unknown tools and emits a recoverable event", async () => {
    const store = new AgentRunStore({ now: () => "2026-06-26T00:00:00.000Z" });
    const run = store.createRun({
      mode: "generate_vdt",
      input: { rootKpi: "Revenue" },
      providerId: "mock",
      options: { autoApplyPatches: true }
    });
    const registry = new ToolRegistry();

    const result = await registry.run("missing.tool", {}, {
      runId: run.runId,
      store,
      emit: (event) => store.appendEvent(run.runId, event),
      getRun: () => store.getSnapshot(run.runId),
      updateRun: (patch) => {
        store.updateRun(run.runId, patch);
      },
      signal: run.abortController.signal
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("UNKNOWN_TOOL");
    expect(store.getSnapshot(run.runId).events.at(-1)?.type).toBe("tool_call_completed");
  });

  it("validates tool args with zod before running handler", async () => {
    const store = new AgentRunStore({ now: () => "2026-06-26T00:00:00.000Z" });
    const run = store.createRun({
      mode: "generate_vdt",
      input: { rootKpi: "Revenue" },
      providerId: "mock",
      options: { autoApplyPatches: true }
    });
    const registry = new ToolRegistry();
    registry.register({
      name: "test.echo",
      description: "Echo bounded input.",
      inputSchema: z.object({ value: z.string() }),
      outputSchema: z.object({ value: z.string() }),
      run: (_context, input) => input
    });

    const result = await registry.run("test.echo", { value: 1 }, {
      runId: run.runId,
      store,
      emit: (event) => store.appendEvent(run.runId, event),
      getRun: () => store.getSnapshot(run.runId),
      updateRun: (patch) => {
        store.updateRun(run.runId, patch);
      },
      signal: run.abortController.signal
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("INVALID_TOOL_ARGS");
    expect(result.error?.message).toContain("value (invalid_type: expected=string received=number)");
    expect(store.getSnapshot(run.runId).events.at(-1)?.message).toContain("value (invalid_type: expected=string received=number)");
  });

  it("normalizes common VDT builder enum aliases before validation", async () => {
    const store = new AgentRunStore({ now: () => "2026-06-26T00:00:00.000Z" });
    const run = store.createRun({
      mode: "generate_vdt",
      input: { rootKpi: "Revenue" },
      providerId: "mock",
      options: { autoApplyPatches: true }
    });
    const builder = new VdtBuilderSession({ now: () => "2026-06-26T00:00:00.000Z" });
    builder.createDraft({ projectTitle: "Revenue", rootKpi: "Revenue" });
    store.updateRun(run.runId, { builder, draftProject: builder.getProject() });
    const registry = createDefaultToolRegistry();

    const result = await registry.run("vdt.add_driver", {
      parentNodeId: "revenue",
      name: "Price",
      type: "driver",
      relation: "determines",
      baselineValue: null
    }, {
      runId: run.runId,
      store,
      emit: (event) => store.appendEvent(run.runId, event),
      getRun: () => store.getSnapshot(run.runId),
      updateRun: (patch) => {
        store.updateRun(run.runId, patch);
      },
      builder,
      signal: run.abortController.signal
    });

    expect(result.ok).toBe(true);
    const project = builder.getProject();
    expect(project.graph.nodes.find((node) => node.name === "Price")).toMatchObject({ type: "input", valueStatus: "unknown" });
    expect(project.graph.edges.at(-1)).toMatchObject({ relation: "positive_driver" });
  });

  it("adds multiple VDT drivers and normalizes live enum aliases in one batch tool call", async () => {
    const store = new AgentRunStore({ now: () => "2026-06-26T00:00:00.000Z" });
    const run = store.createRun({
      mode: "generate_vdt",
      input: { rootKpi: "Excavation", unit: "units*shifts/day", timePeriod: "year" },
      providerId: "mock",
      options: { autoApplyPatches: true }
    });
    const builder = new VdtBuilderSession({ now: () => "2026-06-26T00:00:00.000Z" });
    builder.createDraft({
      projectTitle: "Excavation Driver Model",
      rootKpi: "Excavation",
      unit: "units*shifts/day",
      timePeriod: "year"
    });
    store.updateRun(run.runId, { builder, draftProject: builder.getProject() });
    const registry = createDefaultToolRegistry();

    const result = await registry.run("vdt.add_drivers_batch", {
      drivers: [
        {
          parentNodeId: "excavation",
          nodeId: "excavator_count",
          name: "Excavator count",
          type: "input_kpi",
          unit: "units",
          relation: "multiply",
          baselineValue: 5
        },
        {
          parentNodeId: "excavation",
          nodeId: "shift_count",
          name: "Shift count",
          type: "calculated_kpi",
          unit: "shifts/day",
          relation: "multiply"
        }
      ],
      parentFormula: "excavator_count * shift_count"
    }, {
      runId: run.runId,
      store,
      emit: (event) => store.appendEvent(run.runId, event),
      getRun: () => store.getSnapshot(run.runId),
      updateRun: (patch) => {
        store.updateRun(run.runId, patch);
      },
      builder,
      signal: run.abortController.signal
    });

    expect(result.ok).toBe(true);
    expect(result.output).toMatchObject({ nodeIds: ["excavator_count", "shift_count"] });
    const project = builder.getProject();
    expect(project.graph.nodes.map((node) => node.id)).toEqual(expect.arrayContaining([
      "excavator_count",
      "shift_count"
    ]));
    expect(project.graph.nodes.find((node) => node.id === "excavator_count")?.type).toBe("input");
    expect(project.graph.nodes.find((node) => node.id === "shift_count")?.type).toBe("calculated");
    expect(project.graph.nodes.find((node) => node.id === "excavation")?.formula).toBe("excavator_count * shift_count");
    expect(project.graph.edges.slice(-2).map((edge) => edge.relation)).toEqual([
      "multiplicative_driver",
      "multiplicative_driver"
    ]);
    expect(store.getSnapshot(run.runId).events.some((event) => event.message.includes("Added 2 drivers"))).toBe(true);
  });

  it("names field paths and expected types when add_drivers_batch arguments are invalid", async () => {
    const store = new AgentRunStore({ now: () => "2026-06-26T00:00:00.000Z" });
    const run = store.createRun({
      mode: "generate_vdt",
      input: { rootKpi: "Excavation" },
      providerId: "mock",
      options: { autoApplyPatches: true }
    });
    const builder = new VdtBuilderSession({ now: () => "2026-06-26T00:00:00.000Z" });
    builder.createDraft({ projectTitle: "Excavation", rootKpi: "Excavation" });
    store.updateRun(run.runId, { builder, draftProject: builder.getProject() });
    const registry = createDefaultToolRegistry();
    const secret = "echo-me-not-load-per-trip-12t";

    const result = await registry.run("vdt.add_drivers_batch", {
      drivers: [
        { parentNodeId: 1, name: true, assumptions: secret },
        { parentNodeId: null, name: { leaked: secret }, assumptions: secret }
      ]
    }, {
      runId: run.runId,
      store,
      emit: (event) => store.appendEvent(run.runId, event),
      getRun: () => store.getSnapshot(run.runId),
      updateRun: (patch) => {
        store.updateRun(run.runId, patch);
      },
      builder,
      signal: run.abortController.signal
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("INVALID_TOOL_ARGS");
    const message = result.error?.message ?? "";
    expect(message).toContain("drivers.0.parentNodeId (invalid_type: expected=string received=number)");
    expect(message).toContain("drivers.0.name (invalid_type: expected=string received=boolean)");
    expect(message).toContain("drivers.0.assumptions (invalid_type: expected=array received=string)");
    expect(message).toContain("drivers.1.parentNodeId (invalid_type: expected=string received=null)");
    expect(message).not.toContain(secret);
    expect(message.length).toBeLessThanOrEqual(SCHEMA_ISSUE_SUMMARY_MAX_CHARS);
    expect(store.getSnapshot(run.runId).draftProject?.graph.nodes).toHaveLength(1);
  });


  it("persists a user-supplied number through vdt.update_node and calculates the root", async () => {
    const store = new AgentRunStore({ now: () => "2026-06-26T00:00:00.000Z" });
    const run = store.createRun({
      mode: "generate_vdt",
      input: { rootKpi: "Haulage" },
      providerId: "mock",
      options: { autoApplyPatches: true }
    });
    const builder = new VdtBuilderSession({ now: () => "2026-06-26T00:00:00.000Z" });
    builder.createDraft({ projectTitle: "Haulage", rootKpi: "Haulage" });
    builder.addDriver({
      parentNodeId: "haulage",
      nodeId: "truck_count",
      name: "Truck count",
      type: "input",
      relation: "multiplicative_driver"
    });
    builder.addDriver({
      parentNodeId: "haulage",
      nodeId: "payload_t",
      name: "Payload t",
      type: "input",
      relation: "multiplicative_driver"
    });
    builder.setFormula({ nodeId: "haulage", formula: "truck_count * payload_t" });
    store.updateRun(run.runId, {
      builder,
      draftProject: builder.getProject(),
      answers: { truck_count: 12, payload_t: 40 }
    });
    const registry = createDefaultToolRegistry();
    const context: AgentToolContext = {
      runId: run.runId,
      store,
      emit: (event) => store.appendEvent(run.runId, event),
      getRun: () => store.getSnapshot(run.runId),
      updateRun: (patch) => {
        store.updateRun(run.runId, patch);
      },
      builder,
      signal: run.abortController.signal
    };

    const truck = await registry.run("vdt.update_node", {
      nodeId: "truck_count",
      patch: {
        value: 12,
        baselineValue: 12,
        valueStatus: "user_provided_value",
        valueSource: { acceptedByUserInDialog: true, note: "User supplied" }
      }
    }, context);
    const payload = await registry.run("vdt.update_node", {
      nodeId: "payload_t",
      patch: {
        value: 40,
        baselineValue: 40,
        valueStatus: "user_provided_value",
        valueSource: { acceptedByUserInDialog: true, note: "User supplied" }
      }
    }, context);
    expect(truck.ok).toBe(true);
    expect(payload.ok).toBe(true);

    const project = builder.getProject();
    expect(project.graph.nodes.find((node) => node.id === "truck_count")).toMatchObject({
      value: 12,
      baselineValue: 12,
      valueStatus: "user_provided_value",
      valueSource: { acceptedByUserInDialog: true, note: "User supplied" }
    });

    const calculation = await registry.run("vdt.calculate", {}, context);
    expect(calculation.ok).toBe(true);
    expect(calculation.output).toMatchObject({ rootValue: 480 });
  });

  it("rejects user_provided_value when this run has no user answer for that node", async () => {
    const store = new AgentRunStore({ now: () => "2026-06-26T00:00:00.000Z" });
    const run = store.createRun({
      mode: "generate_vdt",
      input: { rootKpi: "Haulage" },
      providerId: "mock",
      options: { autoApplyPatches: true }
    });
    const builder = new VdtBuilderSession({ now: () => "2026-06-26T00:00:00.000Z" });
    builder.createDraft({ projectTitle: "Haulage", rootKpi: "Haulage" });
    builder.addDriver({
      parentNodeId: "haulage",
      nodeId: "payload_t",
      name: "Payload t",
      type: "input"
    });
    store.updateRun(run.runId, { builder, draftProject: builder.getProject() });
    const registry = createDefaultToolRegistry();
    const context: AgentToolContext = {
      runId: run.runId,
      store,
      emit: (event) => store.appendEvent(run.runId, event),
      getRun: () => store.getSnapshot(run.runId),
      updateRun: (patch) => store.updateRun(run.runId, patch),
      builder,
      signal: run.abortController.signal
    };

    const result = await registry.run("vdt.update_node", {
      nodeId: "payload_t",
      patch: {
        value: 40,
        baselineValue: 40,
        valueStatus: "user_provided_value",
        valueSource: { note: "Assumed but stamped as user-supplied" }
      }
    }, context);

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("USER_PROVIDED_VALUE_UNGROUNDED");
    expect(builder.getProject().graph.nodes.find((node) => node.id === "payload_t")?.valueStatus).not.toBe("user_provided_value");
  });

  it("applies explicit unknown to missing inputs in a driver batch and preserves a supplied zero", async () => {
    const { registry, context, builder } = inputBatchContext();
    const parentNodeId = builder.getProject().rootNodeId;
    expect(await registry.run("vdt.add_drivers_batch", { drivers: [
      { parentNodeId, nodeId: "stage_a", name: "Stage A", type: "input" },
      { parentNodeId, nodeId: "stage_b", name: "Stage B", type: "input", baselineValue: 0 }
    ] }, context)).toMatchObject({ ok: true });
    const nodes = builder.getProject().graph.nodes;
    expect(nodes.find(node => node.id === "stage_a")?.valueStatus).toBe("unknown");
    expect(nodes.find(node => node.id === "stage_b")).toMatchObject({ baselineValue: 0 });
    expect(nodes.find(node => node.id === "stage_b")?.valueStatus).toBeUndefined();
  });

  it("rolls back the whole driver batch when parentFormula is invalid", async () => {
    const store = new AgentRunStore({ now: () => "2026-06-26T00:00:00.000Z" });
    const run = store.createRun({
      mode: "generate_vdt",
      input: { rootKpi: "Revenue" },
      providerId: "mock",
      options: { autoApplyPatches: true }
    });
    const builder = new VdtBuilderSession({ now: () => "2026-06-26T00:00:00.000Z" });
    builder.createDraft({ projectTitle: "Revenue", rootKpi: "Revenue" });
    store.updateRun(run.runId, { builder, draftProject: builder.getProject() });
    const registry = createDefaultToolRegistry();

    const result = await registry.run("vdt.add_drivers_batch", {
      drivers: [
        { parentNodeId: "revenue", nodeId: "price", name: "Price", type: "input", baselineValue: 10 },
        { parentNodeId: "revenue", nodeId: "volume", name: "Volume", type: "input", baselineValue: 5 }
      ],
      parentFormula: "price * missing_volume"
    }, {
      runId: run.runId,
      store,
      emit: (event) => store.appendEvent(run.runId, event),
      getRun: () => store.getSnapshot(run.runId),
      updateRun: (patch) => {
        store.updateRun(run.runId, patch);
      },
      builder,
      signal: run.abortController.signal
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("MISSING_FORMULA_REFERENCES");
    expect(builder.getProject().graph.nodes.map((node) => node.id)).toEqual(["revenue"]);
    expect(store.getSnapshot(run.runId).pendingMutationProposal).toBeUndefined();
  });

  it("keeps distinct non-Latin driver names usable without explicit IDs", async () => {
    const { registry, context, builder } = inputBatchContext();
    const before = builder.getProject().graph.nodes.length;
    const result = await registry.run("vdt.add_drivers_batch", { drivers: [
      { parentNodeId: builder.getProject().rootNodeId, name: "Добыча" },
      { parentNodeId: builder.getProject().rootNodeId, name: "Транспорт" }
    ] }, context);
    expect(result.ok).toBe(true);
    const added = builder.getProject().graph.nodes.slice(before);
    expect(added.map((node) => node.name)).toEqual(["Добыча", "Транспорт"]);
    expect(new Set(added.map((node) => node.id)).size).toBe(2);
  });

  it.each([false, true])("rejects normalized driver ID collisions before automatic suffixing, atomically (%s)", async (batch) => {
    const store = new AgentRunStore();
    const run = store.createRun({ mode: "continue_project", input: { rootKpi: "Ore hauled" }, providerId: "mock", options: { autoApplyPatches: true } });
    const builder = haulageBuilder();
    store.updateRun(run.runId, { builder, draftProject: builder.getProject() });
    const context: AgentToolContext = {
      runId: run.runId, store, builder, signal: run.abortController.signal,
      emit: (event) => store.appendEvent(run.runId, event), getRun: () => store.getSnapshot(run.runId),
      updateRun: (patch) => { store.updateRun(run.runId, patch); }
    };
    const registry = createDefaultToolRegistry();
    const before = JSON.stringify(builder.getProject());
    const duplicate = { parentNodeId: builder.getProject().rootNodeId, name: "truck_count", baselineValue: 10 };
    const result = await registry.run(batch ? "vdt.add_drivers_batch" : "vdt.add_driver", batch ? {
      drivers: [{ parentNodeId: duplicate.parentNodeId, nodeId: "new_input", name: "New input" }, duplicate]
    } : duplicate, context);
    expect(result).toMatchObject({ ok: false, error: { code: "NODE_ID_EXISTS" } });
    expect(result.error?.message).toContain('"truck_count"');
    expect(result.error?.message).toContain("vdt.update_node");
    expect(JSON.stringify(builder.getProject())).toBe(before);
    const distinct = await registry.run("vdt.add_driver", { ...duplicate, nodeId: "other_truck_count" }, context);
    expect(distinct.ok).toBe(true);
    expect(builder.getProject().graph.nodes.some((node) => node.id === "other_truck_count")).toBe(true);
  });

  it("fills existing inputs in one atomic revision with quoted facts and explicit assumptions", async () => {
    const { registry, context, builder } = inputBatchContext();
    const before = builder.getRevision();
    const result = await registry.run("vdt.fill_input_values_batch", { values: [
      { nodeId: "truck_count", value: 2, provenance: "user_provided_value", note: "2 trucks" },
      { nodeId: "truck_working_time", value: 12, provenance: "default_assumption", note: "Editable draft assumption: twelve productive hours." }
    ] }, context);
    expect(result.ok).toBe(true);
    expect(builder.getRevision()).toBe(before + 1);
    expect(builder.getProject().graph.nodes.find((node) => node.id === "truck_count")).toMatchObject({
      baselineValue: 2, value: 2, valueStatus: "user_provided_value", valueSource: { note: "2 trucks" }
    });
    expect(builder.getProject().graph.nodes.find((node) => node.id === "truck_working_time")).toMatchObject({
      baselineValue: 12, valueStatus: "default_assumption", status: "assumption", assumptions: ["Editable draft assumption: twelve productive hours."]
    });
    expect(builder.calculate().calculation?.rootValue).toBe(24);
  });

  it.each([
    { caseName: "grounded rate", prompt: "The list price was 50 USD per item.", note: "Recorded verbatim: «50 USD per item».", expectedUnit: "USD/item", manualEdit: false },
    { caseName: "unquoted attribution", prompt: "The list price was 50.", note: "50 USD per item inferred from «The list price was 50».", expectedUnit: "USD", manualEdit: false },
    { caseName: "manually edited unit", prompt: "The list price was 50 USD per item.", note: "50 USD per item", expectedUnit: "USD", manualEdit: true }
  ])("uses the grounded unit only on a new agent-owned input ($caseName)", async ({ prompt, note, expectedUnit, manualEdit }) => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Revenue", rootKpi: "Revenue", unit: "USD" });
    const { registry, context } = sourceUnitContext(builder, prompt);
    expect(await registry.run("vdt.add_driver", {
      parentNodeId: builder.getProject().rootNodeId, nodeId: "price", name: "List price", unit: "USD"
    }, context)).toMatchObject({ ok: true });
    const before = builder.getRevision();
    if (manualEdit) {
      context.store.observeManualChange(context.runId, {
        projectRevision: before,
        change: { kind: "node_updated", nodeId: "price", patch: { unit: "USD" }, summary: "User set the price unit." }
      });
    }
    const result = await registry.run("vdt.update_node", {
      nodeId: "price", patch: { baselineValue: 50, valueStatus: "user_provided_value", valueSource: { note } }
    }, context);
    expect(result).toMatchObject({ ok: true });
    if (expectedUnit === "USD/item") {
      expect(result.output).toMatchObject({
        sourceUnitCorrections: [{ nodeId: "price", previousUnit: "USD", unit: "USD/item" }]
      });
    } else {
      expect(result.output).not.toHaveProperty("sourceUnitCorrections");
    }
    expect(builder.getRevision()).toBe(before + 1);
    expect(builder.getProject().graph.nodes.find((node) => node.id === "price")).toMatchObject({
      baselineValue: 50, unit: expectedUnit, valueSource: { note }
    });
  });

  it.each([
    [undefined, {}, "user_input"],
    [null, {}, "user_input"],
    [" User-Provided Value ", {}, "user_input"],
    ["USER INPUT", {}, "user_input"],
    ["user_provided", {}, "user_input"],
    ["user_message", { catalogRef: "external" }, "user_message"],
    ["user_input", {}, "user_input"],
    ["user_provided", { catalogRef: "external" }, "user_provided"],
    ["user_provided", { acceptedByUserInDialog: false }, "user_provided"],
    [undefined, { range: [300, 15000] }, undefined],
    ["native_web_search", {}, "native_web_search"],
    ["user", {}, "user"],
    ["retained_file", {}, "retained_file"]
  ] as const)("validates quoted inputs before canonicalizing a source tier (%s, %j)", async (sourceTier, details, expected) => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Revenue", rootKpi: "Revenue", unit: "USD" });
    const note = "По отдельному каналу маркетплейса отчёт показывает 14 400 USD выручки за июль";
    const { registry, context } = sourceUnitContext(builder, note + " уже за вычетом возвратов на 900 USD.");
    expect(await registry.run("vdt.add_driver", {
      parentNodeId: builder.getProject().rootNodeId, nodeId: "sales", name: "Sales", unit: "USD"
    }, context)).toMatchObject({ ok: true });
    const valueSource = { sourceTier, note, ...details };
    const set = (baselineValue: number) => registry.run("vdt.update_node", {
      nodeId: "sales", patch: { valueStatus: "user_provided_value", baselineValue, valueSource }
    }, context);
    const before = builder.getRevision();
    expect(await set(14401)).toMatchObject({ ok: false, error: { code: "USER_PROVIDED_VALUE_UNGROUNDED" } });
    expect(builder.getRevision()).toBe(before);
    expect(await set(14400)).toMatchObject({ ok: true });
    const sales = builder.getProject().graph.nodes.find(node => node.id === "sales");
    expect(sales).toMatchObject({
      valueStatus: "user_provided_value", baselineValue: 14400, valueSource: { note, ...details }
    });
    expect(sales?.valueSource?.sourceTier).toBe(expected);
    expect(valueSource.sourceTier).toBe(sourceTier);
  });

  it("preserves the four distinct retail quotes returned by Claude under user_message", async () => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Revenue", rootKpi: "Revenue", unit: "USD" });
    const inputs = [
      ["market", 14400, "USD", "По отдельному каналу маркетплейса отчёт показывает 14 400 USD выручки за июль уже за вычетом возвратов на"],
      ["shipped", 320, "items", "На сайте отгрузили 320 штук"],
      ["returned", 18, "items", "в июле вернули 18 штук с полным возмещением цены"],
      ["price", 75, "USD/item", "по 75 USD за штуку"]
    ] as const;
    const prompt = "Построй дерево выручки от товаров за июль 2026 после возвратов. Покажи вклад каждого канала и общий итог без налогов. "
      + "На сайте отгрузили 320 штук по 75 USD за штуку. Из этих отгрузок в июле вернули 18 штук с полным возмещением цены. "
      + "По отдельному каналу маркетплейса отчёт показывает 14 400 USD выручки за июль уже за вычетом возвратов на 900 USD. "
      + "Отдельно перевозчик получил от покупателей 560 USD за доставку. Других операций нет.";
    const { registry, context } = sourceUnitContext(builder, prompt, "generate_vdt");
    for (const [nodeId, baselineValue, unit, note] of inputs) {
      expect(await registry.run("vdt.add_driver", {
        parentNodeId: builder.getProject().rootNodeId, nodeId, name: nodeId, unit, type: "input"
      }, context)).toMatchObject({ ok: true });
      expect(await registry.run("vdt.update_node", {
        nodeId, patch: { baselineValue, valueStatus: "user_provided_value", valueSource: { note, sourceTier: "user_message" } }
      }, { ...context, requireDecompositionPlan: true })).toMatchObject({ ok: true });
      expect(builder.getProject().graph.nodes.find(item => item.id === nodeId)).toMatchObject({
        baselineValue, valueStatus: "user_provided_value", valueSource: { note, sourceTier: "user_input" }
      });
    }
  });

  it("marks a quoted contextual amount without inventing confirmation or changing the note", async () => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Revenue", rootKpi: "Revenue", unit: "USD" });
    const note = "В тарифы уже включён завтрак стоимостью 12 USD за ночь";
    const { registry, context } = sourceUnitContext(builder, note + ".");
    expect(await registry.run("vdt.add_driver", {
      parentNodeId: builder.getProject().rootNodeId, nodeId: "included", name: "Included amount",
      unit: "USD/ночь", type: "external_factor", relation: "contextual_influence"
    }, context)).toMatchObject({ ok: true });
    const valueSource = { note, editableInDialog: true };
    expect(await registry.run("vdt.update_node", {
      nodeId: "included", patch: { value: 12, valueStatus: "user_provided_value", valueSource }
    }, { ...context, requireDecompositionPlan: true })).toMatchObject({ ok: true });
    const node = builder.getProject().graph.nodes.find(n => n.id === "included")!;
    expect(node.valueSource).toEqual({ note, editableInDialog: true, sourceTier: "user_input" });
    expect(valueSource).toEqual({ note, editableInDialog: true });
  });

  it.each([
    { note: "12 USD", prompt: "First rate 12 USD. Second rate 12 USD.", tier: undefined },
    { note: "12 USD and 12 USD", prompt: "Rates 12 USD and 12 USD.", tier: undefined },
    { note: "First rate 12 USD", prompt: "First rate 12 USD. Second rate 12 USD.", tier: "user_input" },
    { note: "Source «12 USD».", prompt: "Fee 12 USD.", tier: "user_input" },
    { note: "Earlier 18 USD, now «12 USD».", prompt: "Fee 12 USD.", tier: undefined },
    { note: "12 hours", prompt: "Fee 12 USD, shift 12 hours.", tier: undefined }
  ])("checks the exact occurrence and unit before attributing $note", async ({ note, prompt, tier }) => {
    const { write, read } = quotedAmountContext(prompt);
    expect(await write({ note })).toMatchObject({ ok: true });
    expect(read().valueSource?.sourceTier).toBe(tier);
  });

  it.each([
    { type: "data_mapped" },
    { dataMapping: { sourceId: "sales", field: "amount" } },
    { valueSource: { catalogRef: "external" } },
    { valueSource: { sourceTier: "uploaded_data" } },
    { valueSource: { acceptedByUserInDialog: false } },
    { valueStatus: "default_assumption" }
  ] satisfies Partial<VdtNode>[])("does not promote existing mapped or conflicting evidence %j", async initial => {
    const { write, read } = quotedAmountContext("Fee 12 USD.", initial);
    expect(await write({ note: "Fee 12 USD" })).toMatchObject({ ok: true });
    expect(read().valueSource?.sourceTier).toBeUndefined();
  });

  it.each([
    { role: "user", current: true, tier: "user_input" },
    { role: "user", current: false, tier: undefined },
    { role: "assistant", current: true, tier: undefined }
  ] as const)("does not infer a tier from an answer alone or another message ($role, current=$current)", async ({ role, current, tier }) => {
    const note = "Fee 12 USD";
    const { write, read, context } = quotedAmountContext("The other service fee was 112 USD.");
    context.updateRun({ answers: { amount: 12 }, chatMessages: [{
      id: "m", runId: current ? context.runId : "other", role, kind: role === "user" ? "instruction" : "assistant_message",
      text: note, createdAt: "2026-06-26T00:00:00.000Z"
    }] });
    expect(await write({ note })).toMatchObject({ ok: true });
    expect(read().valueSource?.sourceTier).toBe(tier);
  });

  it("does not classify a partial number or a quote contradicted by the submitted answer", async () => {
    const { write, read, context } = quotedAmountContext("Fee 112 USD. Tax 12 USD.");
    expect(await write({ note: "12 USD" })).toMatchObject({ ok: true });
    expect(read().valueSource?.sourceTier).toBeUndefined();
    context.updateRun({ answers: { amount: 17 } });
    expect(await write({ note: "Tax 12 USD" })).toMatchObject({ ok: true });
    expect(read().valueSource?.sourceTier).toBeUndefined();
  });

  it("does not classify text copied from a rendered question as the selected answer", async () => {
    const { write, read, context } = quotedAmountContext("What is the amount?");
    context.updateRun({ answers: { amount: 12 }, chatMessages: [{
      id: "m", runId: context.runId, role: "user", kind: "answer", text: "Use Fee 12 USD or the second amount?",
      answers: [{ questionId: "amount", selectedOptionIds: ["second"] }], createdAt: "2026-06-26T00:00:00.000Z"
    }] });
    expect(await write({ note: "Fee 12 USD" })).toMatchObject({ ok: true });
    expect(read().valueSource?.sourceTier).toBeUndefined();
  });

  it("rejects contradictory measurements before mutating a quoted input", async () => {
    const { write, read } = quotedAmountContext("Fee 12 USD.");
    const before = read();
    expect(await write({ note: "Fee 12 USD" }, { baselineValue: 17 })).toMatchObject({
      ok: false, error: { code: "CONFLICTING_INPUT_VALUE_EDIT" }
    });
    expect(read()).toEqual(before);
  });

  it.each([undefined, "unknown", "default_assumption"])("does not infer user provenance from a matching note alone (%s)", async valueStatus => {
    const { write, read } = quotedAmountContext("Fee 12 USD.");
    expect(await write({ note: "Fee 12 USD" }, { valueStatus })).toMatchObject({ ok: true });
    expect(read().valueSource?.sourceTier).toBeUndefined();
    expect(read().valueStatus).not.toBe("user_provided_value");
  });

  it("recognizes a single zero in the mirrored instruction without counting the brief twice", async () => {
    const note = "Rebates 0 USD";
    const { write, read, context } = quotedAmountContext(note);
    context.updateRun({ chatMessages: [{
      id: "m", runId: context.runId, role: "user", kind: "instruction", text: note, createdAt: "2026-06-26T00:00:00.000Z"
    }] });
    expect(await write({ note }, { value: 0, baselineValue: 0 })).toMatchObject({ ok: true });
    expect(read()).toMatchObject({ baselineValue: 0, valueSource: { note, sourceTier: "user_input" } });
  });

  it("does not assign one retained measurement to a second input", async () => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Revenue", rootKpi: "Revenue", unit: "USD" });
    const parentNodeId = builder.getProject().rootNodeId;
    for (const nodeId of ["sales", "other"]) builder.addDriver({ parentNodeId, nodeId, name: nodeId, unit: "USD" });
    const note = "Sales 12 USD";
    builder.updateNode({ nodeId: "sales", patch: {
      valueStatus: "user_provided_value", baselineValue: 12, valueSource: { note, sourceTier: "user_input" }
    } });
    const { registry, context } = sourceUnitContext(builder, note);
    expect(await registry.run("vdt.update_node", {
      nodeId: "other", patch: { value: 12, valueStatus: "user_provided_value", valueSource: { note: "12 USD" } }
    }, context)).toMatchObject({ ok: true });
    expect(builder.getProject().graph.nodes.find(n => n.id === "other")?.valueSource?.sourceTier).toBeUndefined();
  });

  it.each(["agent", "retained", "manually edited"] as const)("keeps unit validation strict for a %s input", async (ownership) => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Revenue", rootKpi: "Revenue", unit: "USD" });
    const parentNodeId = builder.getProject().rootNodeId;
    const drivers = [
      { parentNodeId, nodeId: "quantity", name: "Quantity", unit: "items", baselineValue: 120 },
      { parentNodeId, nodeId: "price", name: "List price", unit: "USD", baselineValue: 50 },
      { parentNodeId, nodeId: "refunds", name: "Refunds", unit: "USD", baselineValue: 500 }
    ];
    const note = "50 USD per item";
    const prompt = `The list price was ${note}.`;
    const sourcePatch = { value: 50, valueStatus: "user_provided_value" as const, status: "accepted" as const, valueSource: { note } };
    const active = ownership === "retained" ? undefined : sourceUnitContext(builder, prompt);
    if (active) {
      expect(await active.registry.run("vdt.add_drivers_batch", { drivers }, active.context)).toMatchObject({ ok: true });
      expect(await active.registry.run("vdt.update_node", { nodeId: "price", patch: sourcePatch }, active.context))
        .toMatchObject({ ok: true });
    } else {
      for (const driver of drivers) builder.addDriver(driver);
      builder.updateNode({ nodeId: "price", patch: sourcePatch });
    }
    const { registry, context } = active ?? sourceUnitContext(builder, prompt);
    if (ownership === "manually edited") {
      context.store.observeManualChange(context.runId, {
        projectRevision: builder.getRevision(),
        change: { kind: "node_updated", nodeId: "price", patch: { unit: "USD" }, summary: "User set the price unit." }
      });
    }
    const formula = { nodeId: parentNodeId, formula: "quantity * price - refunds" };
    const before = builder.getProject();
    expect(before.graph.nodes.find((node) => node.id === "price")).toMatchObject({
      aiGenerated: true, status: "accepted", unit: "USD", valueSource: { note }
    });
    const rejected = await registry.run("vdt.set_formula", formula, context);
    expect(rejected).toMatchObject({ ok: false, error: { code: "MUTATION_VALIDATION_FAILED" } });
    expect(builder.getProject()).toEqual(before);
    if (ownership !== "agent") {
      expect(rejected.error?.details).not.toHaveProperty("sourceUnitRepairs");
      return;
    }
    const args = { nodeId: "price", patch: { unit: "USD/item" } };
    expect(rejected.error?.details).toMatchObject({
      sourceUnitRepairs: [{ nodeId: "price", previousUnit: "USD", unit: "USD/item", toolName: "vdt.update_node", args }]
    });
    expect(await registry.run("vdt.update_node", args, context)).toMatchObject({ ok: true });
    expect(await registry.run("vdt.set_formula", formula, context)).toMatchObject({ ok: true });
    expect(builder.calculate().calculation?.rootValue).toBe(5500);
  });

  it("accepts localized built-in calls through the agent formula tool and still checks exact factor IDs", async () => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Throughput", rootKpi: "Throughput", unit: "t/h" });
    const root = builder.getProject().rootNodeId;
    builder.addDriver({ parentNodeId: root, nodeId: "stage_a", name: "Stage A", unit: "t/h", baselineValue: 95 });
    builder.addDriver({ parentNodeId: root, nodeId: "stage_b", name: "Stage B", unit: "t/h", baselineValue: 85 });
    const { registry, context } = sourceUnitContext(builder, "Calculate sustained throughput for the serial stages.");
    expect(await registry.run("vdt.set_formula", { nodeId: root, formula: "МиН(stage_a, stage_b)" }, context))
      .toMatchObject({ ok: true });
    expect(builder.calculate().calculation?.rootValue).toBe(85);
    expect(await registry.run("vdt.set_formula", { nodeId: root, formula: "MIN(stage_a, stage_B)" }, context))
      .toMatchObject({ ok: false, error: { code: "MISSING_FORMULA_REFERENCES" } });
    expect(builder.calculate().calculation?.rootValue).toBe(85);
  });

  it("admits construction formulas only on ready calculated targets through the dedicated tool", async () => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Revenue", rootKpi: "Revenue", unit: "USD" });
    const root = builder.getProject().rootNodeId;
    builder.addDriver({ parentNodeId: root, nodeId: "subtotal", name: "Subtotal", type: "calculated", unit: "USD" });
    builder.addDriver({ parentNodeId: root, nodeId: "rebate", name: "Rebate", type: "input", unit: "USD", baselineValue: 10 });
    builder.updateNode({ nodeId: root, patch: { decompositionPlan: { version: 1, goal: "Revenue", nodes: [
      { nodeId: "subtotal", parentNodeId: root, kind: "calculated" },
      { nodeId: "rebate", parentNodeId: root, kind: "input" },
      { nodeId: "sales", parentNodeId: "subtotal", kind: "input" },
      { nodeId: "fee", parentNodeId: "subtotal", kind: "input" }
    ] } } });
    const { registry, context } = sourceUnitContext(builder, "Calculate revenue from sales and rebates.");
    context.requirePlanOperands = true;
    context.requireDecompositionPlan = true;
    const before = builder.getProject();
    const revision = builder.getRevision();
    for (const nodeId of ["subtotal", "rebate"]) {
      expect(await registry.run("vdt.set_formula", { nodeId, formula: nodeId === "subtotal" ? "rebate" : "1" }, context))
        .toMatchObject({ ok: false, error: { code: "FORMULA_TARGET_NOT_READY", details: { nodeId, readyTargets: [root] } } });
    }
    const sales = { nodeId: "sales", parentNodeId: "subtotal", name: "Sales", type: "input", unit: "USD", baselineValue: 90 };
    const fee = { ...sales, nodeId: "fee", name: "Fee", baselineValue: 5 };
    expect(await registry.run("vdt.add_driver", { ...sales, formula: "rebate" }, context)).toMatchObject({
      ok: false, error: { code: "FORMULA_TOOL_REQUIRED" }
    });
    for (const args of [{ drivers: [sales, fee], parentFormula: "sales + fee" }, { drivers: [sales, { ...fee, formula: "sales" }] }]) {
      expect(await registry.run("vdt.add_drivers_batch", args, context)).toMatchObject({
        ok: false, error: { code: "FORMULA_TOOL_REQUIRED" }
      });
    }
    expect(builder.getRevision()).toBe(revision);
    expect(builder.getProject()).toEqual(before);
    expect(await registry.run("vdt.add_driver", sales, context)).toMatchObject({ ok: true });
    expect(builder.getProject()).toEqual(before);
    expect(applyPendingMutationProposal(context).applied).toBe(true);
    expect(await registry.run("vdt.add_driver", fee, context)).toMatchObject({ ok: true });
    expect(applyPendingMutationProposal(context).applied).toBe(true);
    expect(await registry.run("vdt.set_formula", { nodeId: "subtotal", formula: "sales + fee" }, context)).toMatchObject({ ok: true });
    expect(await registry.run("vdt.set_formula", { nodeId: root, formula: "subtotal - rebate" }, context)).toMatchObject({ ok: true });
    const finished = builder.getProject();
    const finishedRevision = builder.getRevision();
    const proposalCount = context.store.getState(context.runId).mutationProposals?.length;
    for (const formula of ["subtotal - rebate", "  subtotal - rebate  "]) {
      expect(await registry.run("vdt.set_formula", { nodeId: root, formula }, context)).toMatchObject({
        ok: false, projectChanged: false, error: { code: "FORMULA_UNCHANGED", details: { nodeId: root, nextAdditions: [] } }
      });
    }
    expect(builder.getRevision()).toBe(finishedRevision);
    expect(builder.getProject()).toEqual(finished);
    expect(context.store.getState(context.runId).mutationProposals).toHaveLength(proposalCount!);
    expect(await registry.run("vdt.set_formula", { nodeId: root, formula: "subtotal-rebate" }, context)).toMatchObject({ ok: true });
    for (const formula of ["", "  ", "rebate"]) {
      expect(await registry.run("vdt.update_node", { nodeId: "subtotal", patch: { formula } }, context)).toMatchObject({
        ok: false, error: { code: "FORMULA_TOOL_REQUIRED" }
      });
    }
    expect(builder.calculate().calculation?.rootValue).toBe(85);
  });

  it("enforces direct construction node kinds on additions and stops an older drifted plan from being recorded again", async () => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Revenue", rootKpi: "Revenue", unit: "USD" });
    const root = builder.getProject().rootNodeId;
    const quote = "Discount was 10%";
    const { registry, context } = sourceUnitContext(builder, `Calculate revenue. ${quote}.`);
    context.requirePlanOperands = true;
    context.requireDecompositionPlan = true;
    const plan = { version: 1, goal: "Revenue", nodes: [
      { nodeId: "subtotal", parentNodeId: root, kind: "calculated" },
      { nodeId: "rebate", parentNodeId: root, kind: "input" },
      { nodeId: "sales", parentNodeId: "subtotal", kind: "input" }
    ] };
    expect(await registry.run("vdt.set_decomposition_plan", { plan }, context)).toMatchObject({ ok: true });
    const subtotal = { nodeId: "subtotal", parentNodeId: root, name: "Subtotal", unit: "USD" };
    const rebate = { nodeId: "rebate", parentNodeId: root, name: "Rebate", type: "input", unit: "USD" };
    const before = builder.getProject();
    for (const [name, args] of [["vdt.add_driver", { ...subtotal, type: "input" }],
      ["vdt.add_drivers_batch", { drivers: [subtotal, rebate] }]] as const) {
      expect(await registry.run(name, args, context)).toMatchObject({ ok: false, error: {
        code: "DECOMPOSITION_PLAN_VIOLATION", details: { issues: [expect.stringContaining("PLANNED_NODE_KIND_MISMATCH: subtotal")] }
      } });
    }
    expect(builder.getProject()).toEqual(before);
    expect(await registry.run("vdt.add_drivers_batch", { drivers: [{ ...subtotal, type: "calculated" }, rebate] }, context))
      .toMatchObject({ ok: true });
    const proposedMeasurement = { unit: "%", baselineValue: 10, valueStatus: "user_provided_value", valueSource: { note: quote } };
    const typedProject = builder.getProject();
    const typedRevision = builder.getRevision();
    const proposals = context.store.getState(context.runId).mutationProposals?.length;
    expect(await registry.run("vdt.update_node", { nodeId: "subtotal", patch: { ...proposedMeasurement, type: "input" } }, context))
      .toMatchObject({ ok: false, projectChanged: false, error: { code: "PLANNED_NODE_KIND_MISMATCH", details: {
        nodeId: "subtotal", plannedKind: "calculated", actualType: "calculated", allowedTypes: ["calculated"]
      } } });
    expect(builder.getProject()).toEqual(typedProject);
    expect(builder.getRevision()).toBe(typedRevision);
    expect(context.store.getState(context.runId).mutationProposals).toHaveLength(proposals!);
    expect(await registry.run("vdt.update_node", { nodeId: "rebate", patch: { type: "external_factor", description: "Source scope" } }, context))
      .toMatchObject({ ok: true });
    // Simulate an earlier draft persisted before type admission was enforced.
    builder.updateNode({ nodeId: "subtotal", patch: { type: "input" } });
    const drifted = builder.getProject();
    expect(await registry.run("vdt.add_driver", { nodeId: "sales", parentNodeId: "subtotal", name: "Sales", type: "input" }, context))
      .toMatchObject({ ok: false, error: { code: "DECOMPOSITION_PLAN_VIOLATION", details: {
        issues: [expect.stringContaining("PLANNED_PARENT_KIND_MISMATCH: subtotal")]
      } } });
    expect(await registry.run("vdt.set_decomposition_plan", { plan }, context)).toMatchObject({ ok: false, error: {
      code: "INVALID_DECOMPOSITION_PLAN", details: { kindConflicts: [{ nodeId: "subtotal", plannedKind: "calculated", actualType: "input" }] }
    } });
    expect(builder.getProject()).toEqual(drifted);
    expect(await registry.run("vdt.update_node", { nodeId: "subtotal", patch: { type: "calculated" } }, context)).toMatchObject({ ok: true });
    builder.updateNode({ nodeId: "subtotal", patch: { ...proposedMeasurement, type: "input", valueStatus: "user_provided_value" } });
    const grounded = builder.getProject();
    const groundedRevision = builder.getRevision();
    expect(await registry.run("vdt.update_node", { nodeId: "subtotal", patch: { type: "calculated" } }, context))
      .toMatchObject({ ok: false, projectChanged: false, error: { code: "SOURCE_INPUT_TYPE_PROTECTED" } });
    expect(builder.getProject()).toEqual(grounded);
    expect(builder.getRevision()).toBe(groundedRevision);
    expect(await registry.run("vdt.update_node", { nodeId: "subtotal", patch: { description: "Measured discount" } }, context))
      .toMatchObject({ ok: true });
    const corrected = { ...plan, nodes: plan.nodes.map((entry) => ({ ...entry, kind: "input", parentNodeId: root })) };
    expect(await registry.run("vdt.set_decomposition_plan", { plan: corrected }, context)).toMatchObject({ ok: true });
    expect(await registry.run("vdt.add_driver", { nodeId: "sales", parentNodeId: root, name: "Sales", type: "input" }, context))
      .toMatchObject({ ok: true });
    expect(builder.getProject().graph.nodes.find(({ id }) => id === "subtotal")).toMatchObject(proposedMeasurement);
    const legacy = sourceUnitContext(builder, `Calculate revenue. ${quote}.`);
    expect(await legacy.registry.run("vdt.update_node", { nodeId: "sales", patch: { type: "calculated" } }, legacy.context))
      .toMatchObject({ ok: true });
  });

  it.each(["requirePlanOperands", "requireDecompositionPlan"] as const)("creates only a declared orphan link with %s, including shared factors", async (policy) => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Revenue", rootKpi: "Revenue", unit: "USD" });
    const root = builder.getProject().rootNodeId;
    builder.addDriver({ parentNodeId: root, nodeId: "gross", name: "Gross", type: "calculated", unit: "USD" });
    builder.addDriver({ parentNodeId: "gross", nodeId: "sales", name: "Sales", unit: "USD", baselineValue: 120 });
    builder.updateNode({ nodeId: root, patch: { decompositionPlan: { version: 1, goal: "Revenue", nodes: [
      { nodeId: "gross", parentNodeId: root, kind: "calculated" },
      { nodeId: "sales", parentNodeId: "gross", kind: "input", sharedWith: [root] }
    ] } } });
    const initial = builder.getProject();
    const { registry, context } = sourceUnitContext(builder, "Model revenue.");
    context[policy] = true;
    const link = { sourceNodeId: "gross", targetNodeId: "sales", relation: "formula_dependency" };
    for (const input of [link, { ...link, sourceNodeId: root }, { ...link, sourceNodeId: "sales", targetNodeId: "gross" }]) {
      expect(await registry.run("vdt.add_edge", input, context)).toMatchObject({ ok: false,
        error: { code: "CONSTRUCTION_EDGE_NOT_ADMITTED", details: { orphanLinks: [] } } });
    }
    expect(builder.getProject()).toEqual(initial);

    const orphan = structuredClone(initial);
    orphan.graph.edges = orphan.graph.edges.filter(({ targetNodeId }) => targetNodeId !== "sales");
    const orphanBuilder = new VdtBuilderSession({ project: orphan });
    const repairing = sourceUnitContext(orphanBuilder, "Model revenue.");
    repairing.context[policy] = true;
    for (const input of [{ ...link, sourceNodeId: root }, { ...link, relation: "contextual_influence" }]) {
      expect(await repairing.registry.run("vdt.add_edge", input, repairing.context)).toMatchObject({ ok: false,
        error: { code: "CONSTRUCTION_EDGE_NOT_ADMITTED", details: { orphanLinks: [{ nodeId: "sales", parentNodeId: "gross", kind: "input" }] } } });
    }
    expect(orphanBuilder.getRevision()).toBe(0);
    expect(await repairing.registry.run("vdt.add_edge", link, repairing.context)).toMatchObject({ ok: true });
    expect(orphanBuilder.getRevision()).toBe(0);
    expect(applyPendingMutationProposal(repairing.context).applied).toBe(true);
    expect(orphanBuilder.getProject().graph.edges.filter(({ targetNodeId }) => targetNodeId === "sales"))
      .toEqual([expect.objectContaining(link)]);
    expect(await repairing.registry.run("vdt.set_formula", { nodeId: "gross", formula: "2 * sales" }, repairing.context)).toMatchObject({ ok: true });
    expect(await repairing.registry.run("vdt.set_formula", { nodeId: root, formula: "gross - sales" }, repairing.context)).toMatchObject({ ok: true });
    expect(orphanBuilder.calculate().calculation?.rootValue).toBe(120);
  });

  it("keeps quoted measurements unique and unit-consistent across construction writes", async () => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Revenue", rootKpi: "Revenue", unit: "USD" });
    const parentNodeId = builder.getProject().rootNodeId;
    const { registry, context } = sourceUnitContext(builder, "Sold 120 items. Returned 120 items. Discount was 10%.");
    context.requirePlanOperands = true;
    context.requireDecompositionPlan = true;
    const drivers = [
      { nodeId: "sold", parentNodeId, name: "Sold", unit: "items" },
      { nodeId: "returned", parentNodeId, name: "Returned", unit: "count" },
      { nodeId: "discount", parentNodeId, name: "Discount", unit: "" }
    ];
    expect(await registry.run("vdt.set_decomposition_plan", { plan: { version: 1, goal: "Use the quoted measurements", nodes: [
      ...drivers.map(({ nodeId }) => ({ nodeId, parentNodeId, kind: "input" })),
      { nodeId: "scope_note", parentNodeId: "sold", kind: "context", rationale: "Explain the measurement scope" }
    ] } }, context)).toMatchObject({ ok: true });
    expect(await registry.run("vdt.add_drivers_batch", { drivers }, context)).toMatchObject({ ok: true });
    const source = (nodeId: string, value: number, note: string) => ({ nodeId, value, note, provenance: "user_provided_value" });
    const sold = source("sold", 120, "Sold 120 items");
    const returned = source("returned", 120, "Returned 120 items");
    const fill = (...values: ReturnType<typeof source>[]) => registry.run("vdt.fill_input_values_batch", { values }, context);
    const before = builder.getProject();
    expect(await fill(sold, { ...returned, note: sold.note })).toMatchObject({ ok: false, error: {
      code: "DUPLICATE_SOURCE_FACT", details: { nodeId: "returned", usedBy: "sold" }
    } });
    expect(builder.getProject()).toEqual(before);
    expect(await fill(sold)).toMatchObject({ ok: true });
    expect(await registry.run("vdt.add_driver", { parentNodeId: "sold", nodeId: "scope_note", name: "Scope note",
      relation: "contextual_influence" }, context)).toMatchObject({ ok: true });
    expect(await fill({ ...returned, note: "Sold 120 items." })).toMatchObject({ ok: false, error: { code: "DUPLICATE_SOURCE_FACT" } });
    expect(await fill({ ...returned, note: "120 items" })).toMatchObject({ ok: false, error: { code: "AMBIGUOUS_SOURCE_QUOTE" } });
    expect(await registry.run("vdt.update_node", { nodeId: "discount", patch: {
      baselineValue: 120, valueStatus: "user_provided_value", valueSource: { note: sold.note }
    } }, context)).toMatchObject({ ok: false, error: { code: "DUPLICATE_SOURCE_FACT" } });
    expect(await fill(returned)).toMatchObject({ ok: true });
    const discount = source("discount", 10, "Discount was 10%");
    expect(await registry.run("vdt.update_node", { nodeId: "discount", patch: { unit: "USD" } }, context)).toMatchObject({ ok: true });
    expect(await fill(discount)).toMatchObject({ ok: false, error: { code: "SOURCE_UNIT_MISMATCH",
      details: { nodeId: "discount", sourceUnit: "%", nodeUnit: "USD" } } });
    expect(await registry.run("vdt.update_node", { nodeId: "discount", patch: { unit: "fraction" } }, context)).toMatchObject({ ok: true });
    expect(await fill(discount)).toMatchObject({ ok: true, output: {
      sourceUnitCorrections: [{ nodeId: "discount", previousUnit: "fraction", unit: "%" }]
    } });
    expect(await registry.run("vdt.update_node", { nodeId: "discount", patch: { unit: "items" } }, context))
      .toMatchObject({ ok: false, error: { code: "SOURCE_UNIT_MISMATCH" } });
    expect(builder.getProject().graph.nodes.find(({ id }) => id === "discount")).toMatchObject({ baselineValue: 10, unit: "%" });
  });

  it.each(["pieces", "products", "товаров"])("grounds a currency-prefix rate and normalizes %s on a sourced count", async (unit) => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Revenue", rootKpi: "Revenue", unit: "USD" });
    const parentNodeId = builder.getProject().rootNodeId;
    const priceQuote = "List price was USD 50 per item";
    const countQuote = "Sold 120 pieces";
    const { registry, context } = sourceUnitContext(builder, `${priceQuote}. ${countQuote}.`);
    context.requirePlanOperands = true;
    expect(await registry.run("vdt.add_drivers_batch", { drivers: [
      { nodeId: "price", parentNodeId, name: "Price", unit: "USD/item" },
      { nodeId: "quantity", parentNodeId, name: "Quantity", unit }
    ] }, context)).toMatchObject({ ok: true });
    expect(await registry.run("vdt.fill_input_values_batch", { values: [
      { nodeId: "price", value: 50, note: priceQuote, provenance: "user_provided_value" },
      { nodeId: "quantity", value: 120, note: countQuote, provenance: "user_provided_value" }
    ] }, context)).toMatchObject({ ok: true, output: {
      sourceUnitCorrections: [{ nodeId: "quantity", previousUnit: unit, unit: "items" }]
    } });
    expect(builder.getProject().graph.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "price", baselineValue: 50, unit: "USD/item" }),
      expect.objectContaining({ id: "quantity", baselineValue: 120, unit: "items" })
    ]));
  });

  it("keeps the original time basis on agent-created inputs for a planned tree", async () => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Review time", rootKpi: "Review time", unit: "h" });
    const parentNodeId = builder.getProject().rootNodeId;
    const note = "Checking each takes 12 minutes";
    const { registry, context } = sourceUnitContext(builder, note);
    context.requireDecompositionPlan = true;
    expect(await registry.run("vdt.set_decomposition_plan", { plan: { version: 1, goal: "Review time", nodes: [
      { nodeId: "duration", parentNodeId, kind: "input" }
    ] } }, context)).toMatchObject({ ok: true });
    expect(await registry.run("vdt.add_driver", {
      nodeId: "duration", parentNodeId, name: "Time per document", unit: "h"
    }, context)).toMatchObject({ ok: true });
    const fill = () => registry.run("vdt.fill_input_values_batch", {
      values: [{ nodeId: "duration", value: 12, note, provenance: "user_provided_value" }]
    }, context);
    expect(await fill()).toMatchObject({ ok: false, error: { code: "SOURCE_UNIT_MISMATCH" } });
    expect(await registry.run("vdt.update_node", { nodeId: "duration", patch: { unit: "minutes" } }, context)).toMatchObject({ ok: true });
    expect(await fill()).toMatchObject({ ok: true, output: { sourceUnitCorrections: [
      { nodeId: "duration", previousUnit: "minutes", unit: "min/item" }
    ] } });
    expect(await registry.run("vdt.update_node", { nodeId: "duration", patch: { unit: "h/item" } }, context))
      .toMatchObject({ ok: false, error: { code: "SOURCE_UNIT_MISMATCH" } });
    expect(builder.getProject().graph.nodes.find(({ id }) => id === "duration")).toMatchObject({ baselineValue: 12, unit: "min/item" });
  });

  it("requires separately quoted excavation losses in the output dependency tree", async () => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Face output", rootKpi: "Face output", unit: "t" });
    const parentNodeId = builder.getProject().rootNodeId;
    const facts = [
      { nodeId: "schedule", unit: "h", value: 80, note: "Each loader is scheduled for 80 hours" },
      { nodeId: "repairs", unit: "h", value: 5, note: "Repairs take 5 hours" },
      { nodeId: "stoppages", unit: "h", value: 3, note: "Stoppages take 3 hours" },
      { nodeId: "fleet", unit: "count", value: 2, note: "There are 2 identical loaders" },
      { nodeId: "frequency", unit: "h", value: 15, note: "Each loader performs 15 cycles per hour" },
      { nodeId: "mass", unit: "t", value: 4, note: "Each loader moves 4 tonnes per cycle" }
    ];
    const { registry, context } = sourceUnitContext(builder, facts.map(({ note }) => note).join(". "));
    const state = context.store.getState(context.runId);
    context.store.updateRun(context.runId, {
      request: { ...state.request, input: { ...state.request.input, unit: "t", rootKpi: "Face output" } },
      selectedSkills: [{ id: "mining.excavation", title: "Excavation", path: "excavation", score: 100, reason: "Face output", matchedTerms: [] }]
    });
    context.requirePlanOperands = true;
    expect(await registry.run("vdt.add_drivers_batch", { drivers: facts.map(({ nodeId, unit }) => ({
      parentNodeId, nodeId, name: nodeId, unit
    })) }, context)).toMatchObject({ ok: true });
    expect(await registry.run("vdt.fill_input_values_batch", { values: facts.map(({ nodeId, value, note }) => ({
      nodeId, value, note, provenance: "user_provided_value"
    })) }, context)).toMatchObject({ ok: true });
    expect(builder.getProject().graph.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "fleet", baselineValue: 2, unit: "1" }),
      expect.objectContaining({ id: "frequency", baselineValue: 15, unit: "cycle/h" }),
      expect.objectContaining({ id: "mass", baselineValue: 4, unit: "t/cycle" })
    ]));
    const inspect = () => excavationDowntimeCoverage(builder.getProject(), context.store.getState(context.runId));
    builder.setFormula({ nodeId: parentNodeId, formula: "schedule" });
    expect(inspect()?.missing.map(({ value }) => value)).toEqual([5, 3]);
    builder.setFormula({ nodeId: parentNodeId, formula: "schedule - repairs - stoppages" });
    expect(inspect()).toMatchObject({ required: [expect.objectContaining({ value: 5 }), expect.objectContaining({ value: 3 })], missing: [] });
    const current = context.store.getState(context.runId).request;
    context.store.updateRun(context.runId, { request: { ...current, input: { ...current.input,
      prompt: current.input.prompt + ". Total downtime is 8 hours." } } });
    expect(inspect()).toBeUndefined();
  });

  it("limits broader mining choices only for a stated face output and a matching catalog skill", () => {
    const request = { mode: "generate_vdt" as const, providerId: "mock", input: {
      unit: "t", prompt: "Calculate ore removed from the working face. Each loader makes 18 cycles per hour at 5 tonnes per cycle. Transport does not limit this stage."
    } };
    const catalog = ["mining.production_volume", "mining.excavation", "user.site_excavation"];
    expect(excludedExcavationSkillIds(request, catalog)).toEqual(["mining.production_volume"]);
    expect(excludedExcavationSkillIds(request, catalog.filter((id) => id !== "mining.excavation"))).toEqual([]);
    expect(excludedExcavationSkillIds({ ...request, input: { ...request.input,
      prompt: request.input.prompt.replace("does not limit", "limits") } }, catalog)).toEqual([]);
  });

  it("reports the shared source-grounding issue for duplicate construction quotes", async () => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Revenue", rootKpi: "Revenue", unit: "USD" });
    const { rootNodeId } = builder.getProject();
    const quote = "Gross revenue was 100 USD";
    const { registry, context } = sourceUnitContext(builder, quote, "generate_vdt");
    expect(await registry.run("vdt.add_drivers_batch", { drivers: ["gross", "duplicate_gross"].map(nodeId => ({
      nodeId, parentNodeId: rootNodeId, name: nodeId, unit: "USD"
    })) }, context)).toMatchObject({ ok: true });
    // A restored snapshot may hold duplicate evidence even though the normal
    // write tool rejects introducing that conflict.
    for (const nodeId of ["gross", "duplicate_gross"]) {
      builder.updateNode({ nodeId, patch: {
        baselineValue: 100, valueStatus: "user_provided_value",
        valueSource: { sourceTier: "user_input", note: quote, editableInDialog: true, acceptedByUserInDialog: true }
      } });
    }
    builder.setFormula({ nodeId: rootNodeId, formula: "gross + duplicate_gross" });
    expect(await registry.run("vdt.validate", {}, context)).toMatchObject({ ok: true, output: {
      valid: false, readinessIssues: [expect.objectContaining({ code: "SOURCE_GROUNDING_CONFLICT", nodeId: "duplicate_gross" })]
    } });
  });

  it("reserves the hundred divisor for actual percent scaling during formula admission", async () => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Revenue", rootKpi: "Revenue", unit: "USD" });
    const root = builder.getProject().rootNodeId;
    builder.addDriver({ parentNodeId: root, nodeId: "gross", name: "Gross", unit: "USD", baselineValue: 900 });
    builder.addDriver({ parentNodeId: root, nodeId: "discount", name: "Discount", unit: "%", baselineValue: 10 });
    builder.updateNode({ nodeId: root, patch: { decompositionPlan: { version: 1, goal: "Revenue", nodes: [
      { nodeId: "gross", parentNodeId: root, kind: "input" }, { nodeId: "discount", parentNodeId: root, kind: "input" }
    ] } } });
    const { registry, context } = sourceUnitContext(builder, "Refunds were 100 USD. Discount was 10%.", "generate_vdt");
    const before = builder.getProject();
    for (const [formula, value] of [["gross / 100", 100], ["gross * (90 / 100)", 10]] as const) {
      expect(await registry.run("vdt.set_formula", { nodeId: root, formula }, context)).toMatchObject({ ok: false, error: {
        code: "SOURCE_PROVENANCE_INCOMPLETE", details: { unboundSourceFacts: [{ value }] }
      } });
    }
    expect(builder.getProject()).toEqual(before);
    expect(await registry.run("vdt.set_formula", { nodeId: root, formula: "gross * (1 - discount / 100)" }, context))
      .toMatchObject({ ok: true });
    expect(await registry.run("vdt.set_formula", { nodeId: root, formula: "gross * (1 + (-discount) / 100)" }, context))
      .toMatchObject({ ok: true });
  });

  it.each([
    [{ nodeId: "missing", value: 5, provenance: "default_assumption", note: "Draft estimate" }, "NODE_NOT_FOUND"],
    [{ nodeId: "ore_hauled", value: 5, provenance: "default_assumption", note: "Draft estimate" }, "INPUT_LEAF_REQUIRED"],
    [{ nodeId: "truck_count", value: 5, provenance: "user_provided_value", note: "5 trucks" }, "USER_PROVIDED_VALUE_UNGROUNDED"],
    [{ nodeId: "truck_working_time", value: 5, provenance: "default_assumption", note: "Draft estimate" }, "DUPLICATE_INPUT_WRITE"],
    [{ nodeId: "truck_count", value: 2, provenance: "default_assumption", note: "Draft estimate", formula: "1" }, "INVALID_TOOL_ARGS"]
  ] as const)("rejects the whole input batch for %s", async (invalid, code) => {
    const { registry, context, builder } = inputBatchContext();
    const before = JSON.stringify(builder.getProject());
    const result = await registry.run("vdt.fill_input_values_batch", { values: [
      { nodeId: "truck_working_time", value: 12, provenance: "default_assumption", note: "Editable draft estimate" }, invalid
    ] }, context);
    expect(result).toMatchObject({ ok: false, error: { code } });
    expect(JSON.stringify(builder.getProject())).toBe(before);
  });

  it("cannot repeatedly refill a known input or bypass a selected-node scope", async () => {
    const { registry, context, builder, store } = inputBatchContext();
    builder.updateNode({ nodeId: "truck_count", patch: { baselineValue: 2 } });
    const before = JSON.stringify(builder.getProject());
    const input = { values: [{ nodeId: "truck_count", value: 3, provenance: "default_assumption", note: "Editable draft estimate" }] };
    expect(await registry.run("vdt.fill_input_values_batch", input, context)).toMatchObject({ ok: false, error: { code: "INPUT_ALREADY_POPULATED" } });
    store.getState(context.runId).request.mode = "deepen_node";
    store.getState(context.runId).request.input.selectedNodeId = "truck_count";
    expect(await registry.run("vdt.fill_input_values_batch", { values: [{ ...input.values[0], nodeId: "truck_working_time" }] }, context)).toMatchObject({ ok: false, error: { code: "MUTATION_SCOPE_VIOLATION" } });
    expect(JSON.stringify(builder.getProject())).toBe(before);
  });

  it("rejects unapproved estimate writes without changing the draft", async () => {
    const { registry, context, builder, store } = inputBatchContext();
    store.getState(context.runId).request.options!.continueWithAssumptions = false;
    const before = builder.getRevision();
    expect(await registry.run("vdt.fill_input_values_batch", { values: [
      { nodeId: "truck_count", value: 2, provenance: "user_provided_value", note: "2 trucks" },
      { nodeId: "truck_working_time", value: 60, provenance: "default_assumption", note: "Minutes per hour" }
    ] }, context)).toMatchObject({ ok: false, error: { code: "ASSUMPTIONS_NOT_AUTHORIZED" } });
    expect(await registry.run("vdt.update_node", { nodeId: "truck_working_time", patch: {
      baselineValue: 60, valueStatus: "default_assumption", valueSource: { note: "Minutes per hour" }
    } }, context)).toMatchObject({ ok: false, error: { code: "ASSUMPTIONS_NOT_AUTHORIZED" } });
    expect(builder.getRevision()).toBe(before);
    expect(builder.getProject().graph.nodes.find((node) => node.id === "truck_count")?.baselineValue).toBeUndefined();
    expect(await registry.run("vdt.fill_input_values_batch", { values: [
      { nodeId: "truck_count", value: 2, provenance: "user_provided_value", note: "2 trucks" }
    ] }, context)).toMatchObject({ ok: true });
  });

  it("reports all ungrounded batch values together and allows a valid selected-node-only fill", async () => {
    const { registry, context, builder, store } = inputBatchContext();
    const before = JSON.stringify(builder.getProject());
    const rejected = await registry.run("vdt.fill_input_values_batch", { values: [
      { nodeId: "truck_count", value: 5, provenance: "user_provided_value", note: "5 trucks" },
      { nodeId: "truck_working_time", value: 12, provenance: "user_provided_value", note: "12 hours" }
    ] }, context);
    expect(rejected).toMatchObject({ ok: false, error: { code: "USER_PROVIDED_VALUE_UNGROUNDED", details: { issues: [
      { nodeId: "truck_count" }, { nodeId: "truck_working_time" }
    ] } } });
    expect(JSON.stringify(builder.getProject())).toBe(before);
    store.getState(context.runId).request.mode = "deepen_node";
    store.getState(context.runId).request.input.selectedNodeId = "truck_count";
    expect(await registry.run("vdt.fill_input_values_batch", { values: [
      { nodeId: "truck_count", value: 2, provenance: "user_provided_value", note: "2 trucks" }
    ] }, context)).toMatchObject({ ok: true, projectChanged: true });
    expect(builder.getProject().graph.nodes.find((node) => node.id === "truck_count")?.baselineValue).toBe(2);
  });

  it("creates a pending mutation proposal instead of directly mutating when auto-apply is off", async () => {
    const store = new AgentRunStore({ now: () => "2026-06-26T00:00:00.000Z" });
    const run = store.createRun({
      mode: "generate_vdt",
      input: { rootKpi: "Revenue" },
      providerId: "mock"
    });
    const builder = new VdtBuilderSession({ now: () => "2026-06-26T00:00:00.000Z" });
    builder.createDraft({ projectTitle: "Revenue", rootKpi: "Revenue" });
    store.updateRun(run.runId, { builder, draftProject: builder.getProject() });
    const registry = createDefaultToolRegistry();

    const result = await registry.run("vdt.add_driver", {
      parentNodeId: "revenue",
      nodeId: "price",
      name: "Price",
      type: "input",
      relation: "positive_driver"
    }, {
      runId: run.runId,
      store,
      emit: (event) => store.appendEvent(run.runId, event),
      getRun: () => store.getSnapshot(run.runId),
      updateRun: (patch) => {
        store.updateRun(run.runId, patch);
      },
      builder,
      signal: run.abortController.signal
    });

    expect(result.ok).toBe(true);
    expect(result.projectChanged).toBe(false);
    expect(result.mutationProposal?.status).toBe("proposed");
    expect(builder.getProject().graph.nodes.map((node) => node.id)).toEqual(["revenue"]);
    const snapshot = store.getSnapshot(run.runId);
    expect(snapshot.status).toBe("waiting_approval");
    expect(snapshot.pendingMutationProposal?.changeSet.additions.map((addition) => addition.nodeId)).toEqual(["price"]);
    expect(snapshot.events.map((event) => event.type)).toEqual(expect.arrayContaining(["mutation_proposed"]));
  });

  it("returns MUTATION_VALIDATION_FAILED when delete_node would leave a dangling formula reference", async () => {
    const store = new AgentRunStore({ now: () => "2026-06-26T00:00:00.000Z" });
    const run = store.createRun({
      mode: "generate_vdt",
      input: { rootKpi: "Ore hauled" },
      providerId: "mock",
      options: { autoApplyPatches: true }
    });
    const builder = haulageBuilder();
    store.updateRun(run.runId, { builder, draftProject: builder.getProject() });
    const registry = createDefaultToolRegistry();

    const result = await registry.run("vdt.delete_node", {
      nodeId: "truck_working_time",
      cascadeEdges: true
    }, {
      runId: run.runId,
      store,
      emit: (event) => store.appendEvent(run.runId, event),
      getRun: () => store.getSnapshot(run.runId),
      updateRun: (patch) => {
        store.updateRun(run.runId, patch);
      },
      builder,
      signal: run.abortController.signal
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("MUTATION_VALIDATION_FAILED");
    expect(result.projectChanged).toBe(false);
    expect(builder.getProject().graph.nodes.map((node) => node.id)).toEqual(expect.arrayContaining([
      "truck_working_time",
      "truck_count"
    ]));
    expect(store.getSnapshot(run.runId).events.map((event) => event.type)).toEqual(
      expect.arrayContaining(["mutation_rejected"])
    );
  });

  it("preserves a VdtStorageError code from persist instead of flattening it to TOOL_FAILED", async () => {
    const store = new AgentRunStore({ now: () => "2026-06-26T00:00:00.000Z" });
    const run = store.createRun({
      mode: "generate_vdt",
      input: { rootKpi: "Revenue" },
      providerId: "mock"
    });
    const registry = new ToolRegistry();
    registry.register({
      name: "vdt.persist_write",
      description: "Throw a persist-path storage error.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.record(z.string(), z.unknown()),
      run: () => {
        throw vdtStorageError(
          "PROPOSAL_BASE_NOT_PERSISTED",
          "Proposal run:mutation:28 base revision 28 is not persisted."
        );
      }
    });

    const result = await registry.run("vdt.persist_write", {}, {
      runId: run.runId,
      store,
      emit: (event) => store.appendEvent(run.runId, event),
      getRun: () => store.getSnapshot(run.runId),
      updateRun: (patch) => {
        store.updateRun(run.runId, patch);
      },
      signal: run.abortController.signal
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("PROPOSAL_BASE_NOT_PERSISTED");
  });

  it("keeps MUTATION_VALIDATION_FAILED when duck-typed AgentToolError crosses a package boundary", async () => {
    const store = new AgentRunStore({ now: () => "2026-06-26T00:00:00.000Z" });
    const run = store.createRun({
      mode: "generate_vdt",
      input: { rootKpi: "Revenue" },
      providerId: "mock"
    });
    const registry = new ToolRegistry();
    registry.register({
      name: "vdt.fake_delete",
      description: "Throw a duck-typed tool error.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.record(z.string(), z.unknown()),
      run: () => {
        const error = new Error("The formula for Ore hauled references missing node truck_working_time");
        error.name = "AgentToolError";
        (error as Error & { code: string }).code = "MUTATION_VALIDATION_FAILED";
        throw error;
      }
    });

    const result = await registry.run("vdt.fake_delete", {}, {
      runId: run.runId,
      store,
      emit: (event) => store.appendEvent(run.runId, event),
      getRun: () => store.getSnapshot(run.runId),
      updateRun: (patch) => {
        store.updateRun(run.runId, patch);
      },
      signal: run.abortController.signal
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("MUTATION_VALIDATION_FAILED");
  });
});

function vdtStorageError(code: string, message: string): Error {
  const error = new Error(message);
  error.name = "VdtStorageError";
  (error as Error & { code: string }).code = code;
  return error;
}

function sourceUnitContext(builder: VdtBuilderSession, prompt: string, mode: "continue_project" | "generate_vdt" = "continue_project") {
  const project = builder.getProject();
  const store = new AgentRunStore();
  const run = store.createRun({
    mode, input: { project, rootKpi: "Revenue", unit: "USD", prompt },
    providerId: "mock", options: { autoApplyPatches: true }
  });
  store.updateRun(run.runId, { builder, draftProject: project });
  const context: AgentToolContext = {
    runId: run.runId, store, builder, signal: run.abortController.signal,
    emit: (event) => store.appendEvent(run.runId, event), getRun: () => store.getSnapshot(run.runId),
    updateRun: (patch) => { store.updateRun(run.runId, patch); }
  };
  return { registry: createDefaultToolRegistry(), context };
}

function quotedAmountContext(prompt: string, initial: Partial<VdtNode> = {}) {
  const seed = new VdtBuilderSession();
  seed.createDraft({ projectTitle: "Cost", rootKpi: "Cost", unit: "USD" });
  seed.addDriver({ parentNodeId: seed.getProject().rootNodeId, nodeId: "amount", name: "Amount", unit: "USD", type: "input" });
  const project = seed.getProject();
  Object.assign(project.graph.nodes.find(n => n.id === "amount")!, initial);
  const builder = new VdtBuilderSession({ project });
  const { registry, context } = sourceUnitContext(builder, prompt);
  const write = (valueSource: VdtNode["valueSource"], other = {}) => registry.run("vdt.update_node", {
    nodeId: "amount", patch: { value: 12, valueStatus: "user_provided_value", valueSource, ...other }
  }, context);
  const read = () => builder.getProject().graph.nodes.find(n => n.id === "amount")!;
  return { write, read, context };
}

function inputBatchContext() {
  const store = new AgentRunStore();
  const run = store.createRun({ mode: "continue_project", input: { rootKpi: "Ore hauled", prompt: "The fleet has 2 trucks." }, providerId: "mock", options: { autoApplyPatches: true } });
  const project = haulageBuilder().getProject();
  for (const node of project.graph.nodes) {
    if (node.id === project.rootNodeId) continue;
    delete node.baselineValue;
    delete node.value;
  }
  const builder = new VdtBuilderSession({ project });
  store.updateRun(run.runId, { builder, draftProject: builder.getProject() });
  const context: AgentToolContext = {
    runId: run.runId, store, builder, signal: run.abortController.signal,
    emit: (event) => store.appendEvent(run.runId, event), getRun: () => store.getSnapshot(run.runId),
    updateRun: (patch) => { store.updateRun(run.runId, patch); }
  };
  return { context, builder, store, registry: createDefaultToolRegistry() };
}

function haulageBuilder(): VdtBuilderSession {
  const builder = new VdtBuilderSession({ now: () => "2026-06-26T00:00:00.000Z" });
  builder.createDraft({ projectTitle: "Haulage", rootKpi: "Ore hauled" });
  const rootNodeId = builder.getProject().rootNodeId;
  builder.addDriver({
    parentNodeId: rootNodeId,
    nodeId: "truck_working_time",
    name: "Truck working time",
    type: "input",
    baselineValue: 10
  });
  builder.addDriver({
    parentNodeId: rootNodeId,
    nodeId: "truck_count",
    name: "Truck count",
    type: "input",
    baselineValue: 2
  });
  builder.setFormula({
    nodeId: rootNodeId,
    formula: "truck_working_time * truck_count"
  });
  return builder;
}

describe("reviewed selected-input baseline replay", () => {
  function setup(autoApplyPatches = false) {
    const fixture = new VdtBuilderSession();
    const root = fixture.createDraft({ projectTitle: "Dispatches", rootKpi: "Total", unit: "count" }).project.rootNodeId;
    fixture.addDriver({ parentNodeId: root, nodeId: "east", name: "East", type: "input", unit: "count", baselineValue: 18 });
    fixture.addDriver({ parentNodeId: root, nodeId: "west", name: "West", type: "input", unit: "count", baselineValue: 13 });
    fixture.updateNode({ nodeId: "east", patch: { valueStatus: "user_provided_value",
      valueSource: { sourceTier: "user_input", note: "Weekly dispatch sheet", catalogRef: "East" } } });
    const project = fixture.getProject();
    const builder = new VdtBuilderSession({ project });
    const store = new AgentRunStore();
    const run = store.createRun({ mode: "continue_project", providerId: "mock",
      input: { rootKpi: "Total", project, selectedNodeId: "east", prompt: "Correct the selected baseline to 24 dispatches." },
      options: { autoApplyPatches } });
    store.updateRun(run.runId, { builder, draftProject: project, status: "running" });
    const context: AgentToolContext = {
      runId: run.runId, store, builder, signal: run.abortController.signal,
      emit: event => store.appendEvent(run.runId, event), getRun: () => store.getSnapshot(run.runId),
      updateRun: patch => { store.updateRun(run.runId, patch); }
    };
    const registry = createDefaultToolRegistry();
    const update = (nodeId: string, patch: unknown) => registry.run("vdt.update_node", { nodeId, patch }, context);
    const state = () => store.getState(run.runId);
    const approve = () => applyPendingMutationProposal(context);
    return { builder, update, state, approve, setState: (patch: Partial<VdtAgentRunState>) => store.updateRun(run.runId, patch) };
  }

  it("keeps the approved receipt and creates no second proposal or revision for an exact replay", async () => {
    const item = setup();
    const proposal = await item.update("east", { baselineValue: 24 });
    expect(proposal).toMatchObject({ ok: true, projectChanged: false });
    expect(item.state().status).toBe("waiting_approval");
    const applied = item.approve();
    const revision = item.builder.getRevision();
    const project = item.builder.getProject();

    expect(await item.update("east", { baselineValue: 24 })).toMatchObject({
      ok: true, projectChanged: false, output: { changed: false, nodeId: "east", baselineValue: 24,
        revision, appliedProposalId: applied.proposal.id }
    });
    expect(item.state().pendingMutationProposal).toBeUndefined();
    expect(item.state().mutationProposals).toHaveLength(1);
    expect(item.builder.getRevision()).toBe(revision);
    expect(item.builder.getProject()).toEqual(project);
    expect(item.builder.getProject().graph.nodes.find(node => node.id === "east")?.valueSource).toMatchObject({
      catalogRef: "East", note: "Weekly dispatch sheet"
    });
  });

  it.each([
    ["east", { baselineValue: 25 }],
    ["east", { baselineValue: 24, name: "Reviewed East tally" }],
    ["west", { baselineValue: 24 }]
  ] as const)("takes the ordinary review path for an additional edit on %s", async (nodeId, patch) => {
    const item = setup();
    await item.update("east", { baselineValue: 24 });
    item.approve();
    const proposed = await item.update(nodeId, patch);
    expect(proposed).toMatchObject({ ok: true, projectChanged: false, output: { mutationProposal: { status: "proposed" } } });
    expect(item.state().pendingMutationProposal?.changeSet.updates[0]).toMatchObject({ nodeId });
    expect(item.state().mutationProposals).toHaveLength(2);
  });

  it("does not infer the reviewed builder checkpoint from equality or an automatic apply", async () => {
    const equal = setup();
    expect(await equal.update("east", { baselineValue: 18 })).toMatchObject({
      ok: true, output: { mutationProposal: { status: "proposed" } }
    });
    const auto = setup(true);
    await auto.update("east", { baselineValue: 24 });
    expect(await auto.update("east", { baselineValue: 24 })).toMatchObject({
      ok: true, output: { mutationProposal: { status: "applied" } }
    });
  });
  const alteredCheckpoints: [string, (proposal: MutationProposal) => void][] = [
    ["other run", proposal => { proposal.runId = "other-run"; }],
    ["other project", proposal => { proposal.projectId = "other-project"; }],
    ["other VDT", proposal => { proposal.vdtId = "other-tree"; }],
    ["stale baseline revision", proposal => { proposal.baseRevisionId = "builder:99"; }],
    ["different applied preview", proposal => { proposal.previewProject.name = "Manual same-revision change"; }],
    ["different applied patch", proposal => { proposal.changeSet.updates[0]!.patch.status = "accepted"; }],
    ["source metadata change", proposal => { proposal.changeSet.updates[0]!.patch.valueSource = { note: "Different source" }; }],
    ["data source change", proposal => { proposal.changeSet.dataSourceChanges = [{ id: "ds", action: "update", sourceId: "sheet", patch: {} }]; }],
    ["mapping change", proposal => { proposal.changeSet.dataMappingChanges = [{ id: "mapping" } as NonNullable<MutationProposal["changeSet"]["dataMappingChanges"]>[number]]; }],
    ["taxonomy change", proposal => { proposal.changeSet.taxonomyChanges = [{ id: "taxonomy" } as NonNullable<MutationProposal["changeSet"]["taxonomyChanges"]>[number]]; }],
    ["unapplied timestamped proposal", proposal => { proposal.status = "approved"; }]
  ];
  it.each(alteredCheckpoints)("keeps review for a %s", async (_, alter) => {
    const item = setup();
    await item.update("east", { baselineValue: 24 });
    const proposal = structuredClone(item.approve().proposal);
    alter(proposal);
    item.setState({ mutationProposals: [proposal] });
    expect(await item.update("east", { baselineValue: 24 })).toMatchObject({ ok: true,
      output: { mutationProposal: { status: "proposed" } }
    });
  });

  it.each(["proposal", "change set"] as const)("does not return a replay no-op with an outstanding %s", async pendingType => {
    const item = setup();
    await item.update("east", { baselineValue: 24 });
    const prior = item.approve().proposal;
    const pending = { ...prior, status: "proposed" as const, id: "pending-operation" };
    item.setState(pendingType === "proposal" ? { pendingMutationProposal: pending }
      : { pendingChangeSet: { ...prior.changeSet, id: "pending-change-set" } });
    expect(await item.update("east", { baselineValue: 24 })).toMatchObject({ ok: true,
      output: { mutationProposal: { status: "proposed" } }
    });
  });

});
