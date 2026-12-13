import fs from "node:fs";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { expect, type Page, type Route } from "@playwright/test";
import { expectedStartRunId, validStartId } from "../../apps/web/lib/agent-start-ticket";
import { selectCanvasKpi, test, type ProductionWorkspace } from "./workspace-fixture";
import type { VdtAgentQuestion } from "../../packages/vdt-agent/src/skill-questions";
import type { AgentAnswerPayload, AgentWorkspaceRevision, VdtAgentPublicStartRequest } from "../../packages/vdt-agent-runtime/src/types";
import {
  calculateGraph,
  calculateIsolatedRootEffect,
  calculateScenario,
  calculateScenarioGraph,
  calculateScenarioMultiplicativeEffect,
  cloneProject,
  getExcelNodeCells,
  getExcelWorkbookCells,
  importProjectJson,
  productionVolumeProject,
  readDecompositionAssumptions,
  type VdtProject
} from "../../packages/vdt-core/src/index";

const HOME_NAVIGATION_TEST_TITLE = "home page lists projects and opens workspace";
const EXCEL_EXPORT_TEST_TITLE = "downloads editable Excel without session credentials";
const ANTHROPIC_TEST_BINDING = "api_byok_session_e2e_anthropic";
function readXlsxXmlEntries(bytes: Buffer) {
  // Read ZIP's central directory so the assertions inspect the actual browser
  // download, independent of the workbook writer's serializer.
  let directoryEnd = bytes.length - 22;
  while (directoryEnd >= 0 && bytes.readUInt32LE(directoryEnd) !== 0x06054b50) directoryEnd -= 1;
  expect(directoryEnd, "download contains a ZIP end-of-directory record").toBeGreaterThanOrEqual(0);
  const entryCount = bytes.readUInt16LE(directoryEnd + 10);
  let cursor = bytes.readUInt32LE(directoryEnd + 16);
  const entries = new Map<string, string>();
  for (let index = 0; index < entryCount; index += 1) {
    expect(bytes.readUInt32LE(cursor)).toBe(0x02014b50);
    const method = bytes.readUInt16LE(cursor + 10);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const filenameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const filename = bytes.subarray(cursor + 46, cursor + 46 + filenameLength).toString("utf8");
    expect(bytes.readUInt32LE(localOffset)).toBe(0x04034b50);
    const dataOffset = localOffset + 30 + bytes.readUInt16LE(localOffset + 26) + bytes.readUInt16LE(localOffset + 28);
    const data = bytes.subarray(dataOffset, dataOffset + compressedSize);
    expect([0, 8]).toContain(method);
    if (filename.endsWith(".xml") || filename.endsWith(".rels")) {
      entries.set(filename, (method === 8 ? inflateRawSync(data) : data).toString("utf8"));
    }
    cursor += 46 + filenameLength + extraLength + commentLength;
  }
  return entries;
}

function xmlAttribute(element: string, name: string) {
  const value = element.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
  return value?.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function workbookWorksheets(entries: Map<string, string>) {
  const workbook = entries.get("xl/workbook.xml")!;
  const relationships = entries.get("xl/_rels/workbook.xml.rels")!;
  expect(workbook).toBeDefined();
  expect(relationships).toBeDefined();
  const targets = new Map([...relationships.matchAll(/<Relationship\b[^>]*\/>/g)].map(([element]) => [
    xmlAttribute(element, "Id"), xmlAttribute(element, "Target")!
  ]));
  return [...workbook.matchAll(/<sheet\b[^>]*\/>/g)].map(([element]) => {
    const target = targets.get(xmlAttribute(element, "r:id"));
    expect(target, "sheet relationship resolves to a workbook part").toBeDefined();
    const part = target!.startsWith("/") ? target!.slice(1) : path.posix.normalize(`xl/${target}`);
    const xml = entries.get(part);
    expect(xml, `workbook contains sheet part ${part}`).toBeDefined();
    return { name: xmlAttribute(element, "name")!, state: xmlAttribute(element, "state"), xml: xml! };
  });
}

function worksheetCell(xml: string, address: string) {
  const match = xml.match(new RegExp(`<c\\b[^>]*\\br="${address}"[^>]*>([\\s\\S]*?)<\\/c>`));
  expect(match, `worksheet contains ${address}`).not.toBeNull();
  return match![1]!;
}

function expectNumericFormula(xml: string, address: string, expected: number | undefined) {
  const cell = worksheetCell(xml, address);
  expect(cell).toContain("<f>");
  expect(expected).toBeDefined();
  const value = cell.match(/<v>([^<]+)<\/v>/)?.[1];
  expect(value, `formula ${address} has a numeric cache`).toBeDefined();
  expect(Number(value)).toBeCloseTo(expected!, 8);
}

function worksheetNumberFormat(xml: string, address: string, styles: string) {
  const cell = xml.match(new RegExp(`<c\\b[^>]*\\br="${address}"[^>]*>`))?.[0];
  expect(cell, `worksheet contains styled numeric cell ${address}`).toBeDefined();
  const styleIndex = Number(xmlAttribute(cell!, "s") ?? 0);
  const cellStyles = styles.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? "";
  const style = [...cellStyles.matchAll(/<xf\b[^>]*>/g)][styleIndex]?.[0];
  expect(style, `style ${styleIndex} is defined`).toBeDefined();
  const formatId = xmlAttribute(style!, "numFmtId");
  const format = [...styles.matchAll(/<numFmt\b[^>]*\/>/g)].find(([element]) => xmlAttribute(element, "numFmtId") === formatId)?.[0];
  expect(format, `numeric cell ${address} uses an explicit display format`).toBeDefined();
  return xmlAttribute(format!, "formatCode")!;
}

function worksheetRangeContains(ranges: string, address: string) {
  const position = (reference: string) => {
    const match = reference.replace(/\$/g, "").match(/^([A-Z]+)(\d+)$/)!;
    return { column: [...match[1]!].reduce((column, letter) => column * 26 + letter.charCodeAt(0) - 64, 0), row: Number(match[2]) };
  };
  const cell = position(address);
  return ranges.split(/\s+/).some((range) => {
    const [first, last = first] = range.split(":");
    const start = position(first!);
    const end = position(last!);
    return cell.column >= start.column && cell.column <= end.column && cell.row >= start.row && cell.row <= end.row;
  });
}

function expectGroupedNumberFormat(xml: string, address: string, styles: string, prefix?: string, percent = false) {
  const format = worksheetNumberFormat(xml, address, styles);
  expect(format).toContain("0.00");
  expect(format).not.toContain("General");
  if (prefix) expect(format).toContain(`"${prefix}"`);
  if (percent) expect(format).toContain('"%"');
  const formatting = [...xml.matchAll(/<conditionalFormatting\b[^>]*>([\s\S]*?)<\/conditionalFormatting>/g)]
    .find(([element]) => worksheetRangeContains(xmlAttribute(element, "sqref")!, address));
  expect(formatting, `numeric cell ${address} has live grouping rules`).toBeDefined();
  const differentialStyles = styles.match(/<dxfs\b[^>]*>([\s\S]*?)<\/dxfs>/)?.[1] ?? "";
  const formats = [...differentialStyles.matchAll(/<dxf\b[^>]*>([\s\S]*?)<\/dxf>/g)].map(([, element]) => {
    const numberFormat = element!.match(/<numFmt\b[^>]*\/>/)?.[0];
    return numberFormat ? xmlAttribute(numberFormat, "formatCode") : undefined;
  });
  const rules = [...formatting![1]!.matchAll(/<cfRule\b[^>]*>([\s\S]*?)<\/cfRule>/g)];
  const groupedFormats = rules.map(([element]) => formats[Number(xmlAttribute(element, "dxfId"))]).filter((code) => code?.includes("\\ "));
  expect(groupedFormats.length, "grouping uses literal spaces rather than global Excel separators").toBeGreaterThan(0);
  for (const code of [format, ...groupedFormats]) {
    const decimalPlaces = [...code!.matchAll(/\.(0+|#+)/g)].map((match) => match[1]!.length);
    expect(decimalPlaces.every((places) => places <= 2), `format ${code} displays at most two decimals`).toBe(true);
  }
}

async function openProductionVolumeEditor(page: Page, workspace: ProductionWorkspace, options: { viaProjectCard?: boolean } = {}) {
  if (options.viaProjectCard) {
    await page.goto(`/projects/${workspace.projectId}`);
    await page.getByTestId(`project-vdt-card-${workspace.vdtId}`).click();
  } else {
    await page.goto(`/projects/${workspace.projectId}?vdt=${workspace.vdtId}`);
  }
  await expect(page.getByTestId("vdt-canvas")).toBeVisible();
}

type PersistedVdtState = {
  state?: {
    ui?: {
      fontScale?: number;
      kpiHorizontalGap?: number;
      kpiVerticalGap?: number;
      leftPanelWidth?: number;
      rightPanelWidth?: number;
      leftPanelCollapsed?: boolean;
      rightPanelCollapsed?: boolean;
      panelScale?: number;
    };
    executionSettings?: {
      byokProtocol?: string;
      gatewayPresetId?: string;
      model?: string;
      baseUrl?: string;
      apiKey?: string;
      localApiKey?: string;
    };
    project?: {
      graph?: {
        nodes?: Array<{ id: string; position?: { x: number; y: number }; formula?: string }>;
      };
      versions?: Array<{ id: string; name?: string }>;
    };
    generateActivity?: {
      runId?: string;
      status?: string;
    };
    agentRun?: {
      runId?: string;
      status?: string;
    };
  };
};

type DevRuntimeRequestBody = {
  operation?: string;
  backendId?: string;
  request?: {
    requestId?: string;
    backendId?: string;
    taskType?: string;
    schemaId?: string;
    timeoutMs?: number;
  };
};

async function readPersistedState(page: Page): Promise<PersistedVdtState | null> {
  return page.evaluate(() => {
    const raw = localStorage.getItem("vdt-studio-state");
    if (!raw) {
      return null;
    }
    try {
      return JSON.parse(raw) as PersistedVdtState;
    } catch {
      return null;
    }
  });
}

async function readCanvasNodeCount(page: Page) {
  return page.locator(".react-flow__node").count();
}

async function readPersistedExecutionSettings(page: Page) {
  const persisted = await readPersistedState(page);
  return persisted?.state?.executionSettings;
}

function assertExpectedCliTestProviderBody(body: DevRuntimeRequestBody | undefined) {
  expect(body?.operation).toBe("test");
  expect(body?.backendId).toBe("claude_subscription");
}

function assertExpectedCursorTestProviderBody(body: DevRuntimeRequestBody | undefined) {
  expect(body?.operation).toBe("test");
  expect(body?.backendId).toBe("cursor_subscription");
}

function assertExpectedCodexTestProviderBody(body: DevRuntimeRequestBody | undefined) {
  expect(body?.operation).toBe("test");
  expect(body?.backendId).toBe("codex_subscription");
}

const excavationPrompt = "Build an excavation model. I have 5 excavators.";

async function mockStartRunId(route: Route) {
  const id = await route.request().headerValue("x-vdt-start-id");
  if (!validStartId(id)) throw new Error("Missing or invalid start ticket on the agent request.");
  return expectedStartRunId(id);
}

function mockRuntimeAgentSnapshot(runId: string) {
  const timestamp = "2026-06-24T10:00:05.000Z";
  const project = mockGeneratedProject();
  return {
    runId,
    status: "succeeded",
    phase: "reporting",
    request: {
      mode: "generate_vdt",
      input: {
        prompt: "Build a revenue model.",
        rootKpi: "Revenue",
        industry: "SaaS",
        unit: "USD/month",
        timePeriod: "monthly"
      },
      providerId: "openai_compatible",
      options: {
        autoApplyPatches: true,
        continueWithAssumptions: false,
        maxSteps: 30
      }
    },
    project,
    draftProject: project,
    selectedSkills: [
      {
        id: "saas.funnel_growth",
        path: "packages/vdt-agent/skills/saas/funnel-growth.md",
        title: "SaaS Funnel Growth",
        score: 100,
        reason: "Matched SaaS revenue growth context.",
        matchedTerms: ["revenue"]
      }
    ],
    events: [
      {
        id: `${runId}:1`,
        runId,
        seq: 1,
        timestamp,
        phase: "reporting",
        type: "final_report",
        title: "Final report",
        message: "Validation result: Graph validation passed. Applied graph to canvas."
      }
    ],
    chatMessages: [
      {
        id: `${runId}:chat:1`,
        runId,
        role: "user",
        kind: "instruction",
        text: "Build a revenue model.",
        createdAt: "2026-06-24T10:00:00.000Z"
      },
      {
        id: `${runId}:chat:2`,
        runId,
        role: "assistant",
        kind: "final_report",
        text: "Validation result: Graph validation passed. Applied graph to canvas.",
        createdAt: timestamp
      }
    ],
    publicStatus: {
      phase: "ready",
      message: "Draft ready.",
      updatedAt: timestamp
    },
    visibleContext: {
      threadId: runId,
      visibleTitle: "Revenue",
      brief: {
        rootKpi: "Revenue",
        unit: "USD/month",
        period: "monthly",
        industry: "SaaS"
      },
      project: {
        id: project.id,
        name: project.name,
        rootNodeName: "Revenue",
        rootNodeUnit: "USD/month"
      },
      visibleMessages: []
    },
    finalReport: "Validation result: Graph validation passed. Applied graph to canvas.",
    createdAt: "2026-06-24T10:00:00.000Z",
    updatedAt: timestamp,
    completedAt: timestamp
  };
}

async function completeMockStoredAgentRun(route: Route, page: Page, workspace: ProductionWorkspace) {
  const request = route.request().postDataJSON() as VdtAgentPublicStartRequest;
  expect(request.workspace).toMatchObject(workspace);
  const base = request.workspace?.expectedRevision;
  if (!base) throw new Error("The stored agent request did not carry the editor's revision base.");

  const snapshot = mockRuntimeAgentSnapshot(await mockStartRunId(route));
  const saved = await page.request.post(`/api/vdt/vdts/${workspace.vdtId}/revisions`, {
    headers: { connection: "close" },
    data: {
      schemaVersion: "manual_vdt_revision_commit_request.v1",
      idempotencyKey: `e2e-agent-success:${workspace.vdtId}`,
      expectedHead: {
        schemaVersion: "vdt_revision_cas.v1",
        activeRevisionId: base.expectedActiveRevisionId,
        activeContentIdentity: base.expectedActiveContentIdentity,
        commitGeneration: base.expectedCommitGeneration
      },
      expectedRuntime: {
        schemaVersion: "project_runtime_cas.v1",
        runtimeGeneration: base.expectedRuntimeGeneration,
        generationVersion: base.expectedGenerationVersion
      },
      summary: "Completed E2E agent fixture",
      project: snapshot.project
    }
  });
  expect(saved.status(), await saved.text()).toBe(201);
  const { head, runtimeState } = await saved.json() as {
    head: AgentWorkspaceRevision["head"];
    runtimeState: AgentWorkspaceRevision["runtime"];
  };
  const { runtimeGeneration, generationVersion } = runtimeState;
  await route.fulfill({
    json: {
      ok: true,
      runId: snapshot.runId,
      snapshot: { ...snapshot, request, workspaceRevision: { head, runtime: { runtimeGeneration, generationVersion } } }
    }
  });
}

function mockRuntimeStructuredOutputFailureSnapshot(runId: string, prompt = excavationPrompt) {
  const timestamp = "2026-06-24T10:00:05.000Z";
  return {
    runId,
    status: "needs_user_input",
    phase: "reporting",
    request: {
      mode: "generate_vdt",
      input: {
        prompt,
        rootKpi: "Excavation",
        unit: "tonnes/year",
        timePeriod: "year"
      },
      providerId: "local_runner",
      options: {
        autoApplyPatches: true,
        continueWithAssumptions: false,
        maxSteps: 30
      }
    },
    selectedSkills: [],
    events: [
      {
        id: `${runId}:1`,
        runId,
        seq: 1,
        timestamp,
        phase: "reporting",
        type: "error",
        title: "Provider returned unstructured output",
        message: "Backend output could not be parsed as the required structured response.",
        metadata: { code: "STRUCTURED_OUTPUT_FAILED", retryable: true }
      }
    ],
    chatMessages: [
      {
        id: `${runId}:chat:1`,
        runId,
        role: "user",
        kind: "instruction",
        text: prompt,
        createdAt: "2026-06-24T10:00:00.000Z"
      },
      {
        id: `${runId}:chat:2`,
        runId,
        role: "assistant",
        kind: "retryable_error",
        text: "I saved your message, but the provider returned output that VDT Studio could not use as a structured agent response. Retry the step, or send a smaller instruction so I can continue from the saved context.",
        createdAt: timestamp
      }
    ],
    publicStatus: {
      phase: "retryable_error",
      message: "The provider returned an unstructured answer. Your message is saved, and you can retry.",
      updatedAt: timestamp
    },
    retryableError: {
      code: "STRUCTURED_OUTPUT_FAILED",
      message: "Backend output could not be parsed as the required structured response.",
      retryCount: 1,
      createdAt: timestamp
    },
    visibleContext: {
      threadId: runId,
      visibleTitle: "Excavation",
      brief: {
        rootKpi: "Excavation",
        unit: "tonnes/year",
        period: "year"
      },
      visibleMessages: []
    },
    createdAt: "2026-06-24T10:00:00.000Z",
    updatedAt: timestamp
  };
}

function mockRuntimeAfterSmallerStepSnapshot(runId: string) {
  const timestamp = "2026-06-24T10:00:06.000Z";
  const base = mockRuntimeStructuredOutputFailureSnapshot(runId);
  return {
    ...base,
    status: "running",
    phase: "planning_decomposition",
    retryableError: undefined,
    publicStatus: {
      phase: "planning_decomposition",
      message: "Taking a smaller next step...",
      updatedAt: timestamp
    },
    chatMessages: [
      ...(base.chatMessages ?? []),
      {
        id: `${runId}:chat:3`,
        runId: base.runId,
        role: "user",
        kind: "answer",
        text: "Continue with a smaller step",
        createdAt: timestamp
      }
    ],
    updatedAt: timestamp
  };
}

function mockRuntimeNeedsInputSnapshot(runId: string, customQuestions?: VdtAgentQuestion[]) {
  const timestamp = "2026-06-24T10:00:05.000Z";
  const questions: VdtAgentQuestion[] = customQuestions ?? [
    {
      id: "fleet_in_scope",
      question: "What fleet is in scope?",
      reason: "Fleet counts determine available loading and hauling capacity.",
      required: true,
      answerKind: "field_group",
      freeTextAllowed: false,
      fields: [
        {
          id: "excavator_count",
          label: "Excavators",
          kind: "number",
          unit: "units",
          required: true
        },
        {
          id: "haul_truck_count",
          label: "Haul trucks",
          kind: "number",
          unit: "units",
          required: true
        }
      ]
    },
    {
      id: "shift_pattern",
      question: "How many shifts does the fleet work?",
      reason: "Shift pattern determines annual available operating hours.",
      required: true,
      answerKind: "field_group",
      freeTextAllowed: true,
      fields: [
        {
          id: "shifts_per_day",
          label: "Shifts per day",
          kind: "number",
          unit: "shifts/day",
          required: true
        }
      ]
    }
  ];
  return {
    runId,
    status: "needs_user_input",
    phase: "asking_clarifying_questions",
    request: {
      mode: "generate_vdt",
      input: {
        prompt: excavationPrompt,
        rootKpi: "Excavation",
        unit: "tonnes/year",
        timePeriod: "year"
      },
      providerId: "openai_compatible",
      options: {
        autoApplyPatches: true,
        continueWithAssumptions: false,
        maxSteps: 30
      }
    },
    selectedSkills: [],
    events: [
      {
        id: `${runId}:1`,
        runId,
        seq: 1,
        timestamp,
        phase: "asking_clarifying_questions",
        type: "clarifying_questions",
        title: "Clarifying questions",
        message: "Agent needs 2 answers before continuing.",
        questions
      }
    ],
    chatMessages: [
      {
        id: `${runId}:chat:1`,
        runId,
        role: "user",
        kind: "instruction",
        text: excavationPrompt,
        createdAt: "2026-06-24T10:00:00.000Z"
      },
      {
        id: `${runId}:chat:2`,
        runId,
        role: "assistant",
        kind: "assistant_message",
        text: "I need the fleet and shift inputs before building capacity formulas.",
        createdAt: "2026-06-24T10:00:02.000Z"
      },
      {
        id: `${runId}:chat:3`,
        runId,
        role: "assistant",
        kind: "question",
        questions,
        createdAt: timestamp
      }
    ],
    publicStatus: {
      phase: "waiting_user",
      message: "Waiting for your answer.",
      updatedAt: timestamp
    },
    visibleContext: {
      threadId: runId,
      visibleTitle: "Excavation",
      brief: {
        rootKpi: "Excavation",
        unit: "tonnes/year",
        period: "year"
      },
      visibleMessages: []
    },
    pendingQuestions: questions,
    createdAt: "2026-06-24T10:00:00.000Z",
    updatedAt: timestamp
  };
}

function mockRuntimeRunningAfterAnswersSnapshot(
  answers: AgentAnswerPayload[],
  base: ReturnType<typeof mockRuntimeNeedsInputSnapshot>
) {
  const timestamp = "2026-06-24T10:00:07.000Z";
  return {
    ...base,
    status: "running",
    phase: "planning_decomposition",
    pendingQuestions: undefined,
    events: [
      ...base.events,
      {
        id: `${base.runId}:2`,
        runId: base.runId,
        seq: 2,
        timestamp,
        phase: "planning_decomposition",
        type: "user_answer_received",
        title: "User answers received",
        message: "Saved answers and resumed the AI agent.",
        metadata: { answerIds: answers.map((answer) => answer.questionId) }
      }
    ],
    chatMessages: [
      ...base.chatMessages,
      {
        id: `${base.runId}:chat:4`,
        runId: base.runId,
        role: "user",
        kind: "answer",
        text: answers
          .map((answer) => {
            const fields = answer.fields
              ? Object.entries(answer.fields).map(([key, value]) => `${key}: ${value}`).join(", ")
              : "";
            return `${answer.questionId}: ${[fields, answer.freeText].filter(Boolean).join("; ")}`;
          })
          .join("\n"),
        answers,
        createdAt: timestamp
      }
    ],
    publicStatus: {
      phase: "planning_model",
      message: "Reading your answer...",
      updatedAt: timestamp
    },
    updatedAt: timestamp
  };
}

function mockGeneratedProject(): VdtProject {
  const timestamp = "2026-06-24T10:00:00.000Z";
  return {
    id: "project_revenue_e2e",
    name: "Revenue Driver Model",
    description: "Generated e2e VDT.",
    industry: "SaaS",
    businessContext: "Revenue growth",
    rootNodeId: "revenue",
    graph: {
      nodes: [
        {
          id: "revenue",
          name: "Revenue",
          description: "Total recurring revenue.",
          type: "root_kpi",
          status: "ai_suggested",
          unit: "USD/month",
          formula: "customers * arpa",
          aiGenerated: true,
          aiConfidence: 0.9,
          aiRationale: "Revenue is the requested root KPI.",
          createdAt: timestamp,
          updatedAt: timestamp
        },
        {
          id: "customers",
          name: "Customers",
          description: "Active paying customers.",
          type: "input",
          status: "ai_suggested",
          unit: "count",
          baselineValue: 1000,
          aiGenerated: true,
          aiConfidence: 0.86,
          aiRationale: "Customer count drives revenue.",
          createdAt: timestamp,
          updatedAt: timestamp
        },
        {
          id: "arpa",
          name: "ARPA",
          description: "Average revenue per account.",
          type: "input",
          status: "ai_suggested",
          unit: "USD/customer/month",
          baselineValue: 120,
          aiGenerated: true,
          aiConfidence: 0.86,
          aiRationale: "ARPA drives revenue.",
          createdAt: timestamp,
          updatedAt: timestamp
        }
      ],
      edges: [
        {
          id: "edge_revenue_customers",
          sourceNodeId: "revenue",
          targetNodeId: "customers",
          relation: "multiplicative_driver",
          aiGenerated: true,
          aiConfidence: 0.86
        },
        {
          id: "edge_revenue_arpa",
          sourceNodeId: "revenue",
          targetNodeId: "arpa",
          relation: "multiplicative_driver",
          aiGenerated: true,
          aiConfidence: 0.86
        }
      ]
    },
    scenarios: [{ id: "main", name: "Main", isMain: true, overrides: [], createdAt: timestamp, updatedAt: timestamp }],
    dataSources: [],
    aiSettings: { defaultProviderId: "mock" },
    aiReview: {
      assumptions: [],
      questionsForUser: [],
      warnings: []
    },
    versions: [],
    createdAt: timestamp,
    updatedAt: timestamp
  };
}

async function readNodePosition(page: Page, nodeId: string) {
  const persisted = await readPersistedState(page);
  return persisted?.state?.project?.graph?.nodes?.find((candidate) => candidate.id === nodeId)?.position;
}

async function readPersistedNodeFormula(page: Page, nodeId: string) {
  const persisted = await readPersistedState(page);
  return persisted?.state?.project?.graph?.nodes?.find((candidate) => candidate.id === nodeId)?.formula;
}

async function ensureRightPanelExpanded(page: Page) {
  await page.getByTestId("vdt-canvas").waitFor();
  const expand = page.getByTestId("expand-right-panel");
  if ((await expand.count()) > 0) {
    await expand.click();
  }
  await expect(page.getByTestId("right-panel")).toBeVisible({ timeout: 15_000 });
}

async function selectNodeInInspector(page: Page, nodeId: string) {
  await ensureRightPanelExpanded(page);
  await reactFlowNode(page, nodeId).click({ force: true });
  await page.getByRole("tab", { name: "properties" }).click();
  await expect(page.getByTestId("right-panel")).toBeVisible();
}

/** Handle-based drag for formula palette chips (Playwright dragTo is flaky with dnd-kit). */
async function dragFormulaPaletteNodeIntoFormula(page: Page, nodeId: string) {
  const handle = page.getByTestId(`formula-palette-drag-handle-${nodeId}`);
  const dropZone = page.getByTestId("formula-editor-drop-zone");
  await expect(handle).toBeVisible();
  await expect(dropZone).toBeVisible();
  await handle.scrollIntoViewIfNeeded();
  await dropZone.scrollIntoViewIfNeeded();

  const caretSlot = dropZone.locator('[data-testid^="formula-insert-slot-"]', {
    has: page.getByTestId("formula-insert-indicator")
  });
  const emptyMinCall =
    (await dropZone.getByTestId("formula-function-min").isVisible()) &&
    (await dropZone.locator('[data-testid^="formula-ref-chip-"]').count()) === 0;

  let dropTarget = dropZone;
  if (emptyMinCall) {
    dropTarget = dropZone.getByTestId("formula-insert-slot-2");
  } else if ((await caretSlot.count()) > 0) {
    dropTarget = caretSlot.first();
  }

  const handleBox = await handle.boundingBox();
  const targetBox = await dropTarget.boundingBox();
  expect(handleBox).not.toBeNull();
  expect(targetBox).not.toBeNull();

  const startX = handleBox!.x + handleBox!.width / 2;
  const startY = handleBox!.y + handleBox!.height / 2;
  const endX = targetBox!.x + targetBox!.width / 2;
  const endY = targetBox!.y + targetBox!.height / 2;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.waitForTimeout(80);
  await page.mouse.move(endX, endY, { steps: 24 });
  await page.waitForTimeout(120);
  await page.mouse.up();
  await page.waitForTimeout(120);
}

/** Remove every removable token in the formula drop zone. */
async function clearFormulaTokens(page: Page) {
  const dropZone = page.getByTestId("formula-editor-drop-zone");
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const removeButtons = dropZone.getByRole("button", { name: /^Remove / });
    if ((await removeButtons.count()) === 0) {
      return;
    }
    await removeButtons.first().click();
  }
}

/** Handle-based drag for reordering formula tokens via drag handles. */
async function dragFormulaTokenReorder(page: Page, fromIndex: number, toIndex: number) {
  const formulaRow = page.getByTestId("formula-token-row");
  const tokenCountBefore = await formulaRow.locator('[data-testid^="formula-token-drag-handle-"]').count();
  expect(tokenCountBefore).toBeGreaterThan(0);

  const source = page.getByTestId(`formula-token-drag-handle-${fromIndex}`);
  const target = page.getByTestId(`formula-insert-slot-${toIndex}`);
  await expect(source).toBeVisible();
  await expect(target).toBeVisible();
  await source.scrollIntoViewIfNeeded();
  await target.scrollIntoViewIfNeeded();

  const sourceBox = await source.boundingBox();
  const targetBox = await target.boundingBox();
  expect(sourceBox).not.toBeNull();
  expect(targetBox).not.toBeNull();

  const startX = sourceBox!.x + sourceBox!.width / 2;
  const startY = sourceBox!.y + sourceBox!.height / 2;
  const endX = targetBox!.x + targetBox!.width / 2;
  const endY = targetBox!.y + targetBox!.height / 2;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.waitForTimeout(80);
  await page.mouse.move(endX, endY, { steps: 12 });
  await page.waitForTimeout(80);

  if (fromIndex !== toIndex) {
    await expect
      .poll(async () => page.getByTestId("formula-insert-indicator").count(), { timeout: 5_000 })
      .toBeGreaterThan(0);
  }

  const tokenCountMidDrag = await formulaRow.locator('[data-testid^="formula-token-drag-handle-"]').count();
  expect(tokenCountMidDrag).toBe(tokenCountBefore);

  await page.mouse.up();
  await page.waitForTimeout(120);

  const tokenCountAfter = await formulaRow.locator('[data-testid^="formula-token-drag-handle-"]').count();
  expect(tokenCountAfter).toBe(tokenCountBefore);
}

async function clickFormulaInsertSlot(page: Page, index: number) {
  await page.getByTestId(`formula-insert-slot-${index}`).click();
}

async function clickFormulaPaletteInsert(page: Page, nodeId: string) {
  await page.getByTestId(`formula-palette-insert-${nodeId}`).click();
}

/** Find the first insert slot that sits on a wrapped row below slot 0. */
async function findWrappedRowSlotIndex(page: Page): Promise<number | null> {
  const slot0 = page.getByTestId("formula-insert-slot-0");
  const firstBox = await slot0.boundingBox();
  if (!firstBox) {
    return null;
  }

  const slotCount = await page.locator('[data-testid^="formula-insert-slot-"]').count();
  for (let index = 1; index < slotCount; index += 1) {
    const box = await page.getByTestId(`formula-insert-slot-${index}`).boundingBox();
    if (box && box.y > firstBox.y + 8) {
      return index;
    }
  }

  return null;
}

async function readNodePositions(page: Page, nodeIds: string[]) {
  const entries = await Promise.all(nodeIds.map(async (id) => [id, await readNodePosition(page, id)] as const));
  return Object.fromEntries(entries);
}

async function countNodeOverlaps(page: Page) {
  return page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll(".react-flow__node"));
    const boxes = nodes
      .map((node) => node.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0);

    let overlaps = 0;
    for (let left = 0; left < boxes.length; left += 1) {
      for (let right = left + 1; right < boxes.length; right += 1) {
        const a = boxes[left]!;
        const b = boxes[right]!;
        const horizontalOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const verticalOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (horizontalOverlap > 20 && verticalOverlap > 20) {
          overlaps += 1;
        }
      }
    }
    return overlaps;
  });
}

