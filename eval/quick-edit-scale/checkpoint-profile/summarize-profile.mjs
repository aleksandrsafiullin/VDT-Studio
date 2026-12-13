import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";

// Export only aggregate worker timings. Raw V8 profiles contain local paths.
// Inclusive intervals overlap. A recursive function gets one count per sample.
const stages = [
  "persistence.ts:persistProjection", "persistence.ts:persistedRunPayload", "persistence.ts:persistRunArtifacts",
  "persistence.ts:verifyRevisionContentIdentity", "persistence.ts:verifiedWorkspaceRevision",
  "canonical.ts:validateStrictVdtProjectCommit", "canonical.ts:canonicalizeJson", "canonical.ts:assertDensePlainJson",
  "sqlite.ts:readVdtRevision", "sqlite.ts:updateAgentRun", "sqlite.ts:writeAgentRunUpdate",
  "sqlite.ts:getAgentRunProgress", "sqlite.ts:redactSecrets", "sqlite.ts:transaction",
  "json.ts:encodeJson", "json.ts:decodeJson", "run-store.ts:redactSecrets"
];

const directory = process.argv[2];
assert.ok(directory, "Pass the directory containing the Vitest worker's V8 profile.");
const profiles = readdirSync(directory).filter(name => /\.0\.\d+\.cpuprofile$/u.test(name));
assert.equal(profiles.length, 1, "Use one directory per benchmark invocation.");
const { nodes, samples, timeDeltas } = JSON.parse(readFileSync(join(directory, profiles[0]), "utf8"));
assert.equal(samples.length, timeDeltas.length);
const parents = new Map();
const frameNames = new Map();
for (const { id, children, callFrame } of nodes) {
  frameNames.set(id, basename(callFrame.url.split("?")[0]) + ":" + callFrame.functionName);
  for (const child of children ?? []) parents.set(child, id);
}

const root = "persistence.ts:persistProjection";
const counts = new Map(stages.map(stage => [stage, 0]));
for (let index = 0; index < samples.length; index++) {
  const seen = new Set();
  for (let id = samples[index]; id != null; id = parents.get(id)) seen.add(frameNames.get(id));
  if (!seen.has(root)) continue;
  for (const name of seen) if (counts.has(name)) counts.set(name, counts.get(name) + timeDeltas[index]);
}
assert.ok(counts.get(root) > 0, "Profile does not contain the run persistence path.");
const inclusiveMs = Object.fromEntries([...counts].map(([name, us]) => [name, Math.round(us / 1000)]));
console.log(JSON.stringify({ samples: samples.length, inclusiveMs }, null, 2));
