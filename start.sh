#!/bin/sh
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Backroom needs Node.js 22.13 or newer: https://nodejs.org/en/download"; exit 1
fi
exec node server/index.js "$@"
