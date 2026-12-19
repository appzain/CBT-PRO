/**
 * ============================================================================
 * CBT TKA PRO - KONFIGURASI TERPUSAT FRONTEND
 * Anti-CORS (text/plain;charset=utf-8) + Exponential Backoff Retry
 * ============================================================================
 */

// Ganti URL di bawah ini dengan URL Web App Google Apps Script Anda (akhiran /exec)
const DEFAULT_API_URL = "https://script.google.com/macros/s/AKfycby1SzL_0me_0z5vEk0wPyz3RrxVaxr8-FqWzVKFCQVdJOLo5OI6eQEYwm1Ic1x8oEYy/exec";

function getApiUrl() {
  localStorage.removeItem("CBT_OVERRIDE_API_URL");
  return DEFAULT_API_URL;
}

/**
 * Helper utama untuk memanggil Backend Code.gs tanpa memicu CORS Preflight
 * @param {string} action - Nama action di doPost(e)
 * @param {object} data - Payload data
 * @param {object} options - { retries: number, timeoutMs: number, onRetry: function }
 */
let _activeApiCount = 0;
const _SILENT_API_ACTIONS = new Set(["syncJawaban", "uploadCapture", "logAktivitas", "getPublicConfig"]);

function setGlobalApiLoading(show) {
  if (!document.body) return;
  let bar = document.getElementById("cbt-global-loader");
  if (!bar) {
    const st = document.createElement("style");
    st.textContent = `
      @keyframes cbtSlideBar { 0%{transform:translateX(-100%);} 100%{transform:translateX(260%);} }
      #cbt-global-loader { position:fixed; top:0; left:0; right:0; z-index:9998; pointer-events:none; display:none; }
      #cbt-global-loader.is-active { display:block; }
      .cbt-loader-track { height:3px; background:rgba(37,99,235,.15); overflow:hidden; }
      .cbt-loader-fill { width:40%; height:100%; background:linear-gradient(90deg,#3b82f6,#2563eb,#60a5fa); animation:cbtSlideBar 1.1s infinite ease-in-out; }
      .cbt-loader-pill {
        margin:10px auto 0; width:fit-content; background:#0f172a; color:#fff;
        padding:6px 14px; border-radius:999px; font-size:12px; font-weight:600;
        display:flex; align-items:center; gap:8px; box-shadow:0 8px 20px rgba(15,23,42,.22);
      }
    `;
    document.head.appendChild(st);
    bar = document.createElement("div");
    bar.id = "cbt-global-loader";
    bar.innerHTML = `<div class="cbt-loader-track"><div class="cbt-loader-fill"></div></div><div class="cbt-loader-pill"><span class="spinner-border spinner-border-sm text-info" style="width:13px;height:13px;"></span><span>Memuat data server...</span></div>`;
    document.body.appendChild(bar);
  }
  bar.classList.toggle("is-active", show);
}

