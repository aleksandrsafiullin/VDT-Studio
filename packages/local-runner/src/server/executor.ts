import { assertLocalHttpTarget, LocalHttpRouteError, type ResolveOwnedLocalHttpRoute } from "@vdt-studio/model-bridge";
import { localHttpFetch } from "./local-http-admission";
import { CHAT_STARTER_INSTRUCTION, KPI_SUGGESTION_LIMITS, SMART_KPI_INSTRUCTION } from "@vdt-studio/vdt-core";
import { execFile, spawn as nodeSpawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from "node:child_process";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  assertArgsSafe,
  extractBoundedJson,
  FAST_LOCAL_REASONING,
  getSubscriptionCliAdapter,
  verifyDirectClaudeSubscription,
  getRegisteredJsonSchema,
  getStrictResponseJsonSchema,
  isVdtSchemaId,
  normalizeRegisteredSchemaOutput,
  parseLocalModelReasoningCapabilities,
  resolveLocalReasoning,
  validateRegisteredSchemaDetailed,
  validateRegisteredSchema,
  type ExecFileProbe,
  type VdtSchemaId
} from "@vdt-studio/model-bridge";
import type { BackendManifest, CompletionRequest } from "../cli/types";
import { cursorLaunchTarget, isWindowsCursorPayload, detectSubscriptionCli, selectCodexExecutable, selectWindowsClaudeExecutable, windowsCursorLaunchIssueMessage } from "@vdt-studio/model-bridge/local-runtime";
import { executeChatStarters, executeSmartSuggestion, readLocalSmartReasoningCapabilities } from "./smart-suggestions";
import { executeHarnessCompletion } from "./harness-completion";
import { probeHarnessModels } from "@vdt-studio/model-bridge/local-runtime";

const advisoryStub = Object.freeze({
  assumptions: [] as string[],
  questionsForUser: [] as string[],
  warnings: [] as Record<string, unknown>[]
});

const mockNode = Object.freeze({
  id: "root",
  name: "Root KPI",
  description: "Mock root KPI.",
  type: "root_kpi",
  unit: "units",
  aiConfidence: 0.9,
  aiRationale: "Mock schema-valid node.",
  controllability: "medium",
  materiality: "high"
});

