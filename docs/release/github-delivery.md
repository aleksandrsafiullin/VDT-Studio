# GitHub feedback-release delivery

This guide prepares one reviewable GitHub prerelease containing the accepted Mac
and Windows applications. It does not declare a candidate ready or publish it.
The [readiness assessment](../implementation/OPEN_ALPHA_READINESS_2026-11-13.md)
and [remediation plan](../implementation/OPEN_ALPHA_REMEDIATION_PLAN_2026-11-13.md)
define the current gates. Both desktop platforms are required for that scope.

The repository is already public. At the 13 November audit, GitHub Releases had
no entries and the release workflow listed CLI assets only. A source archive,
CLI tarball, successful static desktop test or unsigned CI build is not an
accepted end-user installer.

## Joint desktop release and update notices

**Decision of 13 December 2026.** Windows and macOS have equal priority.
Use GitHub Releases as the sole distribution channel for this cycle. Stage
the two accepted installers under one version and source commit and publish
them together after approval. Hold the joint release if either installer fails
acceptance. The website can link to the same versioned release. A Mac App
Store edition and Private Cloud Compute are deferred.

**Implemented in the shared desktop source. Installed acceptance is pending.**
In **Settings → Help & feedback → This installation**, choose **Check for
updates**. The panel shows the installed and available versions and an excerpt
of the release notes. **Copy release link** copies the versioned GitHub page
for use in a system browser. If clipboard access fails, the panel selects
the address for manual copying. Download and installation remain manual.
WebView navigation permissions are unchanged.

