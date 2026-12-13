#!/bin/bash
set -euo pipefail

allow_unsigned=false
if [[ "${*: -1}" == "--allow-unsigned-validation" ]]; then
  allow_unsigned=true
  set -- "${@:1:$#-1}"
fi
if (( $# < 1 || $# > 2 )); then
  echo "Usage: scripts/package-macos-alpha.sh EMPTY_OUTPUT_DIR [GIT_REF] [--allow-unsigned-validation]" >&2
  exit 2
fi
app_intents_qualification="${VDT_MACOS_APP_INTENTS_QUALIFICATION:-false}"
case "$app_intents_qualification" in
  true)
    if [[ "$allow_unsigned" == true || -n "${VDT_MACOS_NOTARY_PROFILE:-}" ]]; then
      echo "App Intents qualification requires Developer ID signing without notarization." >&2
      exit 2
    fi
    ;;
  false) ;;
  *) echo "VDT_MACOS_APP_INTENTS_QUALIFICATION must be true or false." >&2; exit 2 ;;
esac
[[ "$(uname -sm)" == "Darwin arm64" ]]
[[ "$(node -p 'process.versions.node.split(".")[0]')" == 24 ]]
repo="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
output="$(cd "$1" && pwd -P)"
test -z "$(ls -A "$output")"
commit="$(git -C "$repo" rev-parse --verify "${2:-HEAD}^{commit}")"
build_root="${VDT_NATIVE_BUILD_ROOT:-$output}"
[[ "$build_root" == /* && -d "$build_root" ]]
for volume in "$output" "$build_root"; do
  if ! df -Pk "$volume" | awk 'NR == 2 { if ($4 >= 10485760) ok = 1 } END { exit !ok }'; then
    echo "The native build requires 10 GiB free on $volume." >&2
    exit 1
  fi
done

identity="${VDT_MACOS_SIGNING_IDENTITY:-}"
if [[ "$allow_unsigned" == true ]]; then
  identity="-"
elif [[ -z "$identity" ]]; then
  identity="$(security find-identity -v -p codesigning | awk '/Developer ID Application/ {print $2}')"
fi
if [[ "$allow_unsigned" != true ]] && { [[ ! "$identity" =~ ^[0-9A-Fa-f]{40}$ ]] || ! security find-identity -v -p codesigning |
    awk -v hash="$identity" '$2 == hash && /Developer ID Application/ { found = 1 } END { exit !found }'; }; then
  echo "Set VDT_MACOS_SIGNING_IDENTITY to one Developer ID Application certificate fingerprint." >&2
  exit 1
fi
sign_code() {
  if [[ "$allow_unsigned" == true ]]; then
    codesign --force --sign - --options runtime "$@"
  else
    codesign --force --sign "$identity" --options runtime --timestamp "$@"
  fi
}

stage="$(mktemp -d "$output/.vdt-stage.XXXXXX")"
cargo_stage=""
cleanup() {
  # Both paths were created by mktemp for this foreground build only.
  for owned_path in "$cargo_stage" "$stage"; do
    [[ -n "$owned_path" && -d "$owned_path" ]] || continue
    if lsof -t +D "$owned_path" >/dev/null 2>&1; then
      echo "Retained owned build directory still used by a process: $owned_path" >&2
    else
      find "$owned_path" -xdev -depth -delete
    fi
  done
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cargo_stage="$(mktemp -d "$build_root/vdt-native-cargo.XXXXXX")"
mkdir "$stage/source" "$stage/data" "$stage/tmp" "$stage/cache" "$stage/cargo-home" "$stage/corepack"
git -C "$repo" archive "$commit" | tar -xf - -C "$stage/source"
cd "$stage/source"
version="$(node -p 'require("./apps/desktop/package.json").version')"
root_version="$(node -p 'require("./package.json").version')"
[[ "$version" == "$root_version" ]] || { echo "Root and desktop candidate versions differ." >&2; exit 1; }
export CI=true CARGO_TARGET_DIR="$cargo_stage/target"
export TMPDIR="$stage/tmp/" TEMP="$stage/tmp" TMP="$stage/tmp"
export CARGO_HOME="$stage/cargo-home" COREPACK_HOME="$stage/corepack"
export XDG_CACHE_HOME="$stage/cache" npm_config_cache="$stage/cache/npm"
export NEXT_PUBLIC_VDT_BUILD_VERSION="$version" NEXT_PUBLIC_VDT_BUILD_COMMIT="$commit"
export NEXT_PUBLIC_VDT_BUILD_DIRTY=false
export NEXT_PUBLIC_VDT_BUILD_TIME="$(node -p 'new Date().toISOString()')"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-4}" CARGO_INCREMENTAL=0
export NEXT_TELEMETRY_DISABLED=1 VDT_NEXT_STANDALONE=1
export VDT_DATA_DIR="$stage/data" VDT_APP_MODE=desktop NEXT_PUBLIC_VDT_APP_MODE=desktop
unset VDT_NEXT_DIST_DIR VDT_DESKTOP_SELF_CONTAINED_SIDECAR
unset VDT_APP_INTENTS_STAGE NEXT_PUBLIC_VDT_APP_INTENTS_QUALIFICATION
if [[ "$app_intents_qualification" == true ]]; then
  export VDT_APP_INTENTS_STAGE="$stage/app-intents"
  export NEXT_PUBLIC_VDT_APP_INTENTS_QUALIFICATION=true MACOSX_DEPLOYMENT_TARGET=14.0
  mkdir "$VDT_APP_INTENTS_STAGE"
  apps/desktop/native-checks/app-intents/prepare-qualification.sh "$VDT_APP_INTENTS_STAGE"
fi
corepack pnpm install --frozen-lockfile --store-dir "$stage/pnpm-store"
corepack pnpm desktop:sidecar:prepare
corepack pnpm desktop:verify
corepack pnpm build:web
web="apps/web"
for resource in public .next/static .next/server/chunks/static; do
  # Standalone tracing omits some Webpack migration resources.
  ditto "$web/$resource" "$web/.next/standalone/apps/web/$resource"
done

node_archive="node-v24.22.2-darwin-arm64"
curl --fail --silent --show-error --location --retry 2 \
  "https://nodejs.org/dist/v24.22.2/$node_archive.tar.xz" -o "$stage/$node_archive.tar.xz"
(
  cd "$stage"
  printf '1f5ac075be50bed4780ea3be19a007fda95ea4d527d28d76d0b91de47d915115  %s.tar.xz\n' "$node_archive" |
    shasum -a 256 -c -
  tar -xJf "$node_archive.tar.xz" -- "$node_archive/bin/node" "$node_archive/LICENSE"
)

# Sign first. The digest is compiled into the native host, never read from
# a settings file. Neither building nor installing the app downloads weights.
cmake -S packages/local-runner/native/whisper-worker -B "$stage/whisper" \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=14.0
cmake --build "$stage/whisper" --config Release --target vdt-whisper-worker --parallel 2
whisper_worker="$stage/whisper/bin/vdt-whisper-worker"
sign_code --identifier com.vdtstudio.desktop.whisper-worker "$whisper_worker"
VDT_BUNDLED_WHISPER_SHA256="$(shasum -a 256 "$whisper_worker" | awk '{ print $1 }')"
export VDT_BUNDLED_WHISPER_SHA256

(
  cd apps/desktop
  corepack pnpm exec tauri icon ../web/public/favicon.svg --output "$stage/icons"
  mkdir -p src-tauri/icons
  cp "$stage/icons/icon.png" "$stage/icons/icon.icns" src-tauri/icons/
  # The production server was already built with this candidate's identity.
  # Skip Tauri's default source-build hook to avoid rebuilding it in place.
  printf '%s\n' '{"build":{"beforeBuildCommand":null}}' > "$stage/macos-build-config.json"
  tauri_options=(--config "$stage/macos-build-config.json")
  if [[ "$app_intents_qualification" == true ]]; then
    node --input-type=module - "$stage/macos-build-config.json" "$PWD/native-checks/app-intents/tauri-qualification.json" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
const [configFile, overlayFile] = process.argv.slice(2);
const config = JSON.parse(readFileSync(configFile, "utf8"));
const overlay = JSON.parse(readFileSync(overlayFile, "utf8"));
writeFileSync(configFile, JSON.stringify({ ...config, ...overlay }) + "\n");
JS
    tauri_options+=(--features app-intents-qualification)
  fi
  corepack pnpm exec tauri build --bundles app --no-sign --ci --target aarch64-apple-darwin \
    "${tauri_options[@]}" -- --locked
)
app="$CARGO_TARGET_DIR/aarch64-apple-darwin/release/bundle/macos/VDT Studio.app"
contents="$app/Contents"
cargo fetch --locked --target aarch64-apple-darwin --manifest-path apps/desktop/src-tauri/Cargo.toml
node scripts/collect-third-party-notices.mjs "$contents/Resources/THIRD-PARTY-NOTICES" aarch64-apple-darwin
mkdir "$contents/Helpers"
install -m 755 "$stage/$node_archive/bin/node" "$contents/Helpers/node"
install -m 755 "$whisper_worker" "$contents/Helpers/vdt-whisper-worker"
install -m 644 "$stage/whisper/bin/whisper.cpp-LICENSE.txt" "$contents/Resources/whisper.cpp-LICENSE.txt"
clang -arch arm64 -mmacosx-version-min=14.0 -O2 -Wall -Wextra -Werror \
  apps/desktop/native-checks/src/cursor-macos-supervisor.c \
  -o "$contents/Helpers/vdt-cursor-macos-supervisor"
install -m 644 "$stage/$node_archive/LICENSE" "$contents/Resources/LICENSE-Node.txt"
install -m 644 LICENSE "$contents/Resources/LICENSE-VDT-Studio.txt"
node scripts/stage-packaged-cursor-isolation.cjs "$contents/Resources" darwin arm64 > "$stage/cursor-isolation.json"
install -m 644 packages/data-harness/src/parser-worker.manifest.json "$contents/Resources/parser-worker.manifest.json"
node --input-type=module - "$contents/Resources/build-info.json" <<'JS'
import { writeFileSync } from "node:fs";
writeFileSync(process.argv[2], JSON.stringify({
  version: process.env.NEXT_PUBLIC_VDT_BUILD_VERSION,
  sourceCommit: process.env.NEXT_PUBLIC_VDT_BUILD_COMMIT,
  dirty: false, buildTime: process.env.NEXT_PUBLIC_VDT_BUILD_TIME,
  platform: "darwin", architecture: "arm64"
}, null, 2) + "\n");
JS
ditto --norsrc --noextattr "$web/.next/standalone" "$contents/Resources/web"
test -x "$contents/Resources/sidecars/vdt-local-runtime"
node --input-type=module - "$contents/Resources/web" <<'JS'
import { readdirSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
const root = realpathSync(process.argv[2]);
for (const entry of readdirSync(root, { withFileTypes: true, recursive: true })) {
  const item = join(entry.parentPath, entry.name);
  if (entry.isSymbolicLink() && !realpathSync(item).startsWith(root + sep)) {
    throw new Error(`Bundle link escapes the traced web tree: ${item}`);
  }
  if ([".env", ".vdt", ".npmrc", ".git"].includes(entry.name) || entry.name.startsWith(".env.")) {
    throw new Error(`Unexpected private bundle resource: ${item}`);
  }
}
JS
while IFS= read -r -d '' code; do
  sign_code "$code"
done < <(find "$contents/Resources/web" -type f \( -name '*.node' -o -name '*.dylib' \) -print0)
sign_code --identifier com.vdtstudio.desktop.node \
  --entitlements apps/desktop/src-tauri/NodeEntitlements.plist "$contents/Helpers/node"
sign_code --identifier com.vdtstudio.desktop.cursor-supervisor "$contents/Helpers/vdt-cursor-macos-supervisor"
if [[ "${VDT_MACOS_APPLE_AI_PREVIEW:-false}" == true ]]; then
  sdk_version="$(xcrun --sdk macosx --show-sdk-version)"
  if ! awk -F. '$1 > 26 || ($1 == 26 && $2 >= 4) {supported=1} END {exit !supported}' <<< "$sdk_version"; then
    echo "The Apple AI preview requires macOS SDK 26.4 or later." >&2
    exit 1
  fi
  swift_flags=(-parse-as-library -swift-version 6 -target arm64-apple-macos14.0 -module-cache-path "$stage/swift-modules")
  model_flags=(-D VDT_AFM_SDK_26_4)
  if [[ "${sdk_version%%.*}" -ge 27 ]]; then
    model_flags+=(-D VDT_AFM_SDK_27)
  fi
  model_helper="$contents/Helpers/vdt-apple-foundation-models"
  voice_helper="$contents/Helpers/vdt-apple-voice"
  xcrun --sdk macosx swiftc "${swift_flags[@]}" "${model_flags[@]}" \
    apps/desktop/native-checks/apple-foundation-models-helper.swift -o "$model_helper"
  xcrun --sdk macosx swiftc "${swift_flags[@]}" \
    apps/desktop/native-checks/apple-voice-helper.swift -o "$voice_helper"
  sign_code --identifier com.vdtstudio.desktop.apple-foundation-models "$model_helper"
  sign_code --identifier com.vdtstudio.desktop.apple-voice "$voice_helper"
  model_hash="$(shasum -a 256 "$model_helper" | cut -d ' ' -f 1)"
  voice_hash="$(shasum -a 256 "$voice_helper" | cut -d ' ' -f 1)"
  printf '{"version":1,"foundationModels":"%s","voice":"%s","analyticalDefault":false}\n' "$model_hash" "$voice_hash" \
    > "$contents/Resources/vdt-apple-helpers.json"
fi
"$contents/Helpers/node" --version
if [[ "$app_intents_qualification" == true ]]; then
  apps/desktop/native-checks/app-intents/stage-qualification-metadata.sh "$VDT_APP_INTENTS_STAGE" "$contents"
fi
sign_code \
  --entitlements apps/desktop/src-tauri/Entitlements.plist "$app"
codesign --verify --deep --strict --verbose=2 "$app"

disk_name="VDT-Studio-$version-arm64.dmg"
mkdir "$stage/disk"
ditto "$app" "$stage/disk/VDT Studio.app"
ln -s /Applications "$stage/disk/Applications"
hdiutil create -quiet -srcfolder "$stage/disk" -volname "VDT Studio $version" -fs HFS+ -format UDZO "$stage/$disk_name"
if [[ "$allow_unsigned" == true ]]; then
  codesign --force --sign - --identifier com.vdtstudio.desktop.alpha-disk "$stage/$disk_name"
else
  codesign --force --sign "$identity" --timestamp --identifier com.vdtstudio.desktop.alpha-disk "$stage/$disk_name"
fi
codesign --verify --strict --verbose=2 "$stage/$disk_name"
hdiutil verify "$stage/$disk_name"
notarized=false
if [[ "$allow_unsigned" != true && -n "${VDT_MACOS_NOTARY_PROFILE:-}" ]]; then
  xcrun notarytool submit "$stage/$disk_name" --keychain-profile "$VDT_MACOS_NOTARY_PROFILE" \
    --wait --output-format json > "$output/notarization.json"
  node -e 'if (JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).status !== "Accepted") process.exit(1)' \
    "$output/notarization.json"
  xcrun stapler staple "$stage/$disk_name"
  xcrun stapler validate "$stage/$disk_name"
  notarized=true
fi
ditto "$app" "$output/VDT Studio.app"
mv "$stage/$disk_name" "$output/$disk_name"
(
  cd "$output"
  shasum -a 256 "$disk_name" > SHA256SUMS
  printf '%s\n' "$commit" > SOURCE_COMMIT
)
node --input-type=module - "$output" "$version" "$commit" "$disk_name" "$allow_unsigned" "$notarized" "$stage/cursor-isolation.json" "$app_intents_qualification" <<'JS'
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [output, version, sourceCommit, fileName, unsigned, notarized, cursorManifest, intentsQualification] = process.argv.slice(2);
const signed = unsigned !== "true";
writeFileSync(join(output, "macos-package.json"), JSON.stringify({
  schemaVersion: 1, platform: "darwin", architecture: "arm64", version, sourceCommit,
  nodeVersion: "24.22.2", signed, notarized: notarized === "true", qualification: intentsQualification === "true" ? "app-intents-validation-only" : "unverified",
  cursorIsolation: JSON.parse(readFileSync(cursorManifest, "utf8")).digests,
  whisperWorkerSha256: process.env.VDT_BUNDLED_WHISPER_SHA256,
  installer: { fileName, sha256: createHash("sha256").update(readFileSync(join(output, fileName))).digest("hex"),
    signatureStatus: signed ? "developer-id" : "ad-hoc-validation" }
}, null, 2) + "\n");
JS
