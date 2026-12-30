// Inkscape SVG card template renderer, unique-ID scoping, word wrapping, and Discord formatter

const FALLBACK_FRONT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 250 350" width="250" height="350">
  <rect id="card-bg" x="0" y="0" width="250" height="350" rx="14" ry="14" fill="#FAF7F4"/>
  <rect id="card-accent-stroke" x="8" y="8" width="234" height="334" rx="10" ry="10" fill="none" stroke="#D95D1E" stroke-width="2.5"/>
  <path id="card-accent" d="M 18 8 H 232 A 10 10 0 0 1 242 18 V 60 H 8 V 18 A 10 10 0 0 1 18 8 Z" fill="#D95D1E"/>
  <line id="card-divider" x1="20" y1="294" x2="230" y2="294" stroke="#DDD4E4" stroke-width="1.2"/>
  <rect id="card-points-box" x="182" y="15" width="48" height="38" rx="7" fill="#FFFFFF" fill-opacity="0.96"/>
  <rect id="card-number-box" x="189" y="305" width="41" height="19" rx="4.5" fill="#EDE7F0"/>
  <circle id="card-emblem-bg" cx="125" cy="116" r="24" fill="#EFEAF6" stroke="#D9D0E3" stroke-width="1.5"/>
  <g id="card-icon-slot" transform="translate(125,116)"></g>
  <text id="card-category" x="20" y="40" fill="#FFFFFF" font-family="'Segoe UI',Roboto,Helvetica,Arial,sans-serif" font-size="13" font-weight="700" letter-spacing="1.4" text-anchor="start">CATEGORY</text>
  <text id="card-points" x="206" y="36" fill="#1E1428" font-family="Consolas,Menlo,monospace" font-size="17" font-weight="800" text-anchor="middle">5</text>
  <text id="card-points-label" x="206" y="48" fill="#5B3788" font-family="'Segoe UI',Roboto,Helvetica,Arial,sans-serif" font-size="7" font-weight="700" letter-spacing="1" text-anchor="middle">PTS</text>
  <text id="card-badge" x="125" y="80" fill="#5B3788" font-family="'Segoe UI',Roboto,Helvetica,Arial,sans-serif" font-size="8.5" font-weight="700" letter-spacing="1.2" text-anchor="middle">BADGE</text>
  <text id="card-title" data-max-chars="16" data-line-height="1.15" x="125" y="168" fill="#1E1428" font-family="'Segoe UI',Roboto,Helvetica,Arial,sans-serif" font-size="18.5" font-weight="800" text-anchor="middle">Title</text>
  <text id="card-effect" data-max-chars="25" data-line-height="1.35" x="125" y="212" fill="#3A2F46" font-family="'Segoe UI',Roboto,Helvetica,Arial,sans-serif" font-size="11.5" font-weight="500" text-anchor="middle">Effect</text>
  <text id="card-footer" data-max-chars="28" x="20" y="317.5" fill="#6A5D77" font-family="'Segoe UI',Roboto,Helvetica,Arial,sans-serif" font-size="7.8" font-weight="600" text-anchor="start">Footer</text>
  <text id="card-number" x="209.5" y="317.5" fill="#8B7E98" font-family="Consolas,Menlo,monospace" font-size="8.5" font-weight="700" text-anchor="middle">#004</text>
</svg>`;

const FALLBACK_BACK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 250 350" width="250" height="350">
  <rect x="0" y="0" width="250" height="350" rx="14" fill="#2D1B46"/>
  <rect x="10" y="10" width="230" height="330" rx="10" fill="none" stroke="#F2813A" stroke-width="2.5"/>
  <polygon points="125,112 178,175 125,238 72,175" fill="#211235" stroke="#F2813A" stroke-width="3"/>
  <circle cx="125" cy="175" r="16" fill="#F2813A"/>
</svg>`;

// Crisp geometric category emblems (no emojis) injected into #card-icon-slot if empty
const CATEGORY_ICONS = {
  points: `<polygon points="0,-13 11,-6 11,6 0,13 -11,6 -11,-6" fill="none" stroke="CURRENT" stroke-width="2.4"/><circle cx="0" cy="0" r="4" fill="CURRENT"/>`,
  boost: `<polyline points="-10,5 0,-9 10,5" fill="none" stroke="CURRENT" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/><polyline points="-7,12 0,2 7,12" fill="none" stroke="CURRENT" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  powerup: `<path d="M0,-12 L10,-7 V2 C10,8 5,12 0,14 C-5,12 -10,8 -10,2 V-7 Z" fill="none" stroke="CURRENT" stroke-width="2.4" stroke-linejoin="round"/><circle cx="0" cy="0" r="3.2" fill="CURRENT"/>`,
  curse: `<polygon points="0,-12 12,9 -12,9" fill="none" stroke="CURRENT" stroke-width="2.4" stroke-linejoin="round"/><line x1="0" y1="-4" x2="0" y2="2.5" stroke="CURRENT" stroke-width="2.4" stroke-linecap="round"/><circle cx="0" cy="6.2" r="1.4" fill="CURRENT"/>`,
  roadblock: `<rect x="-12" y="-7" width="24" height="14" rx="2" fill="none" stroke="CURRENT" stroke-width="2.4"/><line x1="-6" y1="-7" x2="-1" y2="7" stroke="CURRENT" stroke-width="2.2"/><line x1="3" y1="-7" x2="8" y2="7" stroke="CURRENT" stroke-width="2.2"/>`,
  gambit: `<path d="M-11,-5 H11 M6,-10 L11,-5 L6,0 M11,5 H-11 M-6,0 L-11,5 L-6,10" fill="none" stroke="CURRENT" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`
};

const templateCache = {
  front: null,
  back: null,
  byCategory: new Map()
};

let renderCounter = 0;

export function formatCardNumber(card) {
  if (!card) return "";
  const raw = card.number ?? card.code;
  if (raw === undefined || raw === null || raw === "") return "";
  const s = String(raw);
  return /^\d+$/.test(s) ? `#${s.padStart(3, "0")}` : `#${s}`;
}

