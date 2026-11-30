# Fleet+ release notes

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
