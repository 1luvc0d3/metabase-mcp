#!/usr/bin/env bash
# Decides whether a pull request may be auto-merged. Used by .github/scripts/auto-merge-sweep.sh,
# which the auto-merge workflow runs from main, so a PR can't change the rules that judge it.
# It reads the PR through the API and never checks out or runs PR code.
#
# Eligible:
#   Dependabot (the update list comes from the `updated-dependencies` block of Dependabot's own
#   signed commit, as dependabot/fetch-metadata reads it; any other non-merge commit on the
#   branch makes the PR ineligible):
#     - npm dev dependencies, minor or patch
#     - npm runtime dependencies, patch only
#     - GitHub Actions, minor or patch, unless the PR touches publish.yml (PR CI never runs it,
#       so passing checks say nothing about it)
#   Maintenance routine LTS bumps: a claude/* branch in this repo, opened by the repo owner,
#   whose only change is the `metabase:` matrix line in nightly.yml, replaced by a line of
#   plain version tags. That value is interpolated into a `docker run` command, so the
#   pattern is strict.
#
# Everything else waits for a human. GitHub still merges only once the required checks pass.
#
# Usage: REPO=owner/name PR=123 auto-merge-eligible.sh
# Prints eligible=true|false, reason=... and sha=<the head commit judged>, and appends them to
# $GITHUB_OUTPUT when set. Merge only that sha (gh pr merge --match-head-commit).
set -euo pipefail

: "${REPO:?REPO is required}" "${PR:?PR is required}"

eligible=false
reason="not an auto-merge category"

pr_json=$(gh api "repos/$REPO/pulls/$PR")
sha=$(jq -r '.head.sha' <<<"$pr_json")
author=$(jq -r '.user.login' <<<"$pr_json")
head_repo=$(jq -r '.head.repo.full_name // ""' <<<"$pr_json")
head_ref=$(jq -r '.head.ref' <<<"$pr_json")
draft=$(jq -r '.draft' <<<"$pr_json")
state=$(jq -r '.state' <<<"$pr_json")
files=$(gh api --paginate "repos/$REPO/pulls/$PR/files" --jq '.[].filename')

# Prints Dependabot's update list for the PR as fetch-metadata's JSON
# ([{dependencyName, dependencyType, updateType}]), or [] when the branch's commits can't be
# trusted: the first must be Dependabot's own verified commit, and every later one a merge
# (main brought in by a branch update).
dependabot_deps() {
  local commits first_ok others_ok
  commits=$(gh api --paginate "repos/$REPO/pulls/$PR/commits" --jq '.[]' | jq -s '.')
  first_ok=$(jq '.[0] | .author.login == "dependabot[bot]" and .commit.verification.verified
    and (.parents | length) == 1' <<<"$commits")
  others_ok=$(jq '.[1:] | all(.[]; (.parents | length) > 1)' <<<"$commits")
  if [ "$first_ok" != true ] || [ "$others_ok" != true ]; then
    echo '[]'
    return
  fi
  jq -r '.[0].commit.message' <<<"$commits" | awk '
    /^updated-dependencies:/ { on = 1; next }
    on && /^\.\.\.$/        { on = 0 }
    !on                      { next }
    /^- dependency-name: /   { sub(/^- dependency-name: /, ""); gsub(/"/, ""); print "name\t" $0; next }
    /^  dependency-type: /   { sub(/^  dependency-type: /, ""); print "type\t" $0; next }
    /^  update-type: /       { sub(/^  update-type: /, ""); print "update\t" $0; next }
  ' | jq -Rn '
    reduce (inputs | split("\t")) as [$k, $v] ([];
      if $k == "name" then . + [{dependencyName: $v}]
      elif length == 0 then .
      elif $k == "type" then .[-1].dependencyType = $v
      else .[-1].updateType = $v end)'
}

LINE_RE='^        metabase: \[v[0-9]+(\.[0-9]+){1,3}, v[0-9]+(\.[0-9]+){1,3}, latest\]$'

if [ "$state" != open ]; then
  reason="PR is $state"
elif [ "$draft" = true ]; then
  reason="draft"
elif [ "$author" = 'dependabot[bot]' ]; then
  deps=$(dependabot_deps)
  case "$head_ref" in
    dependabot/npm_and_yarn/*) ecosystem=npm_and_yarn ;;
    dependabot/github_actions/*) ecosystem=github_actions ;;
    *) ecosystem=unknown ;;
  esac
  if [ "$ecosystem" = github_actions ] && grep -qx '.github/workflows/publish.yml' <<<"$files"; then
    reason="GitHub Actions update touches publish.yml"
  else
    ok=$(jq --arg eco "$ecosystem" '
      length > 0 and all(.[];
        if $eco == "github_actions" then
          .updateType == "version-update:semver-minor" or .updateType == "version-update:semver-patch"
        elif $eco == "npm_and_yarn" then
          (.dependencyType == "direct:development"
            and (.updateType == "version-update:semver-minor" or .updateType == "version-update:semver-patch"))
          or (.dependencyType == "direct:production" and .updateType == "version-update:semver-patch")
        else false end)' <<<"$deps")
    if [ "$ok" = true ]; then
      eligible=true
      reason="Dependabot $ecosystem update within the auto-merge rules"
    else
      reason="Dependabot update outside the auto-merge rules (major, runtime minor, indirect or unknown)"
    fi
  fi
elif [[ "$head_ref" == claude/* ]]; then
  if [ "$head_repo" != "$REPO" ]; then
    reason="claude/* branch from a fork"
  elif [ "$author" != "${REPO%%/*}" ]; then
    reason="claude/* branch not opened by the repo owner"
  elif [ "$files" != ".github/workflows/nightly.yml" ]; then
    reason="changes files other than nightly.yml"
  else
    patch=$(gh api "repos/$REPO/pulls/$PR/files" --jq '.[0].patch // ""')
    removed=$(grep -c '^-' <<<"$patch" || true)
    added=$(grep -c '^+' <<<"$patch" || true)
    removed_ok=$(grep '^-' <<<"$patch" | sed 's/^-//' | grep -cE "$LINE_RE" || true)
    added_ok=$(grep '^+' <<<"$patch" | sed 's/^+//' | grep -cE "$LINE_RE" || true)
    if [ "$removed" = 1 ] && [ "$added" = 1 ] && [ "$removed_ok" = 1 ] && [ "$added_ok" = 1 ]; then
      eligible=true
      reason="nightly LTS pin bump"
    else
      reason="nightly.yml change is not just a version-pin bump"
    fi
  fi
fi

result=$(printf 'eligible=%s\nreason=%s\nsha=%s\n' "$eligible" "$reason" "$sha")
echo "$result"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "$result" >>"$GITHUB_OUTPUT"
fi