export async function preloadCardTemplates(deck) {
  try {
    const [fRes, bRes] = await Promise.all([
      fetch("./assets/card-front.svg", { cache: "no-store" }),
      fetch("./assets/card-back.svg", { cache: "no-store" })
    ]);
    templateCache.front = fRes.ok ? await fRes.text() : FALLBACK_FRONT_SVG;
    templateCache.back = bRes.ok ? await bRes.text() : FALLBACK_BACK_SVG;
  } catch (_) {
    templateCache.front = FALLBACK_FRONT_SVG;
    templateCache.back = FALLBACK_BACK_SVG;
  }

  templateCache.byCategory.clear();
  if (deck?.rules?.useCategorySvgTemplates) {
    await Promise.all(
      Object.keys(deck.categories || {}).map(async (cat) => {
        try {
          const res = await fetch(`./assets/card-front-${cat}.svg`, { cache: "no-store" });
          if (res.ok) templateCache.byCategory.set(cat, await res.text());
        } catch (_) {
          // optional override missing
        }
      })
    );
  }
}

function namespaceSvgIds(svgEl, prefix) {
  const defs = svgEl.querySelectorAll("defs [id]");
  const renamed = new Map();
  defs.forEach((node) => {
    const oldId = node.getAttribute("id");
    if (!oldId) return;
    const newId = `${prefix}_${oldId}`;
    node.setAttribute("id", newId);
    renamed.set(oldId, newId);
  });
  if (!renamed.size) return;
  svgEl.querySelectorAll("*").forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      if (attr.value.includes("url(#")) {
        let v = attr.value;
        renamed.forEach((newId, oldId) => {
          v = v.replaceAll(`url(#${oldId})`, `url(#${newId})`);
        });
        if (v !== attr.value) el.setAttribute(attr.name, v);
      }
      if ((attr.name === "href" || attr.name === "xlink:href") && attr.value.startsWith("#")) {
        const key = attr.value.slice(1);
        if (renamed.has(key)) el.setAttribute(attr.name, `#${renamed.get(key)}`);
      }
    }
  });
}

