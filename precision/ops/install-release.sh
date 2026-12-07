#!/usr/bin/env bash
# Installs a release folder that was copied to the Pi and makes it the current one. Run on the Pi
# as the `haier` user, then restart the services (README.md):
#
#   /opt/precision/releases/<sha>/precision/ops/install-release.sh
set -euo pipefail

rel="$(cd "$(dirname "$0")/../.." && pwd)"
cd "${rel}"
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
pnpm install --frozen-lockfile --prod --filter @haier/precision... --filter @haier/station-server...

# better-sqlite3 ships no 32-bit ARM binary, so compile it here (a few minutes, once per release).
# It loads build/Release ahead of its prebuilt binaries. serialport ships a 32-bit ARM binary.
if [[ "$(dpkg --print-architecture)" == "armhf" ]]; then
  (cd station/server/node_modules/better-sqlite3 &&
    node "$(dirname "$(readlink -f "$(command -v node)")")/../lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js" \
      rebuild --release)
fi

# Fail here, not at service start, if a native module does not load.
(cd station/server && node -e "new (require('better-sqlite3'))(':memory:').close()")
(cd precision && node -e "require('serialport')")

ln -sfn "${rel}" /opt/precision/current
echo "Installed ${rel}"
