#!/bin/zsh
# Run from the checkout root on the QA Mac. The output directory must be new.
set -eu
umask 077
repo="$PWD"
cli="${1:-}"
out="${2:-}"
[[ "$cli" == claude || "$cli" == codex ]] || exit 2
[[ -f "$repo/apps/web/app/api/agent/runs/route.ts" && -d /Volumes/Corsair-SSD ]] || exit 2
[[ "$out" == /Volumes/Corsair-SSD/* && ! -e "$out" ]] || exit 2
[[ $(node -p 'process.versions.node.split(".")[0]') == 24 ]] || exit 2
[[ $(df -k /Volumes/Corsair-SSD | awk 'END{print $4}') -gt 10485760 ]] || exit 2
mkdir "$out"
scratch=$(mktemp -d /Volumes/Corsair-SSD/VDT-Studio-QA/vdt-greenfield.XXXXXXXX)
cleanup_greenfield() {
  cd "$repo"
  if [[ "$scratch" == /Volumes/Corsair-SSD/VDT-Studio-QA/vdt-greenfield.???????? && -d "$scratch" && ! -L "$scratch" ]] && ! lsof -t +D "$scratch" >/dev/null 2>&1; then
    find "$scratch" -depth -delete
    echo "Cleaned $scratch" >&2
  else
    echo "Retained $scratch" >&2
  fi
}
trap cleanup_greenfield EXIT
unset CODEX_API_KEY CLAUDE_API_KEY ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN OPENAI_API_KEY CLAUDE_CODE_OAUTH_TOKEN
export TSX_TSCONFIG_PATH="$repo/apps/web/tsconfig.json"
export TMPDIR="$scratch" TMP="$scratch" TEMP="$scratch" VDT_DATA_DIR="$scratch/test-data"
export VDT_BUNDLED_SKILLS_DIR="$repo/packages/vdt-agent/skills" NODE_ENV=development VDT_APP_MODE=development_web VDT_CLI_SESSION_CANARY_ENABLED=true
export VDT_CODEX_SESSION_SEGMENT_TIMEOUT_MS=60000 VDT_CLAUDE_SESSION_SEGMENT_TIMEOUT_MS=60000
# Freeze inputs before loading the route. The generating process reads only the request file.
case "${VDT_GREENFIELD_SUITE:-base}" in
  base) suffix="" ;;
  extended) suffix=".extended" ;;
  *) exit 2 ;;
esac
shasum -a 256 eval/agent-autonomy/greenfield-{requests,oracles}"$suffix".v1.json > "$out/frozen.sha256"
shasum -a 256 scripts/live-greenfield.* apps/web/app/api/agent/runs/{route,supervisor-runtime,runtime}.ts \
  packages/model-bridge/src/agent-engines/resume-checkpoint-engine-core.ts \
  packages/model-bridge/src/agent-engines/{claude,codex}-resume-checkpoint-transport.ts \
  packages/vdt-agent-runtime/src/{tool-gateway,mutation-pipeline,run-supervisor,agent-question-prompt}.ts \
  apps/web/app/api/agent/runs/semantic-review*.ts \
  packages/vdt-agent/skills/**/*.md > "$out/sources.sha256"
date -u +%FT%TZ > "$out/frozen.utc"
mkdir "$scratch/host"
cd "$scratch/host"
node --import "$repo/node_modules/tsx/dist/loader.mjs" "$repo/scripts/live-greenfield.mjs" "$cli" "$out" "${@:3}"
