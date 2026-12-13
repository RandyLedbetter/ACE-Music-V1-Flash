// Settings' Music Box section: where Send to DAW writes, what it writes, the loop length,
// the theme, the explanations and the tour. Each choice is kept in this window at once; the
// dialog's own Save button is for the service's folders and launch choices.
import {t} from "/i18n.js";
import {canWriteFolders, chooseDawFolder, dawFolder, dawOptions, forgetDawFolder, setDawOption} from "/daw.js";
import {loopBarsSetting, setLoopBarsSetting} from "/loop.js";
import {setThemeChoice, themeChoice} from "/theme.js";
import {setTipsEnabled, tipsEnabled} from "/tips.js";

const $ = (id) => document.getElementById(id);

async function showFolder() {
  const writable = canWriteFolders();
  const folder = writable ? await dawFolder() : null;
  $("daw-folder-name").textContent = !writable ? t("mb.settings.nofolders") : folder ? folder.name : t("mb.settings.none");
  $("daw-folder-choose").hidden = !writable;
  $("daw-folder-forget").hidden = !folder;
}

function showChoices() {
  const options = dawOptions();
  $("daw-subfolder").checked = options.subfolder;
  $("daw-midi").checked = options.midi;
  $("daw-notes").checked = options.notes;
  $("loop-bars").value = String(loopBarsSetting());
  $("theme-choice").value = themeChoice();
  $("tips-on").checked = tipsEnabled();
}

export function setupMusicBoxSettings() {
  $("daw-folder-choose").onclick = async () => {
    try { await chooseDawFolder(); } catch { /* the picker was closed */ }
    showFolder();
  };
  $("daw-folder-forget").onclick = async () => { await forgetDawFolder(); showFolder(); };
  for (const [id, name] of [["daw-subfolder", "subfolder"], ["daw-midi", "midi"], ["daw-notes", "notes"]]) {
    $(id).onchange = () => setDawOption(name, $(id).checked);
  }
  $("loop-bars").onchange = () => setLoopBarsSetting($("loop-bars").value);
  $("theme-choice").onchange = () => setThemeChoice($("theme-choice").value);
  window.addEventListener("themechange", () => { $("theme-choice").value = themeChoice(); });
  $("tips-on").onchange = () => setTipsEnabled($("tips-on").checked);
  $("settings-tour").onclick = () => {
    try { localStorage.removeItem("tour.v1"); } catch { /* storage may be unavailable */ }
    $("settings-tour").textContent = t("tour.reset.done");
    setTimeout(() => { $("settings-tour").textContent = t("tour.reset"); }, 1800);
  };
  $("settings-open").addEventListener("click", () => { showChoices(); showFolder(); });
  showChoices();
}
