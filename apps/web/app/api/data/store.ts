import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertSafeId, getWindowsStorageForProfile, openVdtDatabase, publishWindowsStorageFileIfAbsent, type WindowsStorageDirectory } from "@vdt-studio/storage";
import type { VdtProject } from "@vdt-studio/vdt-core";
import type { BranchSnapshot } from "@/lib/file-branch-review";
import { DataParserError, PARSER_RESOURCE_LIMITS, type DataDiscoveryFileMetadata, type DataDiscoveryRunSnapshot } from "@vdt-studio/data-harness";

export interface DatasetFileOwner {
  projectId: string;
  dataDir: string;
  vdtId?: string | undefined;
}

export interface DataOwner extends DatasetFileOwner {
  vdtId: string;
  graphProjectId?: string | undefined;
}

export interface StoredDatasetMetadata extends DataDiscoveryFileMetadata {
  projectId?: string | undefined;
  vdtId?: string | undefined;
  sourceUrl?: string | undefined;
}

export interface StoredDatasetFile {
  datasetId: string;
  metadata: StoredDatasetMetadata;
  bytes: Uint8Array;
  textPreview: string;
}

export interface LibraryDatasetFile {
  datasetId: string;
  metadata: StoredDatasetMetadata;
  displayName: string;
  archived: boolean;
  vdtIds: string[];
}

interface DataApiStore {
  runs: Map<string, DataDiscoveryRunSnapshot>;
}

export class DataApiError extends Error {
  constructor(message: string, readonly status = 400, readonly code = "INVALID_DATA_REQUEST") {
    super(message);
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __vdtDataApiStore: DataApiStore | undefined;
}

export function getDataApiStore(): DataApiStore {
  globalThis.__vdtDataApiStore ??= { runs: new Map() };
  return globalThis.__vdtDataApiStore;
}

/** Reject malformed IDs without sanitizing them into another resource's identity. */
export function requireDataId(value: unknown, label: string): string {
  if (typeof value !== "string") throw new DataApiError(`${label} is required.`);
  try {
    return assertSafeId(value, label);
  } catch {
    throw new DataApiError(`${label} must be a safe id using letters, numbers, underscores, or hyphens.`);
  }
}

export function sourceDownloadUrl(datasetId: string, owner: Pick<DatasetFileOwner, "projectId" | "vdtId">): string {
  requireDataId(datasetId, "datasetId");
  const query = new URLSearchParams({ projectId: owner.projectId });
  if (owner.vdtId) query.set("vdtId", owner.vdtId);
  return `/api/data/files/${datasetId}?${query}`;
}

export function assertFileIntegrity(file: StoredDatasetFile): void {
  const actualHash = `sha256:${createHash("sha256").update(file.bytes).digest("hex")}`;
  if (file.metadata.storageRef !== file.datasetId || file.metadata.contentHash !== actualHash || file.metadata.sizeBytes !== file.bytes.byteLength) {
    throw new DataApiError("The retained source failed its size or SHA-256 integrity check.", 409, "DATA_SOURCE_INTEGRITY_FAILED");
  }
}

/** New scoped sources are write-once. The original filename is metadata, never a path. */
export async function saveDatasetFile(file: StoredDatasetFile, owner?: DatasetFileOwner): Promise<void> {
  requireDataId(file.datasetId, "datasetId");
  assertOwnership(file.metadata, owner);
  assertFileIntegrity(file);
  await withDataDirectory(owner, "datasets", [], true, async (parent) => {
    let directory: StorageDirectory;
    try {
      if (typeof parent === "string") {
        directory = path.join(parent, file.datasetId);
        await mkdir(directory, { mode: 0o700 });
      } else {
        directory = parent.createChild(file.datasetId);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new DataApiError("Dataset sources are immutable; upload a new source version instead.", 409, "DATASET_ALREADY_EXISTS");
      }
      throw error;
    }
    try {
      await writeExclusiveStorageFile(directory, "payload.bin", file.bytes);
      const metadata = JSON.stringify({
        schemaVersion: 1,
        datasetId: file.datasetId,
        metadata: file.metadata,
        textPreview: file.textPreview
      }, null, 2);
      if (typeof directory === "string") await writeExclusiveStorageFile(directory, "metadata.json", metadata);
      else await writeImmutableWindowsRecord(directory, "metadata.json", metadata);
    } finally {
      if (typeof directory !== "string") directory.close();
    }
  });
}

const analysisSlots = Symbol.for("vdt.data-analysis.active-retained-sources.v1");
const analysisGlobal = globalThis as typeof globalThis & { [analysisSlots]?: Set<symbol> };
const activeAnalysis = analysisGlobal[analysisSlots] ??= new Set();

export async function withRetainedDatasetForAnalysis<T>(
  datasetId: string,
  owner: DatasetFileOwner | undefined,
  signal: AbortSignal | undefined,
  consume: (file: StoredDatasetFile | undefined) => Promise<T>
): Promise<T> {
  checkAnalysisCancellation(signal);
  if (activeAnalysis.size >= PARSER_RESOURCE_LIMITS.concurrent) {
    throw new DataParserError("DATA_PARSER_BUSY", "Two files are already being analyzed. Wait for an analysis to finish, then retry.");
  }
  const slot = Symbol();
  activeAnalysis.add(slot);
  try {
    const file = await readDatasetFile(datasetId, owner, { signal });
    checkAnalysisCancellation(signal);
    return await consume(file);
  } finally {
    activeAnalysis.delete(slot);
  }
}

export function checkAnalysisCancellation(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DataParserError("DATA_PARSER_CANCELLED", "File analysis was cancelled. The original file is retained.");
  }
}