function reactFlowNode(page: Page, nodeId: string) {
  return page.locator(`.react-flow__node[data-id="${nodeId}"]`);
}

async function readNodeYOrder(page: Page, nodeIds: string[]): Promise<string[]> {
  const tops = await page.evaluate((ids) => {
    return ids.map((id) => {
      const element = document.querySelector(`.react-flow__node[data-id="${id}"]`);
      return {
        id,
        top: element ? element.getBoundingClientRect().top : Number.POSITIVE_INFINITY
      };
    });
  }, nodeIds);

  return tops
    .slice()
    .sort((left, right) => left.top - right.top)
    .map((entry) => entry.id);
}

async function readClusterYRange(page: Page, nodeIds: string[]) {
  return page.evaluate((ids) => {
    const tops = ids.map((id) => {
      const element = document.querySelector(`.react-flow__node[data-id="${id}"]`);
      return element ? element.getBoundingClientRect().top : null;
    });
    const values = tops.filter((top): top is number => top !== null);

    return {
      tops,
      minTop: values.length > 0 ? Math.min(...values) : null,
      maxTop: values.length > 0 ? Math.max(...values) : null
    };
  }, nodeIds);
}

async function readClusterBounds(page: Page, upperIds: string[], lowerIds: string[]) {
  const [upper, lower] = await Promise.all([
    readClusterYRange(page, upperIds),
    readClusterYRange(page, lowerIds)
  ]);

  return {
    upperTops: upper.tops,
    lowerTops: lower.tops,
    maxUpper: upper.maxTop,
    minLower: lower.minTop
  };
}

async function assertClusteredAbove(
  page: Page,
  upperIds: string[],
  lowerIds: string[],
  tolerancePx = 4
) {
  const bounds = await readClusterBounds(page, upperIds, lowerIds);

  expect(bounds.upperTops).toHaveLength(upperIds.length);
  expect(bounds.lowerTops).toHaveLength(lowerIds.length);
  expect(bounds.upperTops.every((top) => top !== null)).toBe(true);
  expect(bounds.lowerTops.every((top) => top !== null)).toBe(true);
  expect(bounds.maxUpper).not.toBeNull();
  expect(bounds.minLower).not.toBeNull();
  expect(bounds.maxUpper! + tolerancePx).toBeLessThan(bounds.minLower!);
}

async function assertClustersDoNotInterleave(page: Page, clusterA: string[], clusterB: string[]) {
  const [rangeA, rangeB] = await Promise.all([
    readClusterYRange(page, clusterA),
    readClusterYRange(page, clusterB)
  ]);

  expect(rangeA.tops.every((top) => top !== null)).toBe(true);
  expect(rangeB.tops.every((top) => top !== null)).toBe(true);
  expect(rangeA.minTop).not.toBeNull();
  expect(rangeA.maxTop).not.toBeNull();
  expect(rangeB.minTop).not.toBeNull();
  expect(rangeB.maxTop).not.toBeNull();

  const aAboveB = rangeA.maxTop! <= rangeB.minTop!;
  const bAboveA = rangeB.maxTop! <= rangeA.minTop!;
  expect(aAboveB || bAboveA).toBe(true);
}

async function openScenarioModal(page: Page) {
  const modal = page.getByTestId("scenario-modal");
  if (!(await modal.isVisible())) {
    await page.getByTestId("open-scenario-modal").click();
  }
  await expect(modal).toBeVisible();
}

async function closeScenarioModal(page: Page) {
  await page.getByTestId("scenario-modal-close").click();
  await expect(page.getByTestId("scenario-modal")).toHaveCount(0);
}

function scenarioOverrideCard(page: Page, nodeId: string) {
  return page.getByTestId(`scenario-override-card-${nodeId}`);
}

async function fillScenarioOverride(page: Page, nodeId: string, value: string) {
  const card = scenarioOverrideCard(page, nodeId);
  await expect(card).toBeVisible();
  await card.getByRole("spinbutton").fill(value);
}

async function dragNodeBelowSibling(page: Page, sourceId: string, targetId: string) {
  await page.getByTestId("collapse-right-panel").click();

  const source = reactFlowNode(page, sourceId);
  const target = reactFlowNode(page, targetId);
  await expect(source).toBeVisible();
  await expect(target).toBeVisible();
  await source.click({ force: true });

  const sourceBox = await source.boundingBox();
  const targetBox = await target.boundingBox();
  expect(sourceBox).not.toBeNull();
  expect(targetBox).not.toBeNull();

  const startX = sourceBox!.x + 40;
  const startY = sourceBox!.y + 30;
  const endY = targetBox!.y + targetBox!.height + 48;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX, endY, { steps: 16 });
  await page.mouse.up();
}

/** Simulates a manual sibling reorder when canvas drag misses (pointer targeting). */
async function applyPersistedSiblingYOrderFallback(page: Page, sourceId: string, targetId: string) {
  await page.evaluate(
    ({ sourceId: draggedId, targetId: anchorId }) => {
      const raw = localStorage.getItem("vdt-studio-state");
      if (!raw) {
        throw new Error("Missing persisted VDT state");
      }

      const persisted = JSON.parse(raw) as {
        state?: { project?: { graph?: { nodes?: Array<{ id: string; position?: { x: number; y: number } }> } } };
      };
      const nodes = persisted.state?.project?.graph?.nodes ?? [];
      const source = nodes.find((node) => node.id === draggedId);
      const target = nodes.find((node) => node.id === anchorId);
      if (!source?.position || !target?.position) {
        throw new Error(`Missing positions for ${draggedId} / ${anchorId}`);
      }

      const sourcePosition = { ...source.position };
      source.position = { ...sourcePosition, y: target.position.y + 200 };
      target.position = { ...target.position, y: sourcePosition.y };
      localStorage.setItem("vdt-studio-state", JSON.stringify(persisted));
    },
    { sourceId, targetId }
  );

  await page.reload();
  await page.getByTestId("vdt-canvas").waitFor();
}

