#!/usr/bin/env bash
# Builds downloads/ from extension/. Version comes from extension/manifest.json and must match core.js.
#   bash scripts/build-release.sh
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=downloads; RAW=https://raw.githubusercontent.com/slipnsliders/fleet-plus/main/downloads
V=$(python3 -c 'import json;print(json.load(open("extension/manifest.json"))["version"])')
CV=$(grep -m1 -oP "VERSION = '\K[\d.]+" extension/core.js)
[[ "$V" == "$CV" ]] || { echo "manifest.json is $V but core.js VERSION is $CV. Make them match."; exit 1; }
node test/engine.test.js >/dev/null || { echo "Tests failed; not building."; exit 1; }
node test/runner.test.mjs >/dev/null || { echo "Runner tests failed; not building."; exit 1; }
echo "Fleet+ $V"
timeout 300 python3 test/ui_layout.py >/dev/null 2>&1 || { echo "Layout test failed; not building."; exit 1; }
mkdir -p "$OUT"

# Computer: unpacked folder (what updater.js copies from), its fingerprint list, and a zip for first installs.
rm -rf "$OUT/Fleet-Plus"; mkdir -p "$OUT/Fleet-Plus"; cp extension/* "$OUT/Fleet-Plus/"
python3 - "$OUT/Fleet-Plus" "$V" > "$OUT/fleetplus-update.json" <<'PY'
import hashlib, json, os, sys
root, ver = sys.argv[1], sys.argv[2]
files = []
for d, _, fs in os.walk(root):
    for f in fs:
        p = os.path.join(d, f); rel = os.path.relpath(p, root).replace(os.sep, "/")
        files.append({"p": rel, "h": hashlib.sha256(open(p, "rb").read()).hexdigest(), "s": os.path.getsize(p)})
files.sort(key=lambda x: x["p"])
print(json.dumps({"version": ver, "files": files}, indent=0))
PY
rm -f "$OUT/Fleet-Plus.zip" "$OUT/Fleet-Plus-v$V.zip"
(cd "$OUT" && find Fleet-Plus -type f | LC_ALL=C sort | zip -X -q "Fleet-Plus-v$V.zip" -@)
cp "$OUT/Fleet-Plus-v$V.zip" "$OUT/Fleet-Plus.zip"

# Phone: userscript (Userscripts on iPhone/iPad, Tampermonkey on Android) that updates itself from here.
python3 - "$V" "$RAW" > "$OUT/Fleet-Plus.user.js" <<'PY'
import re, sys
v, raw = sys.argv[1], sys.argv[2]
strip = lambda s: re.sub(r'^/\*[\s\S]*?\*/\s*', '', s, count=1)
core = strip(open('extension/core.js').read()); ui = strip(open('extension/ui.js').read())
url = raw + '/Fleet-Plus.user.js'
print(f"""// ==UserScript==
// @name         Fleet+ for Kress Fleet
// @namespace    slipnsliders.fleetplus
// @version      {v}
// @description  Plain-English mowing orders for Kress Fleet: park mowers for irrigation, events, aerification; edits the map schedule and puts it back when the window ends. Updates itself.
// @match        https://fleet.kress.com/*
// @run-at       document-idle
// @inject-into  page
// @grant        none
// @noframes
// @updateURL    {url}
// @downloadURL  {url}
// ==/UserScript==
{core}
{ui}""")
PY
cp "$OUT/Fleet-Plus.user.js" "$OUT/Fleet-Plus-v$V.user.js"
printf '{"version":"%s"}\n' "$V" > "$OUT/version.json"
node -e "new Function(require('fs').readFileSync('$OUT/Fleet-Plus.user.js','utf8'))"
echo "  built downloads/: Fleet-Plus/ + fleetplus-update.json, Fleet-Plus.zip, Fleet-Plus.user.js, version.json"
