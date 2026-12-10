import { useSyncExternalStore } from "react";

export const themeOptions = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
] as const;

type Preference = (typeof themeOptions)[number]["value"];
const themeKey = "voxora.theme";
const systemQuery = "(prefers-color-scheme: dark)";
const listeners = new Set<() => void>();

function storedPreference(): Preference {
  try {
    const value = window.localStorage.getItem(themeKey);
    if (value === "light" || value === "dark") return value;
  } catch {
    // Theme changes remain available for this page.
  }
  return "system";
}

let preference = storedPreference();
const media = window.matchMedia(systemQuery);

function applyTheme() {
  document.documentElement.dataset.theme =
    preference === "system" ? (media.matches ? "dark" : "light") : preference;
  listeners.forEach((listener) => listener());
}

media.addEventListener("change", applyTheme);
window.addEventListener("storage", (event) => {
  if (event.key === themeKey || event.key === null) {
    preference = storedPreference();
    applyTheme();
  }
});
applyTheme();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setTheme(value: string) {
  if (value !== "light" && value !== "dark" && value !== "system") return;
  preference = value;
  try {
    window.localStorage.setItem(themeKey, value);
  } catch {
    // The in-memory choice still applies.
  }
  applyTheme();
}

export function useThemePreference() {
  return useSyncExternalStore(subscribe, () => preference);
}