async function readPersistedYOrder(page: Page, nodeIds: string[]): Promise<string[]> {
  const persisted = await readPersistedState(page);
  const nodes = persisted?.state?.project?.graph?.nodes ?? [];

  return nodeIds
    .slice()
    .sort((left, right) => {
      const leftY = nodes.find((node) => node.id === left)?.position?.y ?? Number.POSITIVE_INFINITY;
      const rightY = nodes.find((node) => node.id === right)?.position?.y ?? Number.POSITIVE_INFINITY;
      return leftY - rightY;
    });
}

function expectPositionMoved(
  baseline: { x: number; y: number } | undefined,
  moved: { x: number; y: number } | undefined,
  epsilon = 10
) {
  expect(baseline).toMatchObject({ x: expect.any(Number), y: expect.any(Number) });
  expect(moved).toMatchObject({ x: expect.any(Number), y: expect.any(Number) });
  const deltaX = Math.abs(moved!.x - baseline!.x);
  const deltaY = Math.abs(moved!.y - baseline!.y);
  expect(deltaX + deltaY).toBeGreaterThan(epsilon);
}

async function readPersistedUi(page: Page) {
  const persisted = await readPersistedState(page);
  return persisted?.state?.ui;
}

async function openSettingsModal(page: Page, section: "execution" | "display" = "execution") {
  await page.getByTestId("settings-button").click();
  const modal = page.getByTestId("settings-modal");
  await expect(modal).toBeVisible();
  if (section === "display") {
    await page.getByTestId("settings-nav-display").click();
  }
  return modal;
}

async function openKpiSpacingPopover(page: Page) {
  await page.getByTestId("vdt-canvas").waitFor();
  await page.getByTestId("kpi-spacing-toggle").click();
  const panel = page.getByTestId("kpi-spacing-panel");
  await expect(panel).toBeVisible();
  return panel;
}

async function sendMockAgentInstruction(page: Page, prompt: string) {
  await openSettingsModal(page);
  await page.getByTestId("execution-mode-tab-byok").click();
  await page.getByTestId("byok-protocol-anthropic").click();
  await page.getByTestId("byok-model-custom").fill("vdt-production-model");
  await page.getByTestId("byok-api-key").fill("session-only-key");
  await expect(page.getByTestId("byok-api-key-storage-status")).toHaveAttribute("data-status", "saved");
  await page.keyboard.press("Escape");
  await page.getByTestId("agent-instruction-input").fill(prompt);
  await page.getByTestId("agent-send-instruction").click();
}

async function startMockAgentAwaitingInput(page: Page, questions?: VdtAgentQuestion[]) {
  let started: ReturnType<typeof mockRuntimeNeedsInputSnapshot> | undefined;
  await page.route("**/api/agent/runs", async route => {
    if (route.request().method() === "GET") return route.fallback();
    const runId = await mockStartRunId(route);
    const snapshot = { ...mockRuntimeNeedsInputSnapshot(runId, questions), request: route.request().postDataJSON() };
    started = snapshot;
    await page.route(`**/api/agent/runs/${runId}`, read => read.fulfill({ json: { ok: true, snapshot } }));
    return route.fulfill({ json: { ok: true, runId, snapshot } });
  });
  await sendMockAgentInstruction(page, excavationPrompt);
  await expect(page.getByTestId("generate-questions")).toBeVisible();
  if (!started) throw new Error("Expected the agent to start before showing questions.");
  await expect.poll(async () => (await readPersistedState(page))?.state?.agentRun?.runId).toBe(started.runId);
  return started;
}

test.beforeEach(async ({ page, productionWorkspace }, testInfo) => {
  await page.route("**/api/ai/detect-clis**", (route) => route.fulfill({ json: { agents: [], modelsByAgent: {} } }));
  await page.route("**/api/agent/runs", (route) => route.request().method() === "GET"
    ? route.fulfill({ json: { schemaVersion: 1, ok: true, defaultBindingId: null, bindings: [{
      bindingId: ANTHROPIC_TEST_BINDING, executionProfile: "model_agent", engineId: "e2e",
      engineAdapterId: "e2e", backendId: "anthropic", modelId: "vdt-production-model"
    }] } }) : route.fallback());
  await page.route("**/api/agent/bindings/provider", route => {
    const { operation, providerId, providerConfig } = route.request().postDataJSON();
    if (operation === "capabilities" || operation === "smart_capabilities") {
      return route.fulfill({ json: { ok: true, modelId: providerConfig.model, capabilities: null } });
    }
    expect(operation).toBe("admit");
    return route.fulfill({ json: { ok: true, binding: {
      bindingId: `api_byok_session_e2e_${providerId}`, executionProfile: "model_agent", backendId: providerId,
      modelId: providerConfig.model, modelReasoning: providerConfig.modelReasoning
    } } });
  });
  await page.route("**/api/ai/generate-vdt", route => route.fulfill({ status: 503, json: { ok: false, error: "No provider response fixture." } }));
  await page.route("**/api/agent/runs/*/events", (route) => route.fulfill({ contentType: "text/event-stream", body: "" }));
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  // This smoke test owns its whole Home-to-editor workflow. Starting it
  // inside an editor would turn its first Home load into draft restoration.
  if (testInfo.title !== HOME_NAVIGATION_TEST_TITLE) {
    await openProductionVolumeEditor(page, productionWorkspace, { viaProjectCard: testInfo.title === EXCEL_EXPORT_TEST_TITLE });
  }
});

test(HOME_NAVIGATION_TEST_TITLE, { tag: "@chromium" }, async ({ page, productionWorkspace }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Home navigation smoke runs on desktop viewport.");

  await page.goto("/");
  await expect(page.getByTestId("projects-home")).toBeVisible();
  await expect(page.getByTestId(`project-card-${productionWorkspace.projectId}`)).toBeVisible();
  await page.getByTestId(`open-project-${productionWorkspace.projectId}`).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${productionWorkspace.projectId}$`));
  await expect(page.getByTestId("workspace-home")).toHaveAttribute("href", "/");
  await page.getByTestId(`project-vdt-card-${productionWorkspace.vdtId}`).click();
  await expect(page).toHaveURL(new RegExp(`vdt=${productionWorkspace.vdtId}`));
  await expect(page.getByTestId("vdt-canvas")).toBeVisible();
  await page.getByTestId("back-to-project-workspace").click();
  await expect(page).toHaveURL(new RegExp(`/projects/${productionWorkspace.projectId}$`));
  await expect(page.getByTestId("project-vdt-list")).toBeVisible();
  await page.getByTestId("back-to-projects").click();
  await expect(page.getByTestId("projects-home")).toBeVisible();
});

test("renders the workspace without invoking a mock provider", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Full workspace smoke runs on desktop viewport.");

  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });

  await expect(page).toHaveTitle(/VDT Studio/);
  await expect(page.getByTestId("agent-instruction-input")).toBeVisible();
  await expect(page.getByTestId("agent-send-instruction")).toBeDisabled();
  await expect(page.getByTestId("auto-distribute-layout")).toBeVisible();

  await expect(page.getByRole("heading", { name: "Production Volume Driver Model" })).toBeVisible();
  await expect(page.getByRole("status", { name: "Model graph valid" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Review model", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Import", exact: true })).toHaveCount(0);
  const inspector = page.getByTestId("right-panel");
  await expect(inspector.getByRole("tab")).toHaveText(["properties", "warnings"]);
  await expect(inspector.getByRole("button", { name: /^(Accept|Reject|Deepen with AI)$/ })).toHaveCount(0);
  expect(consoleErrors).toEqual([]);
});

test("shows chat-first agent progress after mock VDT generation", { tag: "@chromium" }, async ({ page, productionWorkspace }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Generate activity smoke runs on desktop viewport.");

  await page.route("**/api/agent/runs", async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    await completeMockStoredAgentRun(route, page, productionWorkspace);
  });

  await sendMockAgentInstruction(page, "Build a revenue model.");

  await expect(page.getByTestId("generate-activity-panel")).toBeVisible();
  await expect(page.getByTestId("agent-chat-thread")).toContainText("Validation result: Graph validation passed.");
  await expect(page.getByTestId("generate-agent-events")).toHaveCount(0);
  await expect(page.getByTestId("generate-selected-skills")).toHaveCount(0);
  await expect(page.getByTestId("generate-run-details")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Revenue Driver Model" })).toBeVisible();
  await expect(page.getByText(new RegExp("Model " + "is thinking"))).toHaveCount(0);
  await expect(page.getByText(new RegExp("Reason" + "ing"))).toHaveCount(0);
  await expect(page.getByText(new RegExp("The model " + "is deciding"))).toHaveCount(0);
  await expect(page.getByText(/I.m treating/)).toHaveCount(0);
  await expect(page.getByText(/Next I.m separating/)).toHaveCount(0);
  await expect(page.getByTestId("cancel-generate")).toHaveCount(0);
});

test("uses the chat workspace handoff to save an edit and manage a VDT with native controls", { tag: "@chromium" }, async ({ page, productionWorkspace, request }) => {
  const { projectId, vdtId } = productionWorkspace;
  const storageUrl = `/api/vdt/vdts/${vdtId}`;
  const loadVdt = async () => {
    const response = await request.get(storageUrl);
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  const before = await loadVdt();
  await page.route("**/api/agent/runs", async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    const snapshot = mockRuntimeAgentSnapshot(await mockStartRunId(route));
    const request = route.request().postDataJSON() as VdtAgentPublicStartRequest;
    const answer = "Open the project workspace to manage this VDT.";
    return route.fulfill({ json: { ok: true, runId: snapshot.runId, snapshot: {
      ...snapshot,
      request,
      project: undefined,
      draftProject: undefined,
      events: [],
      finalReport: answer,
      chatMessages: snapshot.chatMessages.map(message => ({
        ...message, text: message.role === "assistant" ? answer : request.input.prompt
      })),
      artifacts: [{ id: "workspace-handoff", runId: snapshot.runId, type: "editor_handoff", summary: "Editor control",
        payload: { action: "project_workspace", projectId, vdtId }, createdAt: snapshot.updatedAt }]
    } } });
  });
  await sendMockAgentInstruction(page, "Open the workspace to manage this VDT.");
  const handoff = page.getByRole("link", { name: "Open project workspace", exact: true });
  await expect(handoff).toBeVisible();
  expect((await loadVdt()).head).toEqual(before.head);

  await selectCanvasKpi(page, "Nominal Rate");
  await page.getByTestId("right-panel").getByRole("spinbutton", { name: "Baseline value", exact: true }).fill("250");
  await handoff.focus();
  await page.keyboard.press("Enter");
  const card = page.getByTestId(`project-vdt-card-${vdtId}`);
  await expect(card).toBeVisible();
  const saved = await loadVdt();
  expect(saved.head.commitGeneration).toBe(before.head.commitGeneration + 1);
  expect(saved.activeProject.graph.nodes.find((node: { id: string }) => node.id === "nominal_rate").baselineValue).toBe(250);

  await page.getByRole("textbox", { name: "Project name", exact: true }).fill("Production review");
  await page.getByTestId("save-project-button").click();
  await expect(page.getByRole("heading", { name: "Production review", exact: true, level: 1 })).toBeVisible();
  await page.getByTestId("project-files-tab").click();
  const fileChooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload files", exact: true }).click();
  expect((await fileChooser).isMultiple()).toBe(true);
  await page.getByTestId("project-vdts-tab").click();

  await card.locator("summary").click();
  await card.getByLabel("VDT name").fill("Reviewed Production");
  await card.getByRole("button", { name: "Save name" }).click();
  await expect(card.getByRole("button", { name: "Open Reviewed Production", exact: true })).toBeVisible();
  await card.getByLabel("VDT status").selectOption("reviewed");
  await expect.poll(async () => (await loadVdt()).vdt).toMatchObject({ name: "Reviewed Production", status: "reviewed" });

  const remove = card.getByRole("button", { name: "Delete Reviewed Production", exact: true });
  const dismissed = page.waitForEvent("dialog").then(async dialog => {
    expect(dialog.type()).toBe("confirm");
    await dialog.dismiss();
  });
  await Promise.all([dismissed, remove.click()]);
  expect((await loadVdt()).head).toEqual(saved.head);
  const confirmed = page.waitForEvent("dialog").then(dialog => dialog.accept());
  await Promise.all([confirmed, remove.click()]);
  await expect(card).toBeHidden();
  expect((await request.get(storageUrl)).status()).toBe(404);

  await page.getByTestId("new-vdt-button").click();
  await page.getByTestId("new-vdt-modal").getByRole("textbox", { name: "Root KPI", exact: true }).fill("New Production KPI");
  await page.getByTestId("new-vdt-modal-confirm").click();
  await expect(page.getByRole("heading", { name: "New Production KPI", exact: true, level: 1 })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}\\?vdt=`));
});

test("keeps the user message visible when the agent provider returns unstructured output", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Agent retryable output smoke runs on desktop viewport.");

  let capturedMessageBody:
    | {
        type?: string;
        answers?: { continue?: string };
      }
    | undefined;

  await page.route("**/api/agent/runs", async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    const requestBody = route.request().postDataJSON() as { input?: { prompt?: string } };
    const runId = await mockStartRunId(route);
    const snapshot = { ...mockRuntimeStructuredOutputFailureSnapshot(runId, requestBody.input?.prompt), request: requestBody };
    await page.route(`**/api/agent/runs/${runId}/messages`, async (message) => {
      capturedMessageBody = message.request().postDataJSON() as typeof capturedMessageBody;
      await message.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          snapshot: mockRuntimeAfterSmallerStepSnapshot(runId)
        })
      });
    });
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        runId: snapshot.runId,
        snapshot
      })
    });
  });
  await sendMockAgentInstruction(page, excavationPrompt);

  await expect(page.getByTestId("generate-activity-panel")).toBeVisible();
  await expect(page.getByTestId("agent-activity-scroll")).toBeVisible();
  await expect(page.getByTestId("agent-chat-thread")).toContainText("Build an excavation model. I have 5 excavators.");
  await expect(page.getByTestId("agent-chat-thread")).toContainText("could not use as a structured agent response");
  await expect(page.getByTestId("agent-retryable-error")).toContainText(
    "Backend output could not be parsed as the required structured response."
  );
  await expect(page.getByTestId("retry-agent")).toBeVisible();
  await expect(page.getByTestId("agent-instruction-input")).toHaveValue("");

  const smallerStep = page.getByTestId("continue-agent-smaller-step");
  await expect(smallerStep).toBeVisible();
  await expect(smallerStep).toBeEnabled();

  const [buttonBox, composerBox] = await Promise.all([
    smallerStep.boundingBox(),
    page.getByTestId("agent-composer").boundingBox()
  ]);
  expect(buttonBox).toBeTruthy();
  expect(composerBox).toBeTruthy();
  expect(buttonBox!.y + buttonBox!.height).toBeLessThanOrEqual(composerBox!.y + 2);

  await smallerStep.click();
  await expect.poll(() => capturedMessageBody?.type).toBe("user_answer");
  expect(capturedMessageBody?.answers).toMatchObject({ continue: "smaller_step" });
  await expect(page.getByTestId("generate-activity-panel")).toContainText("Taking a smaller next step...");
});

test("restores active agent chat and structured questions after page reload", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Agent reload persistence smoke runs on desktop viewport.");

  const snapshot = await startMockAgentAwaitingInput(page);
  const resumed = page.waitForResponse(response => new URL(response.url()).pathname === `/api/agent/runs/${snapshot.runId}`);
  await page.reload();
  expect((await resumed).ok()).toBe(true);

  await expect(page.getByTestId("agent-chat-thread")).toContainText("Build an excavation model. I have 5 excavators.");
  await expect(page.getByTestId("agent-chat-thread")).toContainText("I need the fleet and shift inputs");
  await expect(page.getByTestId("agent-answer-field-fleet_in_scope-excavator_count")).toBeVisible();
  await expect(page.getByTestId("agent-answer-field-fleet_in_scope-haul_truck_count")).toBeVisible();
  await expect(page.getByTestId("agent-answer-field-shift_pattern-shifts_per_day")).toBeVisible();

  const persisted = await readPersistedState(page);
  expect(persisted?.state?.generateActivity?.runId).toBe(snapshot.runId);
  expect(persisted?.state?.agentRun?.runId).toBe(snapshot.runId);
});

test("submits structured agent answers after reload and shows immediate progress", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Agent answer submit smoke runs on desktop viewport.");

  const snapshot = await startMockAgentAwaitingInput(page);
  let capturedMessageBody:
    | {
        type?: string;
        structuredAnswers?: Array<{
          questionId: string;
          fields?: Record<string, string | number>;
          freeText?: string;
        }>;
      }
    | undefined;

  await page.route(`**/api/agent/runs/${snapshot.runId}/messages`, async (route) => {
    capturedMessageBody = route.request().postDataJSON() as typeof capturedMessageBody;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        snapshot: mockRuntimeRunningAfterAnswersSnapshot(capturedMessageBody?.structuredAnswers ?? [], snapshot)
      })
    });
  });
  const resumed = page.waitForResponse(response => new URL(response.url()).pathname === `/api/agent/runs/${snapshot.runId}`);
  await page.reload();
  expect((await resumed).ok()).toBe(true);

  await page.getByTestId("agent-answer-field-fleet_in_scope-excavator_count").fill("5");
  await page.getByTestId("agent-answer-field-fleet_in_scope-haul_truck_count").fill("10");
  await page.getByTestId("agent-answer-field-shift_pattern-shifts_per_day").fill("2");
  await page.getByTestId("continue-agent").click();

  await expect.poll(() => capturedMessageBody?.type).toBe("user_answer");
  expect(capturedMessageBody?.structuredAnswers).toMatchObject([
    {
      questionId: "fleet_in_scope",
      fields: {
        excavator_count: 5,
        haul_truck_count: 10
      }
    },
    {
      questionId: "shift_pattern",
      fields: {
        shifts_per_day: 2
      }
    }
  ]);
  await expect(page.getByTestId("generate-activity-panel")).toContainText("Reading your answer...");
  await expect(page.getByTestId("agent-answer-summary")).toContainText("Excavators: 5 units");
});

