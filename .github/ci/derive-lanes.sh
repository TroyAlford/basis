#!/usr/bin/env bash
set -euo pipefail

output_file=${GITHUB_OUTPUT:?GITHUB_OUTPUT is required}
lanes='{"unit":true,"e2e":true,"docs":true}'
if [ "${POLICY_PRESENT:-false}" = true ]; then
  # A lane absent from an older trusted policy runs conservatively.
  lanes=$(jq -ce '
    .suites | objects |
    reduce ("unit", "e2e", "docs") as $lane (.;
      if has($lane) then
        .[$lane] = (.[$lane].needed | if type == "boolean" then . else error("Invalid lane decision") end)
      else .[$lane] = true end
    ) | {unit, e2e, docs}
  ' "${IMPACT_DECISION_FILE:-impact-decision.json}")
fi
echo "lanes=$lanes" >> "$output_file"