Only this button requests the desktop-only, same-origin
`POST /api/support/updates`. The host reads the
[public release list](https://docs.github.com/en/rest/releases/releases#list-releases)
of `aleksandrsafiullin/VDT-Studio` without authentication or redirects.
GitHub receives the connection's IP address and a fixed application user
agent. The query omits the installed version and platform, installation IDs,
credentials, diagnostics, conversations and project data. There are no
background checks or automatic retries. A check has an eight-second deadline
and reads at most three pages of 100 releases, each limited to 2 MiB. If the
list exceeds the limits, the check stops without recommending a release.

The release gate for update notices is **macOS arm64 and Windows x64 in
one published release**. Include both nonempty, uploaded installers named
exactly as in the artifact table below. Publish a version tag such as
`v0.1.0-alpha.10` and set the prerelease flag consistently. Put a short list
of changes first in the release body. The app displays up to 800 characters
as plain text. The checker validates the release and asset addresses against
the fixed repository and constructs its own release-page address from the
validated tag. This checks listing metadata only. Signatures, checksums and
installed acceptance are still required.

The checker ranks compatible versions by [SemVer precedence](https://semver.org/).
Stable installations see only stable updates. Prerelease installations can
also see newer prereleases, including `alpha.9` to `alpha.10`. Drafts and
incomplete pairs are skipped. The list is necessary because
[GitHub's latest release](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)
excludes prereleases.

Source tests cover both platform identities with simulated listings. A Chrome
component check with simulated platform and release replies exercised manual
requests, link copying, an invalid tag, offline handling and a GitHub rate
limit. For P1.6, repeat on both installed candidates with the actual desktop
session and system clipboard. Check equal, older, newer and incomplete
releases, confirm startup and chat work offline, then upgrade and reopen a
saved project to verify settings and data retention.

## Prepare the local handoff

Use a new candidate directory. Keep the per-platform output intact and assemble
the delivery package from W6's accepted bytes; do not rebuild an installer while
preparing publication. Record all filenames, including version and architecture,
from the actual package metadata.

The handoff needs these artifacts:

| Artifact | Required contents |
| --- | --- |
| Mac installer | The accepted `VDT-Studio-<version>-arm64.dmg`, or another explicitly accepted architecture, with signature/notarization evidence. |
| Windows installer | The accepted `VDT-Studio-<version>-x64-setup.exe`, or another explicitly accepted architecture, with signature/trust evidence. |
| Per-platform metadata | `macos-package.json` / `windows-package.json`, `SOURCE_COMMIT`, `SHA256SUMS` and `native-artifact-verification.json` from the packaging/verifier path. |
| Delivery manifest and checksums | Exact app version and full source commit, platform/architecture, installer names, byte sizes and SHA-256 hashes; all installers must resolve to the same source commit. |
| Public acceptance summary | Tested OS versions, clean install and upgrade results, storage/recovery checks, advertised provider/model/reasoning matrix and per-attempt outcomes, remaining limitations, reviewer and candidate identity. |
| Provenance and notices | Applicable dependency/SBOM and third-party license notices, including bundled runtimes and any separately distributed resources. Keep the MIT license. |
| Release body | Completed [prerelease template](github-prerelease-template.md), linking the real assets and public acceptance summary. |

W5's native artifact verifier runs on the corresponding native host:

```text
node scripts/verify-native-alpha-artifact.mjs OUTPUT_DIR --source-commit FULL_SHA
```

The strict result checks the actual packaged runtime/resources and trust evidence.
The `--allow-unsigned-validation` option is for validation artifacts and cannot
authorize the public release. The package metadata's `qualification: "unverified"`
is intentional: artifact integrity/trust and installed-app/live acceptance are
separate. W6 must supply the latter for the exact hashes; do not convert the field
to a pass merely because static or source tests succeeded.

## Check the two desktop packages together

Run the existing strict `verify-native-alpha-artifact.mjs` check on each native
host first. Keep its report with the matching installer and package metadata.
Use the full commit and exact alpha version from the reviewed release decision.
Both packaging scripts use `git archive`, so uncommitted fixes are excluded.

```text
node scripts/verify-desktop-release-pair.mjs MAC_OUTPUT WINDOWS_OUTPUT --source-commit FULL_SHA --version VERSION
```

Pass two separate native output directories. Each must contain its single
versioned installer, `SOURCE_COMMIT`, `SHA256SUMS`, `native-artifact-verification.json`
and the platform's `macos-package.json` or `windows-package.json`. Keep the
directories unchanged. The script streams both installer hashes, checks the
metadata and native reports against the reviewed identity and requires the
strict native trust results. It rejects unsigned validation packages, missing
Mac notarization, inconsistent Windows signing evidence and extra installers.
There is no unsigned mode. On success, save the JSON from standard output in
a fresh delivery directory. It contains the file names, sizes and SHA-256
hashes of the installers and hashes of the corresponding reports and metadata.

This read-only comparison runs on either host. It does not execute package
contents, revalidate another operating system's signatures or authenticate
the provenance of the supplied reports. Obtain the reports directly from
the trusted builds and confirm the intended production publisher on each
platform independently of any local test certificate. A successful result
keeps `releaseReady: false`. Installed acceptance, artifact provenance,
publication approval and independent review remain separate gates.

**13 December 2026 rehearsal.** The two archived 1 December validation
packages both had version `0.1.0-alpha.2`. The comparison rejected the pair.
The Mac package used commit `44bccfe` and the Windows package used `f3de484`.
Both reports recorded validation-only trust. This is a negative test of the
gate. A signed pair from one reviewed commit still requires acceptance on
macOS arm64 and native Windows x64.

## Match the claims to the evidence

The public support matrix needs one row per OS/architecture and advertised
provider/model/reasoning combination. It must distinguish manual workflows,
connection checks, live generation/editing, Smart, file import and recovery.
Mac evidence does not certify Windows. The configured minimum OS is not evidence
that the application was tested there.

Before marking the handoff ready:

- Check that the commit, app version and diagnostic build identity agree across
  source, both installers, checksums and the release body. Record source state;
  do not turn a dirty working tree into an apparent commit-only release.
- Download/copy the staged installer bytes into clean native environments and
  complete W6 acceptance without preinstalled developer runtimes. Record native
  trust prompts, cold offline launch, persistence, upgrade, recovery and process
  cleanup.
- Verify source quickstart from a clean clone on every OS claimed for development.
  A Windows build host without a usable project-storage workflow does not pass.
- Recompute each staged asset hash and compare it with the accepted manifest.
  Collect the same accepted files for later upload; keep any rebuilt candidate
  separate and repeat its required acceptance.
- Retain failed attempts, skipped tests and experimental provider combinations
  in the acceptance record. Do not advertise an unsupported combination because
  it appears in a picker or connects successfully.
- Review the public evidence for credentials, private projects, raw prompts,
  source-file contents, personal paths and identifying screenshots. Publish a
  concise sanitized summary; ignored local `output/` paths are not public links.
- Resolve every placeholder in the release body and verify its installer links,
  support table, upgrade instructions, known limitations and feedback destination.

Do not require testers to disable security controls, install a development toolchain
or erase their profile as part of normal installation/recovery. If an operation
cannot meet the supported-user workflow, retain a named blocker.

## First-use and feedback path

The README starts with platform availability, then a short manual-modeling path
and optional provider setup. Keep that entry point current when a release is
accepted: replace the pending status with actual versioned assets and tested OS
versions. Preserve the separate source quickstart and deeper implementation notes.

Use the [issue chooser](https://github.com/aleksandrsafiullin/VDT-Studio/issues/new/choose)
for bugs and workflow feedback. The bug form asks for build identity, platform,
reproduction, expected/actual behavior, optional AI configuration and reviewed
evidence. A diagnostic file remains local until the user deliberately attaches it;
neither generating a report nor opening the issue form submits it.

## Final handoff to the coordinator

Return the local candidate directory, exact manifest/checksums, completed release
body, public evidence files and verification command results. State **ready for
publication review** only after both accepted installers and all required evidence
are present. Otherwise return **HOLD** with the unresolved artifact/platform gates.

The owner directs publication separately. Do not create a tag/release, change
repository settings or send issues/comments as part of preparing this handoff.
After an authorized publication, verify the public download links and compare
downloaded hashes against this same accepted manifest before announcing availability.
