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
# Do not permit a key-based CLI fallback. Discard all account details.
if [[ "$cli" == codex ]]; then
  codex login status 2>&1 | node -e 'const text=require("node:fs").readFileSync(0,"utf8");process.exit(/^Logged in using ChatGPT$/iu.test(text.trim()) ? 0 : 1)'
else
  claude auth status --json 2>/dev/null | node -e 'const status=JSON.parse(require("node:fs").readFileSync(0,"utf8"));process.exit(status.loggedIn && status.authMethod==="claude.ai" ? 0 : 1)'
fi
# Freeze inputs before loading the route. The generating process reads only the request file.
case "${VDT_GREENFIELD_SUITE:-base}" in
  base) suffix="" ;;
  extended) suffix=".extended" ;;
  dialogue) suffix=".dialogue" ;;
  scope) suffix=".scope" ;;
  *) exit 2 ;;
esac
shasum -a 256 eval/agent-autonomy/greenfield-{requests,oracles}"$suffix".v1.json > "$out/frozen.sha256"
shasum -a 256 scripts/live-greenfield* apps/web/app/api/agent/runs/{route,supervisor-runtime,runtime}.ts \
  scripts/evaluate-greenfield*.mjs examples/production-volume.json \
  'apps/web/app/api/agent/runs/[runId]/messages/route.ts' 'apps/web/app/api/agent/runs/[runId]/route.ts' \
  apps/web/app/api/agent/runs/warm-cli-pool.ts \
  packages/vdt-agent-runtime/src/tools/value-provenance.ts \
  packages/model-bridge/src/agent-engines/resume-checkpoint-engine-core.ts \
  packages/model-bridge/src/agent-engines/{claude,codex}-resume-checkpoint-transport.ts \
  packages/vdt-agent-runtime/src/{tool-gateway,mutation-pipeline,run-supervisor,agent-question-prompt}.ts \
  apps/web/app/api/agent/runs/semantic-review*.ts \
  packages/vdt-agent/skills/**/*.md > "$out/sources.sha256"
date -u +%FT%TZ > "$out/frozen.utc"
git rev-parse HEAD > "$out/revision.txt"
mkdir "$scratch/host"
cd "$scratch/host"
if [[ "$suffix" == ".scope" ]]; then
  node --import "$repo/node_modules/tsx/dist/loader.mjs" "$repo/scripts/evaluate-greenfield-scope.mjs" "$cli" "$out"
else
  node --import "$repo/node_modules/tsx/dist/loader.mjs" "$repo/scripts/live-greenfield.mjs" "$cli" "$out" "${@:3}"
fi
