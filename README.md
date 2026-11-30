# Fleet+ for Kress Fleet

Plain-English mowing orders and a better fleet board on top of fleet.kress.com, for golf course robotic mower fleets.
"Park all mowers 3-6am tonight for irrigation" → Fleet+ shows which runs it blocks and the exact map-schedule edit, sends it after you confirm, and restores the original schedule when the window ends.

Install page: `docs/index.html` (GitHub Pages).

## Layout
- `extension/` — the source. `core.js` (parser, planner, Kress API, apply/restore engine; no DOM), `ui.js` (panel), `background.js` (sync every 10 min), `updater.js` + `popup.*` (self-update, same as the SmallBall Club Kit).
- `downloads/` — built release files. Only `scripts/build-release.sh` writes here. Phones and computers update from `main`.
- `test/engine.test.js` — `node test/engine.test.js`.

## How schedules are changed
Kress schedules belong to the map. Fleet+ saves the map's schedule as a baseline, carves each park window out of the next weekly occurrence of the affected slots (only within 6 days), `PUT`s it, and puts the baseline back when no windows remain. If the live schedule no longer matches what Fleet+ wrote, it stops and asks instead of overwriting. API notes: see the Turf Tools project doc `kress-fleet-api-map.md`.

Not affiliated with Kress or Positec.
