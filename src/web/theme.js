// Light and dark themes. A choice made with the top bar's toggle is kept in this browser;
// without one the page follows the system. index.html sets the attribute before the first
// paint with the same rule, so the page never flashes the other theme.
const KEY = "theme";

function saved() {
  try { return localStorage.getItem(KEY); } catch { return null; }
}

export function currentTheme() {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

// Canvas drawings read their colours from the theme's custom properties; the values are
// cached until the theme changes.
const colours = new Map();
export function cssColor(name, fallback) {
  if (!colours.has(name)) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    colours.set(name, value || fallback);
  }
  return colours.get(name);
}

function apply(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", theme);
  colours.clear();
  window.dispatchEvent(new CustomEvent("themechange", {detail: theme}));
}

export function setTheme(theme) {
  try { localStorage.setItem(KEY, theme); } catch { /* storage may be unavailable */ }
  apply(theme);
}

// Settings' choice: "system" follows Windows, "dark" or "light" stays.
const systemTheme = () => window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
export function themeChoice() {
  const value = saved();
  return value === "light" || value === "dark" ? value : "system";
}
export function setThemeChoice(choice) {
  if (choice === "system") {
    try { localStorage.removeItem(KEY); } catch { /* storage may be unavailable */ }
    apply(systemTheme());
  } else setTheme(choice);
}

export function setupTheme(button) {
  const show = () => button.setAttribute("aria-pressed", String(currentTheme() === "light"));
  button.onclick = () => setTheme(currentTheme() === "light" ? "dark" : "light");
  window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", (event) => {
    if (!["light", "dark"].includes(saved())) apply(event.matches ? "light" : "dark");
  });
  window.addEventListener("themechange", show);
  show();
}
