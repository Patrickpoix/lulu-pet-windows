// Tauri 2 Windows native desktop bridge for LuluPet web client.
// Safely no-ops when opened in a normal browser / iPhone Safari PWA.

const isTauri = Boolean(window.__TAURI_INTERNALS__ || window.__TAURI__);

if (isTauri) {
  document.documentElement.classList.add("tauri-pet");

  const invoke = async (cmd, args = {}) => {
    const fn =
      window.__TAURI__?.core?.invoke ??
      window.__TAURI_INTERNALS__?.invoke;
    if (typeof fn !== "function") return null;
    try {
      return await fn(cmd, args);
    } catch (err) {
      console.warn("[tauri-bridge]", cmd, err);
      return null;
    }
  };

  // Interactive element selector: anything matching captures mouse clicks;
  // transparent background passes clicks through to underlying Windows apps.
  const INTERACTIVE_SELECTOR = [
    "#setup-view:not([hidden])",
    ".panel:not([hidden])",
    ".sheet",
    ".modal",
    ".menu",
    ".bubble",
    ".world-tools",
    ".world-btn",
    ".toast",
    "button",
    "input",
    "textarea",
    "select",
    "a",
    "canvas",
    "img",
    "[role='dialog']",
    "[role='menu']",
  ].join(",");

  let lastIgnore = null;
  let rafPending = false;
  let lastPoint = null;

  function isPointInteractive(x, y) {
    const setupView = document.getElementById("setup-view");
    if (setupView && !setupView.hidden) return true;
    const el = document.elementFromPoint(x, y);
    if (!el || el === document.documentElement || el === document.body) return false;
    if (el.id === "world-frame" || el.id === "world-host" || el.id === "main-view") return false;
    return Boolean(el.closest(INTERACTIVE_SELECTOR));
  }

  function syncPassthrough() {
    rafPending = false;
    if (!lastPoint) return;
    const ignore = !isPointInteractive(lastPoint.x, lastPoint.y);
    if (ignore !== lastIgnore) {
      lastIgnore = ignore;
      invoke("set_cursor_passthrough", { ignore });
    }
  }

  window.addEventListener(
    "pointermove",
    (e) => {
      lastPoint = { x: e.clientX, y: e.clientY };
      if (!rafPending) {
        rafPending = true;
        requestAnimationFrame(syncPassthrough);
      }
    },
    { passive: true }
  );

  // Alt+Drag anywhere on the pet moves the transparent desktop window smoothly
  window.addEventListener("pointerdown", (e) => {
    if (e.button === 0 && e.altKey) {
      invoke("start_drag");
    }
  });

  // Listen to native tray / global-shortcut events
  const listen = window.__TAURI__?.event?.listen;
  if (typeof listen === "function") {
    listen("lulu:open-compose", () => {
      const btn = document.getElementById("compose-btn");
      if (btn) btn.click();
    });
  }
}