const MOCK_STUB_OUTPUT: Record<VdtSchemaId, Record<string, unknown>> = {
  "connection-test-v1": { ok: true },
  "suggest-incoming-kpis-v1": { status: "empty", rationale: "No applicable proposal in this deterministic fixture.", limitations: [], groups: [] },
  "orchestrator-first-response-v1": {
    assistantMessage: "I will use the visible brief as the source of truth and start by checking the requested VDT scope.",
    nextAction: "continue_building",
    questions: [],
    publicStatus: {
      phase: "planning_model",
      message: "Planning the VDT from your request.",
      progress: { completed: 1, total: 3 }
    }
  },
  "agent-decision-v1": {
    type: "call_tool",
    toolName: "skill.search",
    args: {
      rootKpi: "Ore haulage",
      industry: "Mining",
      maxSkills: 3
    },
    statusMessage: "Searching for the most relevant VDT skill."
  },
  "agent-decision-v2": {
    type: "call_tools",
    calls: [
      { toolName: "skill.search", args: { rootKpi: "Ore haulage", industry: "Mining", maxSkills: 3 } },
      { toolName: "project.get_subtree", args: { nodeId: "root", maxDepth: 2 } }
    ],
    statusMessage: "Inspecting the most relevant VDT context."
  },
  "agent-plan-v1": {
    buildIntent: {
      rootKpi: "Ore haulage",
      industry: "",
      businessContext: "I have 5 trucks\nAverage distance 2.7 km\nAverage load speed - 7 km/h\nAverage empty speed - 11 km/h",
      unit: "tonnes/year",
      timePeriod: "year",
      goal: ""
    },
    selectedSkillIds: ["mining.haulage_truck_cycle"],
    skillRationale: "Mock planning response for a truck haulage request.",
    extractedInputs: [
      { id: "number_of_trucks", label: "Number of trucks", value: 5, unit: "trucks", sourceText: "I have 5 trucks" },
      { id: "haul_distance_km", label: "Average haul distance", value: 2.7, unit: "km", sourceText: "Average distance 2.7 km" },
      { id: "loaded_speed_kmh", label: "Average loaded speed", value: 7, unit: "km/h", sourceText: "Average load speed - 7 km/h" },
      { id: "empty_speed_kmh", label: "Average empty speed", value: 11, unit: "km/h", sourceText: "Average empty speed - 11 km/h" }
    ],
    missingInputs: [
      {
        id: "payload_per_trip_t",
        question: "What is the average payload per truck trip in tonnes?",
        reason: "Truck haulage tonnes require payload per trip.",
        required: true
      },
      {
        id: "operating_hours",
        question: "How many operating hours should the yearly period assume?",
        reason: "Trips per truck require available operating time.",
        required: true
      }
    ],
    driverPlan: [
      {
        id: "number_of_trucks",
        parentNodeId: "root",
        name: "Number of trucks",
        type: "input",
        unit: "1",
        relation: "multiplicative_driver",
        formula: "",
        description: "Available truck fleet size.",
        value: 5,
        assumptions: []
      },
      {
        id: "trips_per_truck",
        parentNodeId: "root",
        name: "Trips per truck",
        type: "calculated",
        unit: "trips/year",
        relation: "multiplicative_driver",
        formula: "operating_hours / ((haul_distance_km / loaded_speed_kmh) + (haul_distance_km / empty_speed_kmh))",
        description: "Trips each truck can complete from cycle time and annual operating hours.",
        value: "",
        assumptions: []
      },
      {
        id: "payload_per_trip_t",
        parentNodeId: "root",
        name: "Payload per trip",
        type: "input",
        unit: "tonnes/trip",
        relation: "multiplicative_driver",
        formula: "",
        description: "Average tonnes moved per loaded trip.",
        value: "",
        assumptions: []
      },
      {
        id: "operating_hours",
        parentNodeId: "trips_per_truck",
        name: "Operating hours",
        type: "input",
        unit: "hours/year",
        relation: "formula_dependency",
        formula: "",
        description: "Available truck operating hours during the year.",
        value: "",
        assumptions: []
      },
      {
        id: "haul_distance_km",
        parentNodeId: "trips_per_truck",
        name: "Average haul distance",
        type: "input",
        unit: "km/trip",
        relation: "divisive_driver",
        formula: "",
        description: "Average one-way loaded haul distance.",
        value: 2.7,
        assumptions: []
      },
      {
        id: "loaded_speed_kmh",
        parentNodeId: "trips_per_truck",
        name: "Average loaded speed",
        type: "input",
        unit: "km/h",
        relation: "positive_driver",
        formula: "",
        description: "Average speed while loaded.",
        value: 7,
        assumptions: []
      },
      {
        id: "empty_speed_kmh",
        parentNodeId: "trips_per_truck",
        name: "Average empty speed",
        type: "input",
        unit: "km/h",
        relation: "positive_driver",
        formula: "",
        description: "Average return speed while empty.",
        value: 11,
        assumptions: []
      }
    ],
    rootFormula: "number_of_trucks * trips_per_truck * payload_per_trip_t",
    ...advisoryStub,
    confidence: 0.5
  },
  "data-agent-decision-v1": {
    type: "tool_call",
    toolName: "table.profile",
    rationale: "Profile the detected table before proposing semantic roles.",
    input: {}
  },
  "analyze-raw-dataset-v1": {
    datasetId: "mock_dataset",
    summary: {
      rowCount: 2,
      tableCount: 1,
      likelyDatasetKind: "operational records",
      confidence: 0.75,
      description: "Mock raw dataset analysis."
    },
    columns: [
      {
        tableId: "table_1",
        columnName: "Minutes",
        physicalType: "number",
        logicalType: "duration",
        semanticRole: "duration",
        unit: "minute",
        confidence: 0.86,
        evidence: [
          {
            type: "column_name",
            message: "Column name suggests minutes.",
            strength: "strong"
          }
        ],
        profileRef: "table_1.minutes"
      }
    ],
    metricCandidates: [
      {
        id: "metric_total_minutes",
        name: "Total Minutes",
        description: "Sum of imported minutes.",
        sourceTableId: "table_1",
        sourceColumns: ["Minutes"],
        aggregation: "sum",
        unit: "minute",
        confidence: 0.86,
        evidence: [
          {
            type: "value_pattern",
            message: "Values parse as numbers.",
            strength: "strong"
          }
        ],
        limitations: []
      }
    ],
    assumptions: ["Minutes are treated as duration."],
    questionsForUser: ["Confirm the duration unit."],
    warnings: []
  },
  "review-dataset-proposal-v1": {
    datasetId: "mock_dataset",
    summary: {
      rowCount: 2,
      tableCount: 1,
      likelyDatasetKind: "operational records",
      confidence: 0.75,
      description: "Mock reviewed dataset proposal."
    },
    columns: [],
    metricCandidates: [],
    assumptions: [],
    questionsForUser: [],
    warnings: []
  },
  // A finite synthetic constant satisfies the model contract. This stub tests
  // transport/schema behavior and makes no claim to derive a business model.
  "generate-tree-v1": { projectTitle: "Mock tree", rootNodeId: "root", nodes: [{ ...mockNode, formula: "0" }], edges: [], ...advisoryStub },
  "deepen-node-v2": { schemaVersion: "deepen_node.v2", targetNodeId: "node-1", targetFormula: "child_a", retainedNodeIds: [], nodes: [{ ...mockNode, id: "child_a", name: "Child A" }], edges: [], ...advisoryStub },
  "deepen-node-v1": { targetNodeId: "node-1", nodes: [{ ...mockNode, id: "child_a", name: "Child A" }], edges: [], ...advisoryStub },
  "simplify-branch-v1": { branchRootNodeId: "node-1", nodeRemovals: [], edgeChanges: [], rationale: "Mock", ...advisoryStub },
  "suggest-alternative-v1": { targetNodeId: "node-1", nodes: [{ ...mockNode, id: "alternative_a", name: "Alternative A" }], edges: [], rationale: "Mock", ...advisoryStub },
  "suggest-formula-v1": { nodeId: "node-1", proposedFormula: "1", aiRationale: "Mock", confidence: 0.5, ...advisoryStub },
  "review-model-v1": { findings: [], ...advisoryStub },
  "check-units-v1": { unitFindings: [], ...advisoryStub },
  "identify-missing-drivers-v1": { missingDrivers: [], ...advisoryStub },
  "identify-duplicate-drivers-v1": { duplicateClusters: [], ...advisoryStub },
  "suggest-chat-starters-v1": { prompts: ["Test prompt one?", "Test prompt two?", "Test prompt three?"] },
  "explain-node-v1": { nodeId: "node-1", explanation: "Mock", keyDrivers: [], assumptions: [], questionsForUser: [] },
  "explain-scenario-v1": { scenarioId: "scenario-1", narrative: "Mock", impactHighlights: [], assumptions: [], questionsForUser: [] },
  "generate-executive-summary-v1": { headline: "Mock", keyDrivers: [], risks: [], recommendations: [] }
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mockOutput(schemaId: VdtSchemaId, input: unknown): Record<string, unknown> {
  if (schemaId === "agent-decision-v1" || schemaId === "agent-decision-v2") return mockAgentDecision(input, schemaId);
  if (isRecord(input) && validateRegisteredSchema(schemaId, input)) return input;
  return MOCK_STUB_OUTPUT[schemaId];
}

function mockAgentDecision(input: unknown, schemaId: "agent-decision-v1" | "agent-decision-v2"): Record<string, unknown> {
  const context = isRecord(input) && isRecord(input.data) ? input.data : input;
  const record = isRecord(context) ? context : {};
  const project = isRecord(record.currentProject) ? record.currentProject : undefined;
  const nodes = Array.isArray(project?.nodes) ? project.nodes : [];
  const nodeIds = new Set(nodes.flatMap((node) => isRecord(node) && typeof node.id === "string" ? [node.id] : []));
  const answers = isRecord(record.userAnswers) ? record.userAnswers : {};
  const recentEvents = Array.isArray(record.recentEvents) ? record.recentEvents : [];
  const hasTool = (toolName: string) => recentEvents.some((event) => {
    if (!isRecord(event) || !isRecord(event.metadata)) return false;
    return event.metadata.toolName === toolName;
  });

  if (schemaId === "agent-decision-v2" && !hasTool("skill.search") && !hasTool("skill.read") && !hasTool("skill.compile_recipe")) {
    return {
      type: "call_tools",
      calls: [
        { toolName: "skill.search", args: { rootKpi: "Ore haulage", industry: "Mining", maxSkills: 3 } },
        { toolName: "skill.read", args: { skillId: "mining.haulage_truck_cycle" } },
        { toolName: "skill.compile_recipe", args: { skillId: "mining.haulage_truck_cycle" } }
      ],
      statusMessage: "Finding, reading, and compiling the truck haulage skill."
    };
  }
  if (!hasTool("skill.search")) return { type: "call_tool", toolName: "skill.search", args: { rootKpi: "Ore haulage", industry: "Mining", maxSkills: 3 }, statusMessage: "Searching for the truck haulage skill." };
  if (!hasTool("skill.read")) return { type: "call_tool", toolName: "skill.read", args: { skillId: "mining.haulage_truck_cycle" }, statusMessage: "Reading the truck haulage skill." };
  if (!hasTool("skill.compile_recipe")) return { type: "call_tool", toolName: "skill.compile_recipe", args: { skillId: "mining.haulage_truck_cycle" }, statusMessage: "Compiling the truck haulage recipe." };
  if (answers.payload_per_trip_t === undefined || answers.operating_hours === undefined) {
    return {
      type: "ask_user",
      statusMessage: "Payload and operating hours are needed to calculate annual hauled tonnes.",
      questions: [
        { id: "payload_per_trip_t", question: "What is the average payload per truck trip in tonnes?", reason: "Annual hauled tonnes require payload per completed trip.", required: true, expectedAnswerType: "number" },
        { id: "operating_hours", question: "How many operating hours per year should the model use?", reason: "Trips per truck require an operating-hours base.", required: true, expectedAnswerType: "number" }
      ]
    };
  }
  if (!project || nodeIds.size === 0) return { type: "call_tool", toolName: "vdt.create_draft", args: { projectTitle: "Ore haulage Driver Model", rootKpi: "Ore haulage", unit: "tonnes/year", timePeriod: "year", industry: "Mining" }, statusMessage: "Creating the hauled-tonnes root." };
  const payload = parseMockNumber(answers.payload_per_trip_t) ?? 40;
  const operatingHours = parseMockNumber(answers.operating_hours) ?? 4000;
  const add = (nodeId: string, name: string, parentNodeId: string, extra: Record<string, unknown>) => ({ type: "call_tool", toolName: "vdt.add_driver", args: { parentNodeId, nodeId, name, ...extra }, statusMessage: `Adding ${name}.` });
  if (schemaId === "agent-decision-v2" && [
    "number_of_trucks",
    "trips_per_truck",
    "payload_per_trip_t",
    "operating_hours",
    "cycle_time_h",
    "loaded_travel_time_h",
    "empty_return_time_h",
    "haul_distance_km",
    "loaded_speed_kmh",
    "empty_speed_kmh"
  ].every((nodeId) => !nodeIds.has(nodeId))) {
    return {
      type: "call_tools",
      calls: [
        {
          toolName: "vdt.add_drivers_batch",
          args: {
            drivers: [
              { parentNodeId: "ore_haulage", nodeId: "number_of_trucks", name: "Number of trucks", type: "input", unit: "1", relation: "multiplicative_driver", baselineValue: 5 },
              { parentNodeId: "ore_haulage", nodeId: "trips_per_truck", name: "Trips per truck", type: "calculated", unit: "trips/year", relation: "multiplicative_driver" },
              { parentNodeId: "ore_haulage", nodeId: "payload_per_trip_t", name: "Payload per trip", type: "input", unit: "tonnes/trip", relation: "multiplicative_driver", baselineValue: payload }
            ],
            parentFormula: "number_of_trucks * trips_per_truck * payload_per_trip_t"
          }
        },
        {
          toolName: "vdt.add_drivers_batch",
          args: {
            drivers: [
              { parentNodeId: "trips_per_truck", nodeId: "operating_hours", name: "Operating hours", type: "input", unit: "h/year", relation: "formula_dependency", baselineValue: operatingHours },
              { parentNodeId: "trips_per_truck", nodeId: "cycle_time_h", name: "Cycle time", type: "calculated", unit: "h/trip", relation: "divisive_driver" }
            ],
            parentFormula: "operating_hours / cycle_time_h"
          }
        },
        {
          toolName: "vdt.add_drivers_batch",
          args: {
            drivers: [
              { parentNodeId: "cycle_time_h", nodeId: "loaded_travel_time_h", name: "Loaded travel time", type: "calculated", unit: "h/trip", relation: "additive_component" },
              { parentNodeId: "cycle_time_h", nodeId: "empty_return_time_h", name: "Empty return time", type: "calculated", unit: "h/trip", relation: "additive_component" }
            ],
            parentFormula: "loaded_travel_time_h + empty_return_time_h"
          }
        },
        {
          toolName: "vdt.add_drivers_batch",
          args: {
            drivers: [
              { parentNodeId: "loaded_travel_time_h", nodeId: "haul_distance_km", name: "Average haul distance", type: "input", unit: "km/trip", relation: "formula_dependency", baselineValue: 2.7 },
              { parentNodeId: "loaded_travel_time_h", nodeId: "loaded_speed_kmh", name: "Average loaded speed", type: "input", unit: "km/h", relation: "formula_dependency", baselineValue: 7 }
            ],
            parentFormula: "haul_distance_km / loaded_speed_kmh"
          }
        },
        {
          toolName: "vdt.add_driver",
          args: { parentNodeId: "empty_return_time_h", nodeId: "empty_speed_kmh", name: "Average empty speed", type: "input", unit: "km/h", relation: "formula_dependency", baselineValue: 11 }
        },
        {
          toolName: "vdt.set_formula",
          args: { nodeId: "empty_return_time_h", formula: "haul_distance_km / empty_speed_kmh" }
        }
      ],
      statusMessage: "Building the complete truck-cycle tree and its formulas."
    };
  }
  if (!nodeIds.has("number_of_trucks")) return add("number_of_trucks", "Number of trucks", "ore_haulage", { type: "input", unit: "1", relation: "multiplicative_driver", baselineValue: 5 });
  if (!nodeIds.has("trips_per_truck")) return add("trips_per_truck", "Trips per truck", "ore_haulage", { type: "calculated", unit: "trips/year", relation: "multiplicative_driver", formula: "operating_hours / cycle_time_h" });
  if (!nodeIds.has("payload_per_trip_t")) return add("payload_per_trip_t", "Payload per trip", "ore_haulage", { type: "input", unit: "tonnes/trip", relation: "multiplicative_driver", baselineValue: payload });
  if (!nodeIds.has("operating_hours")) return add("operating_hours", "Operating hours", "trips_per_truck", { type: "input", unit: "h/year", relation: "formula_dependency", baselineValue: operatingHours });
  if (!nodeIds.has("cycle_time_h")) return add("cycle_time_h", "Cycle time", "trips_per_truck", { type: "calculated", unit: "h/trip", relation: "divisive_driver", formula: "loaded_travel_time_h + empty_return_time_h" });
  if (!nodeIds.has("loaded_travel_time_h")) return add("loaded_travel_time_h", "Loaded travel time", "cycle_time_h", { type: "calculated", unit: "h/trip", relation: "additive_component", formula: "haul_distance_km / loaded_speed_kmh" });
  if (!nodeIds.has("empty_return_time_h")) return add("empty_return_time_h", "Empty return time", "cycle_time_h", { type: "calculated", unit: "h/trip", relation: "additive_component", formula: "haul_distance_km / empty_speed_kmh" });
  if (!nodeIds.has("haul_distance_km")) return add("haul_distance_km", "Average haul distance", "loaded_travel_time_h", { type: "input", unit: "km/trip", relation: "formula_dependency", baselineValue: 2.7 });
  if (!nodeIds.has("loaded_speed_kmh")) return add("loaded_speed_kmh", "Average loaded speed", "loaded_travel_time_h", { type: "input", unit: "km/h", relation: "formula_dependency", baselineValue: 7 });
  if (!nodeIds.has("empty_speed_kmh")) return add("empty_speed_kmh", "Average empty speed", "empty_return_time_h", { type: "input", unit: "km/h", relation: "formula_dependency", baselineValue: 11 });
  const root = nodes.find((node) => isRecord(node) && node.id === "ore_haulage");
  if (!isRecord(root) || typeof root.formula !== "string" || !root.formula) return { type: "call_tool", toolName: "vdt.set_formula", args: { nodeId: "ore_haulage", formula: "number_of_trucks * trips_per_truck * payload_per_trip_t" }, statusMessage: "Setting the hauled-tonnes formula." };
  if (!hasTool("vdt.calculate")) return { type: "call_tool", toolName: "vdt.calculate", args: {}, statusMessage: "Calculating the graph." };
  return { type: "finish", summary: "Built a valid truck haulage VDT.", nextSuggestedActions: ["Review payload and operating-hours assumptions."] };
}

function parseMockNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  const match = value.replace(",", ".").match(/[-+]?\d+(?:\.\d+)?/);
  if (!match) return undefined;
  const parsed = Number(match[0]);
  return Number.isFinite(parsed) ? parsed : undefined;
}