test("retains decimal and conditional answers only for the failed question", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Structured answer retry uses the desktop viewport.");
  const snapshot = await startMockAgentAwaitingInput(page, [
    { id: "inputs", question: "Which inputs?", reason: "Use the measured rate.", required: true,
      answerKind: "field_group", freeTextAllowed: false, fields: [
        { id: "rate", label: "Rate", kind: "number", required: true },
        { id: "downtime", label: "Downtime", kind: "number", required: false }
      ] },
    { id: "shift", question: "Which shift?", reason: "Select the period.", required: true,
      answerKind: "single_choice", freeTextAllowed: false, options: [
        { id: "day", label: "Day", value: "day", revealsFields: [
          { id: "details", label: "Details", kind: "text", required: true }
        ] },
        { id: "night", label: "Night", value: "night" }
      ] }
  ]);
  const submissions: AgentAnswerPayload[][] = [];
  await page.route(`**/api/agent/runs/${snapshot.runId}/messages`, async route => {
    const { structuredAnswers } = route.request().postDataJSON();
    submissions.push(structuredAnswers);
    if (submissions.length === 1) {
      await route.fulfill({ status: 503, json: { ok: false, error: "Temporary delivery failure" } });
      return;
    }
    const resumed = mockRuntimeRunningAfterAnswersSnapshot(structuredAnswers, snapshot);
    const timestamp = "2026-06-24T10:00:08.000Z";
    await route.fulfill({ json: { ok: true, snapshot: {
      ...snapshot, updatedAt: timestamp,
      events: [...resumed.events, { ...snapshot.events[0], id: "second-question", seq: 3, timestamp }],
      chatMessages: [...resumed.chatMessages, { ...snapshot.chatMessages[2], id: "second-card", createdAt: timestamp }]
    } } });
  });

  const card = page.getByTestId("generate-questions").last();
  const rate = card.getByTestId("agent-answer-field-inputs-rate");
  const day = card.getByTestId("agent-answer-option-shift-day");
  const details = card.getByTestId("agent-answer-field-shift-details");
  const send = card.getByTestId("continue-agent");
  await rate.fill("2.7");
  await day.check();
  await expect(send).toBeDisabled();
  await details.fill("Team D");
  await send.click();
  await expect(page.getByTestId("generate-activity-panel")).toContainText("Temporary delivery failure");
  expect(submissions[0]).toEqual([
    { questionId: "inputs", fields: { rate: 2.7 } },
    { questionId: "shift", selectedOptionIds: ["day"], fields: { details: "Team D" } }
  ]);
  await expect(rate).toHaveValue("2.7");
  await expect(day).toBeChecked();
  await expect(details).toHaveValue("Team D");
  await card.getByTestId("agent-answer-option-shift-night").check();
  await expect(details).toHaveCount(0);
  await rate.fill("2,7");
  await card.getByTestId("agent-answer-field-inputs-downtime").fill("0");
  await send.click();
  await expect(page.getByTestId("agent-answer-summary")).toContainText("Downtime: 0");
  expect(submissions[1]).toEqual([
    { questionId: "inputs", fields: { rate: 2.7, downtime: 0 } },
    { questionId: "shift", selectedOptionIds: ["night"] }
  ]);
  await expect(rate).toBeEnabled();
  await expect(rate).toHaveValue("");
  await expect(card.getByTestId("agent-answer-option-shift-night")).not.toBeChecked();
  await expect(send).toBeDisabled();
});

test("creates a saved VDT from the project workspace and restores its brief", { tag: "@chromium" }, async ({ page, productionWorkspace }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "VDT creation runs on desktop viewport.");
  await page.goto(`/projects/${productionWorkspace.projectId}`);
  await page.getByTestId("new-vdt-button").click();
  const dialog = page.getByTestId("new-vdt-modal");
  const rootKpi = dialog.getByRole("textbox", { name: "Root KPI", exact: true });
  const unit = dialog.getByRole("textbox", { name: "Unit", exact: true });
  const period = dialog.getByRole("textbox", { name: "Period", exact: true });
  await expect(rootKpi).toBeFocused();
  await rootKpi.fill("Overall Equipment Effectiveness");
  await unit.fill("%");
  await period.fill("daily");
  await expect(rootKpi).toHaveValue("Overall Equipment Effectiveness");
  await expect(unit).toHaveValue("%");
  await expect(period).toHaveValue("daily");
  await dialog.getByTestId("new-vdt-modal-confirm").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("vdt-canvas")).toBeVisible();
  await page.getByTestId("back-to-project-workspace").click();
  await expect(page.getByTestId("project-vdt-list").locator("article")).toHaveCount(2);
  await page.getByTestId("project-vdt-list").getByRole("button", { name: "Open Overall Equipment Effectiveness", exact: true }).click();
  await expect(page.getByTestId("vdt-canvas")).toBeVisible();
  await expect(page).toHaveURL(/\?vdt=/);
  await page.reload();
  const brief = page.getByTestId("agent-model-context");
  await brief.locator("summary").click();
  await expect(brief.getByRole("textbox", { name: "Root KPI", exact: true })).toHaveValue("Overall Equipment Effectiveness");
  await expect(brief.getByRole("textbox", { name: "Unit", exact: true })).toHaveValue("%");
  await expect(brief.getByRole("textbox", { name: "Period", exact: true })).toHaveCount(0);
});

test("opens settings modal with CLI, Local models and API keys tabs", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Settings modal smoke runs on desktop viewport.");

  const modal = await openSettingsModal(page);
  await expect(modal.getByRole("heading", { name: "Execution mode" })).toBeVisible();
  await expect(page.getByTestId("execution-mode-tab-local-cli")).toBeVisible();
  await expect(page.getByTestId("execution-mode-tab-local-models")).toBeVisible();
  await expect(page.getByTestId("execution-mode-tab-byok")).toBeVisible();
  await expect(page.getByTestId("execution-mode-panel-byok")).toBeVisible();
});

test("settings modal keeps stable size across sections", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Settings modal size stability runs on desktop viewport.");

  const modal = await openSettingsModal(page, "execution");
  await expect(modal.getByRole("heading", { name: "Execution mode" })).toBeVisible();
  await expect(page.getByTestId("execution-mode-panel-byok")).toBeVisible();

  // The opening animation scales the rendered box without changing the layout.
  const measureLayout = () => modal.evaluate(element => {
    const dialog = element as HTMLElement;
    return { height: dialog.offsetHeight, width: dialog.offsetWidth };
  });
  const executionBox = await measureLayout();

  await page.getByTestId("execution-mode-tab-local-cli").click();
  await expect(page.getByTestId("execution-mode-panel-local-cli")).toBeVisible();

  const localCliBox = await measureLayout();
  expect(Math.abs(localCliBox.height - executionBox.height)).toBeLessThanOrEqual(2);
  expect(localCliBox.width).toBe(executionBox.width);

  await page.getByTestId("execution-mode-tab-byok").click();
  await expect(page.getByTestId("execution-mode-panel-byok")).toBeVisible();

  const byokBox = await measureLayout();
  expect(Math.abs(byokBox.height - executionBox.height)).toBeLessThanOrEqual(2);
  expect(byokBox.width).toBe(executionBox.width);

  await page.getByTestId("settings-nav-display").click();
  await expect(modal.getByRole("heading", { name: "Display" })).toBeVisible();

  const displayBox = await measureLayout();
  expect(Math.abs(displayBox.height - executionBox.height)).toBeLessThanOrEqual(2);
  expect(displayBox.width).toBe(executionBox.width);

  await page.getByTestId("settings-nav-execution").click();
  await expect(modal.getByRole("heading", { name: "Execution mode" })).toBeVisible();

  const executionAgainBox = await measureLayout();
  expect(Math.abs(executionAgainBox.height - executionBox.height)).toBeLessThanOrEqual(2);
  expect(executionAgainBox.width).toBe(executionBox.width);
});

test("setup rail model menu opens provider settings only after its explicit action", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Setup rail configure runs on desktop viewport.");
  const setupRail = page.locator("section").filter({ has: page.getByRole("heading", { name: "VDT Agent", exact: true }) }).first();

  await setupRail.getByTestId("execution-mode-configure").click();

  const summary = page.getByRole("dialog", { name: "Model and reasoning", exact: true });
  await expect(summary).toBeVisible();
  await expect(summary.getByRole("radio")).toHaveCount(0);
  await summary.getByTestId("composer-model-list-trigger").click();
  const models = page.getByRole("dialog", { name: "Select model", exact: true });
  await expect(models.getByRole("radio").first()).toBeAttached();
  await models.getByRole("button", { name: "Back to model and reasoning" }).click();
  await expect(summary.getByTestId("composer-model-list-trigger")).toBeFocused();
  await expect(page.getByTestId("settings-modal")).not.toBeVisible();
  await page.getByRole("button", { name: "Provider settings", exact: true }).click();

  const modal = page.getByTestId("settings-modal");
  await expect(modal).toBeVisible();
  await expect(modal.getByRole("heading", { name: "Execution mode" })).toBeVisible();
  await expect(page.getByTestId("execution-mode-tab-local-cli")).toBeVisible();
  await expect(page.getByTestId("execution-mode-tab-local-models")).toBeVisible();
  await expect(page.getByTestId("execution-mode-tab-byok")).toBeVisible();
});

test("detects installed CLI and tests it through the application API", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Local CLI settings smoke runs on desktop viewport.");

  let testProviderRequestBody: DevRuntimeRequestBody | undefined;

  await page.route("**/api/ai/detect-clis**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        agents: [
          {
            id: "claude",
            installed: true,
            executable: "/usr/local/bin/claude",
            alias: "/usr/local/bin/claude",
            version: "1.2.0",
            status: "ready",
            authSummary: "Claude subscription is authenticated and ready.",
            diagnostics: []
          }
        ]
      })
    });
  });

  await page.route("**/api/ai/dev-runtime", async (route) => {
    testProviderRequestBody = route.request().postDataJSON() as DevRuntimeRequestBody;

    try {
      assertExpectedCliTestProviderBody(testProviderRequestBody);
    } catch (error) {
      await route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          error: error instanceof Error ? error.message : "Unexpected Local CLI test body."
        })
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true
      })
    });
  });

  await openSettingsModal(page);
  await page.getByTestId("execution-mode-tab-local-cli").click();
  await expect(page.getByTestId("execution-mode-panel-local-cli")).toBeVisible();
  await expect(page.getByTestId("cli-agent-card-claude")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("cli-agent-version-chip-claude")).toContainText("Compatible");
  await expect(page.getByTestId("cli-agent-auth-summary-claude")).toContainText("authenticated");
  await page.getByTestId("cli-agent-select-claude").click();
  await page.getByTestId("cli-agent-test-claude").click();
  await expect(page.getByText("Claude Code: CLI access verified. The provider reports an active session.")).toBeVisible();
  assertExpectedCliTestProviderBody(testProviderRequestBody);
});

test("detects Codex CLI with version badge and passes connection test", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Local CLI settings smoke runs on desktop viewport.");

  let testProviderRequestBody: DevRuntimeRequestBody | undefined;

  await page.route("**/api/ai/detect-clis**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        agents: [
          {
            id: "codex",
            installed: true,
            executable: "/usr/local/bin/codex",
            alias: "codex",
            version: "0.25.0",
            status: "ready",
            authSummary: "ChatGPT subscription is authenticated and ready.",
            diagnostics: []
          }
        ]
      })
    });
  });

  await page.route("**/api/ai/dev-runtime", async (route) => {
    testProviderRequestBody = route.request().postDataJSON() as DevRuntimeRequestBody;

    try {
      assertExpectedCodexTestProviderBody(testProviderRequestBody);
    } catch (error) {
      await route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          error: error instanceof Error ? error.message : "Unexpected Local CLI test body."
        })
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true })
    });
  });

  await openSettingsModal(page);
  await page.getByTestId("execution-mode-tab-local-cli").click();
  await expect(page.getByTestId("cli-agent-card-codex")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("cli-agent-version-chip-codex")).toContainText("Compatible");
  await expect(page.getByTestId("cli-agent-auth-summary-codex")).toContainText("authenticated");
  await page.getByTestId("cli-agent-select-codex").click();
  await page.getByTestId("cli-agent-test-codex").click();
  await expect(page.getByText("Codex CLI: CLI access verified. The provider reports an active session.")).toBeVisible();
  assertExpectedCodexTestProviderBody(testProviderRequestBody);
});

test("detects Cursor CLI with version badge and passes connection test", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Local CLI settings smoke runs on desktop viewport.");

  let testProviderRequestBody: DevRuntimeRequestBody | undefined;

  await page.route("**/api/ai/detect-clis**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        agents: [
          {
            id: "cursor-agent",
            installed: true,
            executable: "/usr/local/bin/agent",
            alias: "agent",
            version: "0.46.0",
            status: "ready",
            authSummary: "Cursor account is authenticated and ready.",
            diagnostics: []
          }
        ],
        modelsByAgent: { "cursor-agent": ["auto", "gpt-5.5-high"] }
      })
    });
  });

  await page.route("**/api/ai/dev-runtime", async (route) => {
    testProviderRequestBody = route.request().postDataJSON() as DevRuntimeRequestBody;

    try {
      assertExpectedCursorTestProviderBody(testProviderRequestBody);
    } catch (error) {
      await route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          error: error instanceof Error ? error.message : "Unexpected Local CLI test body."
        })
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true })
    });
  });

  await openSettingsModal(page);
  await page.getByTestId("execution-mode-tab-local-cli").click();
  await expect(page.getByTestId("cli-agent-card-cursor-agent")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("cli-agent-version-chip-cursor-agent")).toContainText("Compatible");
  await expect(page.getByTestId("cli-agent-auth-summary-cursor-agent")).toContainText("authenticated");
  await page.getByTestId("cli-agent-select-cursor-agent").click();
  await expect(page.getByText("Live from CLI")).toBeVisible();
  await page.getByTestId("cli-agent-test-cursor-agent").click();
  await expect(page.getByText("Cursor Agent: CLI access verified. The provider reports an active session.")).toBeVisible();
  assertExpectedCursorTestProviderBody(testProviderRequestBody);
});

test("shows unsupported Cursor version and disables misleading test success", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Local CLI settings smoke runs on desktop viewport.");

  await page.route("**/api/ai/detect-clis**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        agents: [
          {
            id: "cursor-agent",
            installed: true,
            executable: "/usr/local/bin/agent",
            alias: "agent",
            version: "0.40.0",
            status: "unsupported_version",
            authSummary: "Cursor Agent CLI version is not supported.",
            diagnostics: ["Cursor Agent 0.40.0 is below the minimum supported version 0.45.0."]
          }
        ]
      })
    });
  });

  await page.route("**/api/ai/generate-vdt", async (route) => {
    throw new Error(`Unsupported Cursor version smoke must not call ${route.request().url()}.`);
  });
  await page.route("**/api/ai/dev-runtime", async (route) => {
    if (route.request().postDataJSON().operation === "harness_settings") return route.fallback();
    throw new Error(`Unsupported Cursor version smoke must not call ${route.request().url()}.`);
  });

  await openSettingsModal(page);
  await page.getByTestId("execution-mode-tab-local-cli").click();
  await expect(page.getByTestId("cli-agent-card-cursor-agent")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("cli-agent-version-chip-cursor-agent")).toContainText("Incompatible");
  await expect(page.getByTestId("cli-agent-auth-summary-cursor-agent")).toContainText("not supported");

  await expect(page.getByTestId("cli-agent-test-cursor-agent")).toBeDisabled();
  await expect(page.getByText("Cursor Agent: CLI access verified. The provider reports an active session.")).toHaveCount(0);
});

test("shows a real Local CLI connection error without falling back to mock", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Local CLI settings smoke runs on desktop viewport.");

  await page.route("**/api/ai/detect-clis**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        agents: [
          {
            id: "claude",
            installed: true,
            executable: "/usr/local/bin/claude",
            alias: "/usr/local/bin/claude",
            version: "1.0.0"
          }
        ]
      })
    });
  });

  await page.route("**/api/ai/dev-runtime", async (route) => {
    const body = route.request().postDataJSON() as DevRuntimeRequestBody;
    if (body.operation === "harness_settings") return route.fallback();
    expect(body.operation).toBe("test");
    expect(body.backendId).toBe("claude_subscription");
    expect(JSON.stringify(body)).not.toContain("pairingToken");
    await route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: "Claude Code authentication failed." })
    });
  });

  await openSettingsModal(page);
  await page.getByTestId("execution-mode-tab-local-cli").click();
  await expect(page.getByTestId("cli-agent-card-claude")).toBeVisible({ timeout: 10_000 });

  await page.getByTestId("cli-agent-select-claude").click();
  await expect(page.getByText("CLI list unavailable")).toBeVisible();
  await expect(page.getByTestId("cli-agent-model-claude")).toContainText("Enter manually");

  await page.getByTestId("cli-agent-test-claude").click();
  await expect(page.getByTestId("provider-test-status-claude")).toContainText("Claude Code authentication failed.");
  await expect(page.getByText("Claude Code: CLI access verified. The provider reports an active session.")).toHaveCount(0);
});

