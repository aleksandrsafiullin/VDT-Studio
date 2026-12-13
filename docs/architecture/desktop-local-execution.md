# Desktop Local Execution

## Subscription chat and local dictation

The packaged launcher owns a protected startup marker. Its web child can
register supported signed-in Claude Code and Codex sessions on Apple silicon
and Windows x64. The private sidecar owns a separate offline speech worker.
The Rust executable embeds the worker digest after signing and supplies the
path beside bundled Node. The packaged sidecar starts in its own resource
directory regardless of the launcher working directory. The development
sidecar override is ignored for a bundled launch. Each installation includes the executable and
license. Model downloads remain a separate choice. [Transport](runtime-protocol.md).

## Desktop source changes under qualification

Both desktop foundation jobs verify the checked-in runtime and parser
before regeneration and check the tracked files afterwards. The Windows
validation workflow runs a second hosted x64 installation on the downloaded
installer under a standard account. See [installed smoke scope](../implementation/OPEN_ALPHA_W8_2026-11-13.md).

A manual update check uses the same-origin desktop web route and a fixed
GitHub release feed. The host never launches an installer. The macOS preview
reports the observed system variant and supported context profile. No new
Apple provider is admitted by this update check. See [delivery status](../implementation/AI_FIRST_DELIVERY_2026-12-13.md).

## Apple AI preview helper resources

An explicitly built Apple silicon preview includes a Foundation Models helper
and a Speech and AVFAudio helper under `Contents/Helpers`. The package signs
each helper and seals a versioned manifest containing its post-signature
digest. The Rust packaged hosts clear inherited helper configuration, verify
the bundled resources and pass only trusted paths and hashes to their private
Node processes. The owner rechecks the file identity before launch. Other
builds continue with their existing provider routes. The helpers do not open
listeners. [Transport contract](../implementation/APPLE_FOUNDATION_MODELS_TRANSPORT_2026-11-25.md)

The sealed preview manifest keeps the analytical first-install switch off.
When a qualified desktop build enables the separate switch, an untouched
profile can choose Apple after the host admits the system model for the
current language. Upgrades retain earlier provider records. Explicit
selections are stored separately from this default, and the admitted Apple
binding is kept only in memory. Restoring an unchanged credential preserves
any pending availability check. Restart, foreground and chat admission
recheck local readiness. An unavailable selected Apple route needs explicit
recovery and carries no credentials for another backend. Closing the rollout
switch blocks the automatic selection until the user chooses a supported
model. An explicit Apple preview remains available where the host enables it.
Running sessions stay bound to their original execution. The native API gives
the model identity and OS build but exposes no private model weight revision.

The completion sidecar imports the narrow `model-bridge/local-runtime` entrypoint;
Supervisor checkpoint engines remain in `model-bridge/node`. Filesystem skill
storage has a separate `storage/skills` entrypoint. These boundaries prevent
completion-sidecar startup from eagerly loading SQLite migration assets through
unrelated package exports. Sidecar launch tests exercise the generated bundle.

## Local harness integration (2026-11-02)

Desktop adds ai_harness_settings over the private harness_settings method. The thirteen-preset catalog includes Pi RPC alongside ACP/native adapters. Independent Suggested KPI modelReasoning values cross the existing complete/smart_execution boundary; false is retained as explicit Off rather than omitted. Smart identity admission accepts registered harness IDs throughout Rust and the sidecar; provider resolution and custom executables remain host-owned. Source/pipe checks are distinct from native packaged execution qualification. See [Harness connections](../HARNESS_CONNECTIONS.md).

The same metadata command discovers Smart reasoning for manifest-owned Ollama,
LM Studio and vLLM. The desktop view does not query a web server on another host
for the selected local model's capabilities. API Smart capabilities use their
existing credential-scoped provider boundary. No command can provide an arbitrary
local model endpoint or executable.

Chat starters reuse the private completion command for local CLI and model
connections. Packaged Cursor generates them through its managed, qualified
model and isolated runner using a single read-only segment. The terminal result
passes the same model, workspace and tool-event checks as other Cursor segments.

