# Local AI And Data Threat Model

## Local Skill editing and review

The [Markdown API](../adr/ADR-019-local-skill-markdown-editor.md) admits bounded
local, same-origin requests. The server resolves working paths. A new import
creates a package from the reviewed text. A stale version or changed working
file blocks an edit. The chat control references the original instruction and
saved selection. It grants no write permission. Review sends a limited tree
description to the selected authoring provider. Source measurements and file
notes are excluded. Review generated language for sensitive business terms
before publication. Redaction cannot infer all confidential names.

## Review and release-check boundaries

### Project sources and verification copies

Project and tree ownership, current attachment where required, the saved
revision and original bytes are verified on the server. Local file review
can expose client names and transactions to the analyst. Provider-assisted
analysis may send samples through the selected connection. Workbook text
and proposed categories cannot authorize changes. Verification copies of
[supported workbooks](../implementation/VDT_FILE_VERIFICATION_2026-12-17.md)
preserve original workbook content, including existing formulas. Treat the
copy with the same trust as the source. Host-generated cells distinguish
literal labels from calculated formulas.

### Other release checks

The [Windows diagnostic](implementation/OPEN_ALPHA_W8_2026-11-13.md#manual-connection-check-on-an-installed-validation-build)
uses a fixed validation archive and a verified, loopback-only model
server under a disposable runner profile. It skips installed subscription
probes to avoid invoking signed-in accounts. No project or credentials
are needed. The outcome cannot qualify trust in the installer publisher.

Review evidence can contain the current user request, business context,
corrections and project facts. Send it only through the selected connection.
The separate request has no Gateway, approval or search authority. Treat
review output as untrusted data. Reject malformed replies and stale results.
The local recovery proof binds the exact request to one start identifier.
Both the normal response and a lookup must identify the run derived from
that identifier. Two matching IDs within a response alone are insufficient
to transfer control of a run or send Stop. A mismatch leaves the original
request available for reconciliation.
The same-origin history lookup returns a bounded list of identifiers, timestamps
and statuses for one saved project and tree. It checks conversation ownership
before serving a report. Unknown owner liveness blocks recovery of an active
run. No prompt or credential is copied to a separate recovery log.

A manual GitHub update check shares normal network metadata with GitHub.
It sends no project, chat, local credentials or installation ID. The host
uses a fixed repository, bounds pages, bytes and time, and refuses redirects.
The app offers a release link and does not run an installer.

## Warm CLI processes on desktop and trusted development hosts

A production host must have the protected launcher marker, supported OS,
architecture and desktop storage authority. Ambient API keys and alternate
login homes are excluded from subscription discovery. Revalidate the login
and pinned launcher before use. A catalog timeout must never turn into a
paid completion. Headless development flags cannot open the production path.

The native host strips inherited speech worker path and digest overrides.
Its private sidecar checks the compiled digest against the bundled worker
and verifies the selected model. No worker choice, backend path or command
arguments come from a chat prompt. Stop or disconnect releases the process.
Synthetic installer test executables live only in the test profile.

The same-origin selection endpoint accepts an existing Claude or Codex
binding ID or null. It cannot set credentials, arguments, model strings,
workspace paths or prompts. A standby has no user task. Checkout is
exclusive. The host rechecks environment values and file metadata before
handoff. File metadata cannot attest to every operating-system login change.

The Claude stream disables tools, hooks, slash commands, Chrome and foreign
MCP servers. Codex disables native tools and requires the returned read-only
sandbox, no approvals, no environments and no inherited instructions. It
uses a temporary auth link and a separate VDT session store. A private
rollout may outlive a worker to support recovery. A hard host crash can
leave temporary files behind. Claude still uses the trusted login home.
No hard credential or platform isolation claim follows from process reuse.
Unexpected tool activity, mismatched identities and ambiguous exchanges
stop dispatch. [ADR-017](../adr/ADR-017-prestarted-cli-sessions.md) records
the remaining limitations.

## Apple AI and speech preview

The macOS host admits fixed, canonical helper paths from the sealed application
resources. It requires both executable digests to match the bounded manifest,
clears inherited helper settings and passes verified values only to the owning
web or sidecar child. The Apple model helper binds the system model variant,
OS build, locale and bounded native profile. It proposes operations through the
existing Supervisor, with tool, approval, revision and finish authority at the
Gateway. Local admission excludes research, delegation and implicit fallback.
The preview manifest requires `analyticalDefault: false`.

Speech capture uses a separate opt-in scoped grant. Notifications use browser
projection of recorded runtime events and a distinct, one-use local synthesis
grant. The grant bounds text, installed voice and playback scope. In localhost
development, a plain spoken answer also requires proof from the completed local
recognition job. The proof binds the exact live question and hash of the
transcript, expires, and is consumed once. It attests recognition of submitted
audio. Physical microphone origin and human intent require separate evidence.
Packaged clarification uses an editable draft and any mutation approval uses
the visual review. End-to-end installed offline execution and separate process
and OS-service egress observation remain release gates.

## Local diagnostics and build identity (2026-11-13)

Support reports are explicit local allowlisted snapshots with preview before
download. They do not transmit telemetry or submit issues. Default reports omit
model identifiers, credential fields, raw errors/prompts, project/file content
and personal paths. Model identifiers require an unchecked opt-in with a
private-name warning and a fresh preview; configured secrets and recognized key
signatures remain excluded. The metadata endpoint exposes only compiled
version/commit/build time and bounded platform/runtime fields through local
admission. See [W4](../implementation/OPEN_ALPHA_W4_2026-11-13.md).

Interrupted structured run recovery requires verified process death and an exact
durable owner/epoch/binding transaction. Host/boot evidence remains internal;
absence from a process-local map does not authorize takeover. Unsupported legacy,
external or ambiguous states remain blocked pending a separate safe continuation
path. See [W1](../implementation/OPEN_ALPHA_W1_2026-11-13.md) and the
[independent review](../implementation/OPEN_ALPHA_INDEPENDENT_REVIEW_2026-11-13.md).

Windows owner evidence comes only from the admitted, manifest-verified native
addon. Its fixed-size registry/kernel queries return no identity on unsupported,
malformed or inaccessible OS evidence and do not block ordinary app startup.
Native boot-GUID tokens use a distinct version from earlier CIM timestamp
tokens; mismatched versions cannot establish process death. No request,
environment-provided identity or legacy PID is promoted into trusted evidence.
The failed owner-less installed run remains eligible only for saved-copy
continuation. Mac/Linux retain their original failed-probe caching behavior.

## Bounded baseline edits

Direct OpenAI and Ollama can receive the user's instruction, current
numbers, identifiers, labels, units and goal for an eligible proposal.
Use an approved provider for that data. A model response grants no write
authority. For groups, only the live host resolves the exact input list
and verbatim evidence against the current builder revision. One validated
group uses the existing mutation pipeline. A deferred response cannot
expand a recognized single edit to an unrelated node or scenario. Stale
or incomplete proposals cannot continue the compact sequence.

## Loopback model admission

Local HTTP connectivity uses a host-owned manifest and a literal loopback endpoint.
The adapter rejects known cloud aliases, remote targets and automatic redirects.
An ordinary Ollama, LM Studio or vLLM listener and its model catalog establish
connectivity only. Legacy completions and metadata therefore have an unverified
processing boundary, including when the listener exposes an OpenAI-compatible API.

A verified Local HTTP selection references an exact host profile version and
SHA-256 model revision. A trusted in-process resolver must match that reference
to the configured provider, exact model, endpoint and task. The resolver must
supply a transport that confines the runtime's network access and holds the
selected model revision pinned while it executes. The fetch boundary rechecks
the current admission on every call and permits only the applicable loopback
completion or model metadata request. Caller values, localhost, model names and
catalog responses confer no offline authority. Missing or stale evidence fails
before the inference request. Current production constructors supply no such
loopback resolver. A strict host configuration can also reject omitted pins and
unverified model listing. CLI and API execution keep their respective boundaries.

For L01, timing through the unchanged compatibility route can document observed
connectivity and performance with locality recorded as unverified. For an offline
measurement fixture, pin the installed model digest, record the isolated runtime
configuration with cloud execution disabled, and scope both network confinement
and independent egress observation to the app, helper and model runtime. Record
the fixture identity and distinguish completed offline inference from a separate
attempted-egress observation. A successful loopback response alone supplies
neither observation.

## Packaged macOS Alpha Boundary

The signed Apple Silicon alpha serves its web interface over an app-owned
IPv4 loopback socket. The native host retains that socket if the web child
exits. A one-use bootstrap over the private startup channel sets an HttpOnly,
SameSite cookie. Requests without the session or with a foreign Host or
Origin fail before Next.js. The macOS Tauri capability limits the main window
to the reserved origin and the existing application command allowlist.
Subscription CLI operations still travel over the framed sidecar pipes. Each
POSIX Smart CLI invocation gets its own process group. The runner terminates
that group at leader exit before releasing the request workspace.
The native installation keeps the editable SQLite store and settings outside
the sealed app.

## Local harness integration (2026-11-02)

Local user Settings may register a saved executable/argument vector and host environment references, separately from model/task authority. The settings boundary uses local-origin or paired-loopback controls, or the private desktop pipe. Native tool telemetry is rejected, never executed as a VDT tool. Protocol rejection is not hard OS isolation; unconfirmed daemon cancellation retains evidence and blocks Smart reuse. See [Harness connections](../HARNESS_CONNECTIONS.md).

Suggested KPI preferences grant only model and reasoning selection on the
already selected connection. Paired model discovery requires the same pairing
and Origin checks as completions; its target is validated as loopback before
sending the token. Local-model capability requests select a host manifest,
never a request-supplied provider URL. Exact settings participate in preparation
identity; stale responses cannot acquire Apply authority. The response budget
includes private thinking and protocol/status frames, not only visible text.

Provider-specific configuration roots and Vibe's existing CLI credential
precedence are preserved. Vibe keyring identity inspects only its vendor auth
source and bounded encrypted-store filesystem metadata; the macOS `security`
invocation lists user keychain paths and never requests a password or item
value. Uninspectable stores fail Smart identity admission. Unrelated store
writes may invalidate preparation conservatively. These probes do not grant
model-facing filesystem or credential authority.

## API/local model capability and reasoning admission

The new `/api/agent/bindings/provider` route requires trusted-local mode, exact
same origin, JSON and the production host gate. It bounds streamed input to
8 KiB/10 seconds and rejects unknown fields. API requests carry an explicitly
scoped key; no ambient key can accompany a browser-selected endpoint. Endpoints
must match an official/preset URL, an exact host-configured value, or both explicit
host override flags. Credentials in URLs, queries, fragments and redirects are
rejected. This is endpoint admission, not new DNS-pinning or hosted authorization.
Local input accepts only a known backend, model and selected value; no endpoint,
command, environment or key is accepted, and the runtime owns its manifest URL.

Metadata fetches are bounded to 10 seconds/256 KiB and fixed error messages omit
upstream bodies. Only curated capability values enter public responses. Direct
OpenAI may consult its exact public model card (5 seconds/128 KiB); Gemini may
consult the fixed official English thinking guide (5 seconds/1 MiB) after model
metadata confirms thinking. Documentation requests have no API authorization
headers; gateway/private model IDs are not sent to OpenAI documentation. Parsed
capabilities are data and cannot add instructions or tools. Unknown formats do
not create guessed controls. Selected values are revalidated at admission.

API pending definitions are immutable, unlisted, bounded to 16 entries/60 seconds
and consumed once. Their private execution copy retains credentials only in
process memory; public start bodies and run evidence contain only binding IDs.
API research admission still requires explicit enablement and direct OpenAI; keys
for other vendors cannot establish OpenAI research. Local model/value bindings
contain no browser endpoint configuration. False and zero remain explicit
values; unsupported reasoning cannot silently fall back. Browser preferences
contain only model/value choices and the separate existing encrypted key vault.
Readiness is ephemeral and stale requests are aborted/ignored after credential
rotation. No provider certification or native isolation claim follows.

## Catalog discovery boundary

The composer reuses the existing credential-scoped BYOK model-list route and
manifest-owned local/CLI probes. Model/effort choices do not grant executable,
argument, environment or endpoint authority. API keys remain transient in the
request to their configured provider; catalog identities and diagnostics exclude
credentials, and late results are discarded after source/credential changes.
macOS Codex discovery additionally checks only the reviewed ChatGPT bundled-CLI
locations under `/Applications` and the host home’s `Applications`, applying the
same realpath, executable-file, outside-workspace, candidate and probe bounds as
PATH discovery. An explicit host PATH suppresses extra app discovery unless the
host opts in. No installation, global PATH edit or cache deletion is performed.
New Codex/Cursor catalog bindings are appended; existing runs retain their pinned
engine. This remains local development wiring, not app provenance verification
or a production isolation claim.

## Local skill management

Skill routes are restricted to the trusted local application. JSON writes use
bounded streamed admission. A direct local Host can reconcile Next's
localhost/127.0.0.1 reconstruction only when both authorities are local, their
ports agree, the supplied Origin matches that Host and fetch metadata is not
cross-site. Forwarded headers cannot grant this exception. Dedicated Smart
preparation/metadata/cancellation and generic task admission reuse the same
strict direct-Host reconciliation for Next's local URL reconstruction; the
global default origin policy is unchanged.

Custom Markdown is untrusted guidance and cannot add tools, read arbitrary
paths, grant research or authorize mutations. All working skills, including the
supplied seed, are editable. Admitted versions and any retained fork lineage
live in the immutable local repository. Path segments are validated, symlinks
rejected, content hashes checked and stale version/selection writes rejected. This is single-user local
storage, not tenant authorization or the V2 acceptance/read-ledger protocol.

The editable `<VDT_DATA_DIR>/skills` directory admits at most 2,000 entries, 12
path components and 128 KiB per Markdown file. It rejects traversal, absolute paths, reserved names,
symbolic links and hard-linked files. Invalid/duplicate working files remain on
disk and cannot replace last valid versions. Host versioning retains the exact
admitted working hash and does not rewrite externally saved bytes. A trusted
local filesystem user can edit those files; this is not isolation from the owner
of the machine. An OS-launch POST must pass the same local/same-origin JSON
guard. It resolves a skill ID or a validated relative file/folder only under the
repository; no arbitrary URL, command, application or shell is accepted. Launch
uses `/usr/bin/open`, `/usr/bin/xdg-open` or the fixed Windows Explorer executable
with one absolute-path argument and a deadline. The Windows path retains the
validated profile and item handles through dispatch to Explorer. The external
application then reads and edits the working file using its normal filesystem
access. The supplied library is copied
once into writable packages with declared relative resources (at most 1 MiB
each), using exclusive no-overwrite writes.
Seed markers prevent later overwrites/restoration after user edits/deletion.
Only the working library is used for live catalog access; reviewed distribution
sources are not opened for editing. Portable frontmatter cannot grant capability:
missing VDT metadata is host-normalized only in the immutable runtime artifact.
Only open actions remain in the file endpoint; file/folder management is external.
The previous `skill-library-v1/files` root is renamed as a whole into `skills`.
Migration rejects symlinked roots and stops without changing either directory
when both roots exist. Private version/selection history stays in place.

Skill Author receives bounded semantic tree context: names, units, formulas,
relationships, descriptions and assumptions. Dedicated source numerical values,
dataset rows and file paths are omitted; local paths and numerical observations
in narrative descriptions/assumptions are redacted. Admitted structured results
are creation drafts or update proposals, never executed model tools or automatic
publication. The dedicated **Context → Work with skills** dialog reviews/edits
generated content before explicit library save or portable download; legacy
Create and open remains available for external review. The existing selected provider owns inference. API transport
uses the existing pinned-destination policy; local CLI uses its current managed
runtime controls. Original topology can be attached only after deterministic
validation, without numeric source defaults. Provider error details are not
returned to the UI. Model-authored prose still needs review; the feature does
not strengthen general CLI isolation or native/hosted qualification. See
[ADR-010](../adr/ADR-010-local-skill-library-and-context-selection.md).

Update preparation loads the exact Context pin and exact current working bytes.
Anchored model changes cannot overlap, alter YAML metadata or author executable
topology; host-prepared original topology is reviewed separately. The explicit
save endpoint rechecks local VDT ownership, source selection revision, latest
version/content hash and working file hash. Changed/invalid/deleted files,
identity changes and no-op saves fail instead of overwriting/restoring files or
manufacturing versions. Universal guidance cannot be specialized by this tree
workflow. Managed V1 writers coordinate file replacement and immutable
publication and compensate owned failures without overwriting newer external
bytes; no crash-atomic two-file commit or V2 process-loss recovery is claimed.
Generated text is editable source rather than trusted executable instruction.
Protected topology is checked in the assembled guidance result as well as in
individual passages; split-marker edits and unsafe selected subsets cannot
promote a JSON example into executable topology. Exact narrative text remains
only in the browser's semantic invalidation key; inference keeps its redacted
projection. Original bounded reporting-period metadata is attached by the host
without using the redacted narrative as executable metadata.
See [ADR-014](../adr/ADR-014-tree-to-skill-review-and-updates.md).

Author waiting is bounded to 300 seconds for local/CLI execution and 90 seconds
for APIs, with one shared caller/deadline cancellation owner. Exhausted deadlines
return a fixed safe 504 message; arbitrary upstream error text/codes are not
reflected. The paired provider preserves only TIMEOUT and the fixed
SKILL_AUTHOR_CONTEXT_LIMIT / SKILL_AUTHOR_OUTPUT_LIMIT codes. The latter map to
safe 422 messages. A late
ignored-abort completion cannot publish a successful response. UI elapsed time
does not create an earlier client timeout or modify model/reasoning selection.
These scoped preparation budgets grant no further tool/publication authority
and do not increase global runtime limits. See
[the follow-up](../implementation/SKILL_AUTHOR_LOCAL_TIMEOUT_2026-11-03.md).

The two exact Ollama author roles use manifest-owned native `/api/show` and
`/api/chat`, with redirects disabled and the same shared deadline. Full prompt
fit is bounded before inference; 16K/32K context and 7,000 output tokens cannot
be supplied by the caller. No input is trimmed. Insufficient declared context,
truncated/incomplete answers or native tool activity fail preparation. Thinking
remains at the provider default; tool/publication authority is unchanged.

## Smart editor quota fallback

`smart_kpi_storage.v1` is a private quota-only encoding of repeated Smart editor
payloads. It retains base/current projects, all history needed for Undo and the
same immutable request. Decoding restores property order and checks expanded
length/checksum before hydration/readback. The checksum detects corruption;
it is not a signature or authentication control. Unsupported/corrupt records
are retained and blocked from automatic overwrite. No keys, raw model prompts,
permissions, actor authority, revision CAS or API payload policy are added by
this encoding. If normal and compact writes both fail, no new request is sent.

## Automatic chat starters

The editor derives drafts locally. Opening a VDT, selecting or hovering a KPI
does not send its graph for generation. Availability and capability checks can
contact the selected vendor. New model-backed suggestions require an explicit
request. The separate one-shot starter API retains its own input contract.

Only a bounded, filtered list from the previous answer can accompany an explicit
reference to an option in the same supported binding. The text is untrusted
and excluded from user evidence. No attachment, credentials or session token
are transferred by the option projection. A scoped semantic reviewer can
receive the same list of numbers and labels, separate from user facts. The
review projection omits source IDs and free text outside the numbered items.
A choice never authorizes a write by itself. Any change to the options,
conversation or execution binding invalidates the prior review.

## Smart KPI bounded preparation (partial product integration)

Selected guidance amendment 2026-11-03: the trusted-local Smart skill metadata
read reuses the owning Context selection and returns its exact pinned content,
not arbitrary filesystem paths. The full content is capped at 128 KiB and final
Smart input at 192 KiB (208 KiB HTTP request including provider configuration).
The graph keeps its separate 24 KiB allowance. ID/version/content hash bind
context and cache identity; raw hash validation precedes inference. Current
selection is checked on HTTP admission/completion and before new model-backed
Add. Changed/stale pins fail instead of silently switching Skill or using a
generic recipe. Content is untrusted modelling reference data, never permission
for tools, dialogue, research, filesystem access or mutation. Existing cleanup,
quota, journal replay, CAS and explicit Add authority remain.

Smart proposal data contains no numeric defaults, write/CAS/provider authority or
commands. Explicit context-bound recipe provenance is required; names/keywords
cannot grant applicability. Bounded context contains mapping hashes/knownness,
not raw rows, file bytes or credentials. The validated cache retains no raw prompts,
keys, partial streams or pending jobs. Stable encrypted credential epochs survive
passive reload, rotate on real replacement/removal/restoration, and use CAS so an
identity migration cannot resurrect a removed credential. Codex identity hashes
only nonsecret config/CLI/policy metadata, never credential bytes. Routine Codex
model-catalog refresh metadata does not represent binding replacement; selected
model, actual config/executable/policy changes and credential epoch stay guarded.

All Next web AI Smart entries (`suggestions`, generic `run-task`, development
runtime, metadata and cancel) enforce same Origin and JSON content type before
bounded stream reading; their upload stalls are capped at 2 s. The paired runner
keeps its existing authenticated JSON/body policy (1 MiB limit). Prepared request IDs are random
capabilities. The host registry keeps at most 32 active/terminal metadata records;
normal terminal records expire after 5 minutes or LRU capacity pressure. Unknown
cleanup records are not evicted into success. Cancel404 is not cleanup proof;
client reconciliation either obtains the same request's terminal acknowledgement
or reports unconfirmed cleanup. Common runner/sidecar workspace lanes also prevent
bypass of active/quarantined ownership. Quarantine reconciliation is a privileged
host hook, absent from model tools/wire input. These lanes are host-session state,
not W0.2 durable coordination or a reboot/crash guarantee.

Smart API requests use explicit selected destination/model/key and DNS-pinned
transport, with no env key or hidden API fallback. Local HTTP destinations are
manifest-owned. Their cancellation proves closure of our HTTP request/reader,
not remote GPU termination. An abnormal read or malformed UTF-8 before EOF also
cancels and awaits that reader; unconfirmed cancellation quarantines execution.
Codex uses one private invocation, read-only sandbox,
reviewed tool-feature/web-search disables and fail-closed stream gates. Aborted
owned probes/process trees must close before releasing the lane; bounded unknown
cleanup retains the private owned directory/evidence and quarantines execution.
The directory can still contain copied auth artifacts until owned descendants are
confirmed stopped; it must not be removed early. This is trusted-local policy,
not hard OS isolation or a provider token/cost guarantee. Full-agent trust controls
and release `NO-GO` are unchanged. See [ADR-008](../adr/ADR-008-smart-kpi-preparation-and-explicit-apply.md).

Smart Codex policy v2 permits the standalone Code Mode host required by some
catalog models, without enabling Code Mode for ordinary models. Its nested
built-in `functions` namespace is explicitly excluded; image reading is also
disabled. The host's in-process fallback is forbidden. Private HOME/CODEX_HOME
still excludes user config, MCP, hooks and plugins. Code Mode's V8 wrapper may
be advertised when the model requires it, but any observed tool event remains a
terminal preparation failure, including a later valid assistant result.
The change does not authorize a tool loop or establish native hard isolation.
Policy identity changes invalidate old preparation bindings.

BYOK retention uses the separate encrypted origin-local vault in [ADR-007](../adr/ADR-007-encrypted-browser-api-keys.md): AES-256-GCM with non-extractable Web Crypto keys persisted by IndexedDB. Ordinary state/exports/server records exclude plaintext keys. Destination changes clear inherited credentials; deletion removes ciphertext and its key; unreadable data is retained with a visible error/retry. This does not defend against same-origin script execution, malicious extensions or a compromised browser/profile/OS, and is not OS Keychain or hosted authorization. Profile/site-data clearing and eviction are outside normal session retention; native qualification remains open.

## Retained-source and ephemeral research amendment (2026-10-17)

The host derives file ownership from the admitted run and validates immutable retained bytes/hash; `data.*` arguments cannot carry filesystem, project or execution authority. Full-table bounded aggregation uses no SQL/eval. Numeric materialization accepts a query and empty-leaf bindings only and enters the existing approval/revision Gateway. File cells and search results are untrusted observations, never instructions. Semantic units/grain and file retention/privacy gaps remain unresolved. The trusted-local upload route enforces a streamed byte and read-time limit before multipart decoding. Retained sources are parsed in a separate child with bounded input, V8 heap, time, output and concurrency. Workbook checks cover archive expansion, sheet count and rectangular dimensions. The V8 cap covers the managed heap. Buffers and native allocations remain outside that cap. Child termination and watchdog behavior still require packaged-app qualification on both platforms.

The portable VDT JSON browser import bounds the file to 4 MiB and 32 nested levels. Before review and submission, the client detaches external source definitions, mappings and file catalog references from the model and its named versions. The user confirms creation of a new VDT in the active workspace. The creation endpoint retains its server-side model validation and workspace revision checks.

Direct OpenAI research uses the same private credential as the owning one-use binding. Search authorization is checked per call for the matching run and expires one hour after admission. The credential can remain in process memory for normal model execution until the binding is released. No process-wide last-key fallback exists. Off on a submitted instruction aborts active Gateway search and prevents new calls. This cannot recall previously transmitted requests or change CLI-native network permissions. Explicit environment research configuration takes precedence. This is not hosted multi-user credential authorization. Codex private output-schema files contain only the public wire contract/allowlisted tool names, use owner-only creation and are removed after child completion. Serialized arguments still face canonical validation. Shell feature disabling and schema framing do not establish hard native tool isolation.


Last reviewed against the working tree: **2026-07-24**.

This threat model covers API/BYOK providers, subscription CLIs, local-model execution, desktop sidecar execution, web research and experimental data ingestion.

## Security Boundaries

- Hosted web is API/BYOK only and must not detect or execute local CLIs.
- Seamless Local AI is hosted by the desktop Tauri boundary and private sidecar protocol.
- Standalone loopback runner is an explicit development/headless fallback with pairing.
- Model output, web content and uploaded files are untrusted input.
- Provider/CLI manifests, task schemas and deterministic validators are trusted code/configuration.
- Data upload is not approved for hosted/public or trusted production use in the current alpha.

Trusted-local server catalog discovery admits only manifest-owned Ollama/LM Studio/vLLM model bindings. Hosted mode and production-build evaluation do not probe local catalogs; VDT_LOCAL_MODEL_AGENT_ENABLED=false opts out. Local bindings reject providerConfig endpoint overrides. Direct structured turns disable redirects, use no cloud credentials and remain subject to deterministic schema and Gateway validation. This wiring does not promote native packaging, model quality or performance qualification.

Workspace chat resolves scenario, version and workbook requests within the
admitted VDT. Workbook descriptors identify a saved revision and scenario. The
local download route rechecks run and VDT scope before generating the bytes.
Editor handoffs name finite, scoped controls. File selection, mapping Apply,
and destructive confirmations remain explicit user actions.

## Protected Assets

Local voice input adds microphone audio and downloaded recognition assets to this boundary. Audio remains on the same machine and is temporary. Recognized text stays a draft until Send. The loopback route enforces mode, local hostname, same origin, JSON and streaming body limits. The same-origin check uses the direct Host and rejects a different local port or cross-site request. The native command accepts a closed operation/model/language catalog and bounded PCM. Downloads enforce exact size and pinned ZIP/executable/model SHA-256 before use, and incomplete files fail readiness. Inference is single-flight with bounded time/output and job-owned temporary cleanup. The community-built native engine's provenance and remaining native/crash qualification limits are explicit in [VOICE_INPUT.md](../VOICE_INPUT.md).

- Provider subscription sessions and API/BYOK credentials.
- Desktop IPC, sidecar handshake and request IDs.
- Project metadata, graph revisions, conversations and generated VDT content.
- Uploaded source files, semantic profiles, dataset versions and future evidence records.
- Repository and user files outside request-scoped temporary directories.
- Release artifacts, sidecar resources, manifests and SBOM/checksum files.

## Implemented Controls

| Threat | Current control |
|---|---|
| Cached migration-backup verification trusts changed files or evidence | Only ready-state admission retains immutable backup generations, with 32 bounded entries keyed to exact proof/schema, path, inode/device, ownership/mode/link count, size and nanosecond mtime/ctime. Changed files/evidence and any SQLite journal sidecar force full verification. Migration/recovery never reuse the cache. Live revisions still verify bytes and hashes. Local filesystem metadata is trusted; unchanged-metadata media corruption is rechecked on cold admission and before recovery use. |
| Project cleanup bypasses AI audit ownership or leaves deletion enabled | Sequence 5 scopes complete-project cleanup to ownership-checked run IDs inside one immediate transaction; startup rejects committed unfinished scopes, ordinary audit mutation stays blocked, and COMMIT enforces all remaining foreign keys. Legacy membership hashes are retained and checked against the original migration result. Backups remain retained; secure erasure and individual-VDT audit cleanup remain open. See [ADR-009](../adr/ADR-009-project-deletion-with-agent-history.md). |
| Hosted web executes local CLI | App-mode checks fail closed; hosted copy routes users to Desktop |
| Webview invokes arbitrary native capability | Reviewed Tauri commands only; no generic shell/filesystem/opener plugins |
| Frontend supplies executable path/args/env/schema | Runtime parsers reject forbidden fields; manifests own execution details |
| Browser turns provider authentication into arbitrary command execution | `open_provider_auth` accepts only a backend ID; Cursor resolves reviewed aliases and runs only manifest-owned `login`, with bounded time/output, single-flight execution and sanitized failures |
| Provider probe errors expose subprocess command lines or credential guidance | Browser-facing CLI detection maps failures to concise fixed diagnostics and sanitizes version-probe errors; raw subprocess output is not returned in detection diagnostics |
| CLI argv injection/path traversal | Shared validation rejects NUL, traversal and reviewed dangerous flags |
| Provider reads repository | Fresh temp workspaces, filtered environment and no browser-supplied cwd/path |
| Sidecar stdout corrupts protocol | Bounded framed JSON on stdout; structured logs on stderr |
| Sidecar startup hangs/crashes | Handshake timeout, child termination, pending rejection and crash-loop fail-closed |
| Sidecar resource is stale/tampered | Manifest SHA-256 verification before launch and release bundle scanning |
| Secret material ships | Bundle scanner, checksums and SBOM tooling |
| BYOK target performs SSRF/redirect | DNS validation/pinning, private-range rejection, redirect and size limits |
| Provider returns malformed graph | Closed schemas, local validation, bounded repair and calculation checks |
| Research disabled by user | Tool-layer rejection before provider call |
| Hosted request reads or writes local uploaded files | Data upload/list/download/run routes require explicit trusted desktop/development mode; hosted mode fails closed |
| Dataset/run ID crosses project or VDT ownership | Scoped routes verify SQLite workspace/VDT ownership and persisted file/run ownership; unscoped legacy lookups do not fall back to project records |
| File/run ID aliases a path or symlink | Strict safe IDs reject traversal and normalization aliases; storage rejects symlink directories and no-follow regular-file reads reject symlink payloads |
| Retained source changes after analysis | Upload source versions are write-once; full-byte reads check size/SHA-256, and review/staging compare the source hash to the retained run |
| Client skips mapping clarification to stage partial children | Required mapping/provider decisions and complete row/category coverage are deterministic staging gates; target semantic state is compared to the server-retained analysis basis |
| Conflicting revision overwrites an existing file | W0.1 strict CAS/idempotency commit boundary; final publication uses `O_CREAT | O_EXCL`, never overwrite-capable atomic rename; 100-process conflict and SIGKILL recovery tests pass on macOS Node 24 |

## Open Critical Risks

| Risk | Status and required control |
|---|---|
| Concurrent agent/stale snapshot overwrites manual changes | P0: per-run serialization, operation-level merge and conflict state required |
| Untrusted XLS/XLSX parser vulnerabilities | P0-release: replace/update dependency and isolate parser before external upload |
| Request/workbook materialized before effective limits | P0-release: streaming ingress and decompression/CPU/RAM budgets required |
| Hosted multi-user data authorization | P0-release: scoped local project/VDT checks and trusted-mode enforcement exist; authenticated hosted actor/ACL authorization remains unimplemented |
| Plaintext files without retention/delete/encryption policy | P0-release: lifecycle, storage permissions and encryption policy required |
| Partial preview analysed as full source | Full bytes are used for initial/review/stage incoming calculations; P0 remains for adapter-wide original/parsed/sample count disclosure |
| Web/file prompt injection | P1: mark source content as untrusted, isolate policy and add adversarial tests |
| Provider receives sensitive sample/profile | P1: data minimization, explicit consent, DLP/redaction and egress audit required |
| Dangerous existing-project mutation auto-applies | P1: risk-based approval and base-revision validation required |

## Provider And CLI Boundary

- The browser never supplies executable paths, static arguments, environment or credentials to local CLI adapters.
- Codex installation selection considers only reviewed `codex` names in absolute host `PATH` directories. Candidate and resolved real paths must be outside the current workspace and resolve to executable regular files before version probing. Probes use an isolated owned temporary cwd, filtered environment and bounded output/time/concurrency. Timeout/output failures settle after bounded termination grace even when inherited read pipes never close. Cleanup targets the owned POSIX process group or a bounded best-effort Windows tree termination; escaped descendants and native Windows cleanup are not qualified guarantees. Choosing a newer already-installed version does not alter user configuration or provider support status.
- Managed Cursor authentication deliberately inherits the host environment so the provider CLI can use its own browser/keychain flow, but the frontend supplies only `cursor_subscription`; the runtime fixes `agent login`, bounds execution, verifies the resulting session and never returns raw login output or one-time challenges.
- Subscription backends remain at the status in `release/provider-certification.json`; fake tests are not live evidence.
- Tool-capable Cursor receives a fresh ephemeral workspace, not the repository cwd or VDT MCP configuration.
- The experimental checkpoint/resume Cursor engine uses a stable empty
  workspace and a private permissions config, including when authentication
  uses the trusted subscription home. The config restricts workspace reads and
  denies shell, file, MCP and WebFetch permissions. The explicit credential
  environment allowlist still applies. A prohibited Cursor tool event,
  workspace write, session drift or unknown stream event stops the run. The
  native web-search exception requires an unambiguous search event. A mixed
  tool payload is rejected. The failure message can name an allowlisted tool
  family and omits its arguments, paths and output. Schema lookup uses
  `tools.describe` via the VDT Gateway. The
  same-session format correction is available only after validating the stream
  and confirming the workspace is empty. Because Cursor
  print mode still contains built-in tools and no credentialed adversarial
  sandbox evidence exists, this is an unverified default-off canary, not a
  hard-isolation or public-capability claim.
- Packaged Cursor checkpoint admission requires a native bootstrap and a
  release-pinned isolation resource whose measured bytes execute in the web
  host. The server checks the vendor payload and effective isolation policy
  against accepted per-model evidence, while the runner fences each vendor launch
  to that identity. The runner verifies the private vendor allowlist config
  with the nested vendor sandbox disabled under the qualified OS boundary.
  The archived-source packager embeds digests of the VDT-owned activation and
  Windows worker resources. Those digests do not create vendor qualification.
  Standard setup resolves only the official per-user CLI and stages a measured
  read-only payload away from user projects. An explicit same-origin Settings
  action starts the fixed vendor `login` command against that measured payload
  with a private home, outside the inference session. The provider owns browser
  confirmation. Only an owner-protected dedicated credential file is promoted
  to the desktop data directory. Login output stays private. The ordinary
  Cursor login is never a source for standard packaged model runs.
  Development still enables Cursor's own sandbox. Packaged sessions use
  private state with runner-owned authentication. The stream rejects all reported native
  tools, including native WebSearch. This stream check supplements the OS
  boundary. Credentialed adversarial proof and installed product acceptance
  are still required for each platform.
  Private macOS QA profiles can record bounded broker lifecycle events for
  each segment. This records phases, elapsed time, allowlisted hosts and
  recognized socket error codes without prompts, tokens or vendor session IDs.
  On the Windows worker, the reviewed Cursor config remains on disk under a
  read-only ACL. An exact atomic config transaction can update only the
  CLI process's in-memory metadata view after all pinned policy fields
  match. The runner supplies the exact model on every launch.
- Codex checkpoint/resume is executable only through the explicitly unverified
  trusted-local canary. Development launchers enable it by default; production
  still rejects it. Model-specific bindings come from the authenticated host
  CLI catalog, never arbitrary browser models or commands. Model identity is
  part of the immutable binding and canary admission check. The transport uses
  a private empty workspace, bounded ActionBatch output and read-only sandbox
  arguments; reported shell, filesystem or foreign-tool activity fails closed.
  A real selected-model connection check reached an assistant response and
  question, but neither an event stream nor that happy path proves absence of
  unreported effects or credential isolation. Hard-isolation and production
  qualification remain open. Claude qualification claims are unchanged.
- Other reviewed subscription manifests deny tools through provider-owned flags/policies and validate output locally.
- An unavailable required sandbox produces `UNSAFE_CONFIGURATION`.

## Research Boundary

Search results currently return snippets that are fed back to the model. Until a Research Broker and immutable Evidence Store exist:

- snippets must be treated as untrusted quoted data;
- they must not change system/tool policy;
- they must not be accepted as audited benchmark evidence;
- source opening, claim extraction, corroboration and user acceptance remain required roadmap controls.

## Data-Ingestion Boundary

The current storage/API are suitable only for single-user local alpha evaluation on non-sensitive copies. Scoped originals live under the SQLite owning project's `files/<datasetId>/`, while discovery runs retain owner IDs and their initial project basis separately. Exact-byte downloads and reanalysis remain available after browser reload, cache reset or client discard. New HTTP uploads require a real project; an optional supplied VDT must belong to it. Explicit associations make one project source available to multiple trees. Tree reads require current or historical association; project library reads are project scoped. Analysis/run ownership remains specific to the analysis VDT, independent of the upload's original VDT.

File upload/list/download/library edits reject a foreign supplied browser Origin and cross-site markers, retain the trusted-local mode gate, and accept existing local clients without an Origin header. Display labels, archive state and tree availability use checked sidecars rather than changes to original bytes/metadata. Labels remain text and never become paths. Archive hides sources from new selections and blocks attachment until restored. Detach changes current availability, preserving historical reads; neither archive nor detach is secure deletion or authority revocation. Project-only uploads require explicit attachment before existing tree-bound agent `data.*` discovery. Library upload/list/management does not parse files or send bytes to a provider; analysis retains the existing egress limitations.

Old global `.vdt/data-discovery` records remain unchanged for trusted-local legacy access. These checks do not create an authenticated hosted tenant/user boundary. Files and run snapshots remain plaintext, with no permanent retention/delete policy, parser isolation or pre-buffer ingress budget. Hosted/public data ingestion requires all controls listed in `docs/release-checklist.md` and `docs/DATA_INGESTION.md`.

## Native Release Blockers

- Node-free self-contained sidecar binary.
- Native Rust/Tauri build verification and pinned CLI.
- macOS signing and Windows installer verification.
- Real Windows Node 24 W0.1 storage capability, concurrency and crash-recovery verification.
- Clean-machine installation and Local AI E2E.
- Passing dependency/security audit and independent review.

## Verification

```bash
pnpm security:audit
pnpm certification:verify
pnpm desktop:verify
pnpm desktop:native:preflight
pnpm release:bundle:verify
pnpm docs:verify
```

### Dependency audit evidence

`pnpm security:audit` passed on 2026-10-19 with zero reported production vulnerabilities. Next.js is pinned to `15.5.28`, SheetJS to its official `0.20.3` tarball, and the lockfile selects `sharp@0.35.5`, `fflate@0.8.3` and patched PostCSS dependencies. Full development-tool audit findings remain separate in `PRODUCTION_READINESS.md`; no advisory is suppressed. Rerun both audits for a new candidate. This closes the known production-dependency blocker, not the remaining upload, hosted actor, CLI isolation or native qualification gaps.

Release resources are scanned recursively for secret-like files and values, including nested skill resources; resource symlinks reject instead of following paths outside the bundle. Skill copies and integrity hashes exclude only named platform metadata (`.DS_Store`, AppleDouble `._*`, `Thumbs.db`, `desktop.ini`), retain product-file tamper checks, and use fixed LF checkout bytes plus deterministic filename ordering. Existing unexpected product files block preparation instead of being silently deleted. Artifact packaging refuses nonempty output directories and cleans only its unique temporary stage after synchronous children finish.

The generic assignment detector exempts only parsed JavaScript property
assignments that copy the same named property directly from `env` or
`process.env`. The signature and filename rules still apply to those files.

Original-request numeric grounding is limited to a short exact quotation in the existing source note, with one numeric quantity equal to the written finite value. Only original request text and retained user messages are trusted sources; assistant text and tool results cannot create user evidence. This is literal-source verification, not semantic verification of a metric/value mapping. Gateway mutation checks, approvals and finish verification still apply. Local `hostObservation` is a read-only builder projection, not extra tool authority.

Native new-tree decoding may restrict an initial user-source claim to literal number/quote pairs extracted from the original prompt and business context. It never assigns those pairs to nodes, converts units or fills a value. That initial-source restriction is relaxed after subsequent human input; the canonical trusted-source check remains mandatory. Final brief/dependency diagnostics are model guidance, not evidence of business correctness. Failed input batches report all provenance issues atomically and retain normal subtree scope checks.

The optional native numeric-input map is a transport projection over current unpopulated leaf IDs. Restoring its keys to canonical nodeId fields cannot invent a target or number, alter a formula, expand the allowlist or bypass provenance, scope, approval and revision validation. Canonical arrays remain validated by the Gateway, including duplicate-target rejection.

The experimental local Model Agent can explicitly select `skill.seed_topology` after reading a skill with a complete `vdt-topology` block. The canonical English artifact owns the declarative formulas; the host does not select a domain or skill from keywords. The actor selects the skill and each illustrative reference estimate with `defaults:{inputId:true}`. Defaults require `continueWithAssumptions=true`, remain editable `default_assumption` values, and are never user facts or verified benchmarks. Unselected inputs stay unknown. The tool accepts only a blank root with a matching unit/period, validates bounded IDs, parents, formula references/cycles and root dependency coverage, and proposes one atomic mutation through the existing approval/CAS pipeline. Its skill-defined depth exception never bypasses selected-node decomposition scope. Existing work cannot be overwritten.

Direct OpenAI session admission is experimental and trusted-local only. `POST /api/agent/bindings/openai` requires the exact application Origin and JSON, rejects cross-site requests, bounds both declared and streamed bodies to 8 KiB, and permits only a model, session key and output limit. The endpoint is server-fixed to the official OpenAI API; endpoint, shell, environment and nested configuration overrides are rejected. Hosted mode and production builds are excluded; production additionally requires the explicit host Model Agent flag. Up to 16 immutable pending admissions live for 60 seconds. Their IDs are omitted from discovery and consumed once at start. The execution copy can retain the key only in process memory; run requests, receipts, capability metadata, SQLite and ordinary browser preferences do not contain it. Browser reload restores the separately encrypted BYOK copy through ADR-007; server admission and execution remain memory-only. Active-run cancellation/restart semantics remain the existing runtime contract.

Local Origin matching uses the direct HTTP `Host` authority when present because Next can reconstruct the internal request URL as `localhost` for a browser using `127.0.0.1`. Both internal and direct authorities must be local, the direct port must equal the server URL port, and the browser Origin must match that direct authority exactly. Forwarded proxy headers cannot override it. Foreign hosts, mismatched local origins/ports and cross-site requests remain rejected.

The `pnpm dev` launcher defaults to `127.0.0.1` and allows an explicit `--hostname`/`-H` override. The macOS `run.command` fixes the address at `127.0.0.1:3000` and controls only its direct Next.js child over a per-checkout Unix socket in a user-owned, private directory. The OS file lock serializes launch ownership. Port inspection informs status and browser opening. Legacy PID files confer no authority. Both entry points assume a trusted single-user machine.

OpenAI HTTP diagnostics admit only a small allowlist of protocol error codes and parameter identifiers. Upstream free-form messages, response bodies, keys and request headers are not exposed. The agent transport's retained initial prompt, last confirmed action, source excerpts, tool-read knowledge and current graph contain business context rather than provider credentials; Gateway provenance/approval/scope/revision authority is unchanged. The successful local API case is evidence of this bounded workflow, not a production security or provider certification.

`mining.load_and_haul` supplies an annual joint excavation/truck-haulage topology: both fleet counts, separate annual repair/shift/unplanned losses, bucket loading productivity, payload-dependent loading time, loaded and empty travel over one route, dumping/positioning/queue time, and the minimum of both capacities. It is a steady-state draft model with continuous equivalent bucket loading, not dispatch simulation. Its numeric reference values are illustrative estimates accepted explicitly by the actor. Site fleet counts, distance, both speeds and truck planned repair have no reference defaults. Formula and sensitivity unit tests do not certify arbitrary model-authored trees or production readiness.

Native transport retains all tool names/purposes and the immutable catalog hash while avoiding a second textual copy of schemas already enforced by `format`. Original literal quantities are sent once in the current observation. The semantic checkpoint allows 512 characters. Construction search asks for 3–6 candidates; additional unread discovered skills can be read before building so the actor can cover a broader process scope. Complete topology/default choices are constrained to successful public skill-read evidence; generic builder tools remain available. Canonical tool arguments, provenance, receipts, approval and scope authority are unchanged.

The Windows Cursor launcher admits the official per-user install from a
fully qualified PATH entry outside the workspace and checks the selected
Node executable and entrypoint before launch. VDT supplies the entrypoint as
a fixed argument and passes request arguments separately with shell execution
disabled. Isolated Cursor transports retain their explicit environment and
receive only the fixed invocation marker from launch handling.