async function callAPI(action, data = {}, options = {}) {
  const maxRetries = options.retries !== undefined ? options.retries : 3;
  const timeoutMs = options.timeoutMs || 25000;
  const apiUrl = getApiUrl();
  const useLoader = !options.silent && !_SILENT_API_ACTIONS.has(action);

  if (!apiUrl || apiUrl.includes("YOUR_DEPLOYMENT_ID")) {
    throw new Error("API_URL belum dikonfigurasi! Silakan isi DEFAULT_API_URL di config.js.");
  }

  if (useLoader) {
    _activeApiCount++;
    setGlobalApiLoading(true);
  }

  let lastError = null;

  try {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const response = await fetch(apiUrl, {
          method: "POST",
          // WAJIB text/plain;charset=utf-8 agar browser tidak mengirim preflight OPTIONS
          headers: {
            "Content-Type": "text/plain;charset=utf-8"
          },
          body: JSON.stringify({ action, data }),
          redirect: "follow",
          signal: controller.signal
        });

        clearTimeout(timer);

        if (!response.ok) {
          throw new Error(`HTTP Error ${response.status}`);
        }

        const json = await response.json();

        // Jika server sedang sibuk (LockService penuh), lakukan retry otomatis
        if (
          json.status === "error" &&
          json.message &&
          (json.message.includes("padat") || json.message.includes("sibuk")) &&
          attempt < maxRetries
        ) {
          throw new Error(json.message);
        }

        return json;
      } catch (err) {
        clearTimeout(timer);
        lastError = err;

        if (attempt < maxRetries) {
          // Exponential backoff + random jitter (500ms - 1500ms)
          const baseDelay = Math.pow(2, attempt) * 800;
          const jitter = Math.floor(Math.random() * 1000);
          const waitMs = baseDelay + jitter;

          if (typeof options.onRetry === "function") {
            options.onRetry(attempt + 1, maxRetries, waitMs);
          }

          await new Promise(resolve => setTimeout(resolve, waitMs));
        }
      }
    }

    throw lastError || new Error("Gagal terhubung ke server.");
  } finally {
    if (useLoader) {
      _activeApiCount = Math.max(0, _activeApiCount - 1);
      if (_activeApiCount === 0) setGlobalApiLoading(false);
    }
  }
}

/**
 * Sanitasi string untuk mencegah XSS saat merender teks biasa ke HTML
 */
function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * Helper format waktu detik -> HH:MM:SS
 */
function formatTimeHMS(totalSeconds) {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return [h, m, s].map(v => String(v).padStart(2, "0")).join(":");
}

/**
 * Toast notification helper (Bootstrap 5 compatible)
 */
function showToast(message, type = "info") {
  let container = document.getElementById("cbt-toast-container");
  if (!container) {
    container = document.createElement("div");
    container.id = "cbt-toast-container";
    container.className = "toast-container position-fixed bottom-0 end-0 p-3";
    container.style.zIndex = "9999";
    document.body.appendChild(container);
  }

  const bgMap = {
    success: "bg-success text-white",
    danger: "bg-danger text-white",
    warning: "bg-warning text-dark",
    info: "bg-primary text-white"
  };

  const toastEl = document.createElement("div");
  toastEl.className = `toast align-items-center border-0 shadow ${bgMap[type] || bgMap.info}`;
  toastEl.setAttribute("role", "alert");
  toastEl.innerHTML = `
    <div class="d-flex">
      <div class="toast-body fw-medium">${escapeHtml(message)}</div>
      <button type="button" class="btn-close ${type === "warning" ? "" : "btn-close-white"} me-2 m-auto" data-bs-dismiss="toast"></button>
    </div>
  `;
  container.appendChild(toastEl);

  if (window.bootstrap && window.bootstrap.Toast) {
    const bsToast = new bootstrap.Toast(toastEl, { delay: 3500 });
    bsToast.show();
    toastEl.addEventListener("hidden.bs.toast", () => toastEl.remove());
  } else {
    setTimeout(() => toastEl.remove(), 3500);
  }
}


// ============================================================================
// PWA REGISTRATION & INSTALL BUTTON AUTO-HIDE
// ============================================================================
let deferredPWAPrompt = null;

function isPWAInstalled() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true ||
    localStorage.getItem("CBT_PWA_INSTALLED") === "1"
  );
}

function updatePWAInstallButton() {
  const shouldHide = isPWAInstalled() || !deferredPWAPrompt;
  const targets = [
    document.getElementById("btn-pwa-install"),
    ...document.querySelectorAll("[data-pwa-install]")
  ].filter(Boolean);
  targets.forEach(el => {
    if (shouldHide) el.classList.add("d-none");
    else el.classList.remove("d-none");
  });
}

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredPWAPrompt = e;
  updatePWAInstallButton();
});

window.addEventListener("appinstalled", () => {
  deferredPWAPrompt = null;
  localStorage.setItem("CBT_PWA_INSTALLED", "1");
  updatePWAInstallButton();
  showToast("Aplikasi CBT TKA berhasil diinstal!", "success");
});