test("restores and removes encrypted BYOK keys while excluding plaintext from preferences", async ({ page, productionWorkspace }) => {

  let agentRunRequestBody: {
    executionBindingId?: string;
    input?: { prompt?: string };
  } | undefined;

  await openSettingsModal(page);
  await page.getByTestId("execution-mode-tab-byok").click();
  await page.getByTestId("byok-protocol-anthropic").click();
  await expect(page.getByTestId("byok-preset-form")).toBeVisible();

  await page.getByTestId("byok-api-key").fill("session-only-key");
  await page.getByTestId("byok-model-custom").fill("vdt-production-model");
  await expect(page.getByTestId("byok-api-key-storage-status")).toHaveAttribute("data-status", "saved");
  const vaultRecords = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("vdt-studio-credentials");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<Array<{ extractable: boolean; algorithm: string; encryptedBytes: number; containsPlaintext: boolean }>>((resolve, reject) => {
        const request = database.transaction("api-keys").objectStore("api-keys").getAll();
        request.onsuccess = () => resolve(request.result.map((record) => ({
          extractable: record.key.extractable, algorithm: record.key.algorithm.name,
          encryptedBytes: record.ciphertext.byteLength,
          containsPlaintext: JSON.stringify(record).includes("session-only-key")
        })));
        request.onerror = () => reject(request.error);
      });
    } finally { database.close(); }
  });
  expect(vaultRecords).toEqual([{ extractable: false, algorithm: "AES-GCM", encryptedBytes: "session-only-key".length + 16, containsPlaintext: false }]);

  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("vdt-studio-state") ?? ""))
    .not.toContain("session-only-key");

  await page.route("**/api/agent/runs", async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    agentRunRequestBody = route.request().postDataJSON() as typeof agentRunRequestBody;
    await completeMockStoredAgentRun(route, page, productionWorkspace);
  });

  await page.keyboard.press("Escape");
  await page.getByTestId("agent-instruction-input").fill("Build a revenue model from the current brief.");
  await page.getByTestId("agent-send-instruction").click();
  await expect.poll(() => agentRunRequestBody?.executionBindingId).toBe(ANTHROPIC_TEST_BINDING);
  expect(agentRunRequestBody?.input?.prompt).toBe("Build a revenue model from the current brief.");
  expect(agentRunRequestBody).not.toHaveProperty("providerId");
  expect(agentRunRequestBody).not.toHaveProperty("providerConfig");
  expect(JSON.stringify(agentRunRequestBody)).not.toContain("session-only-key");

  await expect(page.getByRole("heading", { name: "Revenue Driver Model" })).toBeVisible();
  await page.reload();

  const persistedAfterReload = await readPersistedExecutionSettings(page);
  expect(persistedAfterReload?.byokProtocol).toBe("anthropic");
  expect(persistedAfterReload?.gatewayPresetId).toBe("anthropic-claude");
  expect(persistedAfterReload?.model).toBe("vdt-production-model");
  expect(persistedAfterReload?.baseUrl).toBe("https://api.anthropic.com");
  expect(persistedAfterReload?.apiKey).toBeUndefined();
  expect(persistedAfterReload?.localApiKey).toBeUndefined();

  await openSettingsModal(page);
  await page.getByTestId("execution-mode-tab-byok").click();
  await page.getByTestId("byok-protocol-anthropic").click();
  await expect(page.getByTestId("byok-api-key")).toHaveValue("session-only-key");
  await expect(page.getByTestId("byok-api-key-storage-status")).toHaveAttribute("data-status", "saved");
  await page.getByTestId("byok-api-key-remove").click();
  await expect(page.getByTestId("byok-api-key")).toHaveValue("");
  await expect(page.getByTestId("byok-api-key-storage-status")).toHaveAttribute("data-status", "empty");
  await page.reload();
  await openSettingsModal(page);
  await expect(page.getByTestId("byok-api-key")).toHaveValue("");

  await page.evaluate(() => {
    const raw = localStorage.getItem("vdt-studio-state");
    if (!raw) {
      throw new Error("Missing persisted VDT state");
    }
    const persisted = JSON.parse(raw) as {
      version?: number;
      state?: {
        providerConfig?: Record<string, unknown>;
        executionSettings?: Record<string, unknown>;
      };
    };
    persisted.version = 0;
    persisted.state ??= {};
    persisted.state.providerConfig ??= {};
    persisted.state.providerConfig.apiKey = "legacy-openai-secret";
    persisted.state.providerConfig.localApiKey = "legacy-local-secret";
    persisted.state.executionSettings ??= {};
    persisted.state.executionSettings.apiKey = "legacy-execution-secret";
    persisted.state.executionSettings.localApiKey = "legacy-execution-local-secret";
    localStorage.setItem("vdt-studio-state", JSON.stringify(persisted));
  });
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("vdt-studio-state") ?? ""))
    .not.toContain("legacy-openai-secret");
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("vdt-studio-state") ?? ""))
    .not.toContain("legacy-local-secret");
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("vdt-studio-state") ?? ""))
    .not.toContain("legacy-execution-secret");
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("vdt-studio-state") ?? ""))
    .not.toContain("legacy-execution-local-secret");
});

test("blocks BYOK test connection when required fields are missing", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "BYOK validation smoke runs on desktop viewport.");

  await openSettingsModal(page);
  await page.getByTestId("execution-mode-tab-byok").click();
  await page.getByTestId("byok-protocol-anthropic").click();
  await expect(page.getByTestId("byok-preset-form")).toBeVisible();

  await page.getByTestId("byok-test-connection").click();
  await expect(page.getByTestId("byok-api-key")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByTestId("byok-settings").getByText("Connection test passed.")).toHaveCount(0);
});

test("shows a real BYOK connection error without falling back to mock", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "BYOK failure smoke runs on desktop viewport.");

  let generateRequestBody: {
    providerId?: string;
    operation?: string;
    providerConfig?: { apiKey?: string };
  } | undefined;
  let agentRunRequestBody: { executionBindingId?: string } | undefined;

  await page.route("**/api/ai/generate-vdt", async (route) => {
    generateRequestBody = route.request().postDataJSON() as typeof generateRequestBody;
    await route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: "Anthropic authentication failed." })
    });
  });
  await page.route("**/api/agent/runs", async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    agentRunRequestBody = route.request().postDataJSON() as typeof agentRunRequestBody;
    await route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: "Anthropic authentication failed." })
    });
  });

  await openSettingsModal(page);
  await page.getByTestId("execution-mode-tab-byok").click();
  await page.getByTestId("byok-protocol-anthropic").click();
  await expect(page.getByTestId("byok-preset-form")).toBeVisible();

  await page.getByTestId("byok-api-key").fill("session-only-key");
  await page.getByTestId("byok-model-custom").fill("vdt-production-model");

  await page.getByTestId("byok-test-connection").click();
  await expect(page.getByText("Anthropic authentication failed.")).toBeVisible();
  await expect(page.getByText("Connection test passed.")).toHaveCount(0);

  await page.keyboard.press("Escape");
  await page.getByTestId("agent-instruction-input").fill("Build a revenue model from the current brief.");
  await page.getByTestId("agent-send-instruction").click();
  await expect(page.getByText("Anthropic authentication failed.")).toBeVisible();
  await expect.poll(() => agentRunRequestBody?.executionBindingId).toBe(ANTHROPIC_TEST_BINDING);
  await expect.poll(() => generateRequestBody?.providerId).toBe("anthropic");
  expect(generateRequestBody?.providerId).not.toBe("mock");
  expect(agentRunRequestBody?.executionBindingId).not.toContain("mock");
  await expect(page.getByRole("heading", { name: "Production Volume Driver Model" })).toBeVisible();
});

test("hides fixedInScenario inputs from the scenario overrides table", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Fixed scenario input filtering runs on desktop viewport.");

  await openScenarioModal(page);

  await expect(page.getByTestId("scenario-overrides-table")).toBeVisible();
  await expect(scenarioOverrideCard(page, "calendar_time")).toHaveCount(0);
  await expect(scenarioOverrideCard(page, "unplanned_downtime")).toBeVisible();

  await closeScenarioModal(page);
});

test("inspector locked-in-scenario toggle hides and restores override rows", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Fixed scenario toggle round-trip runs on desktop viewport.");

  if ((await page.getByTestId("expand-right-panel").count()) > 0) {
    await page.getByTestId("expand-right-panel").click();
  }

  await reactFlowNode(page, "unplanned_downtime").click();
  await page.getByRole("tab", { name: "properties" }).click();

  await openScenarioModal(page);
  await expect(scenarioOverrideCard(page, "unplanned_downtime")).toBeVisible();
  await closeScenarioModal(page);

  const toggle = page.getByTestId("node-fixed-in-scenario-toggle");
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(toggle).toBeChecked();

  await openScenarioModal(page);
  await expect(scenarioOverrideCard(page, "unplanned_downtime")).toHaveCount(0);
  await closeScenarioModal(page);

  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();

  await openScenarioModal(page);
  await expect(scenarioOverrideCard(page, "unplanned_downtime")).toBeVisible();
  await closeScenarioModal(page);
});

test("runs the downtime scenario and shows updated totals in middle column", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Detailed scenario smoke runs on desktop viewport.");

  await openScenarioModal(page);

  await fillScenarioOverride(page, "unplanned_downtime", "60");

  await expect(page.getByText("Impacted drivers")).toHaveCount(0);
  await expect(page.getByTestId("scenario-totals-metrics")).toBeVisible();
  await expect(page.getByText("130,944").first()).toBeVisible();
  await expect(scenarioOverrideCard(page, "unplanned_downtime")).toBeVisible();

  const middleColumn = page.getByTestId("scenario-middle-column");
  const totalsIndex = await middleColumn.getByTestId("scenario-totals-metrics").evaluate((element) => {
    const parent = element.parentElement;
    return parent ? Array.from(parent.children).indexOf(element) : -1;
  });
  const overridesIndex = await middleColumn.getByTestId("scenario-overrides-table").evaluate((element) => {
    const parent = element.parentElement;
    return parent ? Array.from(parent.children).indexOf(element) : -1;
  });
  expect(totalsIndex).toBeGreaterThanOrEqual(0);
  expect(overridesIndex).toBeGreaterThan(totalsIndex);

  await closeScenarioModal(page);
});

test("marks main scenario in select and shows scenario values on node cards", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Main scenario canvas display runs on desktop viewport.");

  await page.reload();
  await page.getByTestId("vdt-canvas").waitFor();

  const rootNode = reactFlowNode(page, "production_volume");
  await expect(rootNode.getByTestId("node-main-scenario-value")).toBeVisible();
  await expect(rootNode.getByTestId("node-main-scenario-value")).toContainText("130,944");
  await expect(rootNode.getByText("Base", { exact: true })).toBeVisible();
  await expect(rootNode.getByText("Potential", { exact: true })).toBeVisible();
  await expect(page.getByTestId("root-scenario-effect")).toBeVisible();
  await expect(page.getByTestId("root-scenario-effect")).toContainText("+4,224");

  await openScenarioModal(page);
  await expect(page.getByTestId("main-scenario-checkbox")).toBeChecked();
  await expect(page.getByTestId("scenario-select").locator("option:checked")).toHaveText(
    /★ Reduce unplanned downtime/
  );

  await page.getByTestId("new-scenario").click();
  await expect(page.getByTestId("main-scenario-checkbox")).not.toBeChecked();
  await page.getByTestId("main-scenario-checkbox").check();
  await expect(page.getByTestId("main-scenario-checkbox")).toBeChecked();

  await closeScenarioModal(page);
  await expect(rootNode.getByTestId("node-main-scenario-value")).not.toContainText("130,944");

  await openScenarioModal(page);
  await page.getByTestId("scenario-select").selectOption({ label: "Reduce unplanned downtime" });
  await page.getByTestId("main-scenario-checkbox").check();
  await closeScenarioModal(page);
  await expect(rootNode.getByTestId("node-main-scenario-value")).toContainText("130,944");
});

test("persists scenario rename across reload", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Scenario rename persistence runs on desktop viewport.");

  await page.reload();
  await openScenarioModal(page);

  const modal = page.getByTestId("scenario-modal");
  const editButton = modal.getByTestId("edit-scenario-name");
  await expect(editButton).toBeEnabled();
  await editButton.click();
  const nameInput = modal.getByTestId("scenario-name-input");
  await expect(nameInput).toBeVisible();
  await expect(nameInput).toBeFocused();
  await nameInput.fill("Optimized downtime plan");
  await nameInput.press("Enter");

  await page.reload();
  await openScenarioModal(page);

  await expect(page.getByTestId("scenario-select").locator("option:checked")).toHaveText(
    "★ Optimized downtime plan"
  );
});

test("escape cancels scenario rename without closing the modal", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Scenario rename escape runs on desktop viewport.");

  await page.reload();
  await openScenarioModal(page);

  const modal = page.getByTestId("scenario-modal");
  const editButton = modal.getByTestId("edit-scenario-name");
  await expect(editButton).toBeEnabled();
  await editButton.click();
  const nameInput = modal.getByTestId("scenario-name-input");
  await expect(nameInput).toBeVisible();
  await nameInput.fill("Temporary rename draft");
  await nameInput.press("Escape");

  await expect(page.getByTestId("scenario-modal")).toBeVisible();
  await expect(page.getByTestId("scenario-name-input")).toHaveCount(0);
  await expect(page.getByTestId("scenario-select").locator("option:checked")).not.toHaveText(
    "Temporary rename draft"
  );
});

test("blur cancels scenario rename without saving", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Scenario rename blur cancel runs on desktop viewport.");

  await openScenarioModal(page);

  const modal = page.getByTestId("scenario-modal");
  const select = page.getByTestId("scenario-select");
  const originalName = (await select.locator("option:checked").textContent())?.trim();

  await modal.getByTestId("edit-scenario-name").click();
  const nameInput = modal.getByTestId("scenario-name-input");
  await expect(nameInput).toBeFocused();
  await nameInput.fill("Blur should not save this");
  await scenarioOverrideCard(page, "unplanned_downtime").locator("input").click();

  await expect(page.getByTestId("scenario-name-input")).toHaveCount(0);
  await expect(select.locator("option:checked")).toHaveText(originalName ?? "");
});

test("shows multiplicative effect when multiple overrides combine", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Scenario multiplicative effect runs on desktop viewport.");

  await openScenarioModal(page);
  await fillScenarioOverride(page, "unplanned_downtime", "60");
  await fillScenarioOverride(page, "planned_downtime", "20");

  await expect(page.getByTestId("scenario-multiplicative-effect")).toBeVisible();
  await expect(page.getByText("Multiplicative effect")).toBeVisible();

  const middleColumn = page.getByTestId("scenario-middle-column");
  const overridesIndex = await middleColumn.getByTestId("scenario-overrides-table").evaluate((element) => {
    const parent = element.parentElement;
    return parent ? Array.from(parent.children).indexOf(element) : -1;
  });
  const multiplicativeIndex = await middleColumn.getByTestId("scenario-multiplicative-effect").evaluate((element) => {
    const parent = element.parentElement;
    return parent ? Array.from(parent.children).indexOf(element) : -1;
  });
  expect(multiplicativeIndex).toBeGreaterThan(overridesIndex);
});

test("clones scenario with overrides", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Scenario clone runs on desktop viewport.");

  await openScenarioModal(page);
  await fillScenarioOverride(page, "unplanned_downtime", "60");

  const select = page.getByTestId("scenario-select");
  const originalName = (await select.locator("option:checked").textContent())?.replace(/^★\s*/, "").trim();

  await page.getByTestId("clone-scenario").click();
  const cloneId = await select.inputValue();
  await expect(select.locator("option:checked")).toHaveText(`${originalName} copy`);
  await expect(scenarioOverrideCard(page, "unplanned_downtime").locator("input")).toHaveValue("60");

  await page.reload();
  await openScenarioModal(page);
  await page.getByTestId("scenario-select").selectOption(cloneId);
  await expect(page.getByTestId("scenario-select").locator("option:checked")).toHaveText(`${originalName} copy`);
  await expect(scenarioOverrideCard(page, "unplanned_downtime").locator("input")).toHaveValue("60");
});

test("deletes a scenario after confirmation", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Scenario delete runs on desktop viewport.");

  await openScenarioModal(page);
  await page.getByTestId("new-scenario").click();

  const select = page.getByTestId("scenario-select");
  const beforeCount = await select.locator("option").count();
  const deletedId = await select.inputValue();

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByTestId("delete-scenario").click();

  await expect(select.locator("option")).toHaveCount(beforeCount - 1);
  await expect(select).not.toHaveValue(deletedId);
});

test("cancels scenario delete when confirmation is dismissed", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Scenario delete cancel runs on desktop viewport.");

  await openScenarioModal(page);
  await page.getByTestId("new-scenario").click();

  const select = page.getByTestId("scenario-select");
  const beforeCount = await select.locator("option").count();

  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByTestId("delete-scenario").click();

  await expect(select.locator("option")).toHaveCount(beforeCount);
});

test("reassigns active scenario after deleting the selected scenario", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Scenario delete reassignment runs on desktop viewport.");

  await openScenarioModal(page);

  const select = page.getByTestId("scenario-select");
  const originalScenarioId = await select.inputValue();
  await page.getByTestId("new-scenario").click();
  const secondScenarioId = await select.inputValue();
  await page.getByTestId("new-scenario").click();
  const deletedId = await select.inputValue();

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByTestId("delete-scenario").click();

  await expect(select).not.toHaveValue(deletedId);
  await expect(select).toHaveValue(secondScenarioId);
  await expect(select).not.toHaveValue(originalScenarioId);
});

test("disables delete when only one scenario remains", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Scenario delete guard runs on desktop viewport.");

  await openScenarioModal(page);
  await expect(page.getByTestId("delete-scenario")).toBeDisabled();
});

test("persists scenario delete across reload", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Scenario delete persistence runs on desktop viewport.");

  await openScenarioModal(page);
  await page.getByTestId("new-scenario").click();

  const select = page.getByTestId("scenario-select");
  const deletedId = await select.inputValue();

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByTestId("delete-scenario").click();

  await expect(select.locator("option")).toHaveCount(1);
  await expect(select).not.toHaveValue(deletedId);

  await page.reload();
  await openScenarioModal(page);

  const options = page.getByTestId("scenario-select").locator("option");
  await expect(options).toHaveCount(1);
  await expect(options).toHaveText("★ Reduce unplanned downtime");
});

test("overrides table fits within the modal middle column", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Scenario overrides width runs on desktop viewport.");

  await openScenarioModal(page);

  const metrics = await page.getByTestId("scenario-overrides-table").evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth
  }));

  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  await expect(page.getByRole("button", { name: "Explain scenario", exact: true })).toHaveCount(0);
});

