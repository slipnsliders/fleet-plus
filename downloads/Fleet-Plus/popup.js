// The toolbar pop-up for the Fleet+'s self-updates (see updater.js).
const $ = (id) => document.getElementById(id);
$("ver").textContent = chrome.runtime.getManifest().version;
function paint() {
  chrome.storage.local.get(["fpUpdStatus", "fpUpdChecked", "fpAutoUpd", "fpUpdProblem"], (s) => {
    $("st").textContent = s.fpUpdStatus || "Ready.";
    $("when").textContent = s.fpUpdChecked ? "Last checked " + new Date(s.fpUpdChecked).toLocaleString() : "";
    $("auto").checked = s.fpAutoUpd !== false;
    $("prob").style.display = s.fpUpdProblem ? "block" : "none";
    $("prob").textContent = s.fpUpdProblem || "";
  });
}
paint();
chrome.runtime.sendMessage({ fpUpd: "seen" });
chrome.storage.onChanged.addListener(paint);
$("go").onclick = () => { $("st").textContent = "Checking…"; chrome.runtime.sendMessage({ fpUpd: "check" }, () => paint()); };
$("auto").onchange = () => chrome.storage.local.set({ fpAutoUpd: $("auto").checked });

// Desktop alerts for stuck mowers: optional permission, asked for here so self-updates never need a permission prompt.
function paintAlerts() {
  chrome.permissions.contains({ permissions: ['notifications'] }, (on) => {
    $("alertsBtn").style.display = on ? "none" : "block";
    $("alertsSt").textContent = on ? "Desktop alerts are on. Turn them off in Fleet+ → Log → Settings." : "Get a desktop alert when a mower gets stuck or errors.";
  });
}
paintAlerts();
$("alertsBtn").onclick = () => chrome.permissions.request({ permissions: ['notifications'] }, () => paintAlerts());
