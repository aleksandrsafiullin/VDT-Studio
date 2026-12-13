import { describe, expect, it } from "vitest";
import { isChatStarterOutput } from "@vdt-studio/vdt-core";
import { createSmartKpiMeasuredFixture } from "../../../../packages/vdt-core/src/suggestions/fixtures";
import { localChatStarters } from "./use-chat-starters";

describe("local chat starters", () => {
  it("offers three immediately editable prompts with no provider or skill, even on an empty tree", () => {
    const project = createSmartKpiMeasuredFixture();
    const root = project.graph.nodes[0]!;
    root.name = "Throughput";
    delete root.unit;
    project.dataSources = [];
    const prompts = localChatStarters(project, undefined, "en-US");
    expect(isChatStarterOutput({ prompts })).toBe(true);
    expect(prompts[0]).toContain("Build a driver tree for “Throughput”");
    expect(prompts[1]).toContain("unit and a time period");
    expect(prompts[2]).toContain("measurements");
  });

  it("uses the current selection, formula and data sources, and respects cleared chat context", () => {
    const project = createSmartKpiMeasuredFixture();
    const root = project.graph.nodes[0]!;
    root.name = "Total";
    root.formula = "input";
    const child = { ...root, id: "input", name: "Requests", type: "input" as const, formula: undefined };
    project.graph.nodes.push(child);
    const selected = localChatStarters(project, child, "en");
    expect(selected[0]).toContain("Break down “Requests”");
    expect(selected[2]).toContain("data sources");
    expect(localChatStarters(project, root, "en")[0]).toContain("formula and units for “Total”");
    expect(localChatStarters(project, undefined, "en").join(" ")).not.toMatch(/Requests|Total/);
    child.name = "New requests";
    expect(localChatStarters(project, child, "en")[0]).toContain("New requests");
  });

  it.each([["ru-RU", "Input"], ["en", "Заявки"]])("supports Russian for %s and %s", (locale, name) => {
    const project = createSmartKpiMeasuredFixture();
    const root = project.graph.nodes[0]!;
    root.name = name;
    const prompts = localChatStarters(project, root, locale);
    expect(isChatStarterOutput({ prompts })).toBe(true);
    expect(prompts[0]).toContain(`Построй дерево факторов для «${name}»`);
    expect(prompts[2]).toContain("источников");
  });

  it.each(["en", "ru"])("keeps %s prompts bounded and avoids interpolating free-form definitions", locale => {
    const project = createSmartKpiMeasuredFixture();
    const root = project.graph.nodes[0]!;
    for (const name of ["a".repeat(32), "b".repeat(400), "Example: change this!"]) {
      root.name = name;
      const prompts = localChatStarters(project, root, locale);
      expect(isChatStarterOutput({ prompts })).toBe(true);
      expect(prompts.join(" ")).not.toMatch(/change this|b{40}/);
    }
  });
});