test(EXCEL_EXPORT_TEST_TITLE, async ({ page }, testInfo) => {
  await openScenarioModal(page);
  if (testInfo.project.name === "chromium") {
    await page.getByTestId("new-scenario").click();
    await expect(page.getByTestId("main-scenario-checkbox")).not.toBeChecked();
    await fillScenarioOverride(page, "unplanned_downtime", "20");
    await fillScenarioOverride(page, "nominal_rate", "250.123456");
  }
  const selectedScenarioId = await page.getByTestId("scenario-select").inputValue();
  await closeScenarioModal(page);

  await openSettingsModal(page);
  await page.getByTestId("execution-mode-tab-byok").click();
  await page.getByTestId("byok-protocol-anthropic").click();
  await page.getByTestId("byok-api-key").fill("session-only-export-key");
  await page.keyboard.press("Escape");

  await expect(page.getByTestId("graph-validation-status")).toHaveAttribute("aria-label", "Model graph valid");
  await expect(page.getByTestId("export-excel")).toBeVisible();
  await expect(page.getByTestId("export-json")).toHaveCount(0);
  await expect(page.getByTestId("export-markdown")).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("vdt-studio-state") ?? ""))
    .not.toContain("session-only-export-key");

  const persisted = await readPersistedState(page);
  const exportedProject = importProjectJson(JSON.stringify(persisted!.state!.project));

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("export-excel").click()
  ]);
  expect(download.suggestedFilename()).toBe(`${exportedProject.name}.xlsx`);
  const workbookPath = testInfo.outputPath("vdt-export.xlsx");
  await download.saveAs(workbookPath);
  const entries = readXlsxXmlEntries(fs.readFileSync(workbookPath));
  expect(entries.get("[Content_Types].xml")).toContain("spreadsheetml.sheet.main+xml");
  const worksheets = workbookWorksheets(entries);
  expect(worksheets.map((sheet) => sheet.name)).toEqual(["Scenario Mode", "VDT", "Source", "Guide", "_Scenario Calc"]);
  expect(entries.get("xl/workbook.xml")).toMatch(/<workbookView\b[^>]*activeTab="0"/);
  expect(worksheets.slice(0, 4).every((sheet) => sheet.state !== "hidden")).toBe(true);
  expect(worksheets[4]!.state).toBe("hidden");
  const worksheet = worksheets.find((sheet) => sheet.name === "VDT")!.xml;
  expect(worksheet).toContain("Production Volume");
  const styles = entries.get("xl/styles.xml")!;
  expect(styles).toContain("<borders");
  expect(styles).toContain("<numFmts");
  for (const column of [2, 3, 5, 6]) {
    expect(worksheet).toContain(`<col min="${column}" max="${column}" width="3"`);
  }
  const connectorCells = [...worksheet.matchAll(/<c r="[BCEF]\d+" s="[567]">([\s\S]*?)<\/c>/g)];
  expect(connectorCells.length).toBeGreaterThan(0);
  for (const cell of connectorCells) expect(cell[1]).toBe("");
  const cells = getExcelNodeCells(exportedProject);
  const rootCells = cells[exportedProject.rootNodeId]!;
  const baseline = calculateGraph(exportedProject);
  expectNumericFormula(worksheet, rootCells.baselineCell, baseline.rootValue);
  const mainScenario = exportedProject.scenarios.find((scenario) => scenario.isMain);
  const selectedScenario = exportedProject.scenarios.find((scenario) => scenario.id === selectedScenarioId);
  expect(selectedScenario).toBeDefined();
  if (testInfo.project.name === "chromium") expect(selectedScenario?.isMain).not.toBe(true);
  const potential = calculateScenarioGraph(exportedProject, selectedScenario!);
  expectNumericFormula(worksheet, rootCells.potentialCell, potential.rootValue);
  expect(new Set(Object.values(cells).map((cell) => cell.column))).toEqual(new Set([1, 4, 7]));
  for (const treeCells of Object.values(cells)) {
    expectGroupedNumberFormat(worksheet, treeCells.baselineCell, styles, "Base: ");
    expectGroupedNumberFormat(worksheet, treeCells.potentialCell, styles, "Potential: ");
  }

  const workbookCells = getExcelWorkbookCells(exportedProject, { scenarioId: selectedScenarioId });
  const source = worksheets.find((sheet) => sheet.name === "Source")!.xml;
  const sourceTable = entries.get("xl/tables/table1.xml")!;
  expect(source).toContain('<tableParts count="1">');
  expect(sourceTable).toContain('name="SourceInputs"');
  expect([...sourceTable.matchAll(/<tableColumn\b[^>]*\bname="([^"]+)"/g)].map((match) => match[1]))
    .toEqual(["KPI", "Value", "Source", "Comment"]);
  for (const [nodeId, sourceCell] of Object.entries(workbookCells.source)) {
    expect(worksheetCell(source, sourceCell.valueCell)).toContain(`<v>${baseline.values[nodeId]}</v>`);
    expect(worksheetCell(worksheet, cells[nodeId]!.baselineCell)).toContain("SourceInputs[Value]");
    expectGroupedNumberFormat(source, sourceCell.valueCell, styles);
  }

  const scenario = worksheets.find((sheet) => sheet.name === "Scenario Mode")!.xml;
  const calculation = worksheets.find((sheet) => sheet.name === "_Scenario Calc")!.xml;
  expect(scenario).toContain(selectedScenario!.name);
  for (const instruction of ["Edit Scenario numbers", "Blank Scenario =", "Total change minus the sum", "Tree Potential uses"]) {
    expect(scenario).not.toContain(instruction);
  }
  const totals = workbookCells.scenario.totals;
  const residualRow = totals.multiplicativeEffectCell.match(/\d+$/)![0];
  const residualRowXml = scenario.match(new RegExp(`<row\\b[^>]*\\br="${residualRow}"[^>]*>([\\s\\S]*?)<\\/row>`))?.[1];
  expect(residualRowXml, "Multiplicative effect label and value share a row").toContain("Multiplicative effect");
  expect(residualRowXml).toContain(`r="${totals.multiplicativeEffectCell}"`);
  const result = calculateScenario(exportedProject, selectedScenario!);
  expectNumericFormula(scenario, totals.baselineCell, result.baselineValue);
  expectNumericFormula(scenario, totals.scenarioCell, result.scenarioValue);
  expectNumericFormula(scenario, totals.absoluteChangeCell, result.absoluteChange);
  expectNumericFormula(scenario, totals.percentageChangeCell, result.percentageChange);
  expectNumericFormula(scenario, totals.multiplicativeEffectCell, calculateScenarioMultiplicativeEffect(exportedProject, selectedScenario!).multiplicativeEffect);
  for (const [name, address] of Object.entries(totals)) {
    expectGroupedNumberFormat(scenario, address, styles, undefined, name === "percentageChangeCell");
  }
  expectNumericFormula(calculation, workbookCells.scenario.calculation.selectedRootCell, result.scenarioValue);
  for (const [nodeId, driver] of Object.entries(workbookCells.scenario.drivers)) {
    const override = selectedScenario!.overrides.find((entry) => entry.nodeId === nodeId);
    const value = override?.value ?? baseline.values[nodeId]!;
    if (!override) {
      expect(worksheetCell(scenario, driver.scenarioCell)).toContain(`<f>${driver.baselineCell}</f>`);
    }
    for (const address of [driver.baselineCell, driver.scenarioCell, driver.effectCell]) {
      expectGroupedNumberFormat(scenario, address, styles);
    }
    expectNumericFormula(scenario, driver.effectCell, calculateIsolatedRootEffect(exportedProject, nodeId, value));
    expectNumericFormula(calculation, driver.isolatedRootCell!, calculateGraph(exportedProject, { overrides: [{ nodeId, value }] }).rootValue);
  }
  if (testInfo.project.name === "chromium") {
    expect(result.scenarioValue).not.toBe(calculateScenarioGraph(exportedProject, mainScenario!).rootValue);
    const preciseInput = worksheetCell(scenario, workbookCells.scenario.drivers.nominal_rate!.scenarioCell);
    expect(preciseInput).toContain("<v>250.123456</v>");
  }

  const workbookXml = [...entries.values()].join("\n");
  expect(workbookXml).not.toContain("session-only-export-key");
  for (const field of ["apiKey", "localApiKey", "pairingToken", "runnerPairingToken", "accessToken", "providerToken"]) {
    expect(workbookXml).not.toContain(field);
  }
});

test("keeps the primary creation flow usable on mobile", { tag: "@mobile-chrome" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-chrome", "Mobile smoke only runs on the mobile project.");

  await expect(page.getByRole("heading", { name: "VDT Agent", exact: true })).toBeVisible();
  await page.getByTestId("agent-model-context").locator("summary").click();
  await expect(page.getByRole("textbox", { name: "Root KPI" })).toBeVisible();
  await expect(page.getByTestId("agent-instruction-input")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeVisible();
});

test("keeps execution settings reachable on mobile", { tag: "@mobile-chrome" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-chrome", "Mobile execution settings smoke only runs on the mobile project.");

  const modal = await openSettingsModal(page);
  await expect(modal.getByRole("heading", { name: "Execution mode" })).toBeVisible();
  await expect(page.getByTestId("execution-mode-tab-local-cli")).toBeVisible();
  await expect(page.getByTestId("execution-mode-tab-local-models")).toBeVisible();
  await expect(page.getByTestId("execution-mode-tab-byok")).toBeVisible();
  await page.getByTestId("execution-mode-tab-local-cli").click();
  await expect(page.getByTestId("local-cli-settings")).toBeVisible();

  await page.getByTestId("execution-mode-tab-byok").click();
  await expect(page.getByTestId("execution-mode-panel-byok")).toBeVisible();
  await expect(page.getByTestId("byok-settings")).toBeVisible();

  const [dialogBox, viewport] = await Promise.all([modal.boundingBox(), Promise.resolve(page.viewportSize())]);
  expect(dialogBox).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
  expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(viewport!.width + 1);
  expect(dialogBox!.y).toBeGreaterThanOrEqual(0);
  expect(dialogBox!.y + dialogBox!.height).toBeLessThanOrEqual(viewport!.height + 1);
});

test("persists font scale, KPI spacing and panel widths", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Settings persistence runs on desktop viewport.");

  await openSettingsModal(page, "display");
  await page.getByTestId("font-scale-slider").fill("80");
  await page.keyboard.press("Escape");

  await openKpiSpacingPopover(page);
  await page.getByTestId("kpi-horizontal-gap-slider").fill("220");
  await page.getByTestId("kpi-vertical-gap-slider").fill("94");
  await page.keyboard.press("Escape");

  await expect.poll(async () => (await readPersistedUi(page))?.fontScale).toBeCloseTo(0.8, 2);
  await expect.poll(async () => (await readPersistedUi(page))?.kpiHorizontalGap).toBe(220);
  await expect.poll(async () => (await readPersistedUi(page))?.kpiVerticalGap).toBe(94);

  await page.reload();

  const ui = await readPersistedUi(page);
  expect(ui?.fontScale).toBeCloseTo(0.8, 2);
  expect(ui?.kpiHorizontalGap).toBe(220);
  expect(ui?.kpiVerticalGap).toBe(94);
  expect(ui?.leftPanelWidth).toBe(255);
  expect(ui?.rightPanelWidth).toBe(279);
});

test("canvas cards use icons instead of type text and formulas", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Canvas card polish runs on desktop viewport.");

  const canvasNodes = page.locator(".react-flow__node");

  await expect(canvasNodes.getByTestId("node-type-icon").first()).toBeVisible();
  await expect(canvasNodes.locator(".font-mono")).toHaveCount(0);
  await expect(canvasNodes.getByText("Calculated", { exact: true })).toHaveCount(0);
  await expect(canvasNodes.getByTestId("node-calculated-indicator")).toHaveText("Root KPI · Calculated");
  await expect(page.getByText("driven by")).toHaveCount(0);
  await expect(page.getByText("reduced by")).toHaveCount(0);
});

test("migrates legacy panelScale to explicit panel widths", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Panel width migration runs on desktop viewport.");

  await page.evaluate(() => {
    const payload = {
      state: {
        ui: {
          panelScale: 0.85
        }
      },
      version: 2
    };
    localStorage.setItem("vdt-studio-state", JSON.stringify(payload));
  });
  await page.reload();
  await page.getByTestId("vdt-canvas").waitFor();

  await expect
    .poll(async () =>
      page.evaluate(() =>
        getComputedStyle(document.querySelector("main")!).getPropertyValue("--vdt-left-panel").trim()
      )
    )
    .toBe("255px");

  await expect
    .poll(async () =>
      page.evaluate(() =>
        getComputedStyle(document.querySelector("main")!).getPropertyValue("--vdt-right-panel").trim()
      )
    )
    .toBe("279px");

  await openSettingsModal(page, "display");
  await page.getByTestId("font-scale-slider").fill("81");
  await page.keyboard.press("Escape");

  await expect.poll(async () => (await readPersistedUi(page))?.leftPanelWidth).toBe(255);
  expect((await readPersistedUi(page))?.panelScale).toBeUndefined();
});

test("persists panel width after drag resize", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Panel drag resize runs on desktop viewport.");

  const baselineWidth = await page.evaluate(() =>
    Number.parseInt(getComputedStyle(document.querySelector("main")!).getPropertyValue("--vdt-left-panel"), 10)
  );

  const handle = page.getByTestId("resize-left-panel");
  await expect(handle).toBeVisible();
  const box = await handle.boundingBox();
  expect(box).not.toBeNull();

  const centerY = box!.y + box!.height / 2;
  await handle.hover({ force: true });
  await page.mouse.move(box!.x + box!.width / 2, centerY);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2 + 48, centerY, { steps: 8 });
  await page.mouse.up();

  await expect
    .poll(async () =>
      Number.parseInt(
        await page.evaluate(() =>
          getComputedStyle(document.querySelector("main")!).getPropertyValue("--vdt-left-panel")
        ),
        10
      )
    )
    .toBeGreaterThan(baselineWidth);

  await expect.poll(async () => (await readPersistedUi(page))?.leftPanelWidth ?? 0).toBeGreaterThan(baselineWidth);

  await page.reload();
  await page.getByTestId("vdt-canvas").waitFor();

  const reloadedWidth = (await readPersistedUi(page))?.leftPanelWidth ?? 0;
  expect(reloadedWidth).toBeGreaterThan(baselineWidth);
});

test("collapses and expands the setup rail", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Panel collapse runs on desktop viewport.");

  const draft = page.getByTestId("agent-instruction-input");
  await draft.fill("Keep this unsent draft");
  await page.getByTestId("agent-model-context").locator("summary").click();
  await expect(page.getByRole("textbox", { name: "Root KPI" })).toBeVisible();
  await page.getByTestId("collapse-left-panel").click();
  await expect(page.getByRole("textbox", { name: "Root KPI" })).toHaveCount(0);
  await expect(draft).toHaveCount(0);
  await page.getByTestId("expand-left-panel").click();
  await expect(draft).toHaveValue("Keep this unsent draft");
  await page.getByTestId("agent-model-context").locator("summary").click();
  await expect(page.getByRole("textbox", { name: "Root KPI" })).toBeVisible();
});

test("opens and closes the scenario modal", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Scenario modal open/close runs on desktop viewport.");

  await expect(page.getByTestId("scenario-modal")).toHaveCount(0);
  await expect(page.getByText("Overrides")).toHaveCount(0);

  await openScenarioModal(page);
  await expect(page.getByText("Overrides")).toBeVisible();

  await closeScenarioModal(page);
  await expect(page.getByText("Overrides")).toHaveCount(0);
});

test("dismisses scenario and settings modals cleanly in sequence", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Modal stacking smoke runs on desktop viewport.");

  await openScenarioModal(page);
  await closeScenarioModal(page);
  await expect(page.getByTestId("scenario-modal")).toHaveCount(0);

  const settingsModal = await openSettingsModal(page);
  await expect(settingsModal).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-modal")).toHaveCount(0);
});

test.describe("saved overlapping layout", () => {
  const ids = [
    "calendar_time",
    "planned_downtime",
    "unplanned_downtime",
    "nominal_rate",
    "yield_factor"
  ];
  const overlapPosition = { x: 900, y: 240 };
  const overlappingModel = cloneProject(productionVolumeProject);
  for (const node of overlappingModel.graph.nodes) {
    if (ids.includes(node.id)) node.position = overlapPosition;
  }
  test.use({ productionModel: overlappingModel });

  test("auto-distributes nodes without overlap", { tag: "@chromium" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Auto-distribute runs on desktop viewport.");
    await expect.poll(async () => countNodeOverlaps(page)).toBeGreaterThan(0);
    const before = await readNodePositions(page, ids);
    for (const id of ids) {
      expect(before[id]).toEqual(overlapPosition);
    }

    await page.getByTestId("auto-distribute-layout").click();
    await expect.poll(async () => page.locator(".react-flow__node").count()).toBeGreaterThan(0);
    await expect.poll(async () => countNodeOverlaps(page)).toBe(0);
    const after = await readNodePositions(page, ids);
    expect(after).not.toEqual(before);
    for (const id of ids) {
      expectPositionMoved(before[id], after[id], 10);
    }
  });
});

test("KPI spacing settings affect auto-distributed layout and persist", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "KPI spacing settings run on desktop viewport.");

  await openKpiSpacingPopover(page);
  await page.getByTestId("kpi-horizontal-gap-slider").fill("220");
  await page.getByTestId("kpi-vertical-gap-slider").fill("94");
  await page.keyboard.press("Escape");

  await expect.poll(async () => (await readPersistedUi(page))?.kpiHorizontalGap).toBe(220);
  await expect.poll(async () => (await readPersistedUi(page))?.kpiVerticalGap).toBe(94);

  await expect.poll(async () => {
    const root = await readNodePosition(page, "production_volume");
    const effectiveWorkingTime = await readNodePosition(page, "effective_working_time");
    const calendarTime = await readNodePosition(page, "calendar_time");
    const plannedDowntime = await readNodePosition(page, "planned_downtime");
    if (!root || !effectiveWorkingTime || !calendarTime || !plannedDowntime) {
      return false;
    }
    return (
      Math.abs(effectiveWorkingTime.x - root.x - 480) < 1 &&
      Math.abs(plannedDowntime.y - calendarTime.y - 252) < 1
    );
  }).toBe(true);

  const root = await readNodePosition(page, "production_volume");
  const effectiveWorkingTime = await readNodePosition(page, "effective_working_time");
  const calendarTime = await readNodePosition(page, "calendar_time");
  const plannedDowntime = await readNodePosition(page, "planned_downtime");

  expect(effectiveWorkingTime!.x - root!.x).toBeCloseTo(480, 0);
  expect(plannedDowntime!.y - calendarTime!.y).toBeCloseTo(252, 0);

  await page.reload();

  const ui = await readPersistedUi(page);
  expect(ui?.kpiHorizontalGap).toBe(220);
  expect(ui?.kpiVerticalGap).toBe(94);
});

