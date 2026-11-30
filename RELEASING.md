# Making a release
1. Bump the version in **both** `extension/manifest.json` and `VERSION` in `extension/core.js`.
2. `bash scripts/build-release.sh` (runs the tests, refuses to build if versions differ).
3. Commit `extension/` and `downloads/` together and push to `main`.

Phones (userscript `@updateURL`) and computers (`updater.js`, every 3 hours, only when the version in `downloads/fleetplus-update.json` is higher) pick it up from `main`. Nothing between releases reaches anyone, because only the build writes `downloads/`.

Roll back: rebuild an older version into `downloads/` and add `"pin": true` to `fleetplus-update.json`.
