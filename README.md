# Fleet+ for Kress Fleet · beta

**One screen for your whole robotic mower fleet on [Kress Fleet](https://fleet.kress.com).** Every map at once, a plain-English scheduler you can type or **speak to** (*“go mow #5 rough”*, *“keep mowers off the front nine every night 10pm-5am for irrigation”*), stuck-spot patterns, weather and maintenance. Free, runs in your browser with your own Kress login, updates itself.

> **Beta testers:** thank you! Install below, then follow the [tester guide](BETA.md) (about 15 minutes). Report anything odd from ⚙ Settings → 🐞 Report a problem.

![Overview](docs/img/01-desktop-overview.png)

## What it does
| | |
|---|---|
| 🗺 **Every map at once** | Overview and maps for all your locations: mowers, base stations, no-go areas. |
| ☁ **Runner** (optional) | A free scheduled job in your own private GitHub repo sends and restores orders with no browser open, and records stuck spots 24/7. [Set it up](RUNNER.md). |
| ⏸ **Mower pause** | “Park Range 1 for 2 hours”: Fleet+ uses the mowers’ own pause, so they restart on their own, with nothing to put back. |
| 🎤 **Plain-English scheduler** | Type or say it: *“go mow #5 rough”*, *“park all mowers 3-6am tonight for irrigation”*, *“skip mowing tomorrow for aerification”*. Mow, park or keep off zones, one-off or repeating. Shows exactly what changes, sends only after you confirm, puts the schedule back after. |
| 💧 **Irrigation lockout** | Pick the hours, the nights and the holes; mowers stay off while the water runs. |
| 🏷 **Zone names** | Walk through your zones on the map and say what each one is (“rough on 5 by the bridge”). Then “go mow the north side of 5 rough” works, with the zones shown on the map before you confirm. [Naming guide](ZONES.md). |
| 📍 **Stuck tracker** | Every stuck event pinned where it happened. Log the cause, mark a spot fixed, see if it comes back. *“Hole 7: 7× stuck at the greenside bunker, mostly early morning.”* CSV and Google Earth export. |
| ▦ **Week schedule** | Every mower on every map, with park orders on top. |
| 🌤 **Weather** | Frost and heavy-rain warnings with one-tap park suggestions. |
| 🔧 **Maintenance points · 📍 Send to me** | Drop a pin on any map (shop, wash pad) and send a mower there, or send the closest mower to where you're standing with your phone. Uses Kress's own Go-To; the mower routes itself on its map. Needs Kress to have Go-To switched on for that mower's firmware. |
| 🟦 **Maintenance pads** | For mowers without Go-To (KR236/236S): a wizard per map to add a small square zone in Kress, then *Send to the pad* gives the mower a 30-minute window on it, watches it arrive and stops it there. |
| 🔧 **Maintenance log** | Blade hours left, last blade change, and a service log per mower (blades, wheels, repairs, washes) with a CSV. |
| ☷ **Dealers** | A Customers page with every customer fleet, worst first. |

<p>
<img src="docs/img/06-desktop-scheduler-mow.png" width="49%" alt="Scheduler: go mow #5 rough">
<img src="docs/img/06d-desktop-irrigation-lockout.png" width="49%" alt="Irrigation lockout">
<img src="docs/img/06f-desktop-name-zones-walkthrough.png" width="49%" alt="Name zones walkthrough">
<img src="docs/img/06g-desktop-confirm-zones-on-map.png" width="49%" alt="Confirm zones on the map">
<img src="docs/img/04b-desktop-stuck-tracker.png" width="49%" alt="Stuck tracker">
<img src="docs/img/07b-desktop-service-log.png" width="49%" alt="Maintenance log">
<img src="docs/img/05-desktop-schedule.png" width="49%" alt="Schedule">
<img src="docs/img/02-desktop-all-maps.png" width="49%" alt="All maps">
<img src="docs/img/08-desktop-mower-panel.png" width="49%" alt="Mower details">
</p>
<p>
<img src="docs/img/11-phone-now.png" width="30%" alt="Phone overview">
<img src="docs/img/13-phone-map.png" width="30%" alt="Phone map">
<img src="docs/img/14a-phone-scheduler-listening.png" width="30%" alt="Phone scheduler listening">
</p>
<sub>Screenshots use a made-up sample course.</sub>

## Install

### Computer (Chrome or Edge)
1. Download **[Fleet-Plus.zip](https://github.com/slipnsliders/fleet-plus/raw/main/downloads/Fleet-Plus.zip)** and unzip it so the folder is exactly `Downloads/Fleet-Plus`.
2. Open `chrome://extensions` (or `edge://extensions`), turn on **Developer mode** (top right), click **Load unpacked**, and pick that `Fleet-Plus` folder.
3. Open [fleet.kress.com](https://fleet.kress.com) and sign in. Fleet+ opens on the home page; everywhere else there's a green **Fleet+** button bottom-right.
4. Optional: pin Fleet+ to the toolbar (puzzle-piece icon) and press **Turn on desktop alerts** in its pop-up.

It updates itself every few hours (that's why it has to stay in `Downloads/Fleet-Plus`). **Update now** is in the toolbar pop-up.

### Phone or iPad
1. Install a userscript app:
   - **iPhone / iPad:** [Userscripts](https://apps.apple.com/app/userscripts/id1463298887) from the App Store, then Settings → Safari → Extensions → Userscripts → on, and allow it for fleet.kress.com.
   - **Android:** Firefox or Edge with the **Tampermonkey** add-on.
2. Open **[Fleet-Plus.user.js](https://raw.githubusercontent.com/slipnsliders/fleet-plus/main/downloads/Fleet-Plus.user.js)** on the phone and accept the install (Userscripts: tap the extension icon in the address bar → install).
3. Open fleet.kress.com, sign in, tap **Fleet+**.

Updates arrive through the app.

### Which login?
- **Fleet commander login** (your course's): full Fleet+, including sending orders to mowers.
- **Dealer login:** everything for every customer, but orders are plan-only.

## Safe by design
- Nothing changes on your mowers until you **confirm an order**, and you see the exact schedule change first.
- Fleet+ **puts the original schedule back** when the order ends, and **stops instead of overwriting** if someone changed the schedule in Kress meanwhile.
- Mowers on a different time zone than your computer are never sent orders from it.
- **Privacy:** it only talks to Kress (your data), Open-Meteo (weather) and GitHub (updates). Orders, notes and history stay on your device. 💾 Back up / restore moves them between devices.

## Feedback
⚙ Settings → **🐞 Report a problem** or **💡 Suggest an idea** (short GitHub form, health check attached, no names or locations), or [open an issue](https://github.com/slipnsliders/fleet-plus/issues).

## For developers
- `extension/`: the source. `core.js` (parser, planner, Kress API, apply/restore engine; no DOM), `ui.js` (app), `background.js` (sync every 10 min), `updater.js` + `popup.*` (self-update).
- `downloads/`: release files, written only by `scripts/build-release.sh`. See [RELEASING.md](RELEASING.md) and [RELEASE_NOTES.md](RELEASE_NOTES.md).
- Tests: `node test/engine.test.js`.

Not affiliated with Kress or Positec.
