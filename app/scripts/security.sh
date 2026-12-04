#!/usr/bin/env bash
# `npm run security`: static analysis (semgrep), known vulnerabilities in dependencies (osv-scanner)
# and secrets in the git history (gitleaks). Runs all three, then fails if any found something new.
# Accepted findings, each with its reason: .semgrep-accepted, src-tauri/osv-scanner.toml (next to Cargo.lock,
# where Scorecard's scan finds it too) and (none yet) .gitleaksignore.
# Network: semgrep downloads its rules from semgrep.dev (metrics off); osv-scanner asks osv.dev.
# Needs semgrep, osv-scanner and gitleaks on PATH (docs/SECURITY.md says how to get them).
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
failed=()

echo "== semgrep"
exclude=()
while read -r rule _; do exclude+=("--exclude-rule=$rule"); done < <(grep -Ev '^\s*(#|$)' .semgrep-accepted)
semgrep scan --config p/rust --config p/typescript --config p/react --config p/secrets \
  --metrics=off --error --quiet "${exclude[@]}" . || failed+=(semgrep)

echo "== osv-scanner"
osv-scanner scan source --config src-tauri/osv-scanner.toml --lockfile src-tauri/Cargo.lock --lockfile package-lock.json || failed+=(osv-scanner)

echo "== gitleaks"
gitleaks git --no-banner --redact .. || failed+=(gitleaks)

if ((${#failed[@]})); then
  echo "security: new findings from ${failed[*]}. Fix them, or accept one with a reason in its ignore file." >&2
  exit 1
fi
echo "security: nothing new."
