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

  // Bridge window.resizeTo / moveTo to Tauri native window so upstream petmode.js
  // (shrinking to pet size, expanding for visits/panels, bottom-right placement) works seamlessly.
  let targetW = window.innerWidth;
  let targetH = window.innerHeight;
  window.resizeTo = (w, h) => {
    targetW = Math.round(w);
    targetH = Math.round(h);
    invoke("set_window_bounds", { width: targetW, height: targetH });
  };
  window.moveTo = (x, y) => {
    invoke("set_window_bounds", { x: Math.round(x), y: Math.round(y) });
  };

  // In Tauri desktop mode, keep the panel inline inside the transparent window (like Mac popover)
  // instead of spawning a separate browser popup window with OS titlebar chrome.
  const origOpen = window.open?.bind(window);
  window.open = (url, target, features) => {
    if (target === "lulu-panel") return null;
    return origOpen ? origOpen(url, target, features) : null;
  };

  // Inject lightweight floating control bar (drag handle, pin, hide to tray, quit)
  let pinned = false;
  function mountShellBar() {
    if (document.getElementById("tauri-shell-bar")) return;
    const bar = document.createElement("div");
    bar.id = "tauri-shell-bar";

    const dragHandle = document.createElement("span");
    dragHandle.className = "tauri-drag-handle";
    dragHandle.title = "按住拖动位置";
    dragHandle.textContent = "⋮⋮ 拖动";
    dragHandle.addEventListener("pointerdown", (e) => {
      if (e.button === 0) {
        e.preventDefault();
        invoke("start_drag");
      }
    });

    const pinBtn = document.createElement("button");
    pinBtn.type = "button";
    pinBtn.title = "切换窗口置顶";
    pinBtn.textContent = "📌";
    pinBtn.addEventListener("click", async () => {
      pinned = !pinned;
      pinBtn.classList.toggle("active", pinned);
      await invoke("set_always_on_top", { onTop: pinned });
    });

    const hideBtn = document.createElement("button");
    hideBtn.type = "button";
    hideBtn.title = "隐藏到系统托盘 (Ctrl+Alt+L)";
    hideBtn.textContent = "—";
    hideBtn.addEventListener("click", () => invoke("hide_to_tray"));

    const quitBtn = document.createElement("button");
    quitBtn.type = "button";
    quitBtn.className = "close";
    quitBtn.title = "退出噜噜桌宠";
    quitBtn.textContent = "×";
    quitBtn.addEventListener("click", () => invoke("quit_app"));

    bar.append(dragHandle, pinBtn, hideBtn, quitBtn);
    document.body.appendChild(bar);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountShellBar, { once: true });
  } else {
    mountShellBar();
  }

  // Allow dragging the window directly by holding left mouse button on non-input card areas
  const NO_DRAG_SELECTOR = "input, textarea, select, button, a, label, [role='button'], [role='tab']";
  let dragCandidate = null;
  window.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.closest(NO_DRAG_SELECTOR)) return;
    // Allow direct drag on setup card background or with Alt anywhere
    if (e.altKey || target.closest("#setup-view") || target.closest(".world-host")) {
      dragCandidate = { x: e.clientX, y: e.clientY };
    }
  });
  window.addEventListener("pointermove", (e) => {
    if (!dragCandidate) return;
    const dx = Math.abs(e.clientX - dragCandidate.x);
    const dy = Math.abs(e.clientY - dragCandidate.y);
    if (dx + dy >= 5) {
      dragCandidate = null;
      invoke("start_drag");
    }
  });
  window.addEventListener("pointerup", () => {
    dragCandidate = null;
  });

  // Report interactive bounding boxes to Rust for reliable system-level cursor passthrough
  const RECT_SELECTORS = [
    "#tauri-shell-bar",
    "#setup-view:not([hidden])",
    ".panel:not([hidden])",
    ".sheet",
    ".modal",
    ".menu",
    ".bubble",
    ".world-tools",
    ".toast",
    "#world-host .lw-sprite",
    "#world-host .lw-bubble",
    "#world-host .lw-think",
    "#world-host canvas",
    "#world-host img",
  ].join(",");

  let lastRectJson = "";
  function syncInteractiveRects() {
    const setupEl = document.getElementById("setup-view");
    const setupOpen = Boolean(setupEl && !setupEl.hidden);
    const panelOpen = document.body.classList.contains("panel-inline") || Boolean(document.querySelector(".sheet, .modal, .menu"));
    document.documentElement.classList.toggle("tauri-setup-open", setupOpen);
    document.documentElement.classList.toggle("tauri-panel-open", panelOpen);

    const rects = [];
    for (const el of document.querySelectorAll(RECT_SELECTORS)) {
      const r = el.getBoundingClientRect();
      if (r.width >= 2 && r.height >= 2) {
        rects.push({
          x: Math.round(r.left) - 4,
          y: Math.round(r.top) - 4,
          w: Math.round(r.width) + 8,
          h: Math.round(r.height) + 8,
        });
      }
    }
    const json = JSON.stringify(rects);
    if (json !== lastRectJson) {
      lastRectJson = json;
      invoke("update_interactive_rects", { rects });
    }
  }

  setInterval(syncInteractiveRects, 250);
  window.addEventListener("resize", syncInteractiveRects);

  // Listen to native tray / global-shortcut events
  const listen = window.__TAURI__?.event?.listen;
  if (typeof listen === "function") {
    listen("lulu:open-compose", () => {
      const btn = document.getElementById("compose-btn");
      if (btn) btn.click();
    });
  }
}
