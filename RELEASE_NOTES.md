# Fleet+ release notes

## 0.14.0 — 2026-12-01 (beta): send without Go-To, no setup
- Read the portal's full command list: Ping 0, **Start 1** (`cut: {z: [zones], zo, b}` = start mowing those zones now), **Stop 2** (the app's Pause), Home 3, **FollowBorder 4** (`cut: {z}`), Lock 5, Unlock 6, PauseOverBorder 8, SafeGoHome 9, StartOnce 10, BorderCut 101, Resume 102, TransmitPositions 109, GoTo 119, GoToMarker 122. Every mower in the dealer fleet lists `follow_border`.
- **🔁 Send along the edge** (mowers without Go-To): plan = the zone the point snaps into, its outer edge, and the edge spot nearest the point (shown as a dashed circle, with the distance and a one-lap worst-case time at ~0.45 m/s). Fleet+ sends Follow border on that zone, keeps the mower link open, projects each position report onto the edge, and sends Stop when the mower is within 5 m of the spot or passes it between two reports. Trips survive a reload (resumed watching), show a live banner with *stop watching* / *cancel & send home*, and time out after two laps.
- **🟦 Pad trips** now use Start with just the pad zone (no schedule edit) and stop on entry.
- Send window: no disabled Go-To button for mowers without it; warns when the mower is in an error. Map/pad wording updated: pads are optional.

