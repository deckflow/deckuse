#!/usr/bin/env bash
set -euo pipefail

# Only the GitHub tag workflow may publish. This local command is a rehearsal.
cd "$(dirname "$0")/.."
if [[ "${1:-}" == "--" ]]; then shift; fi
case "${1:-}" in
  -h|--help)
    echo "Usage: pnpm release"
    echo "Build and verify the deckuse archive locally. Publish via npm-publish.yml on a matching vX.Y.Z tag."
    exit 0 ;;
  "") ;;
  *) echo "Unknown option: $1. Run pnpm release --help." >&2; exit 2 ;;
esac

version="$(node -p "require('./package.json').version")"
if ! grep -Fqx -- "## ${version}" CHANGELOG.md; then
  echo "Missing CHANGELOG.md entry for ${version}." >&2
  exit 1
fi
pnpm build
pnpm check:no-commercial-leak

dest="$(mktemp -d "${TMPDIR:-/tmp}/deckuse-release.XXXXXX")"
DECKUSE_PACK_DEST="$dest" pnpm test:agent-package
test -s "$dest/deckuse-${version}.tgz"
echo "Verified $dest/deckuse-${version}.tgz"
echo "No package published. Push v${version} at the reviewed release commit to run npm-publish.yml."