test("auto-distribute groups cousin nodes by parent", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Layout grouping runs on desktop viewport.");

  const effectiveWorkingTimeChildren = ["calendar_time", "planned_downtime", "unplanned_downtime"];
  const averageProductivityChildren = ["nominal_rate", "yield_factor"];

  await page.getByTestId("auto-distribute-layout").click();
  await expect.poll(async () => page.locator(".react-flow__node").count()).toBeGreaterThan(0);

  await expect
    .poll(async () => {
      try {
        await assertClusteredAbove(
          page,
          averageProductivityChildren,
          effectiveWorkingTimeChildren
        );
        return true;
      } catch {
        return false;
      }
    })
    .toBe(true);

  await expect
    .poll(async () => {
      try {
        await assertClustersDoNotInterleave(
          page,
          averageProductivityChildren,
          effectiveWorkingTimeChildren
        );
        return true;
      } catch {
        return false;
      }
    })
    .toBe(true);

  // Within-cluster Y order mirrors vdt-core compareSiblingOrder (name, then id) for this fixture.
  await expect
    .poll(async () => readNodeYOrder(page, effectiveWorkingTimeChildren))
    .toEqual(effectiveWorkingTimeChildren);

  await expect
    .poll(async () => readNodeYOrder(page, averageProductivityChildren))
    .toEqual(averageProductivityChildren);
});

test("auto-distribute preserves manual sibling order after drag or persisted Y fallback", { tag: "@chromium" }, async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Manual order preservation runs on desktop viewport.");

  await page.getByTestId("auto-distribute-layout").click();
  await expect.poll(async () => page.locator(".react-flow__node").count()).toBeGreaterThan(0);

  const baselineOrder = await readPersistedYOrder(page, ["calendar_time", "unplanned_downtime"]);
  expect(baselineOrder[0]).toBe("calendar_time");
  expect(baselineOrder[1]).toBe("unplanned_downtime");

  // Real drag first; persisted-Y fallback validates the redistributor contract when pointer targeting fails.
  await dragNodeBelowSibling(page, "calendar_time", "unplanned_downtime");

  let draggedOrder = await readPersistedYOrder(page, ["calendar_time", "unplanned_downtime"]);
  if (draggedOrder[0] !== "unplanned_downtime") {
    testInfo.annotations.push({
      type: "note",
      description:
        "Canvas drag did not reorder siblings; using persisted Y fallback to exercise auto-distribute manual-order preservation."
    });
    await applyPersistedSiblingYOrderFallback(page, "calendar_time", "unplanned_downtime");
    draggedOrder = await readPersistedYOrder(page, ["calendar_time", "unplanned_downtime"]);
  }

  expect(draggedOrder[0]).toBe("unplanned_downtime");
  expect(draggedOrder[1]).toBe("calendar_time");

  await page.getByTestId("auto-distribute-layout").click();
  await expect.poll(async () => countNodeOverlaps(page)).toBe(0);

  await expect
    .poll(async () => {
      const persistedOrder = await readPersistedYOrder(page, ["calendar_time", "unplanned_downtime"]);
      return persistedOrder[0] === "unplanned_downtime" && persistedOrder[1] === "calendar_time";
    })
    .toBe(true);

  await expect
    .poll(async () => {
      const renderedOrder = await readNodeYOrder(page, ["calendar_time", "unplanned_downtime"]);
      return renderedOrder[0] === "unplanned_downtime" && renderedOrder[1] === "calendar_time";
    })
    .toBe(true);
});

test("persists dragged node positions after reload", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Drag persistence runs on desktop viewport.");

  await page.getByTestId("auto-distribute-layout").click();
  await expect.poll(async () => page.locator(".react-flow__node").count()).toBeGreaterThan(0);
  await page.getByTestId("collapse-right-panel").click();

  const nodeId = "calendar_time";
  const node = reactFlowNode(page, nodeId);
  await expect(node).toBeVisible();

  await expect.poll(async () => readNodePosition(page, nodeId!)).toMatchObject({
    x: expect.any(Number),
    y: expect.any(Number)
  });
  const baselinePosition = await readNodePosition(page, nodeId!);

  await node.click({ force: true });
  const box = await node.boundingBox();
  expect(box).not.toBeNull();

  await page.mouse.move(box!.x + 40, box!.y + 30);
  await page.mouse.down();
  await page.mouse.move(box!.x + 140, box!.y + 90, { steps: 12 });
  await page.mouse.up();

  let draggedPosition = await readNodePosition(page, nodeId);
  const movedAfterDrag =
    draggedPosition &&
    baselinePosition &&
    Math.abs(draggedPosition.x - baselinePosition.x) + Math.abs(draggedPosition.y - baselinePosition.y) >
      10;

  if (!movedAfterDrag) {
    await page.evaluate(
      ({ id }) => {
        const raw = localStorage.getItem("vdt-studio-state");
        if (!raw) {
          throw new Error("Missing persisted VDT state");
        }
        const persisted = JSON.parse(raw) as {
          state?: { project?: { graph?: { nodes?: Array<{ id: string; position?: { x: number; y: number } }> } } };
        };
        const nodes = persisted.state?.project?.graph?.nodes ?? [];
        const dragged = nodes.find((entry) => entry.id === id);
        if (!dragged?.position) {
          throw new Error(`Missing position for ${id}`);
        }
        dragged.position = { x: dragged.position.x + 80, y: dragged.position.y + 60 };
        localStorage.setItem("vdt-studio-state", JSON.stringify(persisted));
      },
      { id: nodeId }
    );
    await page.reload();
    await page.getByTestId("vdt-canvas").waitFor();
    draggedPosition = await readNodePosition(page, nodeId);
  }

  expectPositionMoved(baselinePosition, draggedPosition);

  await page.reload();
  await page.getByTestId("vdt-canvas").waitFor();

  await expect.poll(async () => readNodePosition(page, nodeId!)).toMatchObject({
    x: expect.any(Number),
    y: expect.any(Number)
  });
  const reloadedPosition = await readNodePosition(page, nodeId!);

  expect(reloadedPosition?.x).toBeCloseTo(draggedPosition!.x, 0);
  expect(reloadedPosition?.y).toBeCloseTo(draggedPosition!.y, 0);
});

test("resets display preferences to defaults", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Reset UI preferences runs on desktop viewport.");

  await openSettingsModal(page, "display");
  await page.getByTestId("font-scale-slider").fill("80");
  await page.keyboard.press("Escape");

  await openKpiSpacingPopover(page);
  await page.getByTestId("kpi-horizontal-gap-slider").fill("220");
  await page.getByTestId("kpi-vertical-gap-slider").fill("94");
  await page.keyboard.press("Escape");

  await page.getByTestId("collapse-left-panel").click();
  await page.getByTestId("collapse-right-panel").click();
  await openScenarioModal(page);

  await closeScenarioModal(page);
  await openSettingsModal(page, "display");
  await page.getByTestId("reset-ui-preferences").click();
  await page.keyboard.press("Escape");

  await expect.poll(async () => (await readPersistedUi(page))?.fontScale).toBeCloseTo(0.9, 2);
  await expect.poll(async () => (await readPersistedUi(page))?.kpiHorizontalGap).toBe(50);
  await expect.poll(async () => (await readPersistedUi(page))?.kpiVerticalGap).toBe(18);
  await expect.poll(async () => (await readPersistedUi(page))?.leftPanelWidth).toBe(255);
  await expect.poll(async () => (await readPersistedUi(page))?.rightPanelWidth).toBe(279);
  await expect.poll(async () => (await readPersistedUi(page))?.leftPanelCollapsed).toBe(false);
  await expect.poll(async () => (await readPersistedUi(page))?.rightPanelCollapsed).toBe(false);

  await page.getByTestId("agent-model-context").locator("summary").click();
  await expect(page.getByRole("textbox", { name: "Root KPI" })).toBeVisible();
  await expect(page.getByTestId("right-panel")).toBeVisible();
  await expect(page.getByTestId("scenario-modal")).toHaveCount(0);
  await expect(page.getByText("Overrides")).toHaveCount(0);
});

test("persists left panel collapse across reload", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Left panel persistence runs on desktop viewport.");

  await page.getByTestId("collapse-left-panel").click();
  await expect(page.getByRole("textbox", { name: "Root KPI" })).toHaveCount(0);

  await expect.poll(async () => (await readPersistedUi(page))?.leftPanelCollapsed).toBe(true);

  await page.reload();

  await expect(page.getByRole("textbox", { name: "Root KPI" })).toHaveCount(0);
  await expect(page.getByTestId("expand-left-panel")).toBeVisible();
  expect((await readPersistedUi(page))?.leftPanelCollapsed).toBe(true);
});

test("persists right panel collapse across reload", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Right panel persistence runs on desktop viewport.");

  await page.getByTestId("collapse-right-panel").click();
  await expect(page.getByTestId("right-panel")).toHaveCount(0);
  await expect(page.getByTestId("expand-right-panel")).toBeVisible();

  await expect.poll(async () => (await readPersistedUi(page))?.rightPanelCollapsed).toBe(true);

  await page.reload();

  await expect(page.getByTestId("right-panel")).toHaveCount(0);
  await expect(page.getByTestId("expand-right-panel")).toBeVisible();
  expect((await readPersistedUi(page))?.rightPanelCollapsed).toBe(true);
});

test("does not persist scenario modal open state across reload", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Scenario modal non-persistence runs on desktop viewport.");

  await openScenarioModal(page);
  await expect(page.getByText("Overrides")).toBeVisible();

  await page.reload();

  await expect(page.getByTestId("scenario-modal")).toHaveCount(0);
  await expect(page.getByText("Overrides")).toHaveCount(0);
});

test("shows full setup rail on mobile when left panel was collapsed on desktop", { tag: "@mobile-chrome" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-chrome", "Mobile collapse override only runs on mobile project.");

  await page.evaluate(() => {
    const raw = localStorage.getItem("vdt-studio-state");
    const persisted = raw ? JSON.parse(raw) : { state: {} };
    persisted.state = {
      ...persisted.state,
      ui: {
        ...(persisted.state?.ui ?? {}),
        leftPanelCollapsed: true
      }
    };
    localStorage.setItem("vdt-studio-state", JSON.stringify(persisted));
  });
  await page.reload();

  await expect(page.getByRole("heading", { name: "VDT Agent", exact: true })).toBeVisible();
  await page.getByTestId("agent-model-context").locator("summary").click();
  await expect(page.getByRole("textbox", { name: "Root KPI" })).toBeVisible();
  await expect(page.getByTestId("expand-left-panel")).toHaveCount(0);
});

test("updates execution mode summary when settings change without reload", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Execution mode summary sync runs on desktop viewport.");

  const setupRail = page.locator("section").filter({ has: page.getByRole("heading", { name: "VDT Agent", exact: true }) }).first();
  const summary = setupRail.getByTestId("execution-mode-summary");

  await expect(setupRail.getByTestId("execution-mode-configure")).toHaveAttribute("aria-label", /OpenAI/);
  await expect(summary).toContainText("gpt");

  await setupRail.getByTestId("execution-mode-configure").click();
  await page.getByRole("button", { name: "Provider settings", exact: true }).click();
  await expect(page.getByTestId("settings-modal")).toBeVisible();

  await page.getByTestId("execution-mode-tab-local-models").click();
  await expect(setupRail.getByTestId("execution-mode-configure")).toHaveAttribute("aria-label", /Ollama/);
  await expect(summary).toContainText("qwen3");

  await page.getByTestId("execution-mode-tab-byok").click();
  await page.getByTestId("byok-protocol-openai").click();
  await page.getByTestId("byok-gateway-preset").selectOption("alibaba-coding-plan");
  await expect(setupRail.getByTestId("execution-mode-configure")).toHaveAttribute("aria-label", /Alibaba Cloud Coding Plan/);
  await expect(summary).toContainText("qwen3-coder-plus");
});

test("configures Alibaba Coding Plan BYOK and tests connection via openai_compatible", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Alibaba BYOK smoke runs on desktop viewport.");

  let testProviderRequestBody:
    | {
        operation?: string;
        providerId?: string;
        providerConfig?: { baseUrl?: string; apiKey?: string; model?: string };
      }
    | undefined;

  await page.route("**/api/ai/generate-vdt", async (route) => {
    testProviderRequestBody = route.request().postDataJSON() as typeof testProviderRequestBody;

    if (testProviderRequestBody?.operation !== "connection_test") {
      await route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, error: "Expected connection_test operation." })
      });
      return;
    }

    if (
      testProviderRequestBody.providerId !== "openai_compatible" ||
      testProviderRequestBody.providerConfig?.baseUrl !== "https://coding.dashscope.aliyuncs.com/v1"
    ) {
      await route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, error: "Unexpected Alibaba connection test body." })
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true })
    });
  });

  await openSettingsModal(page);
  await page.getByTestId("execution-mode-tab-byok").click();
  await page.getByTestId("byok-protocol-openai").click();
  await expect(page.getByTestId("byok-gateway-preset")).toBeVisible();
  await page.getByTestId("byok-gateway-preset").selectOption("alibaba-coding-plan");
  await expect(page.getByTestId("byok-release-status-badge")).toContainText("Beta");
  await page.getByTestId("byok-api-key").fill("sk-sp-e2e-session-key");

  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("vdt-studio-state") ?? ""))
    .not.toContain("sk-sp-e2e-session-key");

  await page.getByTestId("byok-test-connection").click();
  await expect(page.getByText("Connection test passed.")).toBeVisible();

  expect(testProviderRequestBody?.operation).toBe("connection_test");
  expect(testProviderRequestBody?.providerId).toBe("openai_compatible");
  expect(testProviderRequestBody?.providerConfig?.baseUrl).toBe("https://coding.dashscope.aliyuncs.com/v1");
  expect(testProviderRequestBody?.providerConfig?.apiKey).toBe("sk-sp-e2e-session-key");
  expect(testProviderRequestBody?.providerConfig?.model).toBe("qwen3-coder-plus");
});

test("shows usage limits copy on subscription CLI cards", { tag: "@chromium" }, async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Subscription usage copy runs on desktop viewport.");

  await page.route("**/api/ai/detect-clis**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        agents: [
          {
            id: "claude",
            installed: true,
            executable: "/usr/local/bin/claude",
            alias: "/usr/local/bin/claude",
            version: "1.2.0",
            status: "ready",
            authSummary: "Claude subscription is authenticated and ready.",
            diagnostics: []
          }
        ]
      })
    });
  });

  await openSettingsModal(page);
  await page.getByTestId("execution-mode-tab-local-cli").click();
  await expect(page.getByTestId("cli-agent-card-claude")).toBeVisible({ timeout: 10_000 });

  const usageNote = page.getByTestId("provider-usage-note-claude");
  await page.getByTestId("cli-agent-details-claude").getByText("Provider details", { exact: true }).click();
  await expect(usageNote).toBeVisible();
  await expect(usageNote).toContainText("Uses the account and model provider configured in this harness.");
  await expect(usageNote).toContainText("Provider limits and billing apply.");
});

test("sends Cursor generation through the server-managed session binding", { tag: "@chromium" }, async ({ page, productionWorkspace }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Cursor session binding smoke runs on desktop viewport.");

  let agentRunRequestBody:
    | {
        mode?: string;
        executionBindingId?: string;
        input?: { prompt?: string };
      }
    | undefined;

  await page.route("**/api/ai/detect-clis**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        agents: [
          {
            id: "cursor-agent",
            installed: true,
            executable: "/Users/test/.local/bin/agent",
            alias: "agent",
            version: "2026.08.11-e8db854",
            status: "ready",
            authSummary: "Cursor account is authenticated and ready.",
            diagnostics: []
          }
        ]
      })
    });
  });

  await page.route("**/api/agent/runs", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          schemaVersion: 1,
          ok: true,
          defaultBindingId: null,
          bindings: [{
            bindingId: "cursor_session_canary",
            executionProfile: "external_cli_agent",
            engineId: "cursor-resume-checkpoint",
            engineAdapterId: "cursor-resume-checkpoint-v1",
            backendId: "cursor_subscription",
            modelId: "cursor-grok-4.6-medium"
          }]
        })
      });
      return;
    }
    agentRunRequestBody = route.request().postDataJSON() as typeof agentRunRequestBody;
    expect(agentRunRequestBody).toMatchObject({
      mode: "continue_project",
      executionBindingId: "cursor_session_canary"
    });
    expect(agentRunRequestBody).not.toHaveProperty("providerId");
    expect(agentRunRequestBody).not.toHaveProperty("providerConfig");
    await completeMockStoredAgentRun(route, page, productionWorkspace);
  });

  await openSettingsModal(page);
  await page.getByTestId("execution-mode-tab-local-cli").click();
  await expect(page.getByTestId("execution-mode-panel-local-cli")).toBeVisible();
  await expect(page.getByTestId("cli-agent-card-cursor-agent")).toBeVisible({ timeout: 10_000 });
  await page.getByTestId("cli-agent-select-cursor-agent").click();
  await page.keyboard.press("Escape");

  await page.getByTestId("agent-instruction-input").fill("Build a revenue model from the current brief.");
  await page.getByTestId("agent-send-instruction").click();
  await expect.poll(() => agentRunRequestBody?.executionBindingId).toBe("cursor_session_canary");
  await expect(page.getByRole("heading", { name: "Revenue Driver Model" })).toBeVisible();
});