## 0.13.0 — 2026-12-01 (beta): maintenance pads
- **🟦 Maintenance pad wizard**, one per map (Map → open a map → *Set up a pad*, or More → Maintenance pads). ① Tap the spot: Fleet+ draws a 4/5/6 m square (turnable in 15° steps) and checks it sits wholly inside one mowing zone and clear of no-go areas. ② *Draw it in Kress*: the square on the map with its distance and direction from the charging station, the Kress zone name, corner coordinates to copy, and the steps (Maps → map → Clone → New Version → select the zone → Split → draw the square → name it “Maintenance pad” → save → Activate; keep it out of schedules). ③ *Find it*: Fleet+ reloads and finds a ≤250 m² zone near the planned spot (or named pad/maintenance/shop/wash). Already have a small zone? Pick it instead.
- **🟦 Send to the pad** for mowers without Go-To (send dialog, mower panel, Overview “Due for maintenance”): a mow order for that mower on just the pad zone for 30 minutes (the usual schedule edit + restore), then Fleet+ keeps the mower link open, watches its reported position and sends **stop** (`{cmd: 2}`, the app's Pause) when it's inside the pad. Fleet+ has to stay open for the stop; otherwise it mows the pad and goes home.
- **📍 Send to me without Go-To:** the same trick on the zone you're standing in, stopping within ~10 m of you.
- **New Kress map versions:** a new version gets a new map id. Fleet+ now moves zone names, maintenance points and pads to the active map on the same location with the same base name (“Front (3)” → “Front (4)”), re-finds the pad, and says so.
- Found in the portal code: Kress can create zones itself (`POST …/maps/{m}/layers/zone`, `…/layers/split`, on a draft version; then `…/freeze`, `…/activate`). Fleet+ doesn't use these yet; you draw the pad yourself.

## 0.12.1 — 2026-12-01 (beta)
- Reads Kress's `capabilities_available` (features a firmware update would unlock). Mowers with `goto` there show **“⬆ Go-To comes with a firmware update”** on the map, in the send dialog and in the mower panel. Found on a KR238 at firmware 5.17.0+5 (also lists `maps_marker_maintenance`, `maps_marker_ball_drop`).

## 0.12.0 — 2026-12-01 (beta): maintenance points + send to me
- **🔧 Maintenance points** per map. Map → open a map → **+ Add a point** → tap the spot → name it (Shop, Wash pad, #5 tee hose bib). Fleet+ checks the spot is reachable: mowers only drive inside mapped zones and never into no-go areas, so a spot on a cart path or in a no-go moves to the nearest mowable spot (shown in metres). Rename / delete; included in backups. Maintenance points mapped in the Kress app (marker type 5) show alongside, read-only.
- **Send a mower** to a point: pick the mower (best first: online, Go-To on, closest), see the spot on a small map, send. Mower drawer has **🔧 Send it somewhere** buttons; Overview shows **🔧 Due for maintenance** (blade life ≤10 h) with one-tap Send.
- **📍 Send a mower to me:** phone location → the map you're on → the nearest reachable spot → the closest mower. Warns when the location is rough (±15 m+) or you're away from any mowing area. In the phone pill on Kress pages and on the Map screen.
- **How it sends:** Kress's own Go-To over the mower link, exactly as the Kress portal does: `{cmd: 119, rtk: {goto: [lat, lng]}}` for a spot, `{cmd: 122, gotom: {type: 5, id}}` for a Kress maintenance point. The mower plans its own route on its map, over the paths Kress mapped between zones. A mower can't travel to another map, so each map needs its own point.
- **Firmware gate:** the Kress portal only offers Go-To on mowers whose Kress features list includes `goto`. Fleet+ does the same: other mowers show “Kress hasn’t switched on Go-To yet”, and Send lights up by itself when a firmware update adds it. A **try anyway** link (with a confirm) is there for testing while watching the mower.

## 0.11.4 — 2026-12-01 (beta): obvious updates
- **🔄 Update available** bar in Fleet+ whenever GitHub has a newer version (checked every 3 hours, or on demand). **Update now**: on a computer, runs the built-in updater and offers a one-click reload. On iPhone/iPad and Android, opens the update and shows the exact taps (Userscripts → Install, or Tampermonkey → Update), with “I installed it: reload”.
- ⚙ **Settings** shows *Update available: X* or *✓ Up to date (latest is X)*, plus **🔄 Check for updates**.
- On Kress pages, the phone pill shows a green **↑** and the shortcuts list starts with **🔄 Update Fleet+ to X**.
- **Beta page:** a 🔄 *Updating Fleet+* section with the latest version shown live, one-tap steps for iPhone, Android and computer, and the fix for a computer copy stuck on an old version.

## 0.11.3 — 2026-12-01 (beta)
- **iPhone scrolling fixed.** The Fleet+ screen was sized with `100vh`. On iPhone Safari that's the height with the toolbars hidden, so the bottom of every screen sat behind Safari's toolbar and you couldn't scroll to it. The frame now fills exactly the visible screen (`inset:0` and `100%` heights, no `vh`). The layout test checks that the frame matches the visible screen and that no frame rule uses `100vh`.

## 0.11.2 — 2026-12-01 (beta)
- **Phones: Fleet+ stays out of Kress's way.** On Kress pages, phones get one small **Fleet+** pill (with a red count when a mower needs help) at the bottom left, above Kress's schedule bar and clear of its map buttons. Tap it for the labelled shortcuts (tap anywhere else to close). **Press and drag** it to move it; the spot is remembered. The shortcut list opens away from the pill, and the floating error cards no longer cover the Kress map on phones. Computers keep the full shortcut stack.

## 0.11.1 — 2026-12-01 (beta)
- **Shortcut chips say what they do:** a “Fleet+ shortcuts” caption, then “▦ This week’s mowing”, “🗺 Fleet map”, “📋 Park or mow…” (or “Orders · 2 running”), “🎤 Say an order”, “⚠ 1 mower needs help” (red) / “✓ No mower problems”, and “Open Fleet+”. Labels show on phones too, stacked so the most-used are nearest your thumb. **hide** tucks them into one button. On phones, the separate error cards hide while the shortcuts are open, since the red chip already says it.
- **🔴 Back to Kress** floating button on every Fleet+ screen (bottom left; above the tab bar on phones), with the Kress site's own icon, or ← if the site has none.

## 0.11.0 — 2026-12-01 (beta): the tour
- **🧭 Click-through tour** of the real screens with a spotlight on each one, on desktop and phone: naming zones first, then Overview, Scheduler, 🎤 voice, 💧 irrigation lockout, ⏸ mower pause, Map, stuck tracker, Week, maintenance log, Settings. It runs the first time Fleet+ opens; replay it from ⚙ Settings → 🧭 Take the tour (phone: More → 🧭). “Start naming now” jumps straight into the zone walkthrough.
- On phones, **Zone names** is first in More.
- **🟢 Shortcut chips on Kress pages** replace the single Fleet+ button: 🎤 Tell the fleet (opens the Scheduler and starts listening), 📋 Scheduler/Orders (with a count of running orders), ⚠ Issues (red, with a count), 🗺 Map, ▦ Week, Fleet+. On phones they're icons. **–** shrinks them back to one Fleet+ button, and **⋯** brings them back.
- **📍 Stuck tracker map** moved to the top of Issues: bigger, with a heavy border, zoomed to the events (🗺 Whole map to zoom out), pins on the same spot merged into a numbered bubble in the colour of the worst status, a tab for each map with counts, and it stays in view while you scroll the list on a computer.
- **Fixed scrolling:** on phones the screen area could grow taller than the phone, so the bottom of long screens was cut off. On computers, the Fleet+ chip shared a style name with the main screen and could break scrolling. Every screen now scrolls to its last item above the tab bar (tested on all screens, phone and desktop).
- **Beta tester page** at [slipnsliders.github.io/fleet-plus/beta.html](https://slipnsliders.github.io/fleet-plus/beta.html): a swipeable tour (phone/computer), iPhone, Android and computer install tabs, Home Screen shortcuts that keep Fleet+ working (iOS 26: turn off “Open as Web App”), zone naming as step 2, and a feedback form that sends one report by copy, email or text.

## 0.10.0 — 2026-12-01 (beta): the mowers' own pause
- **⏸ Parks that start now use the mowers' own pause** instead of editing the schedule. Kress mowers have a built-in "pause mowing plan for N minutes" (`sc.paused`). Fleet+ sends it over the same MQTT link the Kress Fleet portal uses (AWS IoT, per-mower command topic). The mower counts it down and **restarts on its own**, so nothing needs restoring and no browser has to stay open. Up to 24 h per order.
- The pause is offered first for any one-off park that starts within 10 minutes, when every target mower is online. Fleet+ checks that each mower reports the pause back. If any mower can't be reached, it undoes the pauses that took and falls back to a schedule edit. Later windows, repeats, zone keep-offs and offline mowers still use the schedule edit.
- Mowers show **⏸ plan paused, N left**, including pauses set in the Kress app. Cancelling a pause order, or "resume all mowers", sends pause 0.
- "park … for 2 hours" / "now for 3 hours" / "for 90 minutes" now start now (they used to mean all day).
- If the updater can't install a new version (e.g. Fleet+ loaded from a folder other than Downloads/Fleet-Plus), Fleet+ shows a red banner on screen, not only in the toolbar pop-up.
- **Background checks need no reload:** confirmed that Kress Fleet keeps the login alive on its own servers, so the extension's 10-minute background check keeps working while Chrome runs, with no Kress tab open.

## 0.9.0 — 2026-12-01 (beta): the runner
- **☁ Runner:** a free scheduled job in your own private GitHub repo. It sends due orders to Kress, restores schedules when orders end or are cancelled, and records stuck spots around the clock, so nothing depends on a browser being open. Every 30 minutes, plus right away when you confirm or cancel an order. Setup: [RUNNER.md](RUNNER.md).
- **⚙ Settings → ☁ Runner:** connect with a repo + fine-grained token (kept on the device only, never in backups or reports), 🔑 sign-in check, 🧪 dry run, ▶ run now, ⏸ pause, and a hand-over that passes any schedules this device already changed to the runner.
- **Shared orders:** with the runner on, every connected Fleet+ device (office computer, phone) uses the same orders. A cancel always wins over an edit.
- **Conflicts** found by the runner show in Fleet+ with *Overwrite with Fleet+ version* / *Keep the Kress version*. GitHub emails you once when a new problem starts, not on every run.
- With the runner on, this device's background check still records stuck spots but no longer sends orders itself.
- The runner signs in like the Kress app (`id.kress.com` token, refreshed and cached encrypted). Tested against a fake Kress for: sign-in, token reuse/refresh/retry, dry run, apply, no repeat writes, exact restore, conflict, overwrite, keep, handover, pause, wrong password.

## 0.8.0 — 2026-11-30 (beta): name zones, stuck tracker, maintenance log
- **🗣 Zone naming walkthrough** (⚙ Settings → 🏷 Zone names → ▶ Start naming): one zone at a time, lit up in orange on the map, with the mowers that work it. Type or say what it is: “rough on 5 by the bridge up to the green” → `05 Rough` + nickname “bridge”; “event lawn by the clubhouse” → `Event Lawn` + “clubhouse”. The names show on every Fleet+ screen and work in orders. Kress keeps its own names (nothing is renamed there). Included in backups.
- **🧭 Compass sides:** “mow the north side of 5 rough”, “keep off the west end of 12 fairway” pick the zone(s) on that side of each hole. If the hole’s rough is a single Kress zone, Fleet+ says so and explains how to split it. Zone names can end in N/S/E/W (`05 Rough N`).
- **🗺 Confirm on the map:** every mow or keep-off preview shows the target zones in orange before you send.
- **Smarter “who goes”:** a zone nobody mows yet goes to the mower already working that hole, not every mower on the map.
- **📋 Stuck tracker** (Issues): every stuck event (or every error) with map pins colored open / cleared / fixed; filter by map, mower and date range; log a cause (bunker lip, wet slope, tight boundary, debris…) and a note; CSV export.
- **✅ Mark a spot fixed** on any stuck spot with what you did. The spot then shows “none since” or “3× since: came back”.
- **🔧 Maintenance log** per mower: blade change, blade clean, wheels, wash, battery, firmware, repair, inspection, winterize. Logged with date, work hours (filled from Kress) and a note. Shown in the mower panel and on Maintenance (with “last blade change · N h ago”), plus a service-log CSV. Included in backups.
- **Fixes:** zones named only with a number (“1”, “2”…) are flagged as can’t-be-said, with a rename/nickname hint; “for an hour” is no longer taken as the order’s reason.

## 0.7.0 — 2026-11-30 (beta): the plain-English scheduler
- **🎤 Speak it.** Tap the mic in the Scheduler (or next to the command bar) and say “go mow number five rough”. The plan fills in as you talk. Nothing is sent until you confirm. Falls back to keyboard dictation where the browser has no speech support.
- **🚜 Mow orders.** “go mow #5 rough”, “mow 12 fairway tonight 8-11pm”, “mow the back nine roughs weekdays 6-9am”. Fleet+ adds a one-off run on those zones, pauses that mower’s other runs then, and puts everything back after. With no time given, it runs now for 2 hours. Parks always win over mows.
- **💧 Irrigation lockout.** A panel in the Scheduler: off-from and back-on times; tonight, every night, Sun–Thu nights or picked nights; whole course, front nine, back nine or certain holes; irrigation, syringing, hand watering or wetting agent; an optional end date. It writes the order in plain English, you preview it, then send. For a hole lockout, mowers keep running elsewhere and only those zones come out of their runs.
- **🏷 Zone naming convention** (`05 Rough`, `05 Rough L`, `07 Approach`): say holes, ranges (“holes 1-3”), lists (“5 and 6 rough”), “front nine roughs”, “hole 12”. A new **Zone names** page checks every zone, suggests names, takes spoken nicknames for non-hole zones, and has a phrase tester. See [ZONES.md](ZONES.md).
- Zone parks read **KEEP OFF Front nine** instead of “PARK all mowers”. Overnight repeats read “every night” or “Sun–Thu nights”. The confirm screen and the blocked-runs list show zone names, not numbers.
- **Fixes:** “holes 1-9 tonight 11pm-3am” no longer reads 1-9 as a time; “back nine roughs” no longer includes hole 9; a mower named “Hole 5” doesn’t steal “mow hole 5 rough”.
- The Schedule page is now **Week** (mow orders in blue).

## 0.6.0 — 2026-11-30 (beta)
- **Kress's own wording** for every error (150+) and status (50+), taken from Kress Fleet, so Fleet+ and Kress always agree.
- **Time-zone guard:** mowers on a different time zone than this computer are still shown and planned, but orders are never sent to them from here.
- **🐞 Report a problem / 💡 Suggest an idea** in ⚙ Settings and the health check: opens a short GitHub form with the health check attached, without your name, customers or locations.
- **Maps frame every mower and stuck spot** (nothing clipped at the edge); the mower panel's mini-map has more room.
- **Orders:** the planned order scrolls into view on phones; quick orders aren't listed twice.
- **Stuck patterns:** “mostly early morning” now covers 5–10am (the dew window), and spots inside a no-go area read “at Bunker 7 (no-go area)”.
- Beta kit: tester guide (BETA.md), issue forms, install page with screenshots.

## 0.5.0 — 2026-11-30 (ideas borrowed from the SmallBall Club Kit)
- **⚙ Settings** page: an on/off switch for each feature (weather, stuck-spot recording, card stack, warning chips, open-first, alerts) and ↺ all switches to default.
- **✨ What's new** shows once after each update. **🩺 Health check** checks sign-in, maps, send-readiness, background checks and version, and copies a report.
- **💾 Back up / restore**: one code or file with orders, quick orders, stuck-spot history and notes; restoring adds to what's there.
- **📝 Mower notes** in the mower panel, with pins.
- **🏷 Warning chips** on mower rows (blade due, silent, low battery, parked, notes) and a **Problems only** switch on Overview.
- **🗂 Card stack** on Kress pages: mowers in error and active park orders above the Fleet+ button (which shows the error count). ▾ folds, ✕ hides one until something changes.
- **Fix:** slots that run past midnight read correctly (8pm–4am, not 8pm–midnight).

## 0.4.0 — 2026-11-30
- **Repeating orders:** “every Tuesday 5-7am for hand watering”, “weekdays 6-8am until 12/18”, “on Mondays and Thursdays”. Fleet+ edits the schedule before each window and puts it back after.
- **Command bar** at the top of every desktop screen (press **/**), and **quick orders**: save any wording as a one-tap chip.
- **Weather** on Overview (Open-Meteo): next 24 h low/high, rain, gusts, and one-tap park suggestions for frost and heavy rain. Suggestions never send anything on their own.
- **Copy crew brief:** status, errors with location, today’s orders, weather and blades due as a text for the crew.
- **Customers** page for dealer logins: every customer fleet, worst first.
- **Issues:** mowers not reporting for 2+ days; **Download KML** of stuck spots and all recorded errors for Google Earth.
- **Mower panel** shows a mini-map with the mower and its own stuck spots.
- **Desktop alerts** when a mower gets stuck (opt in from the Fleet+ toolbar pop-up).
- **Fix:** orders that name a zone (e.g. “the Target Greens”) now match that zone by name on each map. Before, zone numbers that repeat on other maps could be cut too.

## 0.3.0
Full-screen command center: Overview, Map, Issues & stuck spots, Schedule, Orders, Maintenance; phone layout.

## 0.2.0
Plain-English park orders that edit and restore Kress map schedules; self-updating.
