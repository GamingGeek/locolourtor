#!/usr/bin/env bash
# Uploads every built jar to Modrinth as its own version.
# The Minecraft versions each build supports are listed in .github/modrinth.json.
set -euo pipefail

: "${MODRINTH_TOKEN:?Add a MODRINTH_TOKEN secret with the \"Create versions\" scope}"
: "${TAG:?}" "${NAME:=}" "${CHANGELOG:=}" "${PRERELEASE:=false}"

API="${MODRINTH_API:-https://api.modrinth.com/v2}"
PROJECT_ID="3UeYn4Bn"
FABRIC_API_ID="P7dR8mSH"
USER_AGENT="gaminggeek/locolourtor release workflow"
VERSION="${TAG#v}"
SUPPORTED=".github/modrinth.json"

targets=()
for dir in versions/*-fabric versions/*-neoforge; do
  target="${dir#versions/}"
  jar="$dir/build/libs/locolourtor-$target-$VERSION.jar"
  if [[ ! -f "$jar" ]]; then
    echo "::error::$jar is missing, does the version in build.gradle.kts match the tag $TAG?"
    exit 1
  fi
  if ! jq -e --arg mc "${target%-*}" '.[$mc] | length > 0' "$SUPPORTED" > /dev/null; then
    echo "::error::$SUPPORTED does not list any Minecraft versions for ${target%-*}"
    exit 1
  fi
  targets+=("$target")
done

# Files that are already up are skipped, so a run that failed halfway can be started again
uploaded=$(curl -fsS --retry 3 -A "$USER_AGENT" "$API/project/$PROJECT_ID/version" | jq -r '.[].files[].filename')

for target in "${targets[@]}"; do
  file="locolourtor-$target-$VERSION.jar"
  if grep -qxF "$file" <<< "$uploaded"; then
    echo "Skipping $file, already on Modrinth"
    continue
  fi

  data=$(jq -n \
    --arg project "$PROJECT_ID" \
    --arg name "${NAME:-Locolourtor $VERSION}" \
    --arg version "$VERSION" \
    --arg changelog "$CHANGELOG" \
    --arg loader "${target##*-}" \
    --arg mc "${target%-*}" \
    --arg fabricApi "$FABRIC_API_ID" \
    --argjson prerelease "$PRERELEASE" \
    --slurpfile supported "$SUPPORTED" \
    '{
      project_id: $project,
      name: $name,
      version_number: $version,
      changelog: $changelog,
      version_type: (if $prerelease then "beta" else "release" end),
      loaders: [$loader],
      environment: "client_only",
      game_versions: $supported[0][$mc],
      dependencies: (if $loader == "fabric" then [{project_id: $fabricApi, dependency_type: "required"}] else [] end),
      featured: false,
      file_parts: ["jar"],
      primary_file: "jar"
    }')

  echo "Uploading $file"
  if ! response=$(curl -sS --fail-with-body -A "$USER_AGENT" \
    -H "Authorization: $MODRINTH_TOKEN" \
    --form-string "data=$data" \
    -F "jar=@versions/$target/build/libs/$file;type=application/java-archive" \
    "$API/version"); then
    echo "::error::Modrinth rejected $file: $response"
    exit 1
  fi
  echo "Published https://modrinth.com/mod/locolourtor/version/$(jq -r .id <<< "$response")"
done
