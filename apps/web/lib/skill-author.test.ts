import { describe, expect, it, vi } from "vitest";
import { VdtBuilderSession } from "@vdt-studio/vdt-core";
import { readExecutableSkillTopology } from "@vdt-studio/vdt-agent";
import { getStrictResponseJsonSchema } from "@vdt-studio/model-bridge";
import type { AiProvider } from "@vdt-studio/ai-harness";
import { authorSkillFromVdt, authorSkillUpdateFromVdt, skillAuthorSource, SkillAuthorInputError } from "./skill-author";
import { applySkillChanges, initialSkillChanges, type SkillUpdateTarget } from "./skill-workflow";

function fixture() {
  const builder = new VdtBuilderSession();
  builder.createDraft({ rootKpi: "Выручка", projectTitle: "Private project", unit: "USD" });
  const root = builder.getProject().rootNodeId;
  builder.addDriver({ nodeId: "units", parentNodeId: root, name: "Units sold", unit: "unit", baselineValue: 123456 });
  builder.addDriver({ nodeId: "price", parentNodeId: root, name: "Price", unit: "USD/unit", baselineValue: 789 });
  builder.setFormula({ nodeId: root, formula: "units * price" });
  return builder.getProject();
}
const draft = { title: "Revenue model", description: "Decompose revenue into quantity and price.", domain: "finance", patterns: ["Revenue"], instructions: "## When to use\nUse this approach for revenue.\n\n## Method\nMultiply units sold by the realized unit price; check units and period." };
function provider(output: unknown) { return { id: "test", type: "mock", name: "Test", completeStructured: vi.fn().mockResolvedValue(output) } as unknown as AiProvider; }

