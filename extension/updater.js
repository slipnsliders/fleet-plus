// Fleet+: updates itself (computer edition, Chrome and Edge).
// Fleet+ is loaded unpacked from Downloads/Fleet-Plus. Every few hours (or when you press "Update now" in
// the toolbar pop-up) this reads the list of the latest *released* kit (downloads/fleetplus-update.json, which only
// changes when a release is made), saves the files that changed over the old ones in that folder (the browser's
// downloads, so it can only write inside Downloads), checks each file's fingerprint first, and reloads the kit.
// A release list with "pin": true can also move everyone back to an older version (rolling back a bad release).
// Nothing is sent anywhere: it only reads public files from GitHub.
(() => {
  const B = typeof browser !== "undefined" && browser.runtime ? browser : chrome;
  const RAW = "https://raw.githubusercontent.com/slipnsliders/fleet-plus/main/downloads/";
  const LIST = RAW + "fleetplus-update.json", SRC = RAW + "Fleet-Plus/";
  const FOLDER = "Fleet-Plus", EVERY_MIN = 180;

  const st = (k) => new Promise((r) => chrome.storage.local.get(k, (v) => r(v || {})));
  const set = (o) => new Promise((r) => chrome.storage.local.set(o, r));
  const cmp = (a, b) => { const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number); for (let i = 0; i < 4; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; };
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const sha = async (bytes) => hex(await crypto.subtle.digest("SHA-256", bytes));
  const TYPES = { png: "image/png", json: "application/json", html: "text/html", txt: "text/plain", wasm: "application/wasm", css: "text/css" };
  const typeOf = (p) => TYPES[(p.match(/\.(\w+)$/) || [])[1]] || "text/javascript";

  async function get(url, bin) {
    const r = await fetch(url + (url.includes("?") ? "&" : "?") + "t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) throw new Error("GitHub answered " + r.status + " for " + url.replace(RAW, ""));
    return bin ? new Uint8Array(await r.arrayBuffer()) : r.json();
  }
  async function ownSha(p) { try { const r = await fetch(chrome.runtime.getURL(p)); return r.ok ? await sha(await r.arrayBuffer()) : ""; } catch (_) { return ""; } }
  // Chrome's background has no blob links, so it saves data: links; Firefox doesn't take data: links, so a blob.
  function link(bytes, p) {
    if (typeof URL.createObjectURL === "function") return URL.createObjectURL(new Blob([bytes], { type: typeOf(p) }));
    let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return "data:" + typeOf(p) + ";base64," + btoa(bin);
  }
  function save(bytes, p) {
    return new Promise((resolve, reject) => {
      const url = link(bytes, p), done = (ok, err) => { try { if (url.startsWith("blob:")) URL.revokeObjectURL(url); } catch (_) {} ok ? resolve() : reject(err); };
      chrome.downloads.download({ url, filename: FOLDER + "/" + p, conflictAction: "overwrite", saveAs: false }, (id) => {
        if (chrome.runtime.lastError || id == null) return done(false, new Error((chrome.runtime.lastError || {}).message || "couldn't save " + p));
        const watch = (d) => {
          if (d.id !== id || !d.state) return;
          if (d.state.current === "complete") { chrome.downloads.onChanged.removeListener(watch); try { chrome.downloads.erase({ id }); } catch (_) {} done(true); }
          else if (d.state.current === "interrupted") { chrome.downloads.onChanged.removeListener(watch); done(false, new Error("couldn't save " + p)); }
        };
        chrome.downloads.onChanged.addListener(watch);
      });
    });
  }
  async function quiet(fn) {   // Chrome: don't flash the downloads bubble for every file
    try { chrome.downloads.setUiOptions && await chrome.downloads.setUiOptions({ enabled: false }); } catch (_) {}
    try { return await fn(); } finally { try { chrome.downloads.setUiOptions && await chrome.downloads.setUiOptions({ enabled: true }); } catch (_) {} }
  }

  let busy = false;
  async function check(manual) {
    if (busy) return { ok: false, error: "Already checking." };
    const s = await st(["fpAutoUpd", "fpUpdProblem"]), now = chrome.runtime.getManifest().version;
    if (!manual && s.fpAutoUpd === false) return { ok: true, off: true };
    if (!manual && s.fpUpdProblem) return { ok: false, error: s.fpUpdProblem };   // wait for you to fix the folder first
    busy = true;
    try {
      const list = await get(LIST, false);
      await set({ fpUpdChecked: Date.now(), fpUpdLatest: list.version });
      const d = cmp(list.version, now);
      if (!(d > 0 || (d < 0 && list.pin))) { await set({ fpUpdStatus: d < 0 ? "You're ahead of the release (" + now + ")." : "Up to date (" + now + ")." }); return { ok: true, updated: false }; }
      await set({ fpUpdStatus: "Updating to " + list.version + "…" });
      const todo = [];
      for (const f of list.files) if ((await ownSha(f.p)) !== f.h) todo.push(f);
      const got = [];
      for (const f of todo) {
        const b = await get(SRC + f.p.split("/").map(encodeURIComponent).join("/"), true);
        if ((await sha(b)) !== f.h) throw new Error("GitHub is still publishing the new version; trying again later.");
        got.push([f.p, b]);
      }
      await quiet(async () => { for (const [p, b] of got) await save(b, p); });
      await set({ fpUpdFrom: now, fpUpdTo: list.version, fpUpdAt: Date.now(), fpUpdStatus: "Updated to " + list.version + " (" + got.length + " file" + (got.length === 1 ? "" : "s") + ") ✓" });
      setTimeout(() => chrome.runtime.reload(), 500);
      return { ok: true, updated: true, version: list.version };
    } catch (e) {
      await set({ fpUpdStatus: "⚠️ " + (e.message || e) });
      return { ok: false, error: String(e.message || e) };
    } finally { busy = false; }
  }

  // After the reload: did the new files land in the folder this kit runs from?
  chrome.runtime.onInstalled.addListener(async () => {
    const s = await st(["fpUpdTo", "fpUpdAt"]), now = chrome.runtime.getManifest().version;
    if (s.fpUpdTo && Date.now() - (s.fpUpdAt || 0) < 120000 && s.fpUpdTo !== now) {
      await set({ fpUpdTo: "", fpUpdProblem: "The new version was saved to Downloads/" + FOLDER + ", but Fleet+ runs from a different folder. Load that folder instead (chrome://extensions → remove this copy → Load unpacked), then press Update now.", fpUpdStatus: "⚠️ Fleet+ runs from a different folder." });
    } else if (s.fpUpdTo === now) {
      await set({ fpUpdTo: "", fpUpdProblem: "", fpUpdStatus: "Updated to " + now + " ✓" });
      try { chrome.action.setBadgeText({ text: "NEW" }); chrome.action.setBadgeBackgroundColor({ color: "#16a34a" }); } catch (_) {}
    }
    chrome.alarms.create("fp-upd", { periodInMinutes: EVERY_MIN, delayInMinutes: 2 });
  });
  chrome.runtime.onStartup.addListener(() => { chrome.alarms.create("fp-upd", { periodInMinutes: EVERY_MIN, delayInMinutes: 2 }); });
  chrome.alarms.onAlarm.addListener((a) => { if (a.name === "fp-upd") check(false); });
  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (!m || sender.id !== chrome.runtime.id || !m.fpUpd) return;
    if (m.fpUpd === "check") { set({ fpUpdProblem: "" }).then(() => check(true)).then(reply); return true; }
    if (m.fpUpd === "seen") { try { chrome.action.setBadgeText({ text: "" }); } catch (_) {} reply({ ok: true }); }
  });
  void B;
})();
