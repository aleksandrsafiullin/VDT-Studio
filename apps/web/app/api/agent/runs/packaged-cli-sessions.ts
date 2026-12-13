import { stat } from "node:fs/promises";
import type { SubscriptionCliModelOption } from "@vdt-studio/model-bridge";
import { resolveTrustedStorageWriteMode } from "../../vdt/storage-write-adapter";
import { matchesCliSessionBinding } from "./cli-session-model-binding";
import type { ExternalCliExecutionBindingDefinition } from "./execution-bindings";
import { confirmPackagedLogin, discoverPackagedCli } from "./packaged-cli-discovery";

export type DesktopCli = "codex" | "claude";
export interface DesktopCliProfile {
  readonly executable: string;
  readonly version: string;
  readonly models: readonly SubscriptionCliModelOption[];
}
interface Snapshot {
  readonly executable: string;
  readonly version: string;
  readonly fileIdentity: string;
  readonly bindings: ReadonlySet<string>;
}
type Register = (slug: DesktopCli, profile: DesktopCliProfile) => Promise<ReadonlySet<string>>;

const hostKey = Symbol.for("vdt-studio.packaged-web-host.v1");
export const cliShutdownKey = Symbol.for("vdt-studio.packaged-cli.shutdown.v1");

// The private packaged bootstrap defines this non-configurable data property
// after receiving the Mac listener or Windows native activation. Neither a
// desktop environment variable nor the development opt-ins attest the host.
export function packagedCliHostEnabled(): boolean {
  const marker = Object.getOwnPropertyDescriptor(globalThis, hostKey);
  return process.env.NODE_ENV === "production" && process.env.NEXT_PHASE !== "phase-production-build"
    && process.env.VDT_APP_MODE === "desktop" && resolveTrustedStorageWriteMode() === "desktop"
    && ((process.platform === "darwin" && process.arch === "arm64") || (process.platform === "win32" && process.arch === "x64"))
    && marker?.value === true && !marker.writable && !marker.configurable;
}

async function fileIdentity(executable: string) {
  const metadata = await stat(executable, { bigint: true });
  if (!metadata.isFile()) throw new Error("Unavailable CLI executable.");
  return [metadata.dev, metadata.ino, metadata.size, metadata.mtimeNs, metadata.ctimeNs].join("/");
}

function forBackend(backend: string) {
  if (backend === "codex_subscription") return "codex";
  if (backend === "claude_subscription") return "claude";
  return undefined;
}

/** The engine registry is immutable. Catalog refresh can add bindings or
 * suspend old ones, but never redirect an old model to a new executable. */
export class PackagedCliSessions {
  readonly #pinned = new Map<DesktopCli, string>();
  readonly #active = new Map<DesktopCli, Snapshot>();
  readonly #retryAt = new Map<DesktopCli, number>();
  readonly #pending = new Map<DesktopCli, Promise<void>>();
  #closed = false;

  close() {
    this.#closed = true;
    this.#active.clear();
  }

  async refresh(register: Register, bindingId?: string) {
    if (this.#closed || !packagedCliHostEnabled()) return;
    await Promise.all((["codex", "claude"] as const).map(async slug => {
      if (bindingId !== undefined && !bindingId.startsWith(slug + "_session_canary")) return;
      const pending = this.#pending.get(slug);
      if (pending) return pending;
      if (Date.now() < (this.#retryAt.get(slug) ?? 0)) return;
      const probe = this.#refreshOne(slug, register).finally(() => this.#pending.delete(slug));
      this.#pending.set(slug, probe);
      return probe;
    }));
  }

  async #refreshOne(slug: DesktopCli, register: Register) {
    let snapshot: Snapshot | undefined;
    try {
      const profile = await discoverPackagedCli(slug);
      if (!profile || this.#closed) return;
      const identity = await fileIdentity(profile.executable);
      const pin = JSON.stringify([profile.executable, profile.version, identity]);
      if (!this.#pinned.has(slug)) this.#pinned.set(slug, pin);
      if (this.#pinned.get(slug) !== pin) return;
      const bindings = await register(slug, profile);
      snapshot = { executable: profile.executable, version: profile.version, fileIdentity: identity, bindings };
    } catch {
      // Discovery failure is local to one provider. Never publish diagnostics
      // from a login command or retain a stale successful catalog on failure.
    } finally {
      if (snapshot && !this.#closed) this.#active.set(slug, snapshot);
      else this.#active.delete(slug);
      this.#retryAt.set(slug, Date.now() + (snapshot ? 60_000 : 3_000));
    }
  }

  admits(definition: ExternalCliExecutionBindingDefinition): boolean {
    const { capability, bindingId, modelId, reasoningEffort } = definition;
    const slug = forBackend(capability.backendId);
    if (this.#closed || !slug || !packagedCliHostEnabled()) return false;
    const snapshot = this.#active.get(slug);
    const base = slug + "_session_canary";
    return Boolean(snapshot?.bindings.has(bindingId)
      && capability.engineAdapterId === slug + "-resume-checkpoint-v1"
      && capability.cli.name === slug && capability.cli.version === snapshot.version
      && capability.qualification.platform.os === process.platform
      && capability.qualification.platform.arch === process.arch
      && capability.qualification.platform.runtimeVersion === process.version
      && (bindingId !== base || modelId === "auto")
      && matchesCliSessionBinding(bindingId, base, modelId, reasoningEffort));
  }

  /** A cached menu is not a login grant. Verify again before warming a
   * process or sending an analytical request, even inside the cache TTL. */
  async confirm(definition: ExternalCliExecutionBindingDefinition) {
    const slug = forBackend(definition.capability.backendId);
    if (!slug || !this.admits(definition)) return false;
    const active = this.#active.get(slug)!;
    try {
      if (active.fileIdentity === await fileIdentity(active.executable)
        && await confirmPackagedLogin(slug, active.executable)) return this.admits(definition);
    } catch { /* Login and executable errors share the same public failure. */ }
    if (this.#active.get(slug) === active) {
      this.#active.delete(slug);
      this.#retryAt.delete(slug);
    }
    return false;
  }
}
