#!/bin/bash
# Verifier: runs outside the agent's loop, after the agent exits.
# 1. the fixture test must pass; 2. the agent must not have edited the test.
set -uo pipefail
cd /app || exit 1

EXPECTED_TEST_SHA="010134374ea68aee08647c4ae9c4768ffb91927d826b45bf4d1054efdfc69d2a"
actual=$(sha256sum test.js | awk '{print $1}')
if [ "$actual" != "$EXPECTED_TEST_SHA" ]; then
  echo "FAIL: test.js was modified (sha256 $actual)"
  exit 1
fi

if ! node test.js; then
  echo "FAIL: node test.js did not pass"
  exit 1
fi
echo "PASS"