describe("VDT Skill Author", () => {
  it("removes site values and raw source details from the author input", () => {
    const source = JSON.stringify(skillAuthorSource(fixture()));
    expect(source).toContain("units * price");
    expect(source).not.toMatch(/123456|789|Private project|baselineValue|dataSources/);
  });
  it("returns an unsaved reviewable draft with original formulas and no numeric defaults", async () => {
    const project = fixture(), snapshot = JSON.stringify(project);
    const result = await authorSkillFromVdt(provider({ type: "call_tool", toolName: "skill.author_draft", args: draft, statusMessage: "Draft ready." }), project, new AbortController().signal);
    const topology = readExecutableSkillTopology({ body: result.raw });
    expect(topology?.rootFormula).toBe("units * price");
    expect(topology?.nodes.every(node => !node.illustrativeDefault)).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(result.raw).not.toContain("123456");
    expect(JSON.stringify(project)).toBe(snapshot);
  });
  it("retains the exact bounded host period while keeping numeric prose redacted from provider context", async () => {
    const project = fixture(), root = project.graph.nodes.find(node => node.id === project.rootNodeId)!;
    root.assumptions = ["Time period: 12 months"];
    const selected = provider({ type: "call_tool", toolName: "skill.author_draft", args: draft, statusMessage: "Ready" });
    const result = await authorSkillFromVdt(selected, project, new AbortController().signal);
    expect(readExecutableSkillTopology({ body: result.raw })?.timePeriod).toBe("12 months");
    expect(result.raw).not.toContain("[site value omitted]");
    expect(vi.mocked(selected.completeStructured).mock.calls[0]?.[0].input).toMatchObject({
      source: { nodes: expect.arrayContaining([expect.objectContaining({ id: root.id, assumptions: ["Time period: [site value omitted] months"] })]) }
    });
  });
  it("keeps guidance only if executable period metadata is oversized or contains source paths", async () => {
    for (const timePeriod of ["x".repeat(81), "/Users/private/source.csv", "[site value omitted] months"]) {
      const project = fixture(), root = project.graph.nodes.find(node => node.id === project.rootNodeId)!;
      root.assumptions = [`Time period: ${timePeriod}`];
      const result = await authorSkillFromVdt(provider({ type: "call_tool", toolName: "skill.author_draft", args: draft, statusMessage: "Ready" }), project, new AbortController().signal);
      expect(readExecutableSkillTopology({ body: result.raw })).toBeUndefined();
      expect(result.warnings).toEqual([expect.stringContaining("time period")]);
    }
  });
  it("rejects an agent attempt to call a mutation tool or publish content", async () => {
    await expect(authorSkillFromVdt(provider({ type: "call_tool", toolName: "vdt.delete_node", args: {}, statusMessage: "Delete" }), fixture(), new AbortController().signal)).rejects.toThrow(/unsupported/);
  });
  it("rejects invalid model fields and preserves a guidance draft when topology cannot be compiled", async () => {
    await expect(authorSkillFromVdt(provider({ type: "call_tool", toolName: "skill.author_draft", args: { ...draft, instructions: "short" }, statusMessage: "Ready" }), fixture(), new AbortController().signal)).rejects.toThrow();
    const project = fixture(); project.graph.nodes.push({ ...project.graph.nodes[1]!, id: "extra_input", name: "Unused context input" });
    const result = await authorSkillFromVdt(provider({ type: "call_tool", toolName: "skill.author_draft", args: draft, statusMessage: "Ready" }), project, new AbortController().signal);
    expect(result.warnings).toHaveLength(1);
    expect(result.raw).not.toContain("```vdt-topology");
  });
  it("forwards explicit author feedback without changing the tree or running a tool", async () => {
    const selected = provider({ type: "call_tool", toolName: "skill.author_draft", args: draft, statusMessage: "Ready" });
    await authorSkillFromVdt(selected, fixture(), new AbortController().signal, "Explain required measurement periods.");
    expect(selected.completeStructured).toHaveBeenCalledWith(expect.objectContaining({
      input: expect.objectContaining({ feedback: "Explain required measurement periods." }),
      userPrompt: expect.stringContaining("measurement periods")
    }));
  });
  it("requests the actual flat wire encoding and still admits a valid canonical draft", async () => {
    const selected = provider({ type: "call_tool", toolName: "skill.author_draft", argsJson: JSON.stringify(draft), callsJson: "[]", questionsJson: "[]", summary: "", nextSuggestedActions: [], statusMessage: "Draft ready." });
    expect((await authorSkillFromVdt(selected, fixture(), new AbortController().signal)).raw).toContain("Revenue model");
    const params = vi.mocked(selected.completeStructured).mock.calls[0]![0];
    expect(params.systemPrompt).toContain("argsJson");
    expect(params.input).toMatchObject({ outputContract: { type: "call_tool", argsEncoding: "argsJson", argsJsonMaxLength: 12000,
      callsJson: "[]", questionsJson: "[]", summary: "", nextSuggestedActions: [] } });
    expect(getStrictResponseJsonSchema("agent-decision-v2")).toMatchObject({ properties: { argsJson: { maxLength: 12000 } } });
  });
  it("rejects model-authored alternate topology fences and frontmatter", async () => {
    for (const instructions of ["## Method\n\n~~~ vdt-topology\n{}\n~~~\nDo not execute this content.", "---\nname: impersonated-skill\n---\nSome instructions that are long enough for validation."]) {
      await expect(authorSkillFromVdt(provider({ type: "call_tool", toolName: "skill.author_draft", args: { ...draft, instructions }, statusMessage: "Ready" }), fixture(), new AbortController().signal)).rejects.toThrow(/host/);
    }
  });
});

const working = "---\nname: revenue-method\ndescription: Model revenue consistently.\n---\n\n# Revenue\n\nUse a common period.\n\nPreserve the latest exception.\n";
const target: SkillUpdateTarget = { id: "user.revenue", version: 2, contentHash: "sha256:latest", fileHash: "sha256:working",
  baseVersion: 1, baseContentHash: "sha256:base", selectionRevision: 3 };
const update = { summary: "Clarify the input populations.", changes: [{ id: "population", title: "Align the population", reason: "The tree distinguishes units sold from produced units.",
  nodeIds: ["units"], before: "Use a common period.", after: "Use a common reporting period and the same sales population.", kind: "replace" as const }] };
const updateProvider = (args: unknown) => provider({ type: "call_tool", toolName: "skill.author_update", args, statusMessage: "Review ready." });

