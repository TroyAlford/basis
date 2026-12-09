#!/usr/bin/env bash
set -euo pipefail

lanes=(unit e2e docs)
decision_file=${IMPACT_DECISION_FILE:-impact-decision.json}
output_file=${GITHUB_OUTPUT:?GITHUB_OUTPUT is required}

if [ "${POLICY_PRESENT:-false}" != "true" ]; then
  json='{}'
  for lane in "${lanes[@]}"; do
    json=$(jq -c --arg lane "$lane" '. + {($lane): true}' <<<"$json")
  done
  echo "lanes=$json" >> "$output_file"
  exit 0
fi

json='{}'
for lane in "${lanes[@]}"; do
  if jq -e --arg lane "$lane" '.suites | has($lane)' "$decision_file" >/dev/null; then
    value=$(jq -r --arg lane "$lane" '.suites[$lane].needed' "$decision_file")
    if [ "$value" != "true" ] && [ "$value" != "false" ]; then
      echo "::error::Impact decision for lane '$lane' is not a boolean" >&2
      exit 1
    fi
  else
    # A lane added by this PR is absent from the trusted base policy.
    # Run it conservatively rather than silently skipping new coverage.
    echo "::notice::Base impact policy does not declare lane '$lane'; running it."
    value=true
  fi
  json=$(jq -c --arg lane "$lane" --argjson needed "$value" '. + {($lane): $needed}' <<<"$json")
done

legacy_e2e=0
legacy_unit=0
if jq -e '(.suites.database.needed == true) or (.suites.lifecycle.needed == true) or (.suites.recovery.needed == true)' "$decision_file" >/dev/null; then
  legacy_e2e=1
  echo "::notice::Trusted base policy still requires a legacy database/lifecycle/recovery suite; running the canonical E2E lane."
fi
if jq -e '.suites.lifecycle.needed == true' "$decision_file" >/dev/null; then
  legacy_unit=1
fi
if [ "$legacy_unit" = "1" ]; then
  json=$(jq -c '.unit = true' <<<"$json")
fi
if [ "$legacy_e2e" = "1" ]; then
  json=$(jq -c '.e2e = true' <<<"$json")
fi
echo "lanes=$json" >> "$output_file"
