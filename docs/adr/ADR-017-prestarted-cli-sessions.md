# ADR-017 · Reusing selected CLI processes

**Implemented for trusted development and verified desktop bootstrap paths, 13 December 2026.** Distribution qualification remains open. See [ADR-016](ADR-016-host-execution-admission.md) for the binding contract.

## Problem

A saved-tree edit could start five processes for five model turns. The host needs the checked model ready before the first message. A new run may refer to a different project or conversation. Only the Supervisor can authorize the context and mutations of that run.

## Decision

The host keeps one standby for the selected authenticated chat binding. A request identifies an immutable registry entry. Its transport instance pins the executable, version and effort. Checkout also checks the model and credential environment. Standby startup has no model prompt. A lease belongs exclusively to one run. A concurrent run can use a separate process. A switch drops the old standby, leaving any leased process with its original owner.

- [Codex app-server](https://developers.openai.com/codex/app-server/) starts over stdio and initializes once. Each run opens a new thread with its research settings. Reuse requires confirmed unsubscribe, cleared turn state and an empty workspace. The next thread must be new and empty. A temporary private Codex home links only the host authentication file and a VDT-owned rollout directory. The latter supports recovery by confirmed thread ID.
- [Claude Code streaming JSON](https://code.claude.com/docs/en/cli-reference) carries all exchanges of one run. The installed protocol preserves session identity between messages. The host starts another blank stream in the background after checkout. It never hands a used Claude stream to the next run.

The opaque workspace nonce is created before a run ID is known. At checkout the environment fingerprint binds it to the durable run binding. Recovery checks both cursor directions and the segment number. Recovery opens the original private directory and resumes a confirmed session through the existing one-shot transport. Old cursors keep their original paths.

## Packaged session ownership

The desktop host owns its registry, credential check, workspaces and pool
across Next route bundles. A native boot marker and desktop storage mode are
required. A catalog entry binds the absolute launcher and file identity
for this host lifetime. A login check runs before preparation and again
before use. Sign-out removes the binding from new selections. Replacing the
executable requires restarting VDT. Controlled parent disconnect disposes
the standby. When the Windows account cannot link a private Codex auth file,
a supported fresh invocation can use the signed-in profile. A failed
dispatch is never repeated to switch transports.

## Consequences

Starting the CLI early removes process startup from most foreground exchanges. It cannot guarantee model latency. A compact model proposal can remove additional inference for strictly recognized baseline edits. Projection uses fresh Gateway receipts, revision and user evidence checks. The full protocol remains available after a completed abstention. A failed or ambiguous model dispatch never triggers a cold resend.

An idle CLI consumes memory. Multiple tabs share the last selected standby and closing one tab can evict it. Local session records, provider login state, subprocess isolation, unsupported versions, symlink permissions and recovery after a host crash remain release review items. No background service runs independently of the VDT host.
