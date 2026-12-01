# Fleet+ beta: tester guide

**Testers: start with the step-by-step page and feedback form at https://slipnsliders.github.io/fleet-plus/beta.html**

Thanks for testing Fleet+! It's a free add-on for **Kress Fleet** (fleet.kress.com) that gives superintendents one screen for the whole robotic fleet: every map at once, a plain-English scheduler you can type or speak to, stuck-spot patterns, weather, maintenance.

## What you need
- A **Kress Fleet login** for your course (a "Fleet commander" login can send orders; a dealer login can plan only).
- **Computer:** Chrome or Edge. **Phone/iPad:** the Userscripts app (iPhone/iPad, App Store) or Tampermonkey (Android, in Firefox or Edge).

## Updating
Fleet+ shows a green **🔄 Update available** bar when there's a new version. Tap **Update now**. Step-by-step for each device: https://slipnsliders.github.io/fleet-plus/beta.html#update

## Install
Follow **Install** on the project page: https://github.com/slipnsliders/fleet-plus#install (two minutes on a computer, three on a phone). Fleet+ updates itself after that.

## What to try (about 15 minutes)
1. **Overview:** does every map and mower show up, with the right status and battery?
2. **Map:** do your maps look right? Are mowers where you'd expect?
3. **Schedule:** does the week match what you set in Kress?
4. **Scheduler (safe test):** type *“Park all mowers 3-6am tonight for irrigation”* (the plan appears as you type). Check **What this blocks** matches your schedule. You can **untick “Send to mowers”** to save it as a plan only.
   - **Zone names:** open ⚙ Settings → 🏷 Zone names. Try the phrase tester with one of your holes (“5 rough”). If nothing matches, see the [naming guide](ZONES.md); renaming happens in Kress → Edit maps.
   - **Voice:** tap 🎤 and say *“go mow number five rough”* (use one of your own holes). Check that the words and the plan match. On iPhone, use the keyboard's dictation key if there's no 🎤 button. Then **Discard**.
   - **Name zones:** ⚙ Settings → 🏷 Zone names → ▶ Start naming. Do 3–4 zones by voice or typing. Then try *“mow the north side of …”* on a hole with two zones and check the orange zones on the map.
   - **Stuck tracker:** Issues → 📋 Stuck tracker. Pick a map, click an event to see its pin, log a cause. On a stuck spot you've already dealt with, press **Mark fixed…**.
   - **Maintenance log:** Maintenance → **+ Log** on a mower (e.g. your last blade change, with the date it happened). Check it shows in the mower panel and in the CSV.
   - **Irrigation lockout:** in the 💧 panel, pick tonight, your usual hours and one hole, press **Preview lockout**, check it only lists that hole's zones, then **Discard**.
5. **Orders (real test, when you're ready):** pick a mower that isn't critical, park it for an hour, check the change in Kress, then **Cancel & restore** and check Kress again.
6. **Maintenance:** do blade hours left match Kress's Maintenance page?
7. **⚙ Settings → 🩺 Health check:** everything ✅?

## How it changes your mowers (and how to undo it)
- Fleet+ only changes anything when you **confirm an order**. It shows the exact schedule change first.
- It edits the map's weekly schedule for that window and **puts the original back** when the window ends (or when you cancel).
- If someone changes the schedule in Kress while an order is active, Fleet+ **stops and asks**; it won't overwrite their change.
- Mowers on a different time zone than your computer are never sent orders from that computer.
- To undo everything: Orders → **Cancel & restore** on each order, or type *“Resume all mowers”*.

## Privacy
- Fleet+ runs in your browser with your own Kress login. It talks to **Kress** (your data), **Open-Meteo** (weather for your course's location) and **GitHub** (update checks). Nothing else, no accounts, no tracking.
- Orders, notes and stuck-spot history stay **on your device**. 💾 Back up / restore moves them between devices with a code you control.
- 🐞 Report a problem leaves out your name, customers and locations.

## Report problems and ideas
⚙ Settings → **🐞 Report a problem** or **💡 Suggest an idea** (opens a short form on GitHub; free account). Or text/email Benton the 🩺 health check report.

## Known limits (beta)
- Stuck-spot patterns start empty: Fleet+ records errors from the day you install it (more often with the computer extension running).
- Orders more than 6 days long, or windows more than 6 days out, are saved and sent automatically when they're within 6 days.
- Parks that start now use the mowers' own pause, so they restart by themselves. Schedule edits for later windows are put back while Chrome is running on that computer (no Kress tab or reload needed), or the next time Fleet+ opens.
- Not affiliated with Kress or Positec.

## Optional: the runner
Want orders to go out and come back with no browser open? Follow [RUNNER.md](RUNNER.md) (about 10 minutes, free). Please report what the **🔑 Sign-in check** shows, ✅ or ❌, even if you stop there. That tells us whether it works for your Kress account type.