import {
  AGENT_DECISION_TIMEOUT_FLOOR_MS,
  AGENT_DECISION_TIMEOUT_MAX_MS
} from "../timeout-limits";

export { AGENT_DECISION_TIMEOUT_FLOOR_MS, AGENT_DECISION_TIMEOUT_MAX_MS };

export const EXECUTION_LIMITS = Object.freeze({
  maxPromptBytes: 512 * 1024,
  maxLineBytes: 1024 * 1024,
  maxStdoutBytes: 4 * 1024 * 1024,
  maxStderrBytes: 1024 * 1024,
  maxResultBytes: 1024 * 1024,
  maxRepairExcerptBytes: 16 * 1024,
  repairTimeoutMs: 60_000,
  timeoutMs: AGENT_DECISION_TIMEOUT_MAX_MS,
  killGraceMs: 3_000
});

const ALLOWED_ENV_KEYS = [
  "PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "LC_CTYPE", "NO_COLOR",
  "VDT_FAKE_CURSOR_MODE", "VDT_FAKE_CODEX_MODE", "VDT_FAKE_CLAUDE_MODE"
] as const;

const CODEX_HOME_COPY_FILES = ["auth.json", "installation_id", "models_cache.json"] as const;

export interface ExecutionResult {
  output: unknown;
  rawText?: string;
  outputBytes: number;
  schemaValid: boolean;
  repaired?: boolean;
  repairAttempted?: boolean;
  repairSucceeded?: boolean;
  exitCode?: number;
  executableVersion?: string;
}

export interface ExecutorOptions {
  env?: NodeJS.ProcessEnv;
  tempRoot?: string;
  fetch?: typeof globalThis.fetch;
  requireVerifiedLocalHttp?: boolean;
  resolveOwnedLocalHttpRoute?: ResolveOwnedLocalHttpRoute;
  spawn?: (command: string, args: readonly string[], options: SpawnOptionsWithoutStdio) => ChildProcessWithoutNullStreams;
  resolveExecutable?: (manifest: BackendManifest, env: NodeJS.ProcessEnv) => Promise<string>;
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

function abortError(message = "Completion was cancelled."): Error {
  return Object.assign(new Error(message), { name: "AbortError", code: "CANCELLED" });
}

function isClosedStdinError(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";
  return code === "EPIPE" || code === "ERR_STREAM_DESTROYED";
}

function safeEnvironment(source: NodeJS.ProcessEnv, windowsSubscription = false): NodeJS.ProcessEnv {
  const result: Record<string, string> = {};
  for (const key of ALLOWED_ENV_KEYS) {
    const value = source[key];
    if (value !== undefined) result[key] = value;
  }
  if (windowsSubscription) {
    for (const key of ["USERPROFILE", "SystemRoot", "WINDIR"] as const) {
      if (source[key]) result[key] = source[key];
    }
  }
  result.NO_COLOR = "1";
  return result as NodeJS.ProcessEnv;
}

// Explorer does not normally set HOME. Match the packaged chat worker's
// current Windows profile without inheriting secondary login directories,
// endpoint overrides or API keys. An explicit host fixture stays isolated.
export function subscriptionSource(backendId: string, options: ExecutorOptions): NodeJS.ProcessEnv {
  if (process.platform !== "win32" || options.env !== undefined || options.resolveExecutable
    || (backendId !== "codex_subscription" && backendId !== "claude_subscription")) {
    return options.env ?? process.env;
  }
  const home = os.homedir();
  if (!/^[a-z]:[\\/]/i.test(home)) {
    throw Object.assign(new Error("A local Windows login profile is required."), { code: "AUTHENTICATION_REQUIRED" });
  }
  return { ...safeEnvironment(process.env, true), HOME: home, USERPROFILE: home };
}

async function resolveExecutorExecutable(manifest: BackendManifest, options: ExecutorOptions): Promise<string> {
  const env = options.env ?? process.env;
  if (options.resolveExecutable) return options.resolveExecutable(manifest, env);
  const cli = manifest.cli;
  if (!cli) throw Object.assign(new Error("Backend has no executable manifest."), { code: "INVALID_MANIFEST" });
  const pathValue = env.PATH ?? "";
  if (manifest.id === "codex_subscription") {
    // Only an explicit host environment restricts discovery to PATH. The
    // desktop default must also consider the same app locations as detection.
    const selected = await selectCodexExecutable(options.env === undefined ? { env } : { path: pathValue, env });
    if (selected) return selected.executable;
    throw Object.assign(new Error("Codex CLI executable was not found on a safe absolute PATH entry."), { code: "BACKEND_NOT_INSTALLED" });
  }
  if (process.platform === "win32" && manifest.id === "claude_subscription") {
    const selected = await selectWindowsClaudeExecutable(options.env === undefined ? {} : { path: pathValue });
    if (selected) return selected.executable;
    throw Object.assign(new Error("The native Claude Code executable was not found."), { code: "BACKEND_NOT_INSTALLED" });
  }
  if (process.platform === "win32" && manifest.id === "cursor_subscription") {
    const selection = await detectSubscriptionCli("cursor-agent", { path: pathValue, versionProbe: async () => ({ stdout: "", stderr: "" }) });
    if (selection.executable && !selection.error) return selection.executable;
    throw Object.assign(new Error(selection.cursorLaunchIssue ? windowsCursorLaunchIssueMessage(selection.cursorLaunchIssue) : selection.error ?? "Cursor CLI was not found on PATH."), { code: "BACKEND_NOT_INSTALLED" });
  }
  for (const alias of cli.executableAliases) {
    if (alias.includes("\0") || path.basename(alias) !== alias || alias === "." || alias === "..") continue;
    for (const directory of pathValue.split(path.delimiter).filter((entry) => path.isAbsolute(entry))) {
      const candidate = path.resolve(directory, alias);
      try {
        const info = await lstat(candidate);
        if (!info.isSymbolicLink() && !info.isFile()) continue;
        const resolved = await realpath(candidate);
        if (!path.isAbsolute(resolved)) continue;
        const resolvedInfo = await lstat(resolved);
        if (!resolvedInfo.isFile()) continue;
        const projectRoot = path.resolve(process.cwd());
        if (resolved === projectRoot || resolved.startsWith(`${projectRoot}${path.sep}`)) continue;
        return resolved;
      } catch {
        // Continue probing reviewed aliases only.
      }
    }
  }
  throw Object.assign(new Error(`${manifest.label} executable was not found as a regular non-symlink file on PATH.`), {
    code: "BACKEND_NOT_INSTALLED"
  });
}

async function normalizeResolvedExecutable(executable: string): Promise<string> {
  if (!path.isAbsolute(executable) || executable.includes("\0")) {
    throw Object.assign(new Error("Resolved executable must be an absolute path without NUL bytes."), { code: "UNSAFE_EXECUTABLE" });
  }
  try {
    return await realpath(executable);
  } catch {
    return executable;
  }
}

function isJavaScriptExecutable(executable: string): boolean {
  return /\.(?:mjs|cjs|js)$/i.test(executable);
}

function isPathInside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === "" || (!!relative && !relative.startsWith("..") && !path.isAbsolute(relative));
}

