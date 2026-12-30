// Shared utilities (no external dependencies)
export function uid(prefix = "id") {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function roundPoints(val, step = 0.25) {
  if (!Number.isFinite(val)) return 0;
  const inv = 1 / step;
  return Math.round(val * inv) / inv;
}

export function fmtPoints(val) {
  const n = Math.round((Number(val) || 0) * 100) / 100;
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(2).replace(/\.?0+$/, "");
}

export function fmtSigned(val) {
  const n = Math.round((Number(val) || 0) * 100) / 100;
  if (n > 0) return `+${fmtPoints(n)}`;
  if (n < 0) return fmtPoints(n);
  return "0";
}

export function fmtDuration(ms) {
  if (ms <= 0) return "00:00";
  const totalSec = Math.ceil(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (x) => String(x).padStart(2, "0");
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return `${pad(m)}:${pad(s)}`;
}

export function fmtClock(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function shuffle(arr) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function pickRandom(arr) {
  if (!arr.length) return null;
  return arr[Math.floor(Math.random() * arr.length)];
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      // fall through to textarea fallback
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (_) {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

export function showToast(message, opts = {}) {
  const region = document.getElementById("toast-region");
  if (!region) return;
  const el = document.createElement("div");
  el.className = "toast" + (opts.danger ? " is-danger" : "");
  const span = document.createElement("span");
  span.textContent = message;
  el.appendChild(span);

  if (opts.actionLabel && typeof opts.onAction === "function") {
    const btn = document.createElement("button");
    btn.className = "btn btn-sm btn-primary";
    btn.style.minHeight = "26px";
    btn.style.padding = "0 9px";
    btn.textContent = opts.actionLabel;
    btn.addEventListener("click", () => {
      opts.onAction();
      el.remove();
    });
    el.appendChild(btn);
  }

  region.appendChild(el);
  const ttl = opts.duration ?? 3200;
  setTimeout(() => {
    if (el.isConnected) el.remove();
  }, ttl);
}

export function calcMedian(nums) {
  if (!nums.length) return 0;
  const s = nums.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
}

export function sanitizeHttpUrl(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  const candidate = /^https?:\/\//i.test(s) ? s : (!s.includes(":") ? `https://${s}` : s);
  try {
    const u = new URL(candidate);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : "";
  } catch (_) {
    return "";
  }
}