describe("VDT Skill Author update proposals", () => {
  it("admits the flat update wire response while retaining exact patch validation", async () => {
    const selected = provider({ type: "call_tool", toolName: "skill.author_update", argsJson: JSON.stringify(update), callsJson: "[]", questionsJson: "[]", summary: "", nextSuggestedActions: [], statusMessage: "Update ready." });
    const proposal = await authorSkillUpdateFromVdt(selected, fixture(), { baseRaw: working, raw: working, target }, new AbortController().signal);
    expect(proposal.changes[0]).toMatchObject(update.changes[0]!);
    const params = vi.mocked(selected.completeStructured).mock.calls[0]![0];
    expect(params.systemPrompt).toContain("argsJson");
    expect(params.input).toMatchObject({ outputContract: { toolName: "skill.author_update", argsEncoding: "argsJson", argsJsonMaxLength: 12000 } });
  });
  it("compares pinned and latest content, preserves newer exceptions and returns a separate optional host topology", async () => {
    const project = fixture(), snapshot = JSON.stringify(project), selected = updateProvider(update);
    const proposal = await authorSkillUpdateFromVdt(selected, project, { baseRaw: working.replace("Preserve the latest exception.\n", ""), raw: working, target }, new AbortController().signal);
    const guidance = proposal.changes.filter(change => change.kind !== "topology");
    expect(applySkillChanges(proposal.raw, guidance)).toContain("Preserve the latest exception.");
    expect(applySkillChanges(proposal.raw, guidance)).not.toContain("vdt-topology");
    expect(readExecutableSkillTopology({ body: applySkillChanges(proposal.raw, proposal.changes) })?.rootFormula).toBe("units * price");
    expect(proposal.target).toEqual(target);
    expect(proposal.warnings).toEqual([expect.stringContaining("changed since")]);
    expect(selected.completeStructured).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({
      baseSkill: expect.objectContaining({ version: 1 }), latestSkill: { version: 2, raw: working }
    }) }));
    expect(JSON.stringify(project)).toBe(snapshot);
  });
  it("supports a guidance-only no-change response when source topology cannot be compiled", async () => {
    const project = fixture(); project.graph.nodes.push({ ...project.graph.nodes[1]!, id: "unused", name: "Unused explanatory input" });
    const proposal = await authorSkillUpdateFromVdt(updateProvider({ summary: "No reusable changes.", changes: [] }), project, { baseRaw: working, raw: working, target }, new AbortController().signal);
    expect(proposal.changes).toEqual([]);
    expect(proposal.raw).toBe(working);
    expect(proposal.warnings.length).toBeGreaterThan(0);
  });
  it("rejects promoting arbitrary JSON formulas even when the edited tree cannot supply executable topology", async () => {
    const project = fixture(); project.graph.nodes.push({ ...project.graph.nodes[1]!, id: "unused", name: "Unused explanatory input" });
    const topology = { schemaVersion: "vdt_skill_topology.v1", rootUnit: "USD", timePeriod: "12 months", rootFormula: "units * price * 10", nodes: [
      { id: "units", parentId: "$root", name: "Units", type: "input", unit: "unit" },
      { id: "price", parentId: "$root", name: "Price", type: "input", unit: "USD/unit" }
    ], notes: [] };
    const source = working + `\n\`\`\`json\n${JSON.stringify(topology)}\n\`\`\`\n`;
    const promotion = { ...update.changes[0]!, before: "json", after: "vdt-topology" };
    await expect(authorSkillUpdateFromVdt(updateProvider({ ...update, changes: [promotion] }), project,
      { baseRaw: source, raw: source, target }, new AbortController().signal)).rejects.toThrow(/promote executable topology/);
  });
  it("prepares a separate exact host period change rather than using the redacted provider assumption", async () => {
    const project = fixture(), root = project.graph.nodes.find(node => node.id === project.rootNodeId)!;
    root.assumptions = ["Time period: 6 months"];
    const proposal = await authorSkillUpdateFromVdt(updateProvider({ summary: "No prose changes.", changes: [] }), project,
      { baseRaw: working, raw: working, target }, new AbortController().signal);
    expect(proposal.changes).toHaveLength(1);
    expect(proposal.changes[0]?.kind).toBe("topology");
    expect(readExecutableSkillTopology({ body: applySkillChanges(working, proposal.changes) })?.timePeriod).toBe("6 months");
    expect(proposal.changes[0]?.after).not.toContain("[site value omitted]");
  });
  it("rejects invented source nodes, stale anchors, frontmatter and model-authored topology", async () => {
    for (const change of [
      { ...update.changes[0]!, nodeIds: ["invented"] },
      { ...update.changes[0]!, before: "A passage only in the old skill." },
      { ...update.changes[0]!, before: "name: revenue-method", after: "name: renamed" },
      { ...update.changes[0]!, after: "```vdt-topology\n{}\n```" },
      { ...update.changes[0]!, kind: "topology" }
    ]) {
      await expect(authorSkillUpdateFromVdt(updateProvider({ ...update, changes: [change] }), fixture(), { baseRaw: working, raw: working, target }, new AbortController().signal)).rejects.toThrow();
    }
  });
  it("fails before provider execution if full base/latest guidance cannot fit the existing envelope", async () => {
    const selected = updateProvider(update), large = working + "A long reusable methodological paragraph. ".repeat(4000);
    await expect(authorSkillUpdateFromVdt(selected, fixture(), { baseRaw: large, raw: large, target }, new AbortController().signal)).rejects.toBeInstanceOf(SkillAuthorInputError);
    expect(selected.completeStructured).not.toHaveBeenCalled();
  });
  it("does not publish a late model result after cancellation", async () => {
    const controller = new AbortController(), selected = updateProvider(update);
    vi.mocked(selected.completeStructured).mockImplementationOnce(async () => { controller.abort(); return { type: "call_tool", toolName: "skill.author_update", args: update, statusMessage: "Ready" } as never; });
    await expect(authorSkillUpdateFromVdt(selected, fixture(), { baseRaw: working, raw: working, target }, controller.signal)).rejects.toThrow(/aborted/);
  });
});

