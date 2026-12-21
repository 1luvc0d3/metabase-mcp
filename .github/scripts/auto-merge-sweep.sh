#!/usr/bin/env bash
# Merges the open PRs that auto-merge-eligible.sh accepts, once GitHub says they can merge.
# Run by .github/workflows/auto-merge.yml from main, so the rules always come from main.
#
# For each open PR:
#   - not eligible: left for a human
#   - eligible, mergeable (required checks passed): squash-merged, pinned to the exact head
#     commit the rules judged, so a push after the check can't ride along
#   - eligible, behind main: updated with main (branch protection requires up-to-date
#     branches); a later run merges it once the checks pass on the new head
#   - anything else (checks running or failing, conflicts): waits
#
# GitHub's own auto-merge isn't used: it would stay on after a later push, which the rules
# never saw.
#
# Usage: REPO=owner/name [DRY_RUN=1] auto-merge-sweep.sh   (GH_TOKEN must be able to merge)
set -uo pipefail

: "${REPO:?REPO is required}"
here=$(cd "$(dirname "$0")" && pwd)
dry=${DRY_RUN:-}
failed=0

# run DESCRIPTION COMMAND...: runs the command, or only prints it when DRY_RUN is set.
run() {
  local what="$1"; shift
  if [ -n "$dry" ]; then
    echo "  dry run, would: $what"
    return 0
  fi
  "$@"
}

prs=$(gh api --paginate "repos/$REPO/pulls?state=open&per_page=100" --jq '.[].number') || {
  echo "::error::could not list open PRs"
  exit 1
}

for pr in $prs; do
  if ! out=$(REPO="$REPO" PR="$pr" GITHUB_OUTPUT='' "$here/auto-merge-eligible.sh"); then
    echo "::warning::#$pr: the eligibility check failed"
    failed=1
    continue
  fi
  eligible=$(sed -n 's/^eligible=//p' <<<"$out")
  reason=$(sed -n 's/^reason=//p' <<<"$out")
  sha=$(sed -n 's/^sha=//p' <<<"$out")

  if [ "$eligible" != true ]; then
    echo "#$pr: left for a human ($reason)"
    continue
  fi

  # mergeable_state is computed lazily; "unknown" just means ask again next run.
  state=$(gh api "repos/$REPO/pulls/$pr" --jq '.mergeable_state') || state=unknown
  echo "#$pr: eligible ($reason), mergeable_state=$state"

  case "$state" in
    clean|unstable|has_hooks)
      if ! run "squash-merge #$pr at $sha" \
        gh pr merge "$pr" -R "$REPO" --squash --match-head-commit "$sha"; then
        echo "::warning::#$pr: merge failed"
        failed=1
      fi
      ;;
    behind)
      if run "update #$pr with main" \
        gh api -X PUT "repos/$REPO/pulls/$pr/update-branch" -f expected_head_sha="$sha" --silent; then
        [ -n "$dry" ] || echo "#$pr: updated with main"
      else
        echo "::warning::#$pr: could not update the branch (does the token have the Workflows permission?)"
        failed=1
      fi
      ;;
    *)
      echo "#$pr: waiting (checks running or failing, or conflicts)"
      ;;
  esac
done

exit "$failed"
