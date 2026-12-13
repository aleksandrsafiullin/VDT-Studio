import type { ExecFileOptionsWithStringEncoding } from "node:child_process";
import type { ModelBackendDetectionResult } from "../contract";
import type { SubscriptionCliId } from "../detection";
import type { VdtSchemaId } from "../schema-registry";
import type { ReasoningEffort } from "./reasoning";

export type ExecFileProbe = (
  executable: string,
  args: readonly string[],
  options: ExecFileOptionsWithStringEncoding
) => Promise<{ stdout: string; stderr: string }>;

export interface SubscriptionCliBuildArgsInput {
  /** Host metadata proof; never a completion request field. */
  directClaudeSubscriptionVerified?: boolean;
  modelReasoning?: import("./reasoning").HarnessReasoningValue;
  model?: string;
  cwd?: string;
  promptPath?: string;
  promptText?: string;
  schemaJson?: string;
  schemaPath?: string;
  singleTurn?: boolean;
  /** Host-owned one-turn starter profile. */
  chatStarters?: boolean;
  outputPath?: string;
  enableWorkspaceTrust?: boolean;
}

export interface SubscriptionCliSpawnHints {
  readonly stdin?: "prompt";
}

export interface SubscriptionCliModelProbeOptions {
  readonly signal?: AbortSignal;
  readonly execFile?: ExecFileProbe;
  /** Host-only replacement for the environment of the Claude initialization probe. */
  readonly claudeProbeEnvironment?: NodeJS.ProcessEnv;
}

export interface SubscriptionCliModelOption {
  readonly id: string;
  readonly label?: string | undefined;
  readonly reasoningEfforts?: readonly ReasoningEffort[] | undefined;
  readonly defaultReasoningEffort?: ReasoningEffort | undefined;
}

export interface SubscriptionCliParseResult {
  output: unknown;
  rawText?: string;
  error?: string;
}

export interface SubscriptionCliAdapter {
  readonly id: SubscriptionCliId;
  readonly backendId: string;
  readonly spawnHints?: SubscriptionCliSpawnHints;
  buildArgs(input: SubscriptionCliBuildArgsInput): readonly string[];
  parseOutput(stdout: string, stderr: string, schemaId: VdtSchemaId): unknown;
  parseStreamingOutput?(stdout: string, stderr: string, schemaId: VdtSchemaId): unknown | undefined;
  probeAuth?(executable: string, signal?: AbortSignal): Promise<ModelBackendDetectionResult>;
  listModels?(executable: string, options?: SubscriptionCliModelProbeOptions): Promise<readonly string[]>;
  listModelOptions?(executable: string, options?: SubscriptionCliModelProbeOptions): Promise<readonly SubscriptionCliModelOption[]>;
}