function shouldLocalizeJavaScriptExecutable(executable: string, options: ExecutorOptions): boolean {
  return options.resolveExecutable !== undefined && isPathInside(process.cwd(), executable);
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

async function copyCodexHomeFile(sourceDir: string, targetDir: string, fileName: string): Promise<void> {
  try {
    const targetPath = path.join(targetDir, fileName);
    await copyFile(path.join(sourceDir, fileName), targetPath);
    await chmod(targetPath, 0o600);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
}

async function prepareEphemeralCodexHome(cwd: string, envSource: NodeJS.ProcessEnv): Promise<string | undefined> {
  const sourceCodexHome = envSource.CODEX_HOME ?? (envSource.HOME ? path.join(envSource.HOME, ".codex") : undefined);
  if (!sourceCodexHome) return undefined;

  const codexHome = path.join(cwd, "codex-home");
  await mkdir(codexHome, { recursive: true, mode: 0o700 });
  await chmod(codexHome, 0o700);
  for (const fileName of CODEX_HOME_COPY_FILES) {
    await copyCodexHomeFile(sourceCodexHome, codexHome, fileName);
  }
  return codexHome;
}

function isEphemeralWorkspaceCertified(manifest: BackendManifest): boolean {
  return (
    manifest.id === "cursor_subscription" &&
    manifest.kind === "subscription_cli" &&
    manifest.safety.ephemeralWorkspaceOnly === true &&
    manifest.safety.trustEphemeralWorkspace === true &&
    manifest.safety.requiresOsSandbox === false
  );
}

function assertManifestSafe(manifest: BackendManifest): void {
  if (manifest.kind !== "subscription_cli" && manifest.kind !== "custom_cli") return;
  if (manifest.cli?.args) {
    assertArgsSafe(manifest.cli.args, {
      allowScopedTrust: manifest.safety.trustEphemeralWorkspace === true
    });
  }
  const { certified, toolsDisabled, requiresOsSandbox } = manifest.safety;
  const ephemeralWorkspaceCertified = isEphemeralWorkspaceCertified(manifest);
  if (!certified || requiresOsSandbox || (!toolsDisabled && !ephemeralWorkspaceCertified)) {
    throw Object.assign(new Error(`${manifest.label} is not certified for isolated execution.`), {
      code: "UNSAFE_CONFIGURATION"
    });
  }
}

function assertLineLimit(value: string): void {
  for (const line of value.split(/\r?\n/)) {
    if (byteLength(line) > EXECUTION_LIMITS.maxLineBytes) {
      throw Object.assign(new Error("Backend output line exceeds the configured limit."), { code: "OUTPUT_LINE_TOO_LARGE" });
    }
  }
}

function truncateForRepair(value: string): string {
  if (byteLength(value) <= EXECUTION_LIMITS.maxRepairExcerptBytes) return value;
  let end = Math.min(value.length, EXECUTION_LIMITS.maxRepairExcerptBytes);
  while (end > 0 && byteLength(value.slice(0, end)) > EXECUTION_LIMITS.maxRepairExcerptBytes) {
    end -= 1;
  }
  return `${value.slice(0, end)}\n[truncated]`;
}

function tailForDiagnostics(value: string, maxBytes = 2_048): string {
  if (!value.trim()) return "";
  let start = Math.max(0, value.length - maxBytes);
  while (start < value.length && byteLength(value.slice(start)) > maxBytes) {
    start += 1;
  }
  return value.slice(start).replace(/\s+/g, " ").trim();
}

function timeoutDiagnostic(stdout: string, stderr: string, timeoutMs: number): string {
  const stdoutBytes = byteLength(stdout);
  const stderrBytes = byteLength(stderr);
  const parts = [`after ${timeoutMs}ms`, `stdout=${stdoutBytes} bytes`, `stderr=${stderrBytes} bytes`];
  const stderrTail = tailForDiagnostics(stderr);
  const stdoutTail = tailForDiagnostics(stdout);
  if (stderrTail) parts.push(`stderrTail=${JSON.stringify(stderrTail)}`);
  if (stdoutTail) parts.push(`stdoutTail=${JSON.stringify(stdoutTail)}`);
  return parts.join("; ");
}

function validationSummary(schemaId: VdtSchemaId, output: unknown): string[] {
  const schema = getRegisteredJsonSchema(schemaId);
  const required = Array.isArray(schema.required) ? schema.required.filter((key): key is string => typeof key === "string") : [];
  const missing = isRecord(output) ? required.filter((key) => !(key in output)) : required;
  const detailed = validateRegisteredSchemaDetailed(schemaId, output).errors;
  return [
    `Output must be one JSON object for schema ${schemaId}.`,
    ...(missing.length > 0 ? [`Missing required keys: ${missing.join(", ")}.`] : []),
    ...detailed.slice(0, 12),
    "Nested values must match the registered VDT runtime schema."
  ];
}

function buildRepairMessages(
  schemaId: VdtSchemaId,
  request: CompletionRequest,
  invalidJson: string,
  parsedOutput: unknown
): Array<{ role: "system" | "user"; content: string }> {
  return [
    {
      role: "system",
      content: [
        "Repair one invalid VDT JSON response.",
        "Return exactly one corrected JSON object.",
        "Do not include markdown fences, commentary, file paths, environment values, credentials, or tokens."
      ].join(" ")
    },
    {
      role: "user",
      content: JSON.stringify({
        taskType: request.taskType,
        schemaId,
        validationErrors: validationSummary(schemaId, parsedOutput),
        invalidJsonExcerpt: truncateForRepair(invalidJson)
      })
    }
  ];
}

function cursorUsesCanonicalDecision(request: CompletionRequest): boolean {
  return request.backendId === "cursor_subscription" && request.taskType === "agent_decision" && request.schemaId === "agent-decision-v2";
}
function cliResponseSchema(request: CompletionRequest) {
  return cursorUsesCanonicalDecision(request) ? getRegisteredJsonSchema(request.schemaId as VdtSchemaId) : getStrictResponseJsonSchema(request.schemaId as VdtSchemaId);
}
function buildSubscriptionPrompt(request: CompletionRequest): string {
  const schemaId = request.schemaId as VdtSchemaId;
  const schemaInstructions = cursorUsesCanonicalDecision(request)
    ? ["Return the canonical decision object shown by outputJsonSchema.",
      "For call_tool use toolName and args as an object; for call_tools use calls as an array of 2-6 {toolName,args} objects.",
      "For ask_user use questions as an array; for finish use summary and nextSuggestedActions.",
      "Use real nested JSON objects and arrays. Do not encode args, calls or questions as strings. Include only fields allowed by the selected type.",
      "Tool names and every argument must match availableTools and their inputJsonSchema. Never batch calls whose arguments depend on an unseen tool result."].join("\n")
    : schemaId === "agent-decision-v1" || schemaId === "agent-decision-v2"
    ? [
        "Agent decision encoding:",
        `- Return the strict fields type, toolName, argsJson, ${schemaId === "agent-decision-v2" ? "callsJson, " : ""}statusMessage, questionsJson, summary, and nextSuggestedActions.`,
        "- For call_tool, set toolName and put the tool arguments in argsJson as a JSON object string.",
        ...(schemaId === "agent-decision-v2" ? [
          "- For call_tools, put 2-6 sequential {toolName,args} objects in callsJson as a JSON array string.",
          "- Never put user.ask or user.request_approval inside call_tools."
        ] : []),
        "- For call_tool, toolName must exactly match one availableTools.name from the input context.",
        "- For ask_user, put the question array in questionsJson as a JSON array string.",
        "- Never call request_user_input, ask_user, or user.ask as a tool; use type ask_user instead.",
        "- Use {} for unused argsJson, [] for unused questionsJson, an empty summary unless finishing, and a non-empty statusMessage."
      ].join("\n")
    : "";
  return [
    `Return only JSON matching approved schema ${request.schemaId} for VDT task ${request.taskType}.`,
    "Do not include markdown fences or commentary.",
    "Do not use tools, run commands, inspect files, edit files, or wait for user input. Answer directly from the provided request.",
    schemaInstructions,
    JSON.stringify({
      schemaId: request.schemaId,
      taskType: request.taskType,
      outputJsonSchema: cliResponseSchema(request),
      input: request.input,
      ...(request.model ? { model: request.model } : {})
    })
  ].join("\n");
}

function buildRepairPrompt(request: CompletionRequest, invalidJson: string, parsedOutput: unknown): string {
  const schemaId = request.schemaId as VdtSchemaId;
  const schemaInstructions = schemaId === "agent-decision-v1" || schemaId === "agent-decision-v2"
    ? [
        `For ${schemaId}, return strict fields type, toolName, argsJson, ${schemaId === "agent-decision-v2" ? "callsJson, " : ""}statusMessage, questionsJson, summary, and nextSuggestedActions.`,
        "Encode tool arguments as an argsJson JSON object string and user questions as a questionsJson JSON array string.",
        ...(schemaId === "agent-decision-v2" ? [
          "Encode call_tools as 2-6 sequential {toolName,args} objects in the callsJson JSON array string.",
          "Never put user.ask or user.request_approval inside call_tools."
        ] : []),
        "For call_tool, toolName must exactly match one availableTools.name from the input context.",
        "Never call request_user_input, ask_user, or user.ask as a tool; use type ask_user instead.",
        "Use {} for unused argsJson, [] for unused questionsJson, and a non-empty statusMessage."
      ].join(" ")
    : "";
  return [
    `Repair JSON for approved schema ${request.schemaId} and VDT task ${request.taskType}.`,
    "Return exactly one corrected JSON object.",
    "Do not include markdown fences, commentary, file paths, environment values, credentials, or tokens.",
    schemaInstructions,
    JSON.stringify({
      taskType: request.taskType,
      schemaId: request.schemaId,
      validationErrors: validationSummary(request.schemaId as VdtSchemaId, parsedOutput),
      invalidJsonExcerpt: truncateForRepair(invalidJson)
    })
  ].join("\n");
}

async function probeExecutableVersion(executable: string, versionArgs: readonly string[]): Promise<string | undefined> {
  const cacheKey = await executableProbeCacheKey(executable, `version:${versionArgs.join("\u0000")}`);
  const cached = executableProbeCache.get(cacheKey);
  if (cached) return cached;
  const probe = probeExecutableVersionUncached(executable, versionArgs);
  executableProbeCache.set(cacheKey, probe);
  return probe;
}

const executableProbeCache = new Map<string, Promise<string | undefined>>();
const executableHelpCache = new Map<string, Promise<boolean>>();

async function executableProbeCacheKey(executable: string, operation: string): Promise<string> {
  try {
    const metadata = await lstat(executable);
    return `${executable}\u0000${metadata.size}\u0000${metadata.mtimeMs}\u0000${operation}`;
  } catch {
    return `${executable}\u0000unknown\u0000${operation}`;
  }
}

async function probeExecutableVersionUncached(
  executable: string,
  versionArgs: readonly string[]
): Promise<string | undefined> {
  try {
    const result = await promisify(execFile)(executable, [...versionArgs], {
      encoding: "utf8",
      timeout: 5_000,
      maxBuffer: 64 * 1024,
      windowsHide: true,
      shell: false
    });
    const combined = `${result.stdout}\n${result.stderr}`.trim();
    return combined || undefined;
  } catch {
    return undefined;
  }
}

async function executableHelpIncludes(executable: string, needle: string): Promise<boolean> {
  const cacheKey = await executableProbeCacheKey(executable, `help:${needle}`);
  const cached = executableHelpCache.get(cacheKey);
  if (cached) return cached;
  const probe = executableHelpIncludesUncached(executable, needle);
  executableHelpCache.set(cacheKey, probe);
  return probe;
}

async function executableHelpIncludesUncached(executable: string, needle: string): Promise<boolean> {
  try {
    const result = await promisify(execFile)(executable, ["--help"], {
      encoding: "utf8",
      timeout: 5_000,
      maxBuffer: 256 * 1024,
      windowsHide: true,
      shell: false
    });
    return `${result.stdout}\n${result.stderr}`.includes(needle);
  } catch {
    return false;
  }
}

const bundledCursorProbes = new Map<string, string>();

async function probeBundledCursor(executable: string, args: readonly string[], signal: AbortSignal): Promise<string | undefined> {
  const target = cursorLaunchTarget(executable, args);
  const key = await executableProbeCacheKey(target.executable, await executableProbeCacheKey(executable, JSON.stringify(args)));
  if (signal.aborted) throw abortError();
  const cached = bundledCursorProbes.get(key);
  if (cached !== undefined) return cached;
  try {
    const result = await promisify(execFile)(target.executable, target.args, {
      env: target.env, encoding: "utf8", timeout: 25_000, maxBuffer: 256 * 1024,
      windowsHide: true, shell: false, signal
    });
    const output = `${result.stdout}\n${result.stderr}`.trim();
    if (bundledCursorProbes.size >= 64) bundledCursorProbes.clear();
    bundledCursorProbes.set(key, output);
    return output || undefined;
  } catch {
    if (signal.aborted) throw abortError();
    return undefined;
  }
}

export async function executeCli(
  manifest: BackendManifest,
  request: CompletionRequest,
  signal: AbortSignal,
  options: ExecutorOptions
): Promise<ExecutionResult> {
  assertManifestSafe(manifest);
  const smart = request.taskType === "suggest_incoming_kpis";
  const readOnlyCompletion = smart || request.taskType === "suggest_chat_starters";
  const claudeChatStarters = request.taskType === "suggest_chat_starters" && manifest.id === "claude_subscription";
  const ownsProcessGroup = readOnlyCompletion && process.platform !== "win32";
  const adapter = manifest.kind === "subscription_cli" ? getSubscriptionCliAdapter(manifest.id) : undefined;
  const envSource = subscriptionSource(manifest.id, options);
  const selected = await resolveExecutorExecutable(manifest, options);
  const bundledCursor = manifest.id === "cursor_subscription" && isWindowsCursorPayload(selected);
  const executable = bundledCursor ? selected : await normalizeResolvedExecutable(selected);
  const payload = JSON.stringify({
    requestId: request.requestId,
    taskType: request.taskType,
    schemaId: request.schemaId,
    input: request.input,
    ...(request.model ? { model: request.model } : {})
  });
  if (byteLength(payload) > EXECUTION_LIMITS.maxPromptBytes) {
    throw Object.assign(new Error("Completion request exceeds the prompt limit."), { code: "PROMPT_TOO_LARGE" });
  }

  const executableVersion =
    manifest.cli?.versionArgs?.length && (bundledCursor || !isJavaScriptExecutable(executable))
      ? bundledCursor
        ? await probeBundledCursor(executable, manifest.cli.versionArgs, signal)
        : await probeExecutableVersion(executable, manifest.cli.versionArgs)
      : undefined;

  async function runCliAttempt(prompt: string, timeoutMs: number, requestJson = payload): Promise<ExecutionResult> {
    if (byteLength(prompt) > (readOnlyCompletion ? KPI_SUGGESTION_LIMITS.inputBytes : EXECUTION_LIMITS.maxPromptBytes)) {
      throw Object.assign(new Error("Completion request exceeds the prompt limit."), { code: "PROMPT_TOO_LARGE" });
    }

    const tempRoot = options.tempRoot ?? os.tmpdir();
    await mkdir(tempRoot, { recursive: true });
    const cwd = await mkdtemp(path.join(tempRoot, "vdt-run-"));
    let processStarted = false;
    try {
    await chmod(cwd, 0o700);
    const requestPath = path.join(cwd, "request.json");
    await writeFile(requestPath, requestJson, { encoding: "utf8", mode: 0o600, flag: "wx" });

    const promptPath = path.join(cwd, "prompt.txt");
    await writeFile(promptPath, prompt, { encoding: "utf8", mode: 0o600, flag: "wx" });

    const schema = cliResponseSchema(request);
    const schemaPath = path.join(cwd, "schema.json");
    await writeFile(schemaPath, `${JSON.stringify(schema, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx"
    });
    const outputPath = path.join(cwd, "last-message.json");
    const promptText = await readFile(promptPath, "utf8");

    const staticArgs = manifest.cli?.args ?? [];
    const windowsSubscription = process.platform === "win32" && (manifest.id === "claude_subscription" || manifest.id === "codex_subscription");
    const childEnv = safeEnvironment(envSource, windowsSubscription);
    const directClaudeSubscriptionVerified = manifest.id === "claude_subscription" && request.modelReasoning === false
      ? await verifyDirectClaudeSubscription(executable, cwd, childEnv, signal) : false;
    const dynamicArgs = adapter
      ? adapter.buildArgs({
          ...(request.model ? { model: request.model } : {}),
          ...(request.modelReasoning === undefined ? {} : { modelReasoning: request.modelReasoning }),
          ...(directClaudeSubscriptionVerified ? { directClaudeSubscriptionVerified } : {}),
          cwd,
          promptPath,
          promptText,
          schemaJson: JSON.stringify(schema),
          schemaPath,
          singleTurn: readOnlyCompletion,
          ...(claudeChatStarters ? { chatStarters: true } : {}),
          outputPath,
          enableWorkspaceTrust:
            manifest.id === "cursor_subscription" &&
            manifest.safety.trustEphemeralWorkspace === true &&
            (bundledCursor
              ? Boolean((await probeBundledCursor(executable, ["--help"], signal))?.includes("--trust"))
              : await executableHelpIncludes(executable, "--trust"))
        })
      : [];
    let command = executable;
    let spawnArgs = [...staticArgs, ...dynamicArgs];
    assertArgsSafe(spawnArgs, {
      allowScopedTrust: manifest.safety.trustEphemeralWorkspace === true
    });

    if (manifest.id === "cursor_subscription") childEnv.NODE_COMPILE_CACHE = path.join(cwd, "node-compile-cache");
    if (bundledCursor) {
      for (const key of ["LOCALAPPDATA", "APPDATA", "USERPROFILE", "SystemRoot"] as const) {
        if (envSource[key]) childEnv[key] = envSource[key];
      }
    }
    const cursorTarget = manifest.id === "cursor_subscription" ? cursorLaunchTarget(executable, spawnArgs, childEnv) : undefined;
    if (cursorTarget?.bundled) {
      command = cursorTarget.executable;
      spawnArgs = cursorTarget.args;
    } else if (isJavaScriptExecutable(executable)) {
      let scriptPath = executable;
      if (shouldLocalizeJavaScriptExecutable(executable, options)) {
        scriptPath = path.join(cwd, path.basename(executable));
        await copyFile(executable, scriptPath);
        await chmod(scriptPath, 0o700);
      }
      command = process.execPath;
      spawnArgs = [scriptPath, ...spawnArgs];
    }

    if (manifest.id === "codex_subscription") {
      const codexHome = await prepareEphemeralCodexHome(cwd, envSource);
      if (codexHome) childEnv.CODEX_HOME = codexHome;
      if (windowsSubscription) childEnv.HOME = childEnv.USERPROFILE = cwd;
    }
    if (signal.aborted) throw abortError();
    const child = (options.spawn ?? ((spawnCommand, args, spawnOptions) =>
      nodeSpawn(spawnCommand, [...args], spawnOptions) as ChildProcessWithoutNullStreams))(
      command,
      spawnArgs,
      { cwd, env: cursorTarget?.env ?? childEnv, shell: false, windowsHide: true, ...(readOnlyCompletion ? { detached: ownsProcessGroup } : {}), stdio: ["pipe", "pipe", "pipe"] }
    );
    processStarted = true;

    let stdout = "";
    let stderr = "";
    let forceKill: NodeJS.Timeout | undefined;
    let cancelled = false;
    let outputLimitExceeded = false;
    let processClosed = false, cleanupUnconfirmed = false;
    let cleanupDeadline: NodeJS.Timeout | undefined;
    let rejectCompletion: (error: Error) => void = () => {};
    const processClosure = new Promise<void>(resolve => child.once("close", () => { processClosed = true; resolve(); }));
    const killOwned = (kind: NodeJS.Signals) => {
      if (processClosed) return;
      try {
        if (ownsProcessGroup && child.pid) process.kill(-child.pid, kind);
        else child.kill(kind);
      } catch { /* process exit is confirmed by close, not by a failed signal */ }
    };

    // A CLI can exit successfully while helpers in its isolated group keep
    // the request directory or its pipes open. Finish the group at leader exit.
    if (ownsProcessGroup) child.once("exit", () => killOwned("SIGKILL"));

    const terminate = () => {
      if (cancelled) return;
      cancelled = true;
      killOwned("SIGTERM");
      forceKill = setTimeout(() => killOwned("SIGKILL"), readOnlyCompletion ? 250 : EXECUTION_LIMITS.killGraceMs);
      forceKill.unref?.();
      if (readOnlyCompletion) cleanupDeadline = setTimeout(() => { cleanupUnconfirmed = true; rejectCompletion(Object.assign(new Error("Smart CLI process cleanup could not be confirmed."), { code: "CLEANUP_UNCONFIRMED" })); }, 1250);
    };
    signal.addEventListener("abort", terminate, { once: true });
    const effectiveTimeout = Math.min(timeoutMs, EXECUTION_LIMITS.timeoutMs);
    const timeout = setTimeout(terminate, effectiveTimeout);
    timeout.unref?.();

    type CompletionEvent =
      | { type: "exit"; exitCode: number }
      | { type: "stream"; result: ExecutionResult };

    let completionSettled = false;
    let streamingResult: ExecutionResult | undefined;
    let streamingError: unknown;
    let lastStreamingParseByteLength = 0;
    const stopChildAfterStreamingResult = () => {
      child.kill("SIGTERM");
      const streamKill = setTimeout(() => child.kill("SIGKILL"), 50);
      streamKill.unref?.();
      child.once("close", () => clearTimeout(streamKill));
    };

    const completion = new Promise<CompletionEvent>((resolve, reject) => {
      const settle = (event: CompletionEvent) => {
        if (completionSettled) return;
        completionSettled = true;
        resolve(event);
      };
      const fail = (error: unknown) => {
        if (completionSettled) return;
        completionSettled = true;
        reject(error);
      };
      rejectCompletion = fail;
      const trySettleFromStream = (force = false) => {
        if (!adapter?.parseStreamingOutput || readOnlyCompletion) return;
        if (streamingResult || streamingError !== undefined) return;
        const currentByteLength = byteLength(stdout);
        // Cursor previously reparsed the complete accumulated JSONL stream on
        // every small stdout chunk. Large agent responses therefore became an
        // avoidable O(n^2) CPU path. Parse at bounded intervals, and always on
        // terminal/error markers; final output is still parsed after process
        // close by the normal adapter path.
        if (!force && currentByteLength - lastStreamingParseByteLength < 64 * 1024) return;
        lastStreamingParseByteLength = currentByteLength;
        let output: unknown;
        try {
          output = normalizeRegisteredSchemaOutput(
            request.schemaId as VdtSchemaId,
            adapter.parseStreamingOutput(stdout, stderr, request.schemaId as VdtSchemaId)
          );
        } catch (error) {
          streamingError = error;
          stopChildAfterStreamingResult();
          return;
        }
        if (output === undefined || !validateRegisteredSchema(request.schemaId as VdtSchemaId, output)) return;
        streamingResult = {
          output,
          rawText: stdout,
          outputBytes: byteLength(stdout),
          schemaValid: true,
          exitCode: 0,
          ...(executableVersion === undefined ? {} : { executableVersion })
        };
        stopChildAfterStreamingResult();
      };

      child.once("error", fail);
      child.stdin.on("error", (error) => {
        if (isClosedStdinError(error)) return;
        fail(error);
      });
      child.stdout.on("data", (chunk: Buffer | string) => {
        const chunkText = chunk.toString();
        stdout += chunkText;
        if (byteLength(stdout) > (readOnlyCompletion ? 64 * 1024 : EXECUTION_LIMITS.maxStdoutBytes)) {
          outputLimitExceeded = true;
          terminate();
          return;
        }
        trySettleFromStream(/"type"\s*:\s*"(?:result|error|done)"/.test(chunkText));
      });
      child.stderr.on("data", (chunk: Buffer | string) => {
        stderr += chunk.toString();
        if (byteLength(stderr) > EXECUTION_LIMITS.maxStderrBytes) {
          outputLimitExceeded = true;
          terminate();
          return;
        }
        trySettleFromStream(true);
      });
      child.once("close", (code) => {
        if (streamingError !== undefined) {
          fail(streamingError);
          return;
        }
        if (streamingResult) {
          settle({ type: "stream", result: streamingResult });
          return;
        }
        settle({ type: "exit", exitCode: code ?? -1 });
      });
    });

    try {
      if (signal.aborted) terminate();
      try {
        if (adapter) {
          if (adapter.spawnHints?.stdin === "prompt") {
            child.stdin.end(promptText);
          } else {
            child.stdin.end();
          }
        } else {
          child.stdin.end(requestJson);
        }
      } catch (error) {
        if (!isClosedStdinError(error)) throw error;
      }
      const completed = await completion;
      if (completed.type === "stream") return completed.result;
      const exitCode = completed.exitCode;
      if (cancelled) {
        if (byteLength(stdout) > EXECUTION_LIMITS.maxStdoutBytes || byteLength(stderr) > EXECUTION_LIMITS.maxStderrBytes) {
          throw Object.assign(new Error("Backend output exceeded the configured limit."), { code: "OUTPUT_TOO_LARGE" });
        }
        if (signal.aborted) throw abortError();
        throw Object.assign(new Error(`Backend timed out (${timeoutDiagnostic(stdout, stderr, effectiveTimeout)}).`), {
          code: "TIMEOUT",
          rawText: stdout
        });
      }
      if (exitCode !== 0) {
        if (adapter) {
          try {
            adapter.parseOutput(stdout, stderr, request.schemaId as VdtSchemaId);
          } catch (error) {
            throw error;
          }
        }
        throw Object.assign(new Error(`Backend exited with code ${exitCode}; stderr contained ${byteLength(stderr)} bytes.`), {
          code: "BACKEND_EXIT_FAILED",
          exitCode
        });
      }
      assertLineLimit(stdout);
      if (readOnlyCompletion) {
        if (byteLength(stdout) > 64 * 1024) throw Object.assign(new Error("Smart CLI stream exceeded its bound."), { code: "OUTPUT_TOO_LARGE" });
        const inspect = (v: unknown): boolean => {
          if (!v || typeof v !== "object") return false;
          if (Array.isArray(v)) return v.some(inspect);
          const o = v as Record<string, unknown>;
          if (["tool_use", "tool_call", "tool_result", "command_execution", "file_change", "mcp_tool_call", "web_search"].includes(String(o.type)) || Object.hasOwn(o, "tool_call") || typeof o.num_turns === "number" && o.num_turns > 1) return true;
          return Object.values(o).some(inspect);
        };
        for (const line of stdout.split(/\r?\n/).filter(s => s.trim())) {
          let parsed: unknown; try { parsed = JSON.parse(line); } catch { throw Object.assign(new Error("Smart CLI returned malformed JSON."), { code: "INVALID_RESPONSE" }); }
          if (inspect(parsed)) throw Object.assign(new Error("Smart CLI reported native tool activity."), { code: "TOOL_ACTIVITY_REJECTED" });
        }
      }
      if (byteLength(stdout) > EXECUTION_LIMITS.maxResultBytes && !adapter) {
        throw Object.assign(new Error("Backend result exceeds the configured limit."), { code: "OUTPUT_TOO_LARGE" });
      }
      const parsedOutput = adapter
        ? adapter.parseOutput(stdout, stderr, request.schemaId as VdtSchemaId)
        : extractBoundedJson(stdout, EXECUTION_LIMITS.maxResultBytes);
      if (readOnlyCompletion && byteLength(JSON.stringify(parsedOutput)) > 16 * 1024) throw Object.assign(new Error("Smart output exceeded 16 KiB."), { code: "OUTPUT_TOO_LARGE" });
      const output = readOnlyCompletion ? parsedOutput : normalizeRegisteredSchemaOutput(request.schemaId as VdtSchemaId, parsedOutput);
      const schemaValid = validateRegisteredSchema(request.schemaId as VdtSchemaId, output);
      if (!schemaValid) {
        throw Object.assign(new Error("Backend output failed registered schema validation."), {
          code: "SCHEMA_INVALID",
          output,
          rawText: stdout
        });
      }
      return {
        output,
        rawText: stdout,
        outputBytes: byteLength(stdout),
        schemaValid,
        exitCode,
        ...(executableVersion === undefined ? {} : { executableVersion })
      };
    } catch (error) {
      if (outputLimitExceeded) {
        throw Object.assign(new Error("Backend output exceeded the configured limit."), { code: "OUTPUT_TOO_LARGE" });
      }
      if (
        error instanceof Error &&
        !("rawText" in error) &&
        (error as { code?: unknown }).code === "BACKEND_PARSE_FAILED"
      ) {
        throw Object.assign(error, { rawText: stdout });
      }
      throw error;
    } finally {
      signal.removeEventListener("abort", terminate);
      if (timeout) clearTimeout(timeout);
      if (readOnlyCompletion && !processClosed && !cleanupUnconfirmed) {
        terminate();
        let deadline: NodeJS.Timeout | undefined;
        try { await Promise.race([processClosure, new Promise<void>(resolve => { deadline = setTimeout(() => { cleanupUnconfirmed = true; resolve(); }, 1250); })]); }
        finally { if (deadline) clearTimeout(deadline); }
      }
      if (forceKill) clearTimeout(forceKill);
      if (cleanupDeadline) clearTimeout(cleanupDeadline);
      if (cleanupUnconfirmed) {
        await writeFile(path.join(cwd, "cleanup-status.json"), JSON.stringify({ backendId: manifest.id, status: "cleanup_unconfirmed" }), { mode: 0o600 });
        child.stdout.destroy(); child.stderr.destroy(); child.stdin.destroy(); child.unref();
        throw Object.assign(new Error("Smart CLI cleanup is unconfirmed; the execution lane is quarantined."), { code: "CLEANUP_UNCONFIRMED", retainedDirectory: cwd });
      }
      await rm(cwd, { recursive: true, force: true });
    }
    } catch (error) {
      if (!processStarted) {
        if ((error as { code?: string })?.code === "CLEANUP_UNCONFIRMED") {
          await writeFile(path.join(cwd, "cleanup-status.json"), JSON.stringify({ backendId: manifest.id, status: "cleanup_unconfirmed" }), { mode: 0o600 }).catch(() => {});
          throw Object.assign(error as Error, { retainedDirectory: cwd });
        }
        await rm(cwd, { recursive: true, force: true });
      }
      throw error;
    }
  }

  const instruction = smart ? SMART_KPI_INSTRUCTION : readOnlyCompletion ? CHAT_STARTER_INSTRUCTION : "";
  const prompt = claudeChatStarters
    ? JSON.stringify({ taskType: request.taskType, input: request.input, outputJsonSchema: cliResponseSchema(request) })
    : [instruction, buildSubscriptionPrompt(request)].filter(Boolean).join("\n");
  const first = await runCliAttempt(prompt, request.timeoutMs ?? EXECUTION_LIMITS.timeoutMs).catch(
    async (error: unknown) => {
      const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
      if (code !== "SCHEMA_INVALID" && code !== "BACKEND_PARSE_FAILED") throw error;
      if (request.schemaId === "agent-decision-v2" || readOnlyCompletion) throw error;
      const parsedOutput = typeof error === "object" && error !== null && "output" in error ? (error as { output?: unknown }).output : undefined;
      const invalidText =
        parsedOutput === undefined
          ? typeof error === "object" && error !== null && "rawText" in error && typeof (error as { rawText?: unknown }).rawText === "string"
            ? (error as { rawText: string }).rawText
            : error instanceof Error
              ? error.message
              : "Invalid provider output."
          : JSON.stringify(parsedOutput);
      let repaired: ExecutionResult;
      try {
        repaired = await runCliAttempt(
          buildRepairPrompt(request, invalidText, parsedOutput),
          Math.min(EXECUTION_LIMITS.repairTimeoutMs, request.timeoutMs ?? EXECUTION_LIMITS.repairTimeoutMs),
          JSON.stringify({
            requestId: request.requestId,
            taskType: request.taskType,
            schemaId: request.schemaId,
            repair: true
          })
        );
      } catch (repairError) {
        if (repairError instanceof Error) {
          throw Object.assign(repairError, { repairAttempted: true, repairSucceeded: false });
        }
        throw repairError;
      }
      return {
        ...repaired,
        outputBytes: repaired.outputBytes + byteLength(invalidText),
        repaired: true,
        repairAttempted: true,
        repairSucceeded: true
      };
    }
  );
  return first;
}

async function readBoundedResponse(response: Response): Promise<string> {
  if (response.redirected) throw Object.assign(new Error("Provider redirects are disabled."), { code: "REDIRECT_BLOCKED" });
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > EXECUTION_LIMITS.maxStdoutBytes) {
    throw Object.assign(new Error("Provider response exceeds the configured limit."), { code: "OUTPUT_TOO_LARGE" });
  }
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > EXECUTION_LIMITS.maxStdoutBytes) {
      await reader.cancel();
      throw Object.assign(new Error("Provider response exceeds the configured limit."), { code: "OUTPUT_TOO_LARGE" });
    }
    chunks.push(chunk.value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function appendPath(baseUrl: string, pathSegment: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${pathSegment.replace(/^\/+/, "")}`;
}

function ollamaTagsUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/v1\/?$/, "").replace(/\/+$/, "")}/api/tags`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

function addModelName(models: string[], seen: Set<string>, value: unknown): void {
  if (typeof value !== "string") return;
  const model = value.trim();
  if (!model || model.length > 160 || model.includes("\0") || seen.has(model)) return;
  seen.add(model);
  models.push(model);
}

function collectModelNames(payload: unknown): string[] {
  const models: string[] = [];
  const seen = new Set<string>();

  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      addModelName(models, seen, value);
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry);
      return;
    }
    if (!value || typeof value !== "object") return;

    const record = value as Record<string, unknown>;
    addModelName(models, seen, record.id);
    addModelName(models, seen, record.name);
    addModelName(models, seen, record.model);

    if (Array.isArray(record.data)) visit(record.data);
    if (Array.isArray(record.models)) visit(record.models);
  };

  visit(payload);
  return models;
}

async function fetchModelList(url: string, signal: AbortSignal, options: ExecutorOptions): Promise<string[]> {
  let response: Response;
  let rawResponse: string;
  try {
    response = await (options.fetch ?? fetch)(url, {
      method: "GET",
      redirect: "error",
      signal,
      headers: { accept: "application/json" }
    });
    rawResponse = await readBoundedResponse(response);
  } catch (error) {
    if (signal.aborted) throw abortError("Model listing was cancelled.");
    throw Object.assign(error instanceof Error ? error : new Error("Local model endpoint could not be reached."), {
      code: "LOCAL_MODEL_LIST_FAILED"
    });
  }

  if (!response.ok) {
    throw Object.assign(new Error(`Local model list failed with status ${response.status}.`), {
      code: "LOCAL_MODEL_LIST_FAILED"
    });
  }

  try {
    return collectModelNames(JSON.parse(rawResponse));
  } catch {
    throw Object.assign(new Error("Local model list returned invalid JSON."), {
      code: "INVALID_PROVIDER_RESPONSE"
    });
  }
}

async function listLocalHttpModels(
  manifest: BackendManifest,
  signal: AbortSignal,
  options: ExecutorOptions
): Promise<readonly string[]> {
  if (!manifest.localHttp) return [];
  assertLocalHttpTarget(manifest.localHttp.baseUrl);
  const urls = [
    appendPath(manifest.localHttp.baseUrl, "models"),
    ...(manifest.id === "ollama" ? [ollamaTagsUrl(manifest.localHttp.baseUrl)] : [])
  ];
  let lastError: unknown;

  for (const url of urls) {
    try {
      const models = await fetchModelList(url, signal, options);
      if (models.length > 0 || manifest.id !== "ollama") return models;
    } catch (error) {
      lastError = error;
    }
  }

  if (lastError) throw lastError;
  return [];
}

async function postLocalHttpChat(
  manifest: BackendManifest,
  messages: Array<{ role: "system" | "user"; content: string }>,
  signal: AbortSignal,
  options: ExecutorOptions,
  request: CompletionRequest,
  timeoutMs: number
): Promise<string> {
  if (!manifest.localHttp) throw Object.assign(new Error("Backend has no local HTTP manifest."), { code: "INVALID_MANIFEST" });
  const model = request.model ?? manifest.localHttp.defaultModel;
  const task = request.schemaId === "connection-test-v1" ? "connection_test" : request.taskType;
  const fetcher = localHttpFetch(manifest, task, model, options, request.localHttpSelection);
  const authorBudget = ollamaSkillAuthorBudget(manifest, request, messages);
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, Math.min(timeoutMs, EXECUTION_LIMITS.timeoutMs));
  timeout.unref?.();
  let response: Response | undefined;
  let rawResponse = "";
  const responseFormats: Record<string, unknown>[] = request.schemaId === "agent-decision-v2"
    ? [
        {
          type: "json_schema",
          json_schema: {
            name: "vdt_agent_decision",
            strict: true,
            schema: getStrictResponseJsonSchema(request.schemaId as VdtSchemaId)
          }
        },
        { type: "json_object" }
      ]
    : [{ type: "json_object" }];
  try {
    let effectiveReasoning: CompletionRequest["modelReasoning"];
    let nativeContext: unknown;
    if (authorBudget) {
      const metadata = await fetcher(ollamaSkillAuthorUrl(manifest.localHttp.baseUrl, "show"), {
        method: "POST", redirect: "error", signal: controller.signal,
        headers: { "content-type": "application/json" }, body: JSON.stringify({ model })
      });
      const metadataText = await readBoundedResponse(metadata);
      controller.signal.throwIfAborted();
      if (!metadata.ok) throw Object.assign(new Error("Local model metadata request failed."), { code: "LOCAL_HTTP_FAILED" });
      nativeContext = JSON.parse(metadataText);
      const declaredContext = ollamaDeclaredContext(nativeContext);
      if (declaredContext !== undefined && declaredContext < authorBudget.num_ctx) throw Object.assign(new Error("The selected model cannot fit the bounded Skill Author context and output budget."), { code: "SKILL_AUTHOR_CONTEXT_LIMIT" });
    }
    if (request.modelReasoning !== undefined) {
      const capabilities = authorBudget ? parseLocalModelReasoningCapabilities(nativeContext, manifest.id)
        : await readLocalSmartReasoningCapabilities(manifest, model, controller.signal, options, request.localHttpSelection, task, request.modelReasoning === FAST_LOCAL_REASONING);
      const effective = resolveLocalReasoning(capabilities, request.modelReasoning);
      if (!effective.supported) throw Object.assign(new Error("The selected local model does not advertise this reasoning setting."), { code: "REASONING_UNSUPPORTED" });
      effectiveReasoning = effective.value;
    }
    if (authorBudget || manifest.id === "ollama" && effectiveReasoning !== undefined) {
      const format = getStrictResponseJsonSchema(request.schemaId as VdtSchemaId);
      response = await fetcher(ollamaSkillAuthorUrl(manifest.localHttp.baseUrl, "chat"), {
        method: "POST", redirect: "error", signal: controller.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, stream: false, format,
          ...(effectiveReasoning === undefined ? {} : { think: effectiveReasoning }),
          options: { ...authorBudget, temperature: 0 }, messages })
      });
      rawResponse = await readBoundedResponse(response);
      controller.signal.throwIfAborted();
      assertLineLimit(rawResponse);
      let native: unknown;
      try { native = JSON.parse(rawResponse); }
      catch { throw Object.assign(new Error("Local model returned an invalid native response envelope."), { code: "INVALID_PROVIDER_RESPONSE" }); }
      if (!isRecord(native)) throw Object.assign(new Error("Local model returned an invalid native response envelope."), { code: "INVALID_PROVIDER_RESPONSE" });
      if (!response.ok || typeof native.error === "string") {
        if (authorBudget && typeof native.error === "string" && /context|num_ctx/i.test(native.error) && /exceed|too (?:large|long|small)|insufficient|limit/i.test(native.error)) {
          throw Object.assign(new Error("The local model rejected the bounded Skill Author context."), { code: "SKILL_AUTHOR_CONTEXT_LIMIT" });
        }
        throw Object.assign(new Error("Local model endpoint failed."), { code: "LOCAL_HTTP_FAILED" });
      }
      if (native.done_reason === "length") throw Object.assign(new Error("The local model exhausted its bounded generation budget."),
        { code: authorBudget ? "SKILL_AUTHOR_OUTPUT_LIMIT" : "OUTPUT_TOO_LARGE" });
      const message = isRecord(native.message) ? native.message : undefined;
      if (message?.function_call != null || native.function_call != null
        || [message?.tool_calls, native.tool_calls].some(value => value != null && (!Array.isArray(value) || value.length > 0))) {
        throw Object.assign(new Error("The local model returned unexpected native tool activity."), { code: "TOOL_ACTIVITY_REJECTED" });
      }
      if (native.done !== true || native.done_reason !== "stop" || (message?.role !== undefined && message.role !== "assistant")
        || typeof message?.content !== "string" || !message.content.trim()) {
        throw Object.assign(new Error("Local model did not return a completed nonempty response."), { code: "INVALID_PROVIDER_RESPONSE" });
      }
      return message.content;
    }
    for (const [index, responseFormat] of responseFormats.entries()) {
      response = await fetcher(appendPath(manifest.localHttp.baseUrl, "chat/completions"), {
        method: "POST",
        redirect: "error",
        signal: controller.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model,
          temperature: 0,
          ...(typeof effectiveReasoning === "string" ? { reasoning_effort: effectiveReasoning } : {}),
          response_format: responseFormat,
          messages
        })
      });
      rawResponse = await readBoundedResponse(response);
      assertLineLimit(rawResponse);
      const strictUnsupported = index === 0 && responseFormats.length > 1 && [400, 404, 422].includes(response.status);
      if (!strictUnsupported) break;
    }
  } catch (error) {
    if (controller.signal.aborted) {
      if (signal.aborted) throw abortError();
      throw Object.assign(new Error("Local provider timed out."), { code: "TIMEOUT" });
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
  if (!response) throw Object.assign(new Error("Local provider returned no response."), { code: "INVALID_PROVIDER_RESPONSE" });
  if (!response.ok) throw Object.assign(new Error(`Local provider failed with status ${response.status}.`), { code: "LOCAL_HTTP_FAILED" });
  const envelope = JSON.parse(rawResponse) as { choices?: Array<{ message?: { content?: unknown } }> };
  const content = envelope.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw Object.assign(new Error("Local provider response did not contain message content."), { code: "INVALID_PROVIDER_RESPONSE" });
  return content;
}

/** This changes only the two host-authored read-only completions, never normal
 * agent/chat/Smart requests or another local provider. No caller chooses budgets. */
function ollamaSkillAuthorBudget(manifest: BackendManifest, request: CompletionRequest, messages: Array<{ role: "system" | "user"; content: string }>): { num_ctx: number; num_predict: number } | undefined {
  if (manifest.id !== "ollama" || request.backendId !== "ollama" || request.taskType !== "agent_decision" || request.schemaId !== "agent-decision-v2"
    || !isRecord(request.input) || !isRecord(request.input.data) || !isRecord(request.input.data.outputContract)) return undefined;
  const data = request.input.data, contract = data.outputContract as Record<string, unknown>;
  if (!(data.role === "vdt_skill_author" && contract.toolName === "skill.author_draft")
    && !(data.role === "vdt_skill_update_author" && contract.toolName === "skill.author_update")) return undefined;
  const outputTokens = 7000, framingReserve = 2048;
  // One token per serialized UTF-8 byte is a conservative byte-fallback bound.
  // Keep complete messages and reserve output plus chat/template framing. Larger
  // requests fail before inference rather than allowing silent prompt truncation.
  const required = byteLength(JSON.stringify(messages)) + outputTokens + framingReserve;
  const context = [16_384, 32_768].find(limit => required <= limit);
  if (context === undefined) throw Object.assign(new Error("The complete Skill Author prompt exceeds the bounded local context allowance."), { code: "SKILL_AUTHOR_CONTEXT_LIMIT" });
  return { num_ctx: context, num_predict: outputTokens };
}

function ollamaSkillAuthorUrl(baseUrl: string, action: "show" | "chat"): string {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/v1\/?$/, "").replace(/\/+$/, "")}/api/${action}`;
  url.search = ""; url.hash = "";
  return url.toString();
}

function ollamaDeclaredContext(metadata: unknown): number | undefined {
  if (!isRecord(metadata) || !isRecord(metadata.model_info)) return undefined;
  const info = metadata.model_info, architecture = info["general.architecture"];
  const declared = typeof architecture === "string" ? info[`${architecture}.context_length`] : undefined;
  if (typeof declared === "number" && Number.isSafeInteger(declared) && declared > 0) return declared;
  const contexts = Object.entries(info).flatMap(([key, value]) => key.endsWith(".context_length") && typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? [value] : []);
  return contexts.length ? Math.min(...contexts) : undefined;
}

async function executeLocalHttp(
  manifest: BackendManifest,
  request: CompletionRequest,
  signal: AbortSignal,
  options: ExecutorOptions
): Promise<ExecutionResult> {
  const schemaId = request.schemaId as VdtSchemaId;
  const content = await postLocalHttpChat(
    manifest,
    [
      { role: "system", content: schemaId === "connection-test-v1" ? 'Return exactly {"ok":true}.'
        : `Return one JSON object for VDT task ${request.taskType} matching approved schema ${request.schemaId}.` },
      { role: "user", content: JSON.stringify(request.input) }
    ],
    signal,
    options,
    request,
    request.timeoutMs ?? EXECUTION_LIMITS.timeoutMs
  );
  let output: unknown;
  let schemaValid = false;
  try {
    output = normalizeRegisteredSchemaOutput(schemaId, extractBoundedJson(content, EXECUTION_LIMITS.maxResultBytes));
    schemaValid = validateRegisteredSchema(schemaId, output);
  } catch {
    output = undefined;
  }
  if (schemaValid) return { output, outputBytes: byteLength(content), schemaValid };
  if (schemaId === "agent-decision-v2") {
    throw Object.assign(new Error("Backend output failed registered schema validation."), {
      code: "SCHEMA_INVALID",
      output,
      rawText: content
    });
  }

  let repairedContent: string;
  let repairedOutput: unknown;
  try {
    repairedContent = await postLocalHttpChat(
      manifest,
      buildRepairMessages(schemaId, request, output === undefined ? content : JSON.stringify(output), output),
      signal,
      options,
      request,
      Math.min(EXECUTION_LIMITS.repairTimeoutMs, request.timeoutMs ?? EXECUTION_LIMITS.repairTimeoutMs)
    );
    repairedOutput = normalizeRegisteredSchemaOutput(
      schemaId,
      extractBoundedJson(repairedContent, EXECUTION_LIMITS.maxResultBytes)
    );
    const repairedSchemaValid = validateRegisteredSchema(schemaId, repairedOutput);
    if (!repairedSchemaValid) {
      throw Object.assign(new Error("Backend output failed registered schema validation after one repair attempt."), {
        code: "SCHEMA_INVALID"
      });
    }
  } catch (repairError) {
    if (repairError instanceof Error) {
      throw Object.assign(repairError, { repairAttempted: true, repairSucceeded: false });
    }
    throw repairError;
  }
  return {
    output: repairedOutput,
    outputBytes: byteLength(content) + byteLength(repairedContent),
    schemaValid: true,
    repaired: true,
    repairAttempted: true,
    repairSucceeded: true
  };
}

export async function executeCompletion(
  manifest: BackendManifest,
  request: CompletionRequest,
  signal: AbortSignal,
  options: ExecutorOptions = {}
): Promise<ExecutionResult> {
  if (!isVdtSchemaId(request.schemaId)) throw Object.assign(new Error("Unknown schemaId."), { code: "UNKNOWN_SCHEMA" });
  if (signal.aborted) throw abortError();
  if (options.requireVerifiedLocalHttp || request.localHttpSelection !== undefined) {
    if (manifest.id !== request.backendId || manifest.kind !== "local_http" || (manifest.harness && manifest.harness.transport !== "native")) {
      throw new LocalHttpRouteError("LOCAL_TARGET_REJECTED", "The requested backend has no reviewed local HTTP transport.");
    }
    if (request.localHttpSelection === undefined || !request.model) {
      throw new LocalHttpRouteError("LOCAL_ROUTE_UNVERIFIED", "A verified local request must name an exact host-admitted model.");
    }
  }
  if (request.taskType === "suggest_incoming_kpis") return executeSmartSuggestion(manifest, request, signal, options);
  if (request.taskType === "suggest_chat_starters" && manifest.kind !== "mock") return executeChatStarters(manifest, request, signal, options);
  if (manifest.harness && manifest.harness.transport !== "native") return executeHarnessCompletion(manifest, request, signal, options);
  const prompt = JSON.stringify({
    requestId: request.requestId,
    taskType: request.taskType,
    schemaId: request.schemaId,
    input: request.input,
    ...(request.model ? { model: request.model } : {})
  });
  if (byteLength(prompt) > EXECUTION_LIMITS.maxPromptBytes) {
    throw Object.assign(new Error("Completion request exceeds the prompt limit."), { code: "PROMPT_TOO_LARGE" });
  }
  if (manifest.kind === "mock") {
    const output = mockOutput(request.schemaId, request.input);
    const schemaValid = validateRegisteredSchema(request.schemaId, output);
    if (!schemaValid) throw Object.assign(new Error("Mock input failed registered schema validation."), { code: "SCHEMA_INVALID" });
    return { output, outputBytes: byteLength(JSON.stringify(output)), schemaValid };
  }
  if (manifest.kind === "local_http") return executeLocalHttp(manifest, request, signal, options);
  return executeCli(manifest, request, signal, options);
}

export async function listBackendModels(
  manifest: BackendManifest,
  signal: AbortSignal,
  options: ExecutorOptions = {}
): Promise<readonly string[]> {
  if (options.requireVerifiedLocalHttp) {
    throw new LocalHttpRouteError("LOCAL_ROUTE_UNVERIFIED", "The host has no verified model catalog for this execution context.");
  }
  if (!manifest.modelSelection) return [];
  if (signal.aborted) throw abortError("Model listing was cancelled.");
  if (manifest.harness && manifest.harness.transport !== "native") return (await probeHarnessModels(manifest.harness, signal, options.env)).map(m => m.id);
  if (manifest.kind === "local_http") {
    return listLocalHttpModels(manifest, signal, options);
  }
  if (manifest.kind !== "subscription_cli") return [];

  const adapter = getSubscriptionCliAdapter(manifest.id);
  if (!adapter?.listModels) return [];

  const selected = await resolveExecutorExecutable(manifest, options);
  const bundledCursor = manifest.id === "cursor_subscription" && isWindowsCursorPayload(selected);
  const executable = bundledCursor ? selected : await normalizeResolvedExecutable(selected);

  const fixtureExecFile =
    isJavaScriptExecutable(executable) && !bundledCursor
      ? (async (_executable, args, execOptions) => {
          const result = await promisify(execFile)(process.execPath, [executable, ...args], execOptions);
          return { stdout: result.stdout, stderr: result.stderr };
        }) satisfies ExecFileProbe
      : undefined;

  return adapter.listModels(executable, { signal, ...(fixtureExecFile ? { execFile: fixtureExecFile } : {}) });
}