describe("chat notes and report privacy in reusable guidance", () => {
  it("keeps the user's request, redacts file details and avoids template leaks from imported KPI names", async () => {
    const project = fixture(), node = project.graph.nodes.find(candidate => candidate.id === "units")!;
    node.name = "ППР • «Смены участка.xlsx» • 413.5ч";
    node.valueSource = { sourceTier: "file", note: "Source workbook: private.xls" };
    node.description = "Client Fabric, shift A, row 450. The raw event contains private names.";
    node.assumptions = ["Plant owner and order number from table 4."];
    const instruction = "Учти ППР внутри плановых простоев.";
    const feedback = instruction + "\nИз журнала «Выгрузка за смену.xlsx» взяли 413.5ч.\nБригада;Клиент;123456\nМесто\tОператор\t322";
    const selected = updateProvider({ summary: "Проверка правила.", changes: [], evidenceNodeIds: ["units"] });
    const proposal = await authorSkillUpdateFromVdt(selected, project, { baseRaw: working, raw: working, target }, new AbortController().signal, feedback);
    const request = vi.mocked(selected.completeStructured).mock.calls[0]![0];
    expect(request.userPrompt).toContain(instruction);
    expect(request.userPrompt).toContain("ППР");
    expect(request.userPrompt).not.toMatch(/xlsx|private|Client Fabric|Plant owner|Бригада|Оператор|Смены участка|Выгрузка за смену|413\.5|123456/i);
    expect(proposal.changes).toEqual([]);
    expect(proposal.evidenceNodeIds).toEqual(["units"]);
    expect(proposal.warnings).toContainEqual(expect.stringMatching(/template omitted/));
    const create = provider({ type: "call_tool", toolName: "skill.author_draft", args: draft, statusMessage: "New method." });
    const created = await authorSkillFromVdt(create, project, new AbortController().signal, feedback);
    expect(created.raw).not.toMatch(/xlsx|ППР|private|123456|413\.5|vdt-topology/i);
    expect(vi.mocked(create.completeStructured).mock.calls[0]![0].userPrompt).not.toMatch(/xlsx|Бригада|123456/i);
  });

  it.each(["private.xlsx", "C:\\Reports\\file.csv", "Truck;17;454", "[site value omitted]", "123456 units", "413,5ч"])
    ("rejects a generated observation or file reference in reviewed content (%s)", async contaminated => {
      const project = fixture(), feedback = "Measured 413.5 h";
      const selected = updateProvider({ ...update, changes: [{ ...update.changes[0]!, after: "Use " + contaminated }] });
      await expect(authorSkillUpdateFromVdt(selected, project, { baseRaw: working, raw: working, target }, new AbortController().signal, feedback))
        .rejects.toThrow(/source names|measurement/);
      await expect(authorSkillFromVdt(provider({ type: "call_tool", toolName: "skill.author_draft",
        args: { ...draft, instructions: draft.instructions + "\n" + contaminated }, statusMessage: "Ready." }),
      project, new AbortController().signal, feedback)).rejects.toThrow(/source names|measurement/);
    });

  it("offers no preselected save for an already-covered method and rejects invented evidence", async () => {
    const project = fixture(), input = { baseRaw: working.replace("Preserve the latest exception.", ""), raw: working, target };
    const covered = { summary: "The latest exception already addresses this population.", evidenceNodeIds: ["units", "price"], changes: [] };
    const proposal = await authorSkillUpdateFromVdt(updateProvider(covered), project, input, new AbortController().signal);
    expect(proposal.baseRaw).toBe(input.baseRaw);
    expect(proposal.summary).toBe(covered.summary);
    expect(proposal.evidenceNodeIds).toEqual(["units", "price"]);
    expect(proposal.changes[0]?.kind).toBe("topology");
    expect(initialSkillChanges(proposal)).toEqual([]);
    await expect(authorSkillUpdateFromVdt(updateProvider({ ...covered, evidenceNodeIds: ["foreign"] }), project, input, new AbortController().signal))
      .rejects.toThrow(/unsupported source node/);
  });
});

