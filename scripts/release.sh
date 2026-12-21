#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

NPM_REGISTRY_NPM="https://registry.npmjs.org"
NPM_REGISTRY_GITHUB="https://npm.pkg.github.com"

GITHUB=0

usage() {
  cat <<EOF
Usage: $(basename "$0") [--github]

  Prepare a release with pnpm version-packages, commit the changelog and version,
  then create the matching Git tag at that commit.

  1. Verify the changelog and Git tag, then build
  2. Refuse publish if commercial strings leaked
  3. Check the installed CLI archive and publish it to one registry:
       - ${NPM_REGISTRY_NPM}     (access=public)     [default]
       - ${NPM_REGISTRY_GITHUB}  (access=restricted) [--github]

  --github  Publish only to GitHub Packages (npm.pkg.github.com)

  pnpm forwards script args, so both of these work:
    pnpm release --github
    pnpm release -- --github
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --)
      # pnpm/npm may forward the arg separator when using `pnpm release -- --github`
      shift
      ;;
    --github)
      GITHUB=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "error: unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

cd "$ROOT"

if [[ "$GITHUB" -eq 1 ]]; then
  registry="$NPM_REGISTRY_GITHUB"
  access="restricted"
else
  registry="$NPM_REGISTRY_NPM"
  access="public"
fi

version="$(node -p "require('./package.json').version")"
tag="v${version}"
if ! grep -Fqx -- "## ${version}" CHANGELOG.md; then
  echo "Missing CHANGELOG.md entry for ${version}. Run pnpm version-packages and commit the release files." >&2
  exit 1
fi
if [[ "$(git rev-parse --verify --quiet "refs/tags/${tag}^{commit}")" != "$(git rev-parse HEAD)" ]]; then
  echo "The release tag ${tag} must point at HEAD before publishing." >&2
  exit 1
fi
if ! git diff HEAD --quiet -- package.json CHANGELOG.md .changeset; then
  echo "Commit the release version, changelog and changesets before publishing." >&2
  exit 1
fi

echo "==> Building"
pnpm build

echo
echo "==> Checking for commercial leaks"
pnpm check:no-commercial-leak

# Use the same archive and installation checks as the tag workflow.
dest="$(mktemp -d "${TMPDIR:-/tmp}/deckuse-release.XXXXXX")"
archive="$dest/deckflow-deckuse-${version}.tgz"
trap 'rm -f "$archive"; rmdir "$dest"' EXIT
DECKUSE_PACK_DEST="$dest" pnpm test:agent-package
test -s "$archive"

echo "==> Publishing to $registry (access: $access)"
# Override the project scope explicitly for the GitHub Packages channel.
npm publish "$archive" --ignore-scripts --access "$access" \
  --registry="$registry" "--@deckflow:registry=$registry"

echo
if [[ "$GITHUB" -eq 1 ]]; then
  echo "Release complete → ${NPM_REGISTRY_GITHUB}."
else
  echo "Release complete → ${NPM_REGISTRY_NPM}."
fi
