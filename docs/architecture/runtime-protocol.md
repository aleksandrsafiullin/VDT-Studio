# Runtime Protocol

## Local recognition process

The browser continues to use private speech operations and opaque session
IDs. The status reply can include a recommended model ID. A verified worker
receives a sequence number and WAV length as two little-endian u32 values,
then one 16 kHz mono PCM16 WAV. Its reply echoes both numbers, a u32 UTF-8
length and the text. Sequence zero announces the backend before the first
request. Only one frame is pending. Invalid lengths, sequence mismatches
and late responses cannot update a new session. The process owns no network
listener. [Lifecycle](../VOICE_INPUT.md#recognition-and-latency).

## Reading interrupted runs

The web host accepts a same-origin `POST /api/agent/runs/recovery` with a
project ID and VDT ID. The list can be scoped by conversation. Reading one
report requires both conversation and run IDs. The endpoint returns
non-cacheable JSON and does not transfer execution authority. It adds no
sidecar message or new on-disk schema.

History lookup opens an existing profile through a read-only SQLite connection
and verifies the current schema and migration evidence. Listing commands,
rejecting a lookup or inspecting an active run leaves pending revisions alone.
An eligible report opens the ordinary database, where startup recovery still
finishes expired revision attempts under ADR-004. The host checks the scope,
request hash and execution owner again before loading the report. Reading a
report never calls a model.

For a ticketed submission the browser verifies the server's run ID against
the ID derived from the original start ticket and the public snapshot.
The same check applies after a lost start response. A mismatch cannot
admit a different command into the current editor.

## Apple capability and update status

The preview can report the system model display name and variant when
available. The host rechecks the variant and the supported context size
before sending a request. Manual update checks use the desktop web host
POST /api/support/updates. They add no sidecar method.

## Apple local preview on macOS

The packaged web host and runtime sidecar have independent verified helper
paths. The analytical helper exchanges one bounded JSON request and response
through private child-process stdio. The host rechecks the bound OS variant,
locale and context budget before dispatch. Analytical actions still travel
through the Supervisor and Gateway. The packaged speech path extends the
existing `speech` method with bounded Apple status, asset setup, recognition,
preview and local synthesis operations. Settings, capability probes and
previews grant no analytical or approval authority.

Notification synthesis uses a scoped one-use grant over the private IPC path.
On macOS, the native host also passes the packaged web process a dedicated
inherited Unix socket for proof-bearing capture. The authenticated same-origin
speech route forwards only capture calls through that socket. It uses the
existing verified sidecar, speech request schema and one-capture admission.
The native host isolates bridge-owned captures from the ordinary native command.
Bridge frames bind their replies to request IDs and cap both payload size and
outstanding requests. There is no listener address or browser-controlled path.

The web host issues the one-use proof only from a completed, bound recognition
job. Before admission the Supervisor checks the local session over the same
socket and then checks the question, transcript hash, working revision and
saved revision head before consuming the proof. The localhost development path
still handles these proofs within one host process. Other Desktop builds and
captures with unavailable proof keep clarification text editable for manual
submission. [Voice input](../VOICE_INPUT.md)

## Local harness integration (2026-11-02)

The version-1 private protocol adds harness_settings with action/profile/removeId and generalizes smart_execution to registered harness backend IDs. Smart metadata and completion accept the independently selected modelReasoning value; explicit false is preserved, validated and included in execution identity. Task requests cannot supply executable/configuration fields. Custom definitions are validated and atomically saved by the host; the UI retains only selection identity. See [Harness connections](../HARNESS_CONNECTIONS.md).

Smart model/reasoning discovery also admits the manifest-owned `ollama`,
`lm_studio` and `vllm` backends through the same `smart_execution` method and
`ai_smart_execution` command. Their endpoints remain owned by the host manifest;
no relative HTTP fallback or new native command is needed in the desktop view.

## Windows packaged process activation

On Windows, the bundled Node process first waits for the private `start\n`
frame. The Rust host only sends it after assigning that process to a
kill-on-close Job Object. The activation frame is consumed by the bundled
entrypoint; the sidecar then uses the same hello/ready and newline-framed
JSON protocol as the other hosts. See [W8](../implementation/OPEN_ALPHA_W8_2026-11-13.md)
for the separate Windows web host and qualification status.

## Local macOS Alpha Packaging

The signed local app includes Node for both the web server and the private
sidecar. Its web listener serves the existing project and editor routes behind
a per-launch session. CLI completion, provider authentication and Smart metadata
still use the native command allowlist and version 1 private framing. The host
runs CLI discovery and cancellation off the WebKit event thread. It sends a
cancel frame only while the request still owns the sidecar writer.

## Smart completion registration (partial product integration)

The private handler passes its transport identity to the host parser.
The existing `timeoutMs` on an Ollama suggestion can carry an explicit
foreground budget of up to 60 seconds. Generic HTTP completion retains
the 15-second cap. The dedicated web suggestions service accepts an
optional boolean `foreground` and checks for a trusted, managed Ollama
binding before allowing the larger budget. No new pipe fields are needed.

The existing `complete` method now admits the registered
`suggest_incoming_kpis` / `suggest-incoming-kpis-v1` compact input/output contract.
The separate metadata-only native command `ai_smart_execution` maps to the strict
`smart_execution` pipe method with `{backendId,model?,modelReasoning?,timeoutMs?}`
and a host UUID request ID. Deadline is at most 5 s/lower raw budget. Endpoint,
executable, flags, environment, credentials and model-facing writes remain excluded.
It dispatches the same separate one-completion executor as paired/managed paths,
without agent bootstrap, tools/research/repair or conversations. Task-fixed caps
are enforced in the runtime rather than silently dropped provider wire options.

Native Smart `ai_cancel` delivery alone is not terminal proof. The webview keeps
`ai_complete` pending until the same owned invocation returns; bounded unknown
cleanup is a sticky quarantine, and a valid late result after deadline is rejected.
The common runtime workspace lane also covers clients recreated after reload.
Transport/process ownership is host-session state and does not implement W0.2
coordination. Existing broad pipe/frame bounds still apply, while Smart enforces
24 KiB input/16 KiB final/64 KiB stream locally. Native settings admission and
revalidation now use their actual host descriptor over IPC, with no relative HTTP
fallback in static Tauri. The metadata admission reserves cancellation before
dispatch; its framed writer can signal cancellation while the response mutex is
occupied. The same reserved writer handles only Smart completions, so native
`ai_cancel` can reach their controller during the blocking response read; ordinary
full-agent request/cancel semantics remain unchanged. The webview awaits that same request's terminal outcome. Shared
probe deduplication/quarantine applies before scheduler identity exists. Real pipe
fixtures and synthetic native invoke checks passed; Rust build, packaged native
UI, live execution and performance remain unqualified.

Last reviewed: **2026-07-23**.

VDT Studio Desktop will communicate with the embedded local AI runtime through private pipes, not through a browser-accessible localhost HTTP service.

The protocol implementation lives in `packages/local-runner/src/sidecar/protocol.ts`. It defines newline-framed JSON messages with:

- `protocolVersion: 1`;
- strict message type validation;
- request method allowlisting;
- method-specific payload field allowlisting;
- bounded frame size;
- duplicate request ID tracking;
- response correlation checks;
- malformed stdout-log detection.

`packages/local-runner/src/sidecar/host.ts` adds the first process-host lifecycle layer for:

- startup handshake over private pipes;
- bounded startup-handshake timeout;
- request/response correlation;
- cancellation message delivery;
- pending-request rejection on process crash;
- bounded repeated-crash failure;
- explicit shutdown cleanup.

`packages/local-runner/src/server/runtime.ts` owns backend execution state independently from the localhost HTTP transport. `packages/local-runner/src/sidecar/runtime.ts` exposes that runtime over the framed pipe protocol, so backend listing, provider tests, completions, cancellations, run lookup and reviewed provider authentication can execute without pairing codes or browser-accessible ports. The `open_provider_auth` payload accepts only a backend ID; Cursor's executable and fixed `login` arguments remain sidecar-owned, concurrent logins are rejected and raw CLI output is not returned to the webview.

The sidecar `test_backend` method checks subscription CLI/session readiness and returns success only when the reviewed provider probe reports `ready`; it does not create a completion run. Local HTTP backends still use `connection-test-v1`. The standalone HTTP runner's `/v1/backends/:id/test` remains a full schema probe for development diagnostics. Detection results sent to the webview use concise fixed diagnostic guidance, and protected model lists are queried only for verified sessions.

The Rust desktop shell routes reviewed Tauri commands through `apps/desktop/src-tauri/src/sidecar_host.rs`, which starts the platform-specific packaged sidecar from Tauri's resource directory or an explicit development override and communicates over private stdio pipes. Before launch, the host reads `vdt-local-runtime.manifest.json` and verifies SHA-256 digests for the checked-in POSIX launcher, Windows `.cmd` launcher, runtime bundle or future self-contained binary. Startup waits for the private hello/ready handshake with a bounded timeout and kills the child on failure. The checked-in launchers start `apps/desktop/src-tauri/sidecars/vdt-local-runtime.mjs`; the bundle removes launch-time dependency on `tsx`, `node_modules` and workspace source files. Self-contained binary packaging, native build verification, signed distribution and production-grade restart/backoff remain release work.

The desktop shell starts the managed runtime during Tauri app setup so normal users do not need a runner pairing step or manual sidecar launch. `DesktopRuntime` owns the child process and drops it on shutdown, while `SidecarProcess` terminates and waits for the child to avoid orphaned local runtime processes.

The reviewed `speech` request method exposes only the closed voice-input operation/payload catalog. Transcription submissions return immediately and clients poll bounded job results over the same pipe. Canonical 16 kHz mono WAV fragments are capped at 12 seconds and remain below the existing 1 MiB frame limit. If the verified Apple helper reports a waveform size overflow, the TTS result includes the overflow code and corresponding event identity. The composer can close that lease and submit smaller word-bounded fragments with distinct identities. Download URLs, executable paths and flags are runtime-owned. See [Voice input](../VOICE_INPUT.md).


## Verified local HTTP references

Version 1 optionally accepts `localHttpSelection` on `complete`,
`smart_execution` and `test_backend`. Its two bounded fields are
`profileVersion` and `modelRevision`, with the latter specified as a
SHA-256 digest. Verified calls also name the exact model. The sidecar resolves
the reference against a trusted in-process verifier for the exact provider,
model, revision, endpoint and task. Inference uses the resolved confined
transport and revalidates the pin at each dispatch. Requests cannot supply
an endpoint, verifier, offline flag or transport. `test_backend` uses its
own connection-test admission, separate from Smart or generation. Legacy
metadata reports an unverified processing boundary. A strict Local HTTP
host rejects omitted selections and unverified model discovery. The native shell forwards the
optional references on those same commands and existing callers retain
compatibility framing. The standalone runner and loopback development diagnostic
accept the same exact-model reference. A production proof source is pending.