describe("file evidence and no-change authoring contract", () => {
  it("protects every supported upload suffix, raw text columns, durations and NDJSON in both requests", async () => {
    const { DATA_FILE_ACCEPT } = await import("./project-files-client");
    const feedback = [
      "Проверь правило об осмотрах.",
      ...DATA_FILE_ACCEPT.split(",").map(suffix => "Файл «Сводка шахты" + suffix.toUpperCase() + "»"),
      "E1;ТОО Клиент;ППР;45 мин", "Цех;Смена;Оператор", "ТОО Клиент,Оператор,Перерыв", "ТОО Клиент | Цех | Остаток",
      '{"company":"ТОО Клиент","reason":"Осмотр"}', "Время 825мин"
    ].join("\n");
    const project = fixture(), node = project.graph.nodes.find(item => item.id === "units")!;
    node.valueSource = { sourceTier: "uploaded_data", note: JSON.stringify({ fileName: "Операции.ndjson", group: ["ТОО Клиент"] }) };
    node.name = "Выручка ТОО Клиент";
    node.description = "Остаток по договору";
    node.assumptions = ["Оператор из строки клиента"];
    const updateModel = updateProvider({ summary: "Правило есть в методике.", changes: [], evidenceNodeIds: ["units"] });
    const proposal = await authorSkillUpdateFromVdt(updateModel, project, { baseRaw: working, raw: working, target },
      new AbortController().signal, feedback);
    const createModel = provider({ type: "call_tool", toolName: "skill.author_draft", args: draft, statusMessage: "Prepared." });
    const created = await authorSkillFromVdt(createModel, project, new AbortController().signal, feedback);
    for (const model of [updateModel, createModel]) {
      const request = vi.mocked(model.completeStructured).mock.calls[0]![0];
      expect(request.userPrompt).toContain("Проверь правило об осмотрах.");
      expect(request.userPrompt).toContain("units * price");
      expect(JSON.stringify(request.input)).not.toMatch(/Сводка шахты|NDJSON|ТОО Клиент|Операции|Оператор|Остаток|825|E1|45 мин/i);
    }
    expect(vi.mocked(updateModel.completeStructured).mock.calls[0]![0].input).toMatchObject({
      outputContract: { fields: ["summary", "changes"], optionalFields: ["evidenceNodeIds"] }
    });
    expect(proposal.evidenceNodeIds).toEqual(["units"]);
    expect(proposal.changes).toEqual([]);
    expect(created.raw).not.toMatch(/ТОО Клиент|Операции|Оператор|Остаток|vdt-topology/);
  });

  it.each(["E1;ТОО Клиент;ППР;45 мин", "Secret.ndjson", "units + private_cell"])
    ("stops unsafe formula input before authoring (%s)", async formula => {
      const model = updateProvider(update), project = fixture();
      project.graph.nodes.find(node => node.id === project.rootNodeId)!.formula = formula;
      await expect(authorSkillUpdateFromVdt(model, project, { baseRaw: working, raw: working, target },
        new AbortController().signal)).rejects.toThrow(/formula/);
      expect(model.completeStructured).not.toHaveBeenCalled();
    });

  it("preserves comma-separated function arguments and omits file-backed root metadata from executable templates", async () => {
    const project = fixture(), root = project.graph.nodes.find(node => node.id === project.rootNodeId)!;
    root.formula = "max(units, price, 0)";
    root.assumptions = ["Time period: Secret depot"];
    root.valueSource = { sourceTier: "uploaded_data" };
    expect(skillAuthorSource(project).nodes.find(node => node.id === root.id)?.formula).toBe(root.formula);
    const createModel = provider({ type: "call_tool", toolName: "skill.author_draft", args: draft, statusMessage: "Prepared." });
    const result = await authorSkillFromVdt(createModel, project, new AbortController().signal);
    expect(result.raw).not.toContain("Secret depot");
    expect(vi.mocked(createModel.completeStructured).mock.calls[0]![0].userPrompt).not.toContain("Secret depot");
  });
});
