(() => {
  let preference;
  try {
    preference = window.localStorage.getItem("voxora.theme");
  } catch {
    // Browsers may disallow storage.
  }
  const dark =
    preference === "dark" ||
    (preference !== "light" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
})();