async function triggerPWAInstall() {
  if (!deferredPWAPrompt) return;
  deferredPWAPrompt.prompt();
  const { outcome } = await deferredPWAPrompt.userChoice;
  if (outcome === "accepted") {
    localStorage.setItem("CBT_PWA_INSTALLED", "1");
  }
  deferredPWAPrompt = null;
  updatePWAInstallButton();
}

function applyDynamicPWAManifest(iconUrl, appTitle) {
  if (!iconUrl || String(iconUrl).trim() === "") return;
  let resolvedIcon = String(iconUrl).trim();
  let iconType = "image/png";
  if (resolvedIcon.toLowerCase().startsWith("<svg")) {
    resolvedIcon = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(resolvedIcon);
    iconType = "image/svg+xml";
  }
  try {
    localStorage.setItem("CBT_PWA_ICON_CACHE", JSON.stringify({ iconUrl: String(iconUrl).trim(), appTitle: appTitle || "CBT PRO" }));
  } catch (e) {}

  const fav = document.getElementById("pwa-favicon-link");
  if (fav) {
    fav.href = resolvedIcon;
    if (iconType === "image/svg+xml") fav.type = "image/svg+xml";
    else fav.removeAttribute("type");
  }

  let apple = document.querySelector('link[rel="apple-touch-icon"]');
  if (!apple && document.head) {
    apple = document.createElement("link");
    apple.rel = "apple-touch-icon";
    document.head.appendChild(apple);
  }
  if (apple) apple.href = resolvedIcon;

  const link = document.getElementById("pwa-manifest-link");
  if (!link) return;
  const baseUrl = location.origin + location.pathname.replace(/[^/]*$/, "");
  const dynamicManifest = {
    name: appTitle || "CBT PRO",
    short_name: "CBT PRO",
    start_url: baseUrl,
    scope: baseUrl,
    display: "standalone",
    theme_color: "#155799",
    background_color: "#f1f5f9",
    icons: [
      { src: resolvedIcon, sizes: "192x192", type: iconType, purpose: "any maskable" },
      { src: resolvedIcon, sizes: "512x512", type: iconType, purpose: "any maskable" }
    ]
  };
  link.href = "data:application/manifest+json;charset=utf-8," + encodeURIComponent(JSON.stringify(dynamicManifest));
}

// Terapkan ikon PWA dari cache lokal secepat mungkin sebelum beforeinstallprompt
(function initCachedPWAManifest() {
  try {
    const cached = JSON.parse(localStorage.getItem("CBT_PWA_ICON_CACHE") || "null");
    if (cached && cached.iconUrl) applyDynamicPWAManifest(cached.iconUrl, cached.appTitle);
  } catch (e) {}
})();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => {});
    updatePWAInstallButton();
    callAPI("getPublicConfig", {}, { retries: 0 }).then((res) => {
      if (res.status === "ok" && res.data && res.data.PWA_ICON_URL) {
        applyDynamicPWAManifest(res.data.PWA_ICON_URL, res.data.LOGIN_TITLE || res.data.NAMA_SEKOLAH);
      } else {
        localStorage.removeItem("CBT_PWA_ICON_CACHE");
      }
    }).catch(() => {});
  });
}

/**
 * Render rumus matematika LaTeX ($...$, $$...$$, \(...\), \[...\]) via KaTeX
 */
function renderMath(el) {
  if (!el || typeof window.renderMathInElement !== "function") return;
  try {
    window.renderMathInElement(el, {
      delimiters: [
        { left: "$$", right: "$$", display: true },
        { left: "$", right: "$", display: false },
        { left: "\\(", right: "\\)", display: false },
        { left: "\\[", right: "\\]", display: true }
      ],
      throwOnError: false
    });
  } catch (e) { /* ignore */ }
}
