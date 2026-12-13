"use client";

import { useMemo } from "react";
import type { ChatStarterOutput, VdtNode, VdtProject } from "@vdt-studio/vdt-core";
import { selectedNodeForAgentChat, useVdtStudioStore } from "./vdt-store";

/** Drafts only. Opening a tree never sends it to a provider for suggestions. */
export function localChatStarters(project: VdtProject, selected: VdtNode | undefined, locale: string): ChatStarterOutput["prompts"] {
  const root = project.graph.nodes.find(node => node.id === project.rootNodeId);
  const blank = project.graph.nodes.length === 1 && !root?.formula?.trim();
  const node = selected ?? (blank ? root : undefined);
  const ru = /^ru(?:-|$)/i.test(locale) || /[А-Яа-яЁё]/u.test(`${node?.name ?? ""} ${root?.name ?? project.name}`);
  const name = node?.name.replace(/\s+/gu, " ").trim();
  // Keep long or free-form labels out of the instruction. Selection travels
  // separately as a node ID, even when the prompt uses a short reference.
  const named = name && name.length <= 32 && /^[\p{L}\p{N} .,%+()/_-]+$/u.test(name);
  const target = named ? (ru ? `«${name}»` : `“${name}”`)
    : blank ? (ru ? "корневого показателя" : "the root KPI")
    : ru ? (node?.formula?.trim() ? "выбранного показателя" : "выбранный показатель") : "the selected KPI";
  const hasFormula = Boolean(node?.formula?.trim());
  const needsUnit = node && !node.unit?.trim();
  const hasData = project.dataSources.length > 0;

  if (ru) return [
    blank ? `Построй дерево факторов для ${target} без выдуманных значений.`
      : !node ? "Объясни, как факторы влияют на итоговый показатель."
      : hasFormula ? `Проверь формулу и единицы измерения для ${target}.`
      : `Разложи ${target} на измеримые факторы.`,
    needsUnit ? "Помоги выбрать единицу измерения и период."
      : blank ? "Что нужно уточнить перед расчётом?"
      : node && !hasFormula ? "Как проверить значение этого показателя?"
      : "Есть ли в дереве двойной счёт?",
    hasData ? "Какие входные данные можно взять из подключённых источников?"
      : "Каких измерений не хватает для расчёта?"
  ];
  return [
    blank ? `Build a driver tree for ${target} without inventing values.`
      : !node ? "Explain how the drivers affect the root KPI."
      : hasFormula ? `Check the formula and units for ${target}.`
      : `Break down ${target} into measurable drivers.`,
    needsUnit ? "Help me choose a unit and a time period."
      : blank ? "What should we clarify before calculating a baseline?"
      : node && !hasFormula ? "How can I verify this KPI’s value?"
      : "Check the tree for double counting.",
    hasData ? "Which inputs can we map to the connected data sources?"
      : "Which measurements are missing for a baseline?"
  ];
}

export function useChatStarters(vdtId: string | undefined, enabled: boolean) {
  const project = useVdtStudioStore(state => state.project);
  const selected = useVdtStudioStore(selectedNodeForAgentChat);
  return useMemo(() => enabled && vdtId
    ? localChatStarters(project, selected, typeof navigator === "undefined" ? "en" : navigator.language)
    : undefined, [enabled, vdtId, project, selected]);
}
