#!/bin/sh
set -eu

fail() { printf 'init: %s\n' "$*" >&2; exit 1; }
[ "$#" -eq 0 ] || fail 'usage: sh scripts/init.sh'
CDPATH='' cd -P "$(dirname "$0")/.."
root=$(pwd -P)
[ -e .git ] && [ ! -L .git ] || fail 'initialization requires the repository root with Git metadata'
unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE GIT_CONFIG
for tool in node pnpm git uv; do
    command -v "$tool" >/dev/null 2>&1 || fail "missing required tool: $tool"
done

# Keep even the version probes inside this checkout; never follow a .tmp link.
for dir in .tmp .tmp/init; do
    [ ! -L "$dir" ] || fail "refusing symlink: $dir"
    mkdir -p "$dir"
done
scratch=$(mktemp -d "$root/.tmp/init/run-XXXXXXXX")
trap 'if [ ! -L .tmp ] && [ ! -L .tmp/init ]; then rm -rf -- "$scratch"; fi' EXIT
trap 'exit 1' HUP INT TERM
export TMPDIR="$scratch" TMP="$scratch" TEMP="$scratch"
# Do not silently download or switch pnpm versions during the preflight.
export COREPACK_ENABLE_NETWORK=0 COREPACK_ENABLE_AUTO_PIN=0 pnpm_config_pm_on_fail=error
pnpm_version=$(pnpm --version) || fail 'cannot read pnpm version'
git_version=$(git --version) || fail 'cannot read Git version'
uv_version=$(uv --version) || fail 'cannot read uv version'
node --input-type=commonjs - "$pnpm_version" "$git_version" "$uv_version" <<'JS'
const { engines, packageManager } = require('./package.json')
const [pnpm, git, uv] = process.argv.slice(2)
function requireVersion(ok, expected, actual) {
  if (!ok) { console.error(`init: ${expected} required; found ${actual}`); process.exitCode = 1 }
}
function atLeast(raw, prefix, minimum) {
  if (!raw.startsWith(prefix)) return false
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[. +\-].*)?$/.exec(raw.slice(prefix.length))
  if (!match) return false
  for (const [i, part] of minimum.entries()) {
    const actual = Number(match[i + 1])
    if (actual !== part) return actual > part
  }
  return !/[.\-]rc\d*/.test(raw)
}
requireVersion(!process.versions.electron && process.versions.node === engines.node, `ordinary Node ${engines.node}`, process.version)
requireVersion(`pnpm@${pnpm}` === packageManager, packageManager, pnpm)
requireVersion(atLeast(git, 'git version ', [2, 54, 0]), 'Git >= 2.54.0', git)
requireVersion(atLeast(uv, 'uv ', [0, 13, 0]), 'uv >= 0.13.0', uv)
JS

printf '%s\n' 'init: installing frozen workspace dependencies'
pnpm install --frozen-lockfile
printf '%s\n' 'init: configuring pre-push cleanup and pre-commit security scanning'
node scripts/git-hooks.mjs init
