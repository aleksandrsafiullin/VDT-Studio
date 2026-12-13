/** Held in this tab only. Neither the instruction nor provider data is kept. */
export interface AgentStartTicket { id: string; hash: string }

export function validStartId(id: unknown): id is string {
  return typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
}

export function validStartHash(hash: unknown): hash is string {
  return typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash);
}

async function sha256(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function createStartTicket(body: string): Promise<AgentStartTicket> {
  const id = crypto.randomUUID();
  return { id, hash: await sha256(id + "\n" + body) };
}

export async function expectedStartRunId(id: string): Promise<string> {
  return "start_" + (await sha256("vdt-agent-start-v1:" + id)).slice(0, 32);
}

export interface PendingStart extends AgentStartTicket {
  createdAt: number;
  stop: boolean;
  conversationId?: string | undefined;
}

// Session storage isolates tabs. Keep a bounded memory fallback for WebKit
// profiles that deny storage, and never retain the submitted request itself.
const memory = new Map<string, PendingStart>();
const key = (scope: string) => "vdt-pending-start:" + scope;
export function retainStart(scope: string, pending: PendingStart) {
  memory.set(scope, pending);
  if (memory.size > 16) memory.delete(memory.keys().next().value!);
  try { sessionStorage.setItem(key(scope), JSON.stringify(pending)); } catch { /* Memory only. */ }
}

export function pendingStart(scope: string): PendingStart | undefined {
  let ticket = memory.get(scope);
  if (!ticket) {
    try { ticket = JSON.parse(sessionStorage.getItem(key(scope)) ?? "null"); } catch { return; }
  }
  if (!ticket || !validStartId(ticket.id) || !validStartHash(ticket.hash) || typeof ticket.stop !== "boolean"
    || (ticket.conversationId !== undefined && (typeof ticket.conversationId !== "string"
      || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(ticket.conversationId)))
    || !Number.isSafeInteger(ticket.createdAt) || ticket.createdAt > Date.now() + 60_000) return;
  return ticket;
}

export function forgetStart(scope: string, ticket: AgentStartTicket) {
  if (pendingStart(scope)?.id !== ticket.id) return;
  memory.delete(scope);
  try { sessionStorage.removeItem(key(scope)); } catch { /* Memory only. */ }
}
