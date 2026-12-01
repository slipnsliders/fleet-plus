# Fleet+ runner: orders that work with no browser open

Without the runner, Fleet+ sends and restores orders only while Chrome is open with the extension, or the next time someone opens Fleet+. The **runner** is a small scheduled job in **your own private GitHub repo**. It:

- sends due orders to Kress, and puts schedules back when they end (or are cancelled)
- records stuck spots and errors around the clock, for the stuck tracker
- shares one set of orders between every Fleet+ device you connect (office computer, phone)

It uses the same Fleet+ code as the extension, so it updates when Fleet+ does. It's free: it runs every 30 minutes, which fits the 2,000 free GitHub Actions minutes a month for private repos. When you confirm or cancel an order, Fleet+ starts a run right away, so changes reach Kress in a minute or two.

> **Beta.** Use a fleet commander login, not a dealer login (dealer logins can plan but not send orders). Do a dry run before letting it send orders, and watch the first real order go through.

Setup takes about 10 minutes and needs a free GitHub account.

## 1. Make a private repo
GitHub → **New repository** → name it `fleet-plus-runner` → **Private** → **Create repository**.

## 2. Add the runner workflow
In the new repo: **Add file → Create new file**.
- File name: `.github/workflows/fleet-plus-runner.yml`
- Contents: copy everything from [runner/template/.github/workflows/fleet-plus-runner.yml](runner/template/.github/workflows/fleet-plus-runner.yml) (open it, then use **Copy raw file**).
- **Commit changes.**

## 3. Give it your Kress login (as secrets)
Repo **Settings → Secrets and variables → Actions → New repository secret**, twice:

| Name | Value |
|---|---|
| `KRESS_EMAIL` | the email you sign in to Kress Fleet with |
| `KRESS_PASSWORD` | that account's password |

GitHub encrypts secrets. Nobody can read them back, including you, Fleet+ and anyone you add to the repo. **Best practice:** make a separate fleet commander login in Kress just for the runner, with access to your course only. If you ever want to cut it off, change that password or remove that user.

*Optional:* on the **Variables** tab, add `FLEETPLUS_TZ` (e.g. `America/Boise`). Otherwise the runner uses your mowers' time zone.

## 4. Make a token so Fleet+ can talk to the repo
GitHub (your picture, top right) → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**:
- **Token name:** Fleet+
- **Expiration:** up to a year (set a reminder to renew it)
- **Repository access:** *Only select repositories* → `fleet-plus-runner`
- **Permissions → Repository permissions:** **Contents: Read and write** and **Actions: Read and write**. Leave everything else as is.
- **Generate token** and copy it (it starts with `github_pat_`).

This token only reaches that one repo. Fleet+ keeps it on the device you paste it into, and never puts it in backups, health checks or bug reports.

## 5. Connect Fleet+
In Fleet+: **⚙ Settings → ☁ Runner**:
1. Paste `your-name/fleet-plus-runner` and the token → **Connect**.
2. **🔑 Sign-in check.** After 1–3 minutes it should show ✅ *Kress sign-in*, ✅ *Fleet access* (with your mowers and maps) and your time zone. This check is read-only.
3. **🧪 Dry run.** Shows what the runner would change right now, and sends nothing.
4. **☁ Let the runner send orders.** From now on the runner sends and restores. Any schedule this device had already changed is handed over, so the runner can put it back.

On your phone or another computer, connect the same repo (with the same token, or a second one) to share the orders.

## What to expect
- **After you confirm an order**, Fleet+ shows *Handed to the runner*, then the runner's result a minute or two later.
- **The rest of the time** it runs every 30 minutes. GitHub sometimes starts scheduled runs late, by up to half an hour on busy days. That's fine here: a restore only has to happen before that weekday's mowing comes round again.
- **If something goes wrong** (bad password, someone changed a schedule in the Kress app, Kress down), the run shows ❌ in ⚙ Settings → Runner, and **GitHub emails you once** when a new problem starts.
- **Conflicts:** if someone edits a schedule in the Kress app while an order is active, the runner leaves it alone and Fleet+ shows **Overwrite with Fleet+ version / Keep the Kress version**.
- **⏸ Pause runner** stops all schedule changes (it still records stuck spots). **Disconnect** turns it off on that device. To stop it completely, in the repo go to **Actions → Fleet+ runner → ⋯ → Disable workflow**.

## What's stored where
| Where | What |
|---|---|
| Repo secrets (encrypted) | Kress email and password |
| `state/orders.json` | your orders (written by Fleet+) |
| `state/engine.json` | what the runner changed, so it can put it back, plus the last run's result |
| `state/history.json` | stuck and error events with positions, for the stuck tracker |
| `state/token.enc` | Kress sign-in token, encrypted with a key made from your password, so the runner doesn't sign in from scratch every run |

Keep the repo **private**. Fleet+ refuses to connect to a public one.

## How it signs in (for the curious)
The runner signs in at `id.kress.com` the same way the Kress phone app and the Home Assistant Landroid/Kress integration do: email + password in exchange for a token. Then it uses that token on `fleet.kress.com`. The website login page sits behind a Cloudflare browser check, but the app sign-in and the fleet API answer from GitHub's servers (tested December 2026).