test.describe("quantity-rate assumption editor", () => {
  const project = cloneProject(productionVolumeProject);
  const root = project.graph.nodes.find(node => node.id === "production_volume")!;
  const quantity = project.graph.nodes.find(node => node.id === "effective_working_time")!;
  const rate = project.graph.nodes.find(node => node.id === "average_productivity")!;
  root.unit = "USD";
  quantity.name = "Asset count";
  quantity.unit = "count";
  quantity.type = "input";
  delete quantity.formula;
  rate.name = "Cost per asset";
  rate.unit = "USD/item";
  rate.type = "input";
  delete rate.formula;
  project.graph.nodes = [root, quantity, rate];
  project.graph.edges = project.graph.edges.filter(edge => edge.sourceNodeId === root.id);
  project.scenarios = project.scenarios.map(scenario => ({ ...scenario, overrides: [] }));
  test.use({ productionModel: project });

  test("binds quantity and rate in order and saves only the confirmed v2 relationship", { tag: "@chromium" },
    async ({ page, request, productionWorkspace }, testInfo) => {
      test.skip(testInfo.project.name !== "chromium", "Relationship editor persistence is verified in Chromium.");
      await selectNodeInInspector(page, root.id);
      const assumptions = page.getByRole("region", { name: "Decomposition assumptions" });
      await assumptions.getByRole("button", { name: "Add assumption" }).click();
      await assumptions.getByLabel("Relationship type").selectOption("quantity_rate");
      const quantityControl = assumptions.getByLabel("Quantity KPI (count)");
      const rateControl = assumptions.getByLabel("Rate KPI (per item)");
      const quantityValue = JSON.stringify([quantity.id, quantity.unit]);
      const rateValue = JSON.stringify([rate.id, rate.unit]);
      const statement = "Multiply the number of assets by the cost per asset.";
      const confirmation = assumptions.getByLabel("I confirm this relationship");
      const save = assumptions.getByRole("button", { name: "Record assumption" });
      await quantityControl.selectOption(rateValue);
      await rateControl.selectOption(quantityValue);
      await assumptions.getByRole("textbox", { name: "Relationship", exact: true }).fill(statement);
      await assumptions.getByLabel("When would the conclusion change?").fill("The assets use different unit costs.");
      await confirmation.check();
      await save.click();
      await expect(assumptions.getByRole("alert")).toHaveText("Choose a quantity and a rate that multiply to the output unit without conversion.");
      await quantityControl.selectOption("");
      await rateControl.selectOption(rateValue);
      await quantityControl.selectOption(quantityValue);
      await expect(confirmation).not.toBeChecked();
      await save.click();
      await expect(assumptions.getByRole("alert")).toContainText("Confirm the relationship");
      await confirmation.check();
      await save.click();
      await expect(assumptions.getByText(statement, { exact: true })).toBeVisible();

      await page.getByTestId("back-to-project-workspace").click();
      await expect(page.getByTestId(`project-vdt-card-${productionWorkspace.vdtId}`)).toBeVisible();
      const response = await request.get(`/api/vdt/vdts/${productionWorkspace.vdtId}`);
      expect(response.ok()).toBeTruthy();
      const result = await response.json() as { activeProject: VdtProject };
      const saved = result.activeProject.graph.nodes.find(node => node.id === root.id)!;
      expect(saved.formula).toBe(root.formula);
      expect(readDecompositionAssumptions(saved)).toMatchObject([{
        statement, evidence: { kind: "user_confirmed", quote: statement },
        relationship: { kind: "quantity_rate", operandNodeIds: [quantity.id, rate.id], operandUnits: ["count", "USD/item"], unit: "USD" }
      }]);
      expect(saved.assumptions?.[0]).toContain("Decomposition relationship v2: ");
    });
});

test.describe("visual formula editor", () => {
  test("drag-and-drop build and reorder updates persisted formula", { tag: "@chromium" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Formula editor DnD runs on desktop viewport.");

    const nodeId = "production_volume";
    const baselineFormula = "effective_working_time * average_productivity";

    await selectNodeInInspector(page, nodeId);
    await expect(page.getByTestId("formula-editor")).toBeVisible();
    await expect(page.getByTestId("formula-insert-indicator")).toHaveCount(1);

    const formulaRow = page.getByTestId("formula-token-row");
    await expect(formulaRow.getByText("Effective Working Time", { exact: true })).toBeVisible();
    await expect(formulaRow.getByText("Average Productivity", { exact: true })).toBeVisible();
    await expect(formulaRow.getByText("effective_working_time")).toHaveCount(0);
    await expect(formulaRow.getByText("average_productivity")).toHaveCount(0);

    await expect(page.getByTestId("formula-palette-node-calendar_time")).toHaveCount(0);

    await expect.poll(async () => readPersistedNodeFormula(page, nodeId)).toBe(baselineFormula);

    await dragFormulaTokenReorder(page, 2, 0);

    await expect
      .poll(async () => {
        const formula = await readPersistedNodeFormula(page, nodeId);
        return typeof formula === "string" && formula !== baselineFormula;
      }, { timeout: 15_000 })
      .toBe(true);

    const formulaAfterDnD = await readPersistedNodeFormula(page, nodeId);
    expect(formulaAfterDnD).toContain("average_productivity");
    expect(formulaAfterDnD).toContain("effective_working_time");
    expect(formulaAfterDnD).toContain("*");
    await expect(formulaRow.locator('[data-testid^="formula-token-drag-handle-"]')).toHaveCount(3);

    const graphStillValid = await page.getByRole("status", { name: "Model graph valid" }).isVisible();
    if (graphStillValid) {
      await page.getByRole("tab", { name: "warnings" }).click();
      await expect(page.getByText("No formula errors for this node.")).toBeVisible();

      const rootNode = reactFlowNode(page, nodeId);
      await expect(rootNode.getByTestId("node-main-scenario-value")).toBeVisible();
      await expect(rootNode.getByTestId("node-main-scenario-value")).not.toContainText("NaN");
      await expect(rootNode.getByTestId("node-main-scenario-value")).not.toContainText("Infinity");
    }
  });

  test("remove token restores node in palette and updates persisted formula", { tag: "@chromium" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Formula remove-token runs on desktop viewport.");

    const nodeId = "effective_working_time";
    const baselineFormula = "calendar_time - planned_downtime - unplanned_downtime";

    await selectNodeInInspector(page, nodeId);
    await expect(page.getByTestId("formula-editor")).toBeVisible();
    await expect.poll(async () => readPersistedNodeFormula(page, nodeId)).toBe(baselineFormula);

    const formulaRow = page.getByTestId("formula-token-row");
    await expect(formulaRow.getByText("Planned Downtime", { exact: true })).toBeVisible();
    await expect(page.getByTestId("formula-palette-node-planned_downtime")).toHaveCount(0);

    await page.getByRole("button", { name: "Remove Planned Downtime" }).click();

    await expect(formulaRow.getByText("Planned Downtime", { exact: true })).toHaveCount(0);
    await expect(page.getByTestId("formula-palette-node-planned_downtime")).toBeVisible();
    await expect(page.getByTestId("formula-palette-node-planned_downtime")).toContainText("Planned Downtime");

    await expect
      .poll(async () => {
        const formula = await readPersistedNodeFormula(page, nodeId);
        return typeof formula === "string" && !/\bplanned_downtime\b/.test(formula);
      })
      .toBe(true);

    const formulaAfterRemove = await readPersistedNodeFormula(page, nodeId);
    expect(formulaAfterRemove).toContain("calendar_time");
    expect(formulaAfterRemove).toContain("unplanned_downtime");
  });

  test("hides formula editor on input nodes", { tag: "@chromium" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Formula editor input gating runs on desktop viewport.");

    await selectNodeInInspector(page, "calendar_time");
    await expect(page.getByTestId("formula-editor")).toHaveCount(0);
  });

  test("shows inline error for invalid edit-as-text formula", { tag: "@chromium" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Formula inline error runs on desktop viewport.");

    await selectNodeInInspector(page, "production_volume");
    await expect(page.getByTestId("formula-editor")).toBeVisible();

    await page.getByTestId("formula-edit-as-text").click();
    await page.getByTestId("formula-editor").locator("textarea").fill("(");

    const errorBanner = page.getByTestId("formula-editor-error");
    await expect(errorBanner).toBeVisible();
    await expect(errorBanner).toContainText(/cannot be parsed|Missing closing parenthesis/i);
  });

  test("clicking empty drop zone space does not insert operators", { tag: "@chromium" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Formula empty-space click runs on desktop viewport.");

    const nodeId = "production_volume";
    const baselineFormula = "effective_working_time * average_productivity";

    await selectNodeInInspector(page, nodeId);
    await expect(page.getByTestId("formula-editor")).toBeVisible();
    await expect.poll(async () => readPersistedNodeFormula(page, nodeId)).toBe(baselineFormula);

    const dropZone = page.getByTestId("formula-editor-drop-zone");
    const box = await dropZone.boundingBox();
    expect(box).not.toBeNull();

    await page.mouse.click(box!.x + box!.width - 8, box!.y + box!.height - 8);

    await expect.poll(async () => readPersistedNodeFormula(page, nodeId)).toBe(baselineFormula);
    await expect(page.getByTestId("formula-toolbar-plus")).toHaveCount(1);
    await expect(dropZone.getByText("+", { exact: true })).toHaveCount(0);
  });

  test("remove operator token updates persisted formula", { tag: "@chromium" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Formula operator remove runs on desktop viewport.");

    const nodeId = "production_volume";
    const baselineFormula = "effective_working_time * average_productivity";

    await selectNodeInInspector(page, nodeId);
    await expect(page.getByTestId("formula-editor")).toBeVisible();
    await expect.poll(async () => readPersistedNodeFormula(page, nodeId)).toBe(baselineFormula);

    const dropZone = page.getByTestId("formula-editor-drop-zone");
    await dropZone.getByRole("button", { name: "Remove * operator" }).click();

    await expect.poll(async () => {
      const formula = await readPersistedNodeFormula(page, nodeId);
      return typeof formula === "string" && !formula.includes("*");
    }).toBe(true);

    const formulaAfterRemove = await readPersistedNodeFormula(page, nodeId);
    expect(formulaAfterRemove).toContain("effective_working_time");
    expect(formulaAfterRemove).toContain("average_productivity");
    await expect(dropZone.getByRole("button", { name: "Remove * operator" })).toHaveCount(0);
  });

  test("shows insert indicator while dragging palette nodes into formula", { tag: "@chromium" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Formula insert indicator runs on desktop viewport.");

    const nodeId = "effective_working_time";
    await selectNodeInInspector(page, nodeId);
    await expect(page.getByTestId("formula-editor")).toBeVisible();

    const dropZone = page.getByTestId("formula-editor-drop-zone");
    await dropZone.getByRole("button", { name: "Remove Planned Downtime" }).click();
    await expect(page.getByTestId("formula-palette-drag-handle-planned_downtime")).toBeVisible();

    const handle = page.getByTestId("formula-palette-drag-handle-planned_downtime");
    await expect(handle).toBeVisible();

    const handleBox = await handle.boundingBox();
    const dropBox = await dropZone.boundingBox();
    expect(handleBox).not.toBeNull();
    expect(dropBox).not.toBeNull();

    const startX = handleBox!.x + handleBox!.width / 2;
    const startY = handleBox!.y + handleBox!.height / 2;
    const endX = dropBox!.x + dropBox!.width / 2;
    const endY = dropBox!.y + dropBox!.height / 2;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(endX, endY, { steps: 12 });
    await expect
      .poll(async () => page.getByTestId("formula-insert-indicator").count(), { timeout: 5_000 })
      .toBeGreaterThan(0);
    await page.mouse.up();
    await expect(page.getByTestId("formula-insert-indicator")).toHaveCount(1);
  });

  test("shows min max and comma toolbar buttons on calculated nodes", { tag: "@chromium" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Formula min/max toolbar runs on desktop viewport.");

    await selectNodeInInspector(page, "production_volume");
    await expect(page.getByTestId("formula-editor")).toBeVisible();
    await expect(page.getByTestId("formula-toolbar-min")).toBeVisible();
    await expect(page.getByTestId("formula-toolbar-max")).toBeVisible();
    await expect(page.getByTestId("formula-toolbar-comma")).toBeVisible();
  });

  test("insert min via toolbar on cleared formula shows function chip", { tag: "@chromium" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Formula min toolbar insert runs on desktop viewport.");

    const nodeId = "production_volume";

    await selectNodeInInspector(page, nodeId);
    await expect(page.getByTestId("formula-editor")).toBeVisible();
    await clearFormulaTokens(page);

    await page.getByTestId("formula-toolbar-min").click();
    await expect(page.getByTestId("formula-function-min")).toBeVisible();

    await expect.poll(async () => readPersistedNodeFormula(page, nodeId)).toMatch(/^min\(\)$/);
  });

  test("insert min function via toolbar and persist formula", { tag: "@chromium" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Formula min persist runs on desktop viewport.");

    const nodeId = "production_volume";

    await selectNodeInInspector(page, nodeId);
    await expect(page.getByTestId("formula-editor")).toBeVisible();
    await clearFormulaTokens(page);

    await page.getByTestId("formula-toolbar-min").click();
    await expect(page.getByTestId("formula-function-min")).toBeVisible();
    await expect.poll(async () => readPersistedNodeFormula(page, nodeId)).toMatch(/^min\(\)$/);

    await dragFormulaPaletteNodeIntoFormula(page, "effective_working_time");
    await expect.poll(async () => readPersistedNodeFormula(page, nodeId), { timeout: 15_000 }).toMatch(
      /^min\(effective_working_time\)$/
    );

    await page.getByTestId("formula-toolbar-comma").click();
    await dragFormulaPaletteNodeIntoFormula(page, "average_productivity");

    await expect
      .poll(async () => readPersistedNodeFormula(page, nodeId))
      .toMatch(/^min\(effective_working_time,\s*average_productivity\)$/);

    const formulaRow = page.getByTestId("formula-token-row");
    await expect(page.getByTestId("formula-function-min")).toBeVisible();
    await expect(formulaRow.getByTestId("formula-function-min")).toHaveCount(1);
    await expect(formulaRow.getByText("min", { exact: true })).toHaveCount(1);
    await expect(page.getByTestId("formula-operator-comma")).toBeVisible();
    await expect(page.getByTestId("formula-palette-node-effective_working_time")).toHaveCount(0);
    await expect(page.getByTestId("formula-palette-node-average_productivity")).toHaveCount(0);

    const graphStillValid = await page.getByRole("status", { name: "Model graph valid" }).isVisible();
    if (graphStillValid) {
      const rootNode = reactFlowNode(page, nodeId);
      await expect(rootNode.getByTestId("node-main-scenario-value")).toBeVisible();
      await expect(rootNode.getByTestId("node-main-scenario-value")).not.toContainText("NaN");
      await expect(rootNode.getByTestId("node-main-scenario-value")).not.toContainText("Infinity");
    }
  });

  test("caret slot plus toolbar inserts operator at explicit position", { tag: "@chromium" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Formula caret toolbar insert runs on desktop viewport.");

    const nodeId = "production_volume";
    const baselineFormula = "effective_working_time * average_productivity";

    await selectNodeInInspector(page, nodeId);
    await expect(page.getByTestId("formula-editor")).toBeVisible();
    await expect.poll(async () => readPersistedNodeFormula(page, nodeId)).toBe(baselineFormula);
    await expect(page.getByTestId("formula-insert-indicator")).toHaveCount(1);

    await clickFormulaInsertSlot(page, 1);
    await page.getByTestId("formula-toolbar-multiply").click();

    await expect
      .poll(async () => readPersistedNodeFormula(page, nodeId))
      .toBe("effective_working_time * * average_productivity");
  });

  test("palette click inserts reference at explicit caret between tokens", { tag: "@chromium" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Formula palette click insert runs on desktop viewport.");

    const nodeId = "effective_working_time";
    const baselineFormula = "calendar_time - planned_downtime - unplanned_downtime";

    await selectNodeInInspector(page, nodeId);
    await expect(page.getByTestId("formula-editor")).toBeVisible();
    await expect.poll(async () => readPersistedNodeFormula(page, nodeId)).toBe(baselineFormula);

    await page.getByRole("button", { name: "Remove Planned Downtime" }).click();
    await expect(page.getByTestId("formula-palette-insert-planned_downtime")).toBeVisible();

    await clickFormulaInsertSlot(page, 1);
    await clickFormulaPaletteInsert(page, "planned_downtime");

    await expect
      .poll(async () => readPersistedNodeFormula(page, nodeId))
      .toBe("calendar_time planned_downtime - -unplanned_downtime");
  });

  test("min with default caret inserts toolbar operator after closing paren", { tag: "@chromium" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Formula min operator placement runs on desktop viewport.");

    const nodeId = "production_volume";

    await selectNodeInInspector(page, nodeId);
    await expect(page.getByTestId("formula-editor")).toBeVisible();
    await clearFormulaTokens(page);

    await page.getByTestId("formula-toolbar-min").click();
    await expect.poll(async () => readPersistedNodeFormula(page, nodeId)).toMatch(/^min\(\)$/);
    await expect(page.getByTestId("formula-insert-indicator")).toHaveCount(1);

    await page.getByTestId("formula-toolbar-multiply").click();

    await expect.poll(async () => readPersistedNodeFormula(page, nodeId)).toMatch(/^min\(\)\s*\*$/);
  });

  test("default caret inserts inside min() while explicit slot zero inserts before min", { tag: "@chromium" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Formula snap vs explicit caret runs on desktop viewport.");

    const nodeId = "production_volume";

    await selectNodeInInspector(page, nodeId);
    await expect(page.getByTestId("formula-editor")).toBeVisible();
    await clearFormulaTokens(page);

    await page.getByTestId("formula-toolbar-min").click();
    await expect.poll(async () => readPersistedNodeFormula(page, nodeId)).toMatch(/^min\(\)$/);
    await expect(page.getByTestId("formula-insert-indicator")).toHaveCount(1);

    await page.getByTestId("formula-toolbar-add-number").click();
    await expect.poll(async () => readPersistedNodeFormula(page, nodeId)).toMatch(/^min\(0\)$/);

    await clearFormulaTokens(page);

    await page.getByTestId("formula-toolbar-min").click();
    await expect.poll(async () => readPersistedNodeFormula(page, nodeId)).toMatch(/^min\(\)$/);

    await clickFormulaInsertSlot(page, 0);
    await page.getByTestId("formula-toolbar-add-number").click();

    await expect.poll(async () => readPersistedNodeFormula(page, nodeId)).toMatch(/^0 min\(\)$/);
  });

  test("wrapped row slot plus toolbar preserves insert order", { tag: "@chromium" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Formula wrapped-row insert runs on desktop viewport.");

    const nodeId = "effective_working_time";
    const baselineFormula = "calendar_time - planned_downtime - unplanned_downtime";

    await page.setViewportSize({ width: 400, height: 800 });
    await selectNodeInInspector(page, nodeId);
    await expect(page.getByTestId("formula-editor")).toBeVisible();
    await expect.poll(async () => readPersistedNodeFormula(page, nodeId)).toBe(baselineFormula);

    const wrappedSlotIndex = await findWrappedRowSlotIndex(page);
    expect(wrappedSlotIndex).not.toBeNull();

    await clickFormulaInsertSlot(page, wrappedSlotIndex!);
    await page.getByTestId("formula-toolbar-multiply").click();

    const formulaAfterInsert = await readPersistedNodeFormula(page, nodeId);
    expect(typeof formulaAfterInsert).toBe("string");
    expect(formulaAfterInsert).toContain("calendar_time");
    expect(formulaAfterInsert).toContain("planned_downtime");
    expect(formulaAfterInsert).toContain("unplanned_downtime");
    expect(formulaAfterInsert).toContain("*");

    const starCount = (formulaAfterInsert as string).split("*").length - 1;
    expect(starCount).toBe(1);

    const tokens = (formulaAfterInsert as string).trim().split(/\s+/);
    const starIndex = tokens.indexOf("*");
    expect(starIndex).toBe(wrappedSlotIndex);
  });
});
