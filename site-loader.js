(() => {
  const loader = document.getElementById("app-loader");
  if (!loader) return;

  const minimumDuration = Number(window.__appSutraLoaderMinDuration) || 0;
  const shownAt = performance.now();

  function hideLoader() {
    const remaining = minimumDuration - (performance.now() - shownAt);
    if (remaining > 0) {
      window.setTimeout(hideLoader, remaining);
      return;
    }
    loader.classList.add("is-hidden");
    loader.setAttribute("aria-hidden", "true");
    document.body.classList.remove("app-loader-active");
  }

  document.body.classList.add("app-loader-active");
  if (document.readyState === "complete") hideLoader();
  else window.addEventListener("load", hideLoader, { once: true });
})();