function checkAnalysisSize(size: number) {
  if (size > PARSER_RESOURCE_LIMITS.fileBytes) {
    throw new DataParserError("DATA_FILE_TOO_LARGE", "File exceeds the 50 MiB analysis limit. Upload a smaller table extract.");
  }
}

export async function readDatasetFile(datasetId: string, owner?: DatasetFileOwner, analysis?: { signal?: AbortSignal | undefined }): Promise<StoredDatasetFile | undefined> {
  requireDataId(datasetId, "datasetId");
  try {
    return await withDataDirectory(owner, "datasets", [datasetId], false, async (directory) => {
      const parsed = await readDatasetMetadata(directory, datasetId);
      assertProjectOwnership(parsed.metadata, owner);
      if (owner?.vdtId && !await hasDatasetAssociation(directory, parsed.metadata, owner.vdtId)) {
        throw new DataApiError("The source is not attached to this VDT.", 404, "DATA_OWNER_MISMATCH");
      }
      if (analysis) checkAnalysisSize(parsed.metadata.sizeBytes);
      const bytes = await readStorageFile(directory, "payload.bin", parsed.metadata.sizeBytes, analysis);
      const file = { datasetId, metadata: scopedFileMetadata(parsed.metadata, datasetId, owner), bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), textPreview: parsed.textPreview };
      assertFileIntegrity(file);
      return file;
    });
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

export async function listDatasetFiles(owner: DataOwner): Promise<Array<Omit<StoredDatasetFile, "bytes" | "textPreview">>> {
  // Archive hides a file from new project selections, not from trees already using it.
  const files = await listLibraryDatasetFiles(owner, true);
  return files.filter((file) => file.vdtIds.includes(owner.vdtId)).map((file) => ({
    datasetId: file.datasetId, metadata: scopedFileMetadata(file.metadata, file.datasetId, owner)
  }));
}

/** Listings read metadata only; opening a source verifies its complete bytes/hash. */
export async function listLibraryDatasetFiles(owner: DatasetFileOwner, includeArchived = false): Promise<LibraryDatasetFile[]> {
  try {
    return await withDataDirectory(owner, "datasets", [], false, async (directory) => {
      const entries = typeof directory === "string"
        ? (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
        : directory.list().filter((entry) => entry.directory && !entry.reparse).map((entry) => entry.name);
      const sources: LibraryDatasetFile[] = [];
      for (const name of entries) {
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(name)) continue;
        try {
          await withChildDirectory(directory, name, false, async (child) => {
            const { metadata } = await readDatasetMetadata(child, name);
            assertProjectOwnership(metadata, owner);
            const details = await readLibraryDetails(child, metadata);
            if (includeArchived || !details.archived) sources.push({ datasetId: name, metadata, ...details });
          });
        } catch (error) {
          if (isMissing(error)) continue;
          if (error instanceof DataApiError && error.code === "DATA_OWNER_MISMATCH") continue;
          throw error;
        }
      }
      return sources.sort((a, b) => b.metadata.uploadedAt.localeCompare(a.metadata.uploadedAt));
    });
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

/** Library labels, archival and tree associations never rewrite original metadata/bytes. */
export async function updateLibraryDatasetFile(datasetId: string, owner: DatasetFileOwner, update:
  | { action: "rename"; displayName: string }
  | { action: "archive" | "restore" }
  | { action: "attach" | "detach"; vdtId: string }
): Promise<void> {
  requireDataId(datasetId, "datasetId");
  try {
    await withDataDirectory(owner, "datasets", [datasetId], false, async (directory) => {
      const { metadata } = await readDatasetMetadata(directory, datasetId);
      assertProjectOwnership(metadata, owner);
      if (update.action === "rename") {
        const displayName = update.displayName.trim();
        if (!displayName || displayName.length > 255 || /[\u0000-\u001f\u007f]/.test(displayName)) throw new DataApiError("File name must contain 1–255 characters without control characters.");
        await writeLibraryJson(directory, "display-name.json", { displayName });
      } else if (update.action === "archive" || update.action === "restore") {
        await writeLibraryJson(directory, "archive.json", { archived: update.action === "archive" });
      } else if (update.action === "attach" || update.action === "detach") {
        requireDataId(update.vdtId, "vdtId");
        if (update.action === "attach" && (await readLibraryDetails(directory, metadata)).archived) {
          throw new DataApiError("Restore this archived file before attaching it to another VDT.", 409, "DATA_FILE_ARCHIVED");
        }
        if (update.action === "detach" && !await hasDatasetAssociation(directory, metadata, update.vdtId)) {
          throw new DataApiError("The source is not attached to this VDT.", 404, "DATA_OWNER_MISMATCH");
        }
        await withChildDirectory(directory, "vdts", true, (links) =>
          writeLibraryJson(links, `${update.vdtId}.json`, { attached: update.action === "attach" }));
      }
    });
  } catch (error) {
    if (isMissing(error)) throw new DataApiError("Dataset file was not found.", 404, "DATASET_NOT_FOUND");
    throw error;
  }
}

/** Stage access to the immutable sources named in a verified saved revision.
 * The caller must publish the target VDT only after this succeeds. Existing
 * target associations win, including explicit detach after publication. */
export async function stageSavedCopyDatasetLinks(source: DataOwner, targetVdtId: string, project: VdtProject): Promise<void> {
  requireDataId(targetVdtId, "vdtId");
  for (const dataSource of project.dataSources) {
    if (!dataSource.file) continue;
    const datasetId = requireDataId(dataSource.file.storageRef, "datasetId");
    const file = await readDatasetFile(datasetId, source);
    if (!file || file.metadata.contentHash !== dataSource.file.contentHash
      || file.metadata.sizeBytes !== dataSource.file.sizeBytes) {
      throw new DataApiError("A retained source in the saved revision is missing or has changed.", 409, "SAVED_COPY_SOURCE_UNAVAILABLE");
    }
    const filename = `${targetVdtId}.json`;
    if (process.platform === "win32") {
      const profile = getWindowsStorageForProfile(source.dataDir);
      publishWindowsStorageFileIfAbsent(profile, ["projects", source.projectId, "files", datasetId], "vdts", filename, Buffer.from('{"attached":true}'));
      continue;
    }
    const directory = await checkedChildDirectory(await datasetParent(source, false), datasetId, false);
    const links = await checkedChildDirectory(directory, "vdts", true);
    const created = await publishSavedCopyLinkPosix(links, directory, filename);
    if (!created && (await readLibraryJson(links, filename))?.attached !== true) {
      throw new DataApiError("A saved copy source link could not be verified.", 409, "SAVED_COPY_SOURCE_UNAVAILABLE");
    }
  }
}

async function publishSavedCopyLinkPosix(links: string, datasetDirectory: string, filename: string): Promise<boolean> {
  const temporary = path.join(links, `saved_copy_${randomUUID()}.tmp`);
  try {
    const staged = await open(temporary, "wx", 0o600);
    try {
      await staged.writeFile('{"attached":true}');
      await staged.sync();
    } finally {
      await staged.close();
    }
    let created = true;
    try {
      await link(temporary, path.join(links, filename));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      created = false;
    }
    for (const parent of [links, datasetDirectory]) {
      const namespace = await open(parent, constants.O_RDONLY);
      try { await namespace.sync(); } finally { await namespace.close(); }
    }
    return created;
  } finally {
    await unlink(temporary).catch((error: unknown) => { if (!isMissing(error)) throw error; });
  }
}

async function readDatasetMetadata(directory: StorageDirectory, datasetId: string): Promise<{ metadata: StoredDatasetMetadata; textPreview: string }> {
  const parsed = JSON.parse((await readStorageFile(directory, "metadata.json", 64 * 1024)).toString("utf8")) as { datasetId?: unknown; metadata?: StoredDatasetMetadata; textPreview?: unknown };
  const metadata = parsed.metadata;
  if (parsed.datasetId !== datasetId || !metadata || metadata.storageRef !== datasetId || typeof metadata.fileName !== "string" ||
    typeof metadata.uploadedAt !== "string" || typeof metadata.contentHash !== "string" || !Number.isSafeInteger(metadata.sizeBytes) || metadata.sizeBytes < 0) {
    throw new DataApiError("Dataset metadata does not match its source identity.", 409, "DATA_SOURCE_INTEGRITY_FAILED");
  }
  return { metadata, textPreview: typeof parsed.textPreview === "string" ? parsed.textPreview : "" };
}

function assertProjectOwnership(metadata: StoredDatasetMetadata, owner?: DatasetFileOwner): void {
  if (owner ? metadata.projectId !== owner.projectId : metadata.projectId !== undefined || metadata.vdtId !== undefined) {
    throw new DataApiError("The source does not belong to this project.", 404, "DATA_OWNER_MISMATCH");
  }
}

function scopedFileMetadata(metadata: StoredDatasetMetadata, datasetId: string, owner?: DatasetFileOwner): StoredDatasetMetadata {
  return owner ? { ...metadata, vdtId: owner.vdtId, sourceUrl: sourceDownloadUrl(datasetId, owner) } : metadata;
}

async function readLibraryJson(directory: StorageDirectory, filename: string): Promise<Record<string, unknown> | undefined> {
  try {
    const value: unknown = JSON.parse((await readStorageFile(directory, filename, 64 * 1024)).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new DataApiError("File library metadata is invalid.", 409, "DATA_SOURCE_INTEGRITY_FAILED");
    return value as Record<string, unknown>;
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

async function readLibraryDetails(directory: StorageDirectory, metadata: StoredDatasetMetadata, former?: Set<string>): Promise<Pick<LibraryDatasetFile, "displayName" | "archived" | "vdtIds">> {
  const [name, archive] = await Promise.all([readLibraryJson(directory, "display-name.json"), readLibraryJson(directory, "archive.json")]);
  const ids = new Set(metadata.vdtId ? [metadata.vdtId] : []);
  try {
    await withChildDirectory(directory, "vdts", false, async (links) => {
      const entries = typeof links === "string" ? await readdir(links) : links.list().map((entry) => entry.name);
      for (const entry of entries) {
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}\.json$/.test(entry)) continue;
        const id = entry.slice(0, -5);
        const link = await readLibraryJson(links, entry);
        if (link?.attached === true) ids.add(id);
        else if (link?.attached === false) { ids.delete(id); former?.add(id); }
        else throw new DataApiError("File association metadata is invalid.", 409, "DATA_SOURCE_INTEGRITY_FAILED");
      }
    });
  } catch (error) { if (!isMissing(error)) throw error; }
  return { displayName: typeof name?.displayName === "string" ? name.displayName : metadata.fileName, archived: archive?.archived === true, vdtIds: [...ids].sort() };
}

/** Include historical associations only on a deliberate inspection. Normal
 * listings and agent access still use current attachments. */
export async function fileAssociations(owner: DatasetFileOwner, datasetId: string) {
  return withDataDirectory(owner, "datasets", [requireDataId(datasetId, "datasetId")], false, async directory => {
    const { metadata } = await readDatasetMetadata(directory, datasetId);
    assertProjectOwnership(metadata, owner);
    const former = new Set<string>();
    const { vdtIds } = await readLibraryDetails(directory, metadata, former);
    return { current: new Set(vdtIds), former };
  });
}

async function hasDatasetAssociation(directory: StorageDirectory, metadata: StoredDatasetMetadata, vdtId: string): Promise<boolean> {
  // Detached sources stay readable by their former VDT for saved revisions and reviews.
  if (metadata.vdtId === vdtId) return true;
  try {
    const link = await withChildDirectory(directory, "vdts", false, (links) =>
      readLibraryJson(links, `${requireDataId(vdtId, "vdtId")}.json`));
    if (link && typeof link.attached !== "boolean") throw new DataApiError("File association metadata is invalid.", 409, "DATA_SOURCE_INTEGRITY_FAILED");
    return Boolean(link);
  } catch (error) { if (isMissing(error)) return false; throw error; }
}

async function writeLibraryJson(directory: StorageDirectory, filename: string, value: Record<string, unknown>): Promise<void> {
  await replaceStorageFile(directory, filename, JSON.stringify(value));
}

/** Serialize publication of a revised question and acceptance of the current one,
 * including across local server workers. Never wait on a busy or abandoned run. */
export async function withDiscoveryPublication<T>(runId: string, owner: DataOwner, publish: () => Promise<T>): Promise<T> {
  return withDataDirectory(owner, "runs", [requireDataId(runId, "runId")], false, async directory => {
    const name = "branch-review.lock";
    try {
      await writeExclusiveStorageFile(directory, name, randomUUID());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      throw new DataApiError("The review is being updated. Reopen the source and compare again.", 409, "FILE_BRANCH_STALE");
    }
    try { return await publish(); }
    finally {
      if (typeof directory === "string") await unlink(path.join(directory, name));
      else directory.unlink(name);
    }
  });
}

export async function saveDiscoveryRun(snapshot: DataDiscoveryRunSnapshot, owner?: DataOwner, project?: VdtProject): Promise<void> {
  requireDataId(snapshot.runId, "runId");
  assertOwnership(snapshot.file, owner);
  await withDataDirectory(owner, "runs", [snapshot.runId], true, async (directory) => {
    if (project) {
      // The initial graph basis is separate from client-visible mutable review state.
      try {
        const context = JSON.stringify({ project });
        if (typeof directory === "string") await writeExclusiveStorageFile(directory, "context.json", context);
        else await writeImmutableWindowsRecord(directory, "context.json", context);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        throw new DataApiError("This analysis ID is already in use. Analyze the source again.", 409, "DATA_RUN_ALREADY_EXISTS");
      }
    }
    await replaceStorageFile(directory, "snapshot.json", JSON.stringify(snapshot, null, 2));
  });
  getDataApiStore().runs.set(cacheKey(snapshot.runId, owner), snapshot);
}

export async function readDiscoveryRun(runId: string, owner?: DataOwner): Promise<DataDiscoveryRunSnapshot | undefined> {
  requireDataId(runId, "runId");
  try {
    return await withDataDirectory(owner, "runs", [runId], false, async (directory) => {
      const raw = await readStorageFile(directory, "snapshot.json", MAX_DISCOVERY_RECORD_BYTES);
      const snapshot = JSON.parse(raw.toString("utf8")) as DataDiscoveryRunSnapshot;
      if (snapshot.runId !== runId) throw new DataApiError("Discovery run identity is invalid.", 409, "DATA_RUN_INTEGRITY_FAILED");
      assertOwnership(snapshot.file, owner);
      if (owner && (snapshot.vdtId !== owner.vdtId || snapshot.workspaceProjectId !== owner.projectId)) {
        throw new DataApiError("Discovery run does not belong to this VDT.", 404, "DATA_OWNER_MISMATCH");
      }
      if (owner) {
        const context = await readDiscoveryProjectRecord(directory);
        if (!context || context.id !== snapshot.projectId || (owner.graphProjectId !== undefined && snapshot.projectId !== owner.graphProjectId)) {
          throw new DataApiError("Discovery run graph identity does not match its retained project context.", 409, "DATA_PROJECT_SNAPSHOT_MISMATCH");
        }
      }
      getDataApiStore().runs.set(cacheKey(runId, owner), snapshot);
      return snapshot;
    });
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

/** List recent reviews for this exact source and tree. The prefix is only an
 * index hint for service-generated IDs. Validate every persisted identity
 * before projection and keep observations / input rows out of the result. */
export async function listSourceReviews(owner: DataOwner, datasetId: string, hash: string, signal?: AbortSignal) {
  const id = requireDataId(datasetId, "datasetId");
  const prefix = `data_run_${id.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/_+$/g, "").slice(0, 80)}_`;
  const reviews: {
    updatedAt: string;
    status: DataDiscoveryRunSnapshot["status"];
    targetNodeId?: string | undefined;
    branch?: { id: string; parentRevisionId: string; targetName: string } | undefined;
    calculation?: string | undefined;
    categories: string[];
    coverage?: { includedRows: number; totalRows: number } | undefined;
    usedModel: boolean;
    operations: string[];
  }[] = [];
  try {
    return await withDataDirectory(owner, "runs", [], false, async parent => {
      const names = typeof parent === "string"
        ? (await readdir(parent, { withFileTypes: true })).filter(item => item.isDirectory()).map(item => item.name)
        : parent.list().filter(item => item.directory && !item.reparse).map(item => item.name);
      const runs = names.filter(name => name.startsWith(prefix) && /^[a-z0-9]+$/.test(name.slice(prefix.length))).sort().reverse();
      for (const runId of runs.slice(0, 25)) {
        checkAnalysisCancellation(signal);
        try {
          await withChildDirectory(parent, runId, false, async directory => {
            const raw = await readStorageFile(directory, "snapshot.json", MAX_DISCOVERY_RECORD_BYTES);
            const snapshot = JSON.parse(raw.toString("utf8")) as BranchSnapshot;
            if (snapshot.runId !== runId || snapshot.datasetId !== datasetId || snapshot.file.storageRef !== datasetId
              || snapshot.file.contentHash !== hash || snapshot.workspaceProjectId !== owner.projectId
              || snapshot.vdtId !== owner.vdtId || snapshot.projectId !== owner.graphProjectId) return;
            assertOwnership(snapshot.file, owner);
            const { updatedAt, status, auditLog, incomingKpi, entryContext, fileBranch } = snapshot;
            const parentRevisionId = fileBranch?.base?.expectedHead?.activeRevisionId;
            if (fileBranch && (!parentRevisionId || fileBranch.base.projectId !== owner.projectId
              || fileBranch.base.vdtId !== owner.vdtId || fileBranch.targetNodeId !== entryContext?.targetNodeId
              || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(fileBranch.id))) return;
            reviews.push({
              updatedAt, status,
              branch: fileBranch && parentRevisionId ? { id: fileBranch.id, parentRevisionId, targetName: fileBranch.targetName } : undefined,
              targetNodeId: entryContext?.targetNodeId,
              calculation: incomingKpi?.calculation?.slice(0, 4000),
              categories: incomingKpi?.options.categoryColumns ?? [],
              coverage: incomingKpi?.coverage,
              usedModel: auditLog.some(item => Boolean(item.taskType)),
              operations: auditLog.map(item => item.taskType ?? item.toolName).filter(item => item !== undefined)
            });
          });
        } catch (error) { if (!isMissing(error)) throw error; }
      }
      return { reviews, truncated: runs.length > 25 };
    });
  } catch (error) {
    if (isMissing(error)) return { reviews, truncated: false };
    throw error;
  }
}

export async function readDiscoveryProject(runId: string, owner?: DataOwner): Promise<VdtProject | undefined> {
  requireDataId(runId, "runId");
  try {
    return await withDataDirectory(owner, "runs", [runId], false, async (directory) => {
      return readDiscoveryProjectRecord(directory);
    });
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

async function readDiscoveryProjectRecord(directory: StorageDirectory): Promise<VdtProject | undefined> {
  try {
    const raw = await readStorageFile(directory, "context.json", MAX_DISCOVERY_RECORD_BYTES);
    return (JSON.parse(raw.toString("utf8")) as { project?: VdtProject }).project;
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

function assertOwnership(metadata: Pick<StoredDatasetMetadata, "projectId" | "vdtId">, owner?: DatasetFileOwner): void {
  if (owner ? metadata.projectId !== owner.projectId || metadata.vdtId !== owner.vdtId : metadata.projectId !== undefined || metadata.vdtId !== undefined) {
    throw new DataApiError("The source or run does not belong to this project and VDT.", 404, "DATA_OWNER_MISMATCH");
  }
}

type StorageDirectory = string | WindowsStorageDirectory;
const MAX_DISCOVERY_RECORD_BYTES = 64 * 1024 * 1024;

function nativeRecordLimit(name: string): number {
  return name === "snapshot.json" || name === "context.json" ? MAX_DISCOVERY_RECORD_BYTES : 64 * 1024;
}

async function withDataDirectory<T>(
  owner: DatasetFileOwner | undefined,
  kind: "datasets" | "runs",
  segments: string[],
  create: boolean,
  consume: (directory: StorageDirectory) => Promise<T>
): Promise<T> {
  if (process.platform !== "win32") {
    let directory = kind === "datasets" ? await datasetParent(owner, create) : await runParent(owner, create);
    for (const segment of segments) directory = await checkedChildDirectory(directory, segment, create);
    return consume(directory);
  }

  const dataDir = owner?.dataDir ?? legacyDataRoot();
  const database = openVdtDatabase(process.cwd(), { dataDir });
  const opened: WindowsStorageDirectory[] = [];
  try {
    let directory = getWindowsStorageForProfile(database.dataDir);
    const project = owner ? ["projects", owner.projectId] : [];
    const relative = owner && kind === "datasets" ? ["files"] : ["data-discovery", kind];
    for (const [index, segment] of [...project, ...relative, ...segments].entries()) {
      requireDataId(segment, "storage segment");
      directory = openWindowsChild(directory, segment, create && index >= project.length);
      opened.push(directory);
    }
    return await consume(directory);
  } finally {
    try {
      for (const directory of opened.reverse()) directory.close();
    } finally {
      database.close();
    }
  }
}

function openWindowsChild(parent: WindowsStorageDirectory, name: string, create: boolean): WindowsStorageDirectory {
  try { return parent.openChild(name); }
  catch (error) {
    if (!create || !isMissing(error)) throw error;
    try { return parent.createChild(name); }
    catch (conflict) {
      if ((conflict as NodeJS.ErrnoException).code !== "EEXIST") throw conflict;
      return parent.openChild(name);
    }
  }
}

async function withChildDirectory<T>(
  parent: StorageDirectory, name: string, create: boolean, consume: (directory: StorageDirectory) => Promise<T>
): Promise<T> {
  requireDataId(name, "storage segment");
  if (typeof parent === "string") return consume(await checkedChildDirectory(parent, name, create));
  const child = openWindowsChild(parent, name, create);
  try { return await consume(child); }
  finally { child.close(); }
}

async function readStorageFile(
  directory: StorageDirectory, name: string, maximumBytes: number, analysis?: { signal?: AbortSignal | undefined }
): Promise<Buffer> {
  if (typeof directory === "string") return readRegularFile(path.join(directory, name), analysis);
  checkAnalysisCancellation(analysis?.signal);
  try {
    const result = directory.read(name, maximumBytes);
    checkAnalysisCancellation(analysis?.signal);
    return result;
  } catch (error) {
    if (analysis && (error as NodeJS.ErrnoException).code === "EBADMSG") {
      throw new DataApiError("The retained source exceeds its declared size or changed while it was read.", 409, "DATA_SOURCE_INTEGRITY_FAILED");
    }
    throw error;
  }
}

async function writeExclusiveStorageFile(directory: StorageDirectory, name: string, content: Uint8Array | string): Promise<void> {
  if (typeof directory === "string") {
    await writeFile(path.join(directory, name), content, { flag: "wx", mode: 0o600 });
  } else {
    directory.writeExclusive(name, typeof content === "string" ? Buffer.from(content) : Buffer.from(content.buffer, content.byteOffset, content.byteLength));
  }
}

async function writeImmutableWindowsRecord(directory: WindowsStorageDirectory, name: string, content: string): Promise<void> {
  const bytes = Buffer.from(content);
  if (bytes.byteLength > nativeRecordLimit(name)) {
    throw new DataApiError("Data storage record exceeds its supported size.", 413, "DATA_FILE_TOO_LARGE");
  }
  const stage = `data_${randomUUID()}.tmp`;
  directory.writeExclusive(stage, bytes);
  try { directory.publish(stage, name, bytes); }
  catch (error) {
    removeWindowsStage(directory, stage);
    throw error;
  }
}

function removeWindowsStage(directory: WindowsStorageDirectory, stage: string): void {
  try { directory.unlink(stage); }
  catch (error) { if (!isMissing(error)) throw error; }
}

async function replaceStorageFile(directory: StorageDirectory, name: string, content: string): Promise<void> {
  const stage = `data_${randomUUID()}.tmp`;
  if (typeof directory !== "string" && Buffer.byteLength(content) > nativeRecordLimit(name)) {
    throw new DataApiError("Data storage record exceeds its supported size.", 413, "DATA_FILE_TOO_LARGE");
  }
  await writeExclusiveStorageFile(directory, stage, content);
  if (typeof directory !== "string") {
    try {
      const lock = directory.acquireLock(`${name}.lock`);
      try {
        const bytes = Buffer.from(content);
        let previous: Buffer | undefined;
        try { previous = directory.read(name, nativeRecordLimit(name)); }
        catch (error) { if (!isMissing(error)) throw error; }
        if (previous) directory.replace(stage, name, previous, bytes);
        else directory.publish(stage, name, bytes);
      } finally { lock.close(); }
    } catch (error) {
      removeWindowsStage(directory, stage);
      throw error;
    }
    return;
  }
  const temporary = path.join(directory, stage);
  try { await rename(temporary, path.join(directory, name)); }
  finally { await unlink(temporary).catch((error: unknown) => { if (!isMissing(error)) throw error; }); }
}

async function datasetParent(owner: DatasetFileOwner | undefined, create: boolean): Promise<string> {
  if (!owner) return checkedDirectory(legacyDataRoot(), ["data-discovery", "datasets"], create);
  return projectDirectory(owner, ["files"], create);
}

async function runParent(owner: DatasetFileOwner | undefined, create: boolean): Promise<string> {
  if (!owner) return checkedDirectory(legacyDataRoot(), ["data-discovery", "runs"], create);
  return projectDirectory(owner, ["data-discovery", "runs"], create);
}

async function projectDirectory(owner: DatasetFileOwner, segments: string[], create: boolean): Promise<string> {
  requireDataId(owner.projectId, "projectId");
  if (owner.vdtId !== undefined) requireDataId(owner.vdtId, "vdtId");
  return checkedDirectory(owner.dataDir, ["projects", owner.projectId, ...segments], create);
}

async function checkedDirectory(root: string, segments: string[], create: boolean): Promise<string> {
  if (create) await mkdir(root, { recursive: true, mode: 0o700 });
  let directory = await realpath(root);
  for (const segment of segments) directory = await checkedChildDirectory(directory, segment, create);
  return directory;
}

async function checkedChildDirectory(parent: string, segment: string, create: boolean): Promise<string> {
  requireDataId(segment, "storage segment");
  const directory = path.join(parent, segment);
  if (create) await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
  const stat = await lstat(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new DataApiError("Source storage contains an unsafe directory.", 409, "DATA_STORAGE_PATH_UNSAFE");
  return directory;
}

async function readRegularFile(filePath: string, analysis?: { signal?: AbortSignal | undefined }): Promise<Buffer> {
  const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new DataApiError("Source storage contains an unsafe file.", 409, "DATA_STORAGE_PATH_UNSAFE");
    if (!analysis) return await handle.readFile();
    checkAnalysisSize(stat.size);
    checkAnalysisCancellation(analysis.signal);
    const bytes = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      checkAnalysisCancellation(analysis.signal);
      const { bytesRead } = await handle.read(bytes, offset, Math.min(1024 * 1024, bytes.length - offset), offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    checkAnalysisCancellation(analysis.signal);
    const trailing = await handle.read(Buffer.allocUnsafe(1), 0, 1, offset);
    if (offset !== bytes.length || trailing.bytesRead) {
      throw new DataApiError("Stored source changed while it was read.", 409, "DATA_SOURCE_INTEGRITY_FAILED");
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

function cacheKey(id: string, owner?: DatasetFileOwner): string {
  return `${owner?.dataDir ?? legacyDataRoot()}:${owner?.projectId ?? "legacy"}:${owner?.vdtId ?? "legacy"}:${id}`;
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

function legacyDataRoot(): string {
  if (process.env.VDT_DATA_DIR) return process.env.VDT_DATA_DIR;
  if (process.env.NODE_ENV === "test") {
    const workspace = process.cwd().replace(/[^A-Za-z0-9_.-]+/g, "_").slice(0, 160) || "workspace";
    return path.join(os.tmpdir(), "vdt-studio-storage-test", workspace, String(process.pid));
  }
  return path.join(process.cwd(), ".vdt");
}