## Smart preparation and metadata boundary

An explicit managed Ollama request can carry up to 60 seconds in
`timeoutMs` on the private completion path. The desktop deadline observes
the selected lower user limit. Automatic preparation retains 15 seconds.
The [installed connection probe](../implementation/OPEN_ALPHA_W8_2026-11-13.md#manual-connection-check-on-an-installed-validation-build)
tests the older package separately from this source change.

The existing `ai_complete` command/task registry carries the compact read-only
Smart task to the common one-completion runtime. Selected model and manifest
endpoint authority remain host-owned; there is no full-agent/deepen session per
preparation. The Smart-only client waits for the same completion after cancellation,
rejects late success and quarantines unconfirmed owned cleanup. General agent
cancellation/profile behavior is unchanged.

`ai_smart_execution` now supplies actual settings-time/revalidation metadata over
the strict `smart_execution` sidecar method. It admits registered harness backends, with a 5 s/lower
budget and no frontend executable/endpoint authority. Metadata cancellation has
an owned framed writer shared by Smart completions, and waits for the original
request to close without waiting behind its Rust response mutex. Strict real
pipe and synthetic Tauri fixtures cover stable identity, selected model, closed
fields, cancellation and cleanup uncertainty. Rust sources passed parser checks;
no actual Rust build, native package or live model qualification is claimed.
Local Chrome editor integration/prepared latency fixtures passed; these do not
qualify native execution. See
[validation](../PRODUCTION_READINESS.md#smart-kpi-validation).

Last reviewed: **2026-07-23**.

VDT Studio Desktop is the required host for seamless subscription CLI and local-model execution. Hosted web mode remains API/BYOK only.

## Current Shell Boundary

`apps/desktop` contains the Tauri shell foundation. The shell loads the existing web frontend with `NEXT_PUBLIC_VDT_APP_MODE=desktop` and exposes only these reviewed commands:

- `ai_list_backends`
- `ai_detect_subscription_clis`
- `ai_test_backend`
- `ai_list_models`
- `ai_complete`
- `ai_smart_execution`
- `ai_cancel`
- `ai_get_run`
- `open_provider_auth`
- `speech_request`
- `get_app_mode`

The Rust command implementations route through `src-tauri/src/sidecar_host.rs`, which owns sidecar auto-start, shutdown cleanup and framed pipe requests. The shell explicitly enables `withGlobalTauri` for the frontend's `window.__TAURI__.core.invoke` bridge; no generic native plugin permissions are added. The desktop app setup starts the managed runtime state on launch, and the frontend desktop execution client calls these reviewed commands instead of web runner routes when the Tauri bridge is present.

`open_provider_auth` is a narrow provider-authentication command. For Cursor, the sidecar resolves the executable from reviewed aliases and runs only the manifest-owned `login` argument, with a bounded timeout and output buffer. The provider owns the browser confirmation and credential storage; after the child exits, the runtime verifies the CLI session before reporting success. Executable paths, arguments, environment values and credentials are never accepted from the frontend. Providers without a reviewed managed login command remain instruction-only and return provider-owned guidance/documentation.

Settings `ai_test_backend` checks subscription CLI/session readiness using the reviewed provider probe and succeeds only for an installed backend reporting `ready`. It does not submit an additional VDT completion. Adapters without a usable status command may still use their bounded minimal connection prompt. Local HTTP backends retain the registered schema connection probe. The frontend rejects missing, malformed or unsuccessful Test/Auth responses and preserves native IPC error messages as actionable errors instead of treating an empty response as success.

Backend connection tests, model listing and provider sign-in dispatch their
blocking sidecar calls through Tauri's async runtime. The native event loop can
continue handling window input while those calls wait. Command arguments,
results and sidecar serialization are unchanged by this dispatch change, which
uses the existing probe deadlines for each backend. Installed
responsiveness during Windows Cursor CLI startup remains to be checked.

Codex detection and default execution share the node-only installed-executable selector. It chooses the newest recognizable safe Codex CLI already on the host's `PATH`, using bounded isolated `--version` probes; model discovery and detected session-binding wiring then use that selected executable. Equivalent versions retain `PATH` priority, and a stable version outranks its same-core prereleases. No app-specific executable path, installation/update step, model catalog or frontend executable override is introduced. Native Windows process-tree cleanup and packaged desktop execution of this selection path still need platform evidence.

## Windows packaged web host

The Windows x64 build path bundles Node and the production Next server. The
Tauri host reserves its WebView origin with an exclusive IPv4 loopback listener,
retains the listener independently of its proxy thread, and verifies the
private server's process on each connected socket before forwarding data.
The listener uses nonblocking accepts. Each admitted client stream switches
to blocking I/O before the proxy applies bounded read and write timeouts, so
idle WebView connections wait for bytes or time out.
The origin and one-use bootstrap are checked by the shared HTTP guard. The
Windows host uses a private activation pipe and kill-on-close Job Objects for
the web runtime and sidecar. After activation, the host waits up to 60 seconds
for the web runtime's private readiness frame. This gives cold starts more
time under x64 emulation or filesystem contention. If the deadline expires,
the host stops the runtime and reports startup failure.
The Next.js startup hook imports Windows storage inside the Node.js branch of its
`NEXT_RUNTIME` check so the Edge compiler can omit the Node.js-only dependency.
At runtime, storage admission requires Windows and the private host activation.
This implementation is not an installed-platform
support claim; Windows project storage admission and native qualification are
tracked in [W7](../implementation/OPEN_ALPHA_W7_2026-11-13.md) and
[W8](../implementation/OPEN_ALPHA_W8_2026-11-13.md).

## Packaged macOS Alpha Web Host

A macOS release build creates its WebKit window after the app-owned Next.js server
accepts requests. The Rust host binds and retains `127.0.0.1:37541` and passes the
open socket to its packaged Node child. A private startup frame authorizes a
one-time navigation that sets an HttpOnly, SameSite cookie. The server checks
the direct Host, origin and session before forwarding requests to Next.js.
WebKit navigation stays on the owned origin. The Tauri capability grants the
main window on this exact macOS origin only the existing reviewed commands.

The web server reads the verified release build and bundled skill resources
inside the app. It keeps the Next.js route cache in memory so that serving pages
does not modify signed resources. The desktop host passes its writable data path
and its embedded Node executable to the private AI sidecar. The same approved
pipes carry Smart metadata, completions and cancellations. The web server exits
on loss of the host pipe. The Tauri exit event reaps both children.

## Packaged Cursor Checkpoint Admission

Before creating the Next server, the packaged web bootstrap can load a
self-contained `cursor-isolation.cjs` resource from the app bundle. This
requires the Windows native activation or the macOS inherited listener.
The bootstrap uses its compiled platform and architecture manifest to
verify the resource's digest and evaluates the same measured bytes. The
native package scripts build the module from archived release source and pin
the generated resource digest into the bootstrap. Windows also pins the exact
compiled worker and preload bytes. Module dependencies are bundled or
restricted to Node built-ins. The archived qualification records pin the
vendor payload and policy independently of the runtime resource digest.
Renderer requests, user preferences and environment switches supply no
admission evidence.

The resource supplies a trusted native runner and per-run private environment
to the server. The server compares the current complete vendor payload,
isolation policy, CLI version, runtime and VDT tool catalog with the accepted
evidence before registering an immutable binding for each matching Grok
model. Each model has a separate runner and session scope. An evidence
mismatch leaves that model unavailable. The native runner
fences each launch to that identity so updates cannot replace the measured
process. This profile retains Cursor's permission allowlist and disables its
nested sandbox because the approved OS runner owns isolation enforcement.
The runner verifies the exact vendor config before launch. Opaque Cursor
state remains in one private profile across checkpoints. Each platform
discovers the official per-user CLI only when a connection is requested.
Missing CLI, unrecognized versions, policy mismatch and missing dedicated
credentials leave admission closed. An exact model remains bound to the
original engine and private session for its whole run.

Standard desktop Settings uses the native-bootstrapped, same-origin connection
route to read availability or start a fixed vendor browser sign-in. Its input
contains no executable path, arguments or secret. Dedicated credentials live
under the app's local data and enter the model runner only inside per-run
private state. The separately installed Cursor CLI and the user's normal
Cursor settings remain outside the delivered package.

The approved-host egress broker drains the final response and releases the
local CONNECT socket once the upstream socket fully closes. The Windows
worker gives each CLI process a bounded pool of single-use pipe endpoints
behind the broker's concurrent connection cap. Its Node permission flags
deny child process creation before the Windows-specific libuv pipe retry
path. The Job and LPAC enforce process and resource isolation.
The Windows activation converts Tauri's extended local drive spelling to
the same canonical resource path used for worker and preload verification.

## Disabled Surfaces

`speech_request` delegates the closed local voice-input operations to the private sidecar. It accepts only operation/model/language/job/audio fields, never native paths or executable arguments. The downloader installs pinned whisper.cpp binaries and model weights only after explicit confirmation. macOS microphone purpose text/audio-input entitlement are included in the desktop configuration; native packaged permission prompts and Windows behavior still require qualification. See [Voice input](../VOICE_INPUT.md).

The desktop scaffold intentionally does not enable generic native plugins or commands for:

- arbitrary command execution;
- arbitrary file reads or writes;
- opening arbitrary paths;
- passing executable paths, arguments, environment values, or credentials to frontend code.

`pnpm desktop:verify` statically checks the Tauri config, default capability file, Rust command surface, reviewed sidecar host boundary, app-setup auto-start, startup-handshake timeout and shutdown cleanup contract.

Desktop resource preparation and verification share a deterministic skill-library hash. Platform metadata (`.DS_Store`, AppleDouble `._*`, `Thumbs.db`, `desktop.ini`) is excluded from copying and hashing; all ordinary product files remain covered. `.gitattributes` fixes LF checkout bytes for the hashed launchers, runtime, manifest and skill trees. Preparation preserves unexpected existing files and fails when they differ from the canonical library. The POSIX execute-bit check applies on POSIX hosts; Windows still requires and hashes the reviewed `.cmd` resource. Nested pnpm operations use its JavaScript entrypoint through Node rather than executing a Windows command shim. These are packaging checks, not native Windows installer evidence, and the private runtime protocol is unchanged.

## Runtime And Remaining Work

The private runtime protocol is documented in `docs/architecture/runtime-protocol.md` and implemented in `packages/local-runner/src/sidecar/protocol.ts`.

The repository includes verified POSIX and Windows sidecar launchers at `apps/desktop/src-tauri/sidecars/vdt-local-runtime` and `apps/desktop/src-tauri/sidecars/vdt-local-runtime.cmd` plus a bundled Node runtime at `apps/desktop/src-tauri/sidecars/vdt-local-runtime.mjs`; the Tauri config declares all of them as bundle resources alongside the integrity manifest. The sidecar backend list includes both manifest fields and desktop status fields (`backendId`, `mode`, `status`) so the Rust host can parse the same payload it verifies in Node tests. The current hosts auto-start on app setup, time out failed startup handshakes, clean up the child process on shutdown, and fail closed after repeated sidecar crashes. Remaining release work is replacing the Node runtime bundle with a self-contained packaged sidecar binary, native build verification, production restart/backoff hardening, signed installer configuration and end-to-end desktop runtime validation.


## macOS Shortcuts qualification

The opt-in composer adapter exchanges opaque scope tokens with its owning packaged macOS WebView. The private command requires the explicit qualification build feature and the authenticated `main` window on the packaged loopback origin. Consent is scoped to the visible window and begins off. Presentations can focus existing controls. Scope, capture and review identity are checked again in the composer.

The explicit macOS package option links the Swift implementation and stages App Intents metadata before signing. A full qualification package, its signed installation, and observed Shortcuts discovery remain qualification gates. [App Intents integration and qualification](../../apps/desktop/native-checks/app-intents/README.md)