function wrapTextLines(text, maxChars) {
  const raw = String(text ?? "").trim();
  if (!raw) return [""];
  const words = raw.split(/\s+/);
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += " " + w;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function setSvgText(svgEl, id, value, options = {}) {
  const el = svgEl.querySelector(`#${id}`);
  if (!el) return;
  const maxCharsAttr = Number(el.getAttribute("data-max-chars"));
  const maxChars = options.maxChars || (Number.isFinite(maxCharsAttr) && maxCharsAttr > 0 ? maxCharsAttr : 0);
  const text = String(value ?? "");

  if (!maxChars || text.length <= maxChars) {
    const x = el.getAttribute("x") ?? el.querySelector("tspan")?.getAttribute("x") ?? "125";
    while (el.firstChild) el.removeChild(el.firstChild);
    const tspan = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
    tspan.setAttribute("x", x);
    tspan.setAttribute("dy", "0");
    tspan.textContent = text;
    el.appendChild(tspan);
    return;
  }

  const lines = wrapTextLines(text, maxChars);
  const x = el.getAttribute("x") ?? el.querySelector("tspan")?.getAttribute("x") ?? "125";
  const fontSize = parseFloat(el.getAttribute("font-size")) || 12;
  const lhAttr = parseFloat(el.getAttribute("data-line-height"));
  const lineHeight = fontSize * (Number.isFinite(lhAttr) && lhAttr > 0 ? lhAttr : 1.3);

  while (el.firstChild) el.removeChild(el.firstChild);
  lines.forEach((line, idx) => {
    const tspan = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
    tspan.setAttribute("x", x);
    tspan.setAttribute("dy", idx === 0 ? "0" : lineHeight.toFixed(1));
    tspan.textContent = line;
    el.appendChild(tspan);
  });
}

export function getCategoryColor(catCfg, isDark) {
  if (!catCfg) return isDark ? "#F2813A" : "#D95D1E";
  return isDark ? (catCfg.colorDark || catCfg.colorLight) : (catCfg.colorLight || "#D95D1E");
}

export function renderCardFrontSvg(card, deck, isDark = false) {
  const cat = deck.categories[card.category] || { label: card.category, badge: "", footer: "" };
  const color = getCategoryColor(cat, isDark);
  const cardNum = formatCardNumber(card);
  const raw = templateCache.byCategory.get(card.category) || templateCache.front || FALLBACK_FRONT_SVG;

  const doc = new DOMParser().parseFromString(raw, "image/svg+xml");
  const svg = doc.documentElement;
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `${cardNum ? cardNum + " " : ""}${cat.label} card: ${card.name}, ${card.points} points. ${card.text}`);
  svg.removeAttribute("width");
  svg.removeAttribute("height");

  namespaceSvgIds(svg, `cf${++renderCounter}`);

  // Optional auto dark-mode theming (skip if custom SVG sets data-lock-colors="true")
  const lockColors = svg.getAttribute("data-lock-colors") === "true";
  const accent = svg.querySelector("#card-accent");
  if (accent && !lockColors) accent.setAttribute("fill", color);
  const strokeEl = svg.querySelector("#card-accent-stroke");
  if (strokeEl && !lockColors) strokeEl.setAttribute("stroke", color);

  if (isDark && !lockColors) {
    const bg = svg.querySelector("#card-bg");
    if (bg) bg.setAttribute("fill", "#21192D");
    const div = svg.querySelector("#card-divider");
    if (div) div.setAttribute("stroke", "#403155");
    const emb = svg.querySelector("#card-emblem-bg");
    if (emb) {
      emb.setAttribute("fill", "#2E233F");
      emb.setAttribute("stroke", "#4B3A63");
    }
    const ptsBox = svg.querySelector("#card-points-box");
    if (ptsBox) ptsBox.setAttribute("fill", "#1A1224");
    const numBox = svg.querySelector("#card-number-box");
    if (numBox) numBox.setAttribute("fill", "#2C223B");
    const titleEl = svg.querySelector("#card-title");
    if (titleEl) titleEl.setAttribute("fill", "#F4EFFA");
    const effEl = svg.querySelector("#card-effect");
    if (effEl) effEl.setAttribute("fill", "#CFC4DE");
    const footEl = svg.querySelector("#card-footer");
    if (footEl) footEl.setAttribute("fill", "#9F91B2");
    const numEl = svg.querySelector("#card-number");
    if (numEl) numEl.setAttribute("fill", "#85769C");
    const badgeEl = svg.querySelector("#card-badge");
    if (badgeEl) badgeEl.setAttribute("fill", color);
    const ptsEl = svg.querySelector("#card-points");
    if (ptsEl) ptsEl.setAttribute("fill", "#F4EFFA");
    const ptsLbl = svg.querySelector("#card-points-label");
    if (ptsLbl) ptsLbl.setAttribute("fill", "#B89AF0");
    const catEl = svg.querySelector("#card-category");
    if (catEl) catEl.setAttribute("fill", "#180F22");
  }

  // Fill text placeholders
  setSvgText(svg, "card-category", (cat.label || card.category).toUpperCase());
  setSvgText(svg, "card-points", String(card.points));
  setSvgText(svg, "card-badge", cat.badge || "");
  setSvgText(svg, "card-title", card.name);
  setSvgText(svg, "card-effect", card.text);
  setSvgText(svg, "card-footer", card.footer || cat.footer || "");
  setSvgText(svg, "card-number", cardNum);

  // Inject subtle geometric emblem only when slot exists and is empty
  const slot = svg.querySelector("#card-icon-slot");
  if (slot && slot.children.length === 0) {
    const iconSvg = (CATEGORY_ICONS[card.category] || CATEGORY_ICONS.points).replaceAll("CURRENT", color);
    slot.innerHTML = iconSvg;
  }

  return svg;
}

export function renderCardBackSvg() {
  const raw = templateCache.back || FALLBACK_BACK_SVG;
  const doc = new DOMParser().parseFromString(raw, "image/svg+xml");
  const svg = doc.documentElement;
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Face-down card");
  svg.removeAttribute("width");
  svg.removeAttribute("height");
  namespaceSvgIds(svg, `cb${++renderCounter}`);
  return svg;
}

export function formatDiscordMessage(card, deck, extraNote = "") {
  const cat = deck.categories[card.category] || { label: card.category };
  const num = formatCardNumber(card);
  const header = num
    ? `**${num} · [${cat.label.toUpperCase()}] ${card.name}** (${card.points} pts)`
    : `**[${cat.label.toUpperCase()}] ${card.name}** (${card.points} pts)`;
  const lines = [header, card.text];
  if (extraNote) {
    lines.push(`> ${extraNote}`);
  }
  return lines.join("\n");
}
