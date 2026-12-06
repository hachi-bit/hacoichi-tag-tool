// ハコイチ値札加工ツール
// すべての処理はブラウザ内で完結（PDFはサーバーに送信されません）

import * as pdfjsLib from "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/pdf.min.mjs";
// iPhoneの「印刷→PDF保存」などで作ったPDFは、日本語フォントを埋め込まず
// 「この文字コード表（CMap）で読んでね」とだけ書いてあることがある。pdf.js は
// その表を別ファイルとして読みに行くので、場所を教えないと日本語の文字が
// 丸ごと描かれない（商品名や価格が消えて、バーコードだけのタグになる）。
const PDFJS_BASE = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/";
const PDFJS_DOC_OPTIONS = {
  cMapUrl: PDFJS_BASE + "cmaps/",
  cMapPacked: true,
  standardFontDataUrl: PDFJS_BASE + "standard_fonts/",
};
pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/pdf.worker.min.mjs";

const MM = 2.83465; // pt per mm
const RENDER_SCALE = 4; // render resolution multiplier for card detection

const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("fileInput");
const statusEl = document.getElementById("status");
const processStatusEl = document.getElementById("processStatus");
const optionsEl = document.getElementById("options");
const processBtn = document.getElementById("processBtn");
const previewArea = document.getElementById("previewArea");
const previewPagesEl = document.getElementById("previewPages");
const downloadLink = document.getElementById("downloadLink");
const printBtn = document.getElementById("printBtn");
const printNote = document.getElementById("printNote");
const printArea = document.getElementById("printArea");
const cutGuideModeInput = document.getElementById("cutGuideMode");
// "dashed" = 点線の枠 / "crop" = トンボ（タグの並びの外側の余白だけに短い線） / "none"
function getCutGuideMode() {
  const v = cutGuideModeInput.value;
  return v === "crop" || v === "none" ? v : "dashed";
}
const stapleEnabledInput = document.getElementById("stapleEnabled");
const stapleMarginRow = document.getElementById("stapleMarginRow");
const stapleMarginInput = document.getElementById("stapleMargin");
const stapleAboveRow = document.getElementById("stapleAboveRow");
const stapleBelowRow = document.getElementById("stapleBelowRow");
const stapleAboveInput = document.getElementById("stapleAbove");
const stapleBelowInput = document.getElementById("stapleBelow");
const cardScaleInput = document.getElementById("cardScale");
const cardTrimInput = document.getElementById("cardTrim");
const detailedMarginInput = document.getElementById("detailedMargin");
const marginUniformRow = document.getElementById("marginUniformRow");
const marginTopRow = document.getElementById("marginTopRow");
const marginBottomRow = document.getElementById("marginBottomRow");
const marginLeftRow = document.getElementById("marginLeftRow");
const marginRightRow = document.getElementById("marginRightRow");
const marginUniformInput = document.getElementById("marginUniform");
const marginTopInput = document.getElementById("marginTop");
const marginBottomInput = document.getElementById("marginBottom");
const marginLeftInput = document.getElementById("marginLeft");
const marginRightInput = document.getElementById("marginRight");
const gapMmInput = document.getElementById("gapMm");
const footerEnabledInput = document.getElementById("footerEnabled");
const restoreSettingsRow = document.getElementById("restoreSettingsRow");
const restoreSettingsBtn = document.getElementById("restoreSettingsBtn");
const restoreSettingsWhen = document.getElementById("restoreSettingsWhen");
const presetsList = document.getElementById("presetsList");
const presetNameInput = document.getElementById("presetNameInput");
const savePresetBtn = document.getElementById("savePresetBtn");
const schematicPreview = document.getElementById("schematicPreview");
const cardsSectionEl = document.getElementById("cardsSection");
const cardsListEl = document.getElementById("cardsList");

let currentFileBytes = null;
let allCardsByPage = null; // detection result for the current file, cached so re-clicking "変換する" doesn't re-detect
let trimPreviewSource = null; // a real, uncropped raster of one detected card, shown in the schematic in place of the placeholder
let trimPreviewCardWpt = 0;
let trimPreviewCardHpt = 0;

// parseFloat(...) || fallback would wrongly replace a legitimate 0 with the
// fallback (0 is falsy), so check for a finite number instead.
function numOr(value, fallback) {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : fallback;
}

// ---- live schematic preview (illustrative sizing, not the loaded PDF's actual card size) ----
const SCHEM_PX_PER_MM = 3.6;
const SCHEM_CARD_W_MM = 42;
const SCHEM_CARD_H_MM = 25;

function schemPx(mm) {
  return mm * SCHEM_PX_PER_MM;
}

function schemTagHtml(tagWmm, tagHmm, leftMm, cardTopMm, stapleAreaMm, stapleCrossMm, cardWmm, cardHmm, cardImgSrc, showStaple, showCutGuide, skipLeftBorder) {
  // the staple flap is its own space above the card's regular top margin,
  // not the top margin itself - fold line at the flap's own edge, crosshair
  // at its configured (or centered) position within the flap
  const staple = showStaple
    ? `<div class="schem-fold" style="top:${schemPx(stapleAreaMm)}px;"></div>
       <div class="schem-cross" style="top:${schemPx(stapleCrossMm)}px;">⊕</div>`
    : "";
  const border = showCutGuide ? "1px dashed #b9b2a3" : "none";
  // when the two illustrated tags are touching (gap 0), the second one
  // skips its own left border - otherwise its left edge and the first
  // tag's right edge sit on the exact same line and visually double up,
  // same as the real cut guide used to before that got the same fix
  const borderStyle = skipLeftBorder
    ? `border-top:${border}; border-right:${border}; border-bottom:${border}; border-left:none;`
    : `border:${border};`;
  // once a real card is detected, show it (cropped by the current trim)
  // instead of the generic hatched placeholder
  const cardStyle = cardImgSrc
    ? `background-image:url(${cardImgSrc}); background-size:cover; background-position:center; background-repeat:no-repeat;`
    : "";
  return `
    <div class="schem-tag" style="width:${schemPx(tagWmm)}px;height:${schemPx(tagHmm)}px;${borderStyle}">
      ${staple}
      <div class="schem-card" style="left:${schemPx(leftMm)}px; top:${schemPx(cardTopMm)}px; width:${schemPx(cardWmm)}px; height:${schemPx(cardHmm)}px; ${cardStyle}"></div>
    </div>
  `;
}

// トンボ for the 2-tag illustration: short lines just outside the pair,
// on the extension of every cut line (never on the tags themselves)
function schemCropMarksHtml(tagWmm, tagHmm, gapMm) {
  const off = schemPx(2), len = schemPx(5);
  const w = schemPx(tagWmm), h = schemPx(tagHmm), g = schemPx(gapMm);
  const xs = [0, w, w + g, 2 * w + g].filter((x, i, a) => a.findIndex((y) => Math.abs(y - x) < 0.5) === i);
  const ys = [0, h];
  const parts = [];
  for (const x of xs) {
    parts.push(`<i class="schem-mark v" style="left:${x}px; top:${-off - len}px; height:${len}px;"></i>`);
    parts.push(`<i class="schem-mark v" style="left:${x}px; top:${h + off}px; height:${len}px;"></i>`);
  }
  for (const y of ys) {
    parts.push(`<i class="schem-mark h" style="top:${y}px; left:${-off - len}px; width:${len}px;"></i>`);
    parts.push(`<i class="schem-mark h" style="top:${y}px; left:${2 * w + g + off}px; width:${len}px;"></i>`);
  }
  // corner dots
  const dotXs = [0, w, w + g, 2 * w + g];
  for (const x of dotXs) for (const y of ys) parts.push(`<i class="schem-dot" style="left:${x}px; top:${y}px;"></i>`);
  return parts.join("");
}

// offscreen canvas used only to crop the real reference card at the current
// trim amount for the schematic preview below
const trimCropCanvas = document.createElement("canvas");
function cropTrimPreview(trimMm) {
  const trimPx = trimMm * MM * RENDER_SCALE;
  const sw = Math.max(1, trimPreviewSource.width - 2 * trimPx);
  const sh = Math.max(1, trimPreviewSource.height - 2 * trimPx);
  const sx = Math.min(trimPx, trimPreviewSource.width / 2);
  const sy = Math.min(trimPx, trimPreviewSource.height / 2);
  trimCropCanvas.width = sw;
  trimCropCanvas.height = sh;
  trimCropCanvas.getContext("2d").drawImage(trimPreviewSource, sx, sy, sw, sh, 0, 0, sw, sh);
  return trimCropCanvas.toDataURL("image/png");
}

// ---- margin model: one shared value (top=bottom=left=right) by default,
// or four independent values when "余白を上下左右で個別に設定する" is on.
// The staple flap (ホチキスの余白) is separate, additional space stacked
// above the regular top margin - not a substitute for it. ----
// トンボ: a short line on the extension of each cut line, kept CROP_OFFSET
// clear of the tags so nothing ever lands on a tag itself
const CROP_OFFSET = 2 * MM;
const CROP_LEN = 5 * MM;
const CROP_ZONE = CROP_OFFSET + CROP_LEN;
const CROP_DOT_R = 0.5 * MM; // corner dot (1mm across)
const CROP_MIN_LEN = 1.5 * MM; // shorter than this would just look like a speck - skip it
const CUT_GUIDE_MIN_MM = 1; // a guide with no room of its own sits on the card's edge and gets covered
const STAPLE_MIN_MM = 8; // needs enough room to fold and actually get a staple through

function getMargins() {
  if (detailedMarginInput.checked) {
    return {
      top: Math.max(0, numOr(marginTopInput.value, 3)),
      bottom: Math.max(0, numOr(marginBottomInput.value, 3)),
      left: Math.max(0, numOr(marginLeftInput.value, 3)),
      right: Math.max(0, numOr(marginRightInput.value, 3)),
    };
  }
  const v = Math.max(0, numOr(marginUniformInput.value, 3));
  return { top: v, bottom: v, left: v, right: v };
}

// { area: total flap height, cross: crosshair position from the flap's top }
function getStapleGeometry() {
  if (!stapleEnabledInput.checked) return { area: 0, cross: 0 };
  if (detailedMarginInput.checked) {
    const above = Math.max(0, numOr(stapleAboveInput.value, 8));
    const below = Math.max(0, numOr(stapleBelowInput.value, 7));
    return { area: above + below, cross: above };
  }
  const area = Math.max(STAPLE_MIN_MM, numOr(stapleMarginInput.value, 15));
  return { area, cross: area / 2 };
}

// keeps the min= on each margin stepper (and the actual value, snapped up
// visibly rather than silently substituted) in sync with what cut guide
// currently needs, so what's shown always matches what's used
function syncMarginRequirements() {
  // only the dashed frame sits on the tag edge; crop marks live outside the grid
  const min = getCutGuideMode() === "dashed" ? CUT_GUIDE_MIN_MM : 0;
  function apply(input) {
    input.min = String(min);
    if (numOr(input.value, 0) < min) input.value = min;
  }
  if (detailedMarginInput.checked) {
    apply(marginTopInput);
    apply(marginBottomInput);
    apply(marginLeftInput);
    apply(marginRightInput);
  } else {
    apply(marginUniformInput);
  }
}

// >=1; a scale below 100% isn't offered here since shrinking the card
// serves no real purpose and just wastes resolution
function getCardScale() {
  return Math.max(1, numOr(cardScaleInput.value, 100) / 100);
}

function renderSchematic() {
  const showStaple = stapleEnabledInput.checked;
  const cutGuideMode = getCutGuideMode();
  const showCutGuide = cutGuideMode === "dashed";
  syncMarginRequirements();
  const { top, bottom, left, right } = getMargins();
  const { area: stapleAreaMm, cross: stapleCrossMm } = getStapleGeometry();
  const gapMm = Math.max(0, numOr(gapMmInput.value, 0));
  const cardTrimMm = Math.max(0, numOr(cardTrimInput.value, 2));
  const cardScale = getCardScale();

  let cardWmm = SCHEM_CARD_W_MM;
  let cardHmm = SCHEM_CARD_H_MM;
  let cardImgSrc = null;
  if (trimPreviewSource) {
    cardWmm = Math.max(4, trimPreviewCardWpt / MM - 2 * cardTrimMm) * cardScale;
    cardHmm = Math.max(4, trimPreviewCardHpt / MM - 2 * cardTrimMm) * cardScale;
    cardImgSrc = cropTrimPreview(cardTrimMm);
  }

  const cardTopMm = stapleAreaMm + top;
  const tagWmm = left + cardWmm + right;
  const tagHmm = cardTopMm + cardHmm + bottom;
  const tag1 = schemTagHtml(tagWmm, tagHmm, left, cardTopMm, stapleAreaMm, stapleCrossMm, cardWmm, cardHmm, cardImgSrc, showStaple, showCutGuide, false);
  const tag2 = schemTagHtml(tagWmm, tagHmm, left, cardTopMm, stapleAreaMm, stapleCrossMm, cardWmm, cardHmm, cardImgSrc, showStaple, showCutGuide, gapMm === 0);
  const marks = cutGuideMode === "crop" ? schemCropMarksHtml(tagWmm, tagHmm, gapMm) : "";
  schematicPreview.classList.toggle("crop", cutGuideMode === "crop");
  schematicPreview.innerHTML = `<div class="schem-group">${tag1}<div class="schem-gap" style="width:${schemPx(gapMm)}px;"></div>${tag2}${marks}</div>`;
}

function adjustValue(input, step) {
  const min = parseFloat(input.min);
  const max = parseFloat(input.max);
  let next = numOr(input.value, 0) + step;
  if (!Number.isNaN(min)) next = Math.max(min, next);
  if (!Number.isNaN(max)) next = Math.min(max, next);
  input.value = next;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

// tap = one step; press and hold = repeat, so reaching the far end of a
// range doesn't take dozens of individual taps. Delegated on `document`
// (rather than attached per-button at load) so it also covers the
// per-card count steppers, which don't exist yet until a PDF is detected.
let repeatTimer = null;
function stopRepeat() {
  clearTimeout(repeatTimer);
  window.removeEventListener("pointerup", stopRepeat);
  window.removeEventListener("pointercancel", stopRepeat);
}
document.addEventListener("pointerdown", (e) => {
  const btn = e.target.closest(".step-btn");
  if (!btn) return;
  const input = document.getElementById(btn.dataset.target);
  const step = parseFloat(btn.dataset.step);
  e.preventDefault();
  adjustValue(input, step);
  window.addEventListener("pointerup", stopRepeat);
  window.addEventListener("pointercancel", stopRepeat);
  repeatTimer = setTimeout(function tick() {
    adjustValue(input, step);
    repeatTimer = setTimeout(tick, 90);
  }, 450);
});

// "詳細" links toggle an accordion-style explanation panel open/closed. The
// label text stays "詳細" either way (rather than swapping to "閉じる") so
// its width never changes and the row never re-wraps just from toggling.
document.addEventListener("click", (e) => {
  const link = e.target.closest(".detail-link");
  if (!link) return;
  const panel = document.getElementById(link.dataset.detail);
  if (!panel) return;
  const open = panel.classList.toggle("open");
  link.setAttribute("aria-expanded", String(open));
});

// the staple flap fields' visibility depends on BOTH whether staple is on
// and whether detailed mode is on, so it's recomputed from both handlers
function updateStapleRowVisibility() {
  const on = stapleEnabledInput.checked;
  const detailed = detailedMarginInput.checked;
  stapleMarginRow.hidden = !on || detailed;
  stapleAboveRow.hidden = !on || !detailed;
  stapleBelowRow.hidden = !on || !detailed;
}

cutGuideModeInput.addEventListener("change", renderSchematic);
stapleEnabledInput.addEventListener("change", () => {
  updateStapleRowVisibility();
  if (stapleEnabledInput.checked && numOr(stapleMarginInput.value, 0) < STAPLE_MIN_MM) {
    stapleMarginInput.value = STAPLE_MIN_MM;
  }
  renderSchematic();
});
stapleMarginInput.addEventListener("input", renderSchematic);
stapleAboveInput.addEventListener("input", renderSchematic);
stapleBelowInput.addEventListener("input", renderSchematic);
detailedMarginInput.addEventListener("change", () => {
  const detailed = detailedMarginInput.checked;
  marginUniformRow.hidden = detailed;
  marginTopRow.hidden = !detailed;
  marginBottomRow.hidden = !detailed;
  marginLeftRow.hidden = !detailed;
  marginRightRow.hidden = !detailed;
  if (detailed) {
    // seed the 4 fields from the shared value so switching modes doesn't
    // reset the margin the user already set up
    const v = marginUniformInput.value;
    marginTopInput.value = v;
    marginBottomInput.value = v;
    marginLeftInput.value = v;
    marginRightInput.value = v;
    // split the staple flap's single value into above/below, keeping the
    // same total height so the tag doesn't jump when switching modes
    const total = Math.max(0, numOr(stapleMarginInput.value, 15));
    const above = Math.round(total / 2);
    stapleAboveInput.value = above;
    stapleBelowInput.value = total - above;
  } else {
    // merge above/below back into the single value, same total
    const total = Math.max(0, numOr(stapleAboveInput.value, 8)) + Math.max(0, numOr(stapleBelowInput.value, 7));
    stapleMarginInput.value = total;
  }
  updateStapleRowVisibility();
  renderSchematic();
});
marginUniformInput.addEventListener("input", renderSchematic);
marginTopInput.addEventListener("input", renderSchematic);
marginBottomInput.addEventListener("input", renderSchematic);
marginLeftInput.addEventListener("input", renderSchematic);
marginRightInput.addEventListener("input", renderSchematic);
gapMmInput.addEventListener("input", renderSchematic);
cardTrimInput.addEventListener("input", renderSchematic);
cardScaleInput.addEventListener("input", renderSchematic);
renderSchematic();

// ---- settings memory: auto-saved to this browser on every change, but only
// applied back when the user explicitly presses "前回の設定を復元する" (not
// automatically on load), so opening the tool never silently overrides
// whatever's already on screen ----
const SETTINGS_STORAGE_KEY = "hacoichiTagTool.settings.v1";

function collectSettingsState() {
  return {
    cutGuideMode: getCutGuideMode(),
    // kept for older copies of the tool reading these settings
    cutGuideEnabled: getCutGuideMode() === "dashed",
    stapleEnabled: stapleEnabledInput.checked,
    detailedMargin: detailedMarginInput.checked,
    stapleMargin: stapleMarginInput.value,
    stapleAbove: stapleAboveInput.value,
    stapleBelow: stapleBelowInput.value,
    marginUniform: marginUniformInput.value,
    marginTop: marginTopInput.value,
    marginBottom: marginBottomInput.value,
    marginLeft: marginLeftInput.value,
    marginRight: marginRightInput.value,
    gapMm: gapMmInput.value,
    cardScale: cardScaleInput.value,
    cardTrim: cardTrimInput.value,
    footerEnabled: footerEnabledInput.checked,
  };
}

function applySettingsState(values) {
  if (!values) return;
  // settings saved before トンボ existed only have the on/off flag
  cutGuideModeInput.value = ["dashed", "crop", "none"].includes(values.cutGuideMode)
    ? values.cutGuideMode
    : (values.cutGuideEnabled ? "dashed" : "none");
  stapleEnabledInput.checked = !!values.stapleEnabled;
  detailedMarginInput.checked = !!values.detailedMargin;
  // settings saved before this option existed have no footerEnabled field -
  // treat that as "on", matching the checkbox's own default, rather than
  // silently switching existing users' output off
  footerEnabledInput.checked = values.footerEnabled !== false;
  if (values.stapleMargin != null) stapleMarginInput.value = values.stapleMargin;
  if (values.stapleAbove != null) stapleAboveInput.value = values.stapleAbove;
  if (values.stapleBelow != null) stapleBelowInput.value = values.stapleBelow;
  if (values.marginUniform != null) marginUniformInput.value = values.marginUniform;
  if (values.marginTop != null) marginTopInput.value = values.marginTop;
  if (values.marginBottom != null) marginBottomInput.value = values.marginBottom;
  if (values.marginLeft != null) marginLeftInput.value = values.marginLeft;
  if (values.marginRight != null) marginRightInput.value = values.marginRight;
  if (values.gapMm != null) gapMmInput.value = values.gapMm;
  if (values.cardScale != null) cardScaleInput.value = values.cardScale;
  if (values.cardTrim != null) cardTrimInput.value = values.cardTrim;

  // re-sync everything the individual change handlers above would normally
  // update, since applying a saved state bypasses those handlers
  const detailed = detailedMarginInput.checked;
  marginUniformRow.hidden = detailed;
  marginTopRow.hidden = !detailed;
  marginBottomRow.hidden = !detailed;
  marginLeftRow.hidden = !detailed;
  marginRightRow.hidden = !detailed;
  updateStapleRowVisibility();
  syncMarginRequirements();
  renderSchematic();
}

function saveSettingsToStorage() {
  try {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ savedAt: new Date().toISOString(), values: collectSettingsState() })
    );
  } catch (err) {
    // saving is a convenience, not required - private browsing, disabled
    // storage, or a full quota should never block the actual conversion
  }
}

function loadSavedSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    return null;
  }
}

function refreshRestoreButton() {
  const saved = loadSavedSettings();
  if (!saved || !saved.values) {
    restoreSettingsRow.hidden = true;
    return;
  }
  const d = new Date(saved.savedAt);
  const pad = (n) => String(n).padStart(2, "0");
  restoreSettingsWhen.textContent = Number.isNaN(d.getTime())
    ? "前回"
    : `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}時点`;
  restoreSettingsRow.hidden = false;
}

restoreSettingsBtn.addEventListener("click", () => {
  const saved = loadSavedSettings();
  if (saved && saved.values) applySettingsState(saved.values);
});

// delegated on the whole options section so every current (and future)
// setting field is covered without wiring each input individually
optionsEl.addEventListener("input", saveSettingsToStorage);
optionsEl.addEventListener("change", saveSettingsToStorage);

refreshRestoreButton();

// ---- named presets: unlike the single auto-saved "last used" slot above,
// these are only added or removed when the user explicitly asks - so
// nothing the user wants to keep ever gets silently rotated out ----
const PRESETS_STORAGE_KEY = "hacoichiTagTool.presets.v1";
const PRESETS_MAX = 10;

function loadPresets() {
  try {
    const raw = localStorage.getItem(PRESETS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

function savePresetsList(presets) {
  try {
    localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(presets));
  } catch (err) {
    // best-effort, same as the auto-save memory above
  }
}

function formatPresetDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function renderPresetsList() {
  const presets = loadPresets();
  presetsList.hidden = presets.length === 0;
  presetsList.innerHTML = presets.map((p) => `
    <li class="preset-item" data-id="${escapeHtml(p.id)}">
      <div class="preset-info">
        <div class="preset-name">${escapeHtml(p.name)}</div>
        <div class="preset-date">${formatPresetDate(p.savedAt)}</div>
      </div>
      <div class="preset-actions">
        <button type="button" class="secondary-btn preset-apply-btn" data-id="${escapeHtml(p.id)}">適用</button>
        <button type="button" class="preset-delete-btn" data-id="${escapeHtml(p.id)}">削除</button>
      </div>
    </li>
  `).join("");
}

savePresetBtn.addEventListener("click", () => {
  const presets = loadPresets();
  if (presets.length >= PRESETS_MAX) {
    setProcessStatus(`保存できる設定は最大${PRESETS_MAX}件までです。先に不要なものを削除してください。`, "error");
    return;
  }
  const now = new Date();
  const typedName = presetNameInput.value.trim();
  presets.push({
    id: `${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`,
    name: typedName || formatPresetDate(now.toISOString()),
    savedAt: now.toISOString(),
    values: collectSettingsState(),
  });
  savePresetsList(presets);
  presetNameInput.value = "";
  renderPresetsList();
});

presetsList.addEventListener("click", (e) => {
  const applyBtn = e.target.closest(".preset-apply-btn");
  if (applyBtn) {
    const preset = loadPresets().find((p) => p.id === applyBtn.dataset.id);
    if (preset) applySettingsState(preset.values);
    return;
  }
  const deleteBtn = e.target.closest(".preset-delete-btn");
  if (deleteBtn) {
    const preset = loadPresets().find((p) => p.id === deleteBtn.dataset.id);
    if (preset && !confirm(`「${preset.name}」を削除しますか？`)) return;
    savePresetsList(loadPresets().filter((p) => p.id !== deleteBtn.dataset.id));
    renderPresetsList();
  }
});

renderPresetsList();

// upload/detection messages go next to the dropzone; conversion messages go
// next to the "変換する" button - each near the control that triggered it,
// so an error doesn't end up out of view above a long cards/settings list
function setStatus(msg, kind) {
  setStatusOn(statusEl, msg, kind);
}
function setProcessStatus(msg, kind) {
  setStatusOn(processStatusEl, msg, kind);
}
function setStatusOn(el, msg, kind) {
  el.hidden = false;
  el.textContent = msg;
  el.className = "status" + (kind ? " " + kind : "");
}

dropzone.addEventListener("click", () => fileInput.click());
dropzone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropzone.classList.add("drag-over");
});
dropzone.addEventListener("dragleave", () => dropzone.classList.remove("drag-over"));
dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropzone.classList.remove("drag-over");
  if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener("change", (e) => {
  if (e.target.files.length) handleFile(e.target.files[0]);
});

async function handleFile(file) {
  if (file.type !== "application/pdf") {
    setStatus("PDFファイルを選んでください。", "error");
    return;
  }
  currentFileBytes = new Uint8Array(await file.arrayBuffer());
  allCardsByPage = null;
  trimPreviewSource = null;
  trimPreviewCardWpt = 0;
  trimPreviewCardHpt = 0;
  cardsSectionEl.hidden = true;
  optionsEl.hidden = true;
  previewArea.hidden = true;
  processStatusEl.hidden = true;
  setStatus(`「${file.name}」を読み込みました。カードを検出しています…`, null);

  try {
    allCardsByPage = await detectCards();
    renderCardsList();
    renderSchematic();
    cardsSectionEl.hidden = false;
    optionsEl.hidden = false;
    const totalCards = allCardsByPage.reduce((s, p) => s + p.cards.length, 0);
    setStatus(`${totalCards}件のタグを検出しました。枚数と設定を確認して「変換する」を押してください。`, "ok");
  } catch (err) {
    console.error(err);
    setStatus("エラーが発生しました：" + err.message, "error");
  }
}

// render each source page to a canvas, detect card boxes, and crop a
// thumbnail per card so the "枚数" list can show what each one actually is
// ハコイチの管理画面をそのままPDF出力すると、商品カードとは無関係な
// 「ログアウト」「困ったときは」リンクや、ブラウザの印刷機能が自動で付け足すフッター
// （書き出し元のURLやページ番号）がページに含まれることがある。1ページに
// カードが1枚しかない場合、幅のグループ分けが同率（1件ずつ）になり、タイ
// ブレークで「より横幅が広い方」が優先されるため、ページ全幅近くまで伸びる
// 横長のURL行が本物のカードより優先されて誤検出されてしまう。画像だけでは
// 文字の内容を判別できないため、テキストレイヤーから位置を特定してピクセル
// 検出の対象から除外する。
// 「❓ 困ったときは」はフォントの都合で「❓」「困」「ったときは」のように
// 細切れのテキストで入っていることがある。空白をはさまずに続く同じ行の
// テキストを1つの語としてつなげ、語全体が「困ったときは」のときだけ対象に
// する（商品名に「困ったとき」が含まれていても、カードごと消さないため）。
function findHelpLinkItems(items) {
  const found = new Set();
  let word = [];
  const flush = () => {
    const text = word.map((it) => it.str).join("").replace(/\s/g, "").replace(/^[❓?？]/, "");
    if (text === "困ったときは") word.forEach((it) => found.add(it));
    word = [];
  };
  for (const item of items) {
    if (!(item.str || "").trim()) { flush(); continue; }
    if (word.length && Math.abs(word[0].transform[5] - item.transform[5]) >= 1) flush();
    word.push(item);
    if (item.hasEOL) flush();
  }
  flush();
  return found;
}

async function getExcludedTextRects(page, viewport) {
  const textContent = await page.getTextContent();
  const rects = [];
  const helpItems = findHelpLinkItems(textContent.items);
  for (const item of textContent.items) {
    const str = (item.str || "").trim();
    if (!str) continue;
    const isNoise =
      str.includes("ログアウト") ||
      helpItems.has(item) || // 管理画面右上の「❓ 困ったときは」リンク
      /^https?:\/\//i.test(str) || // ブラウザの印刷フッターに入るURL
      /^\d+\s*\/\s*\d+$/.test(str); // 同じフッターのページ番号（例: 1/1）
    if (!isNoise) continue;
    // item.transform's (e, f) is the run's origin in PDF page space, and
    // item.width/height are already in that same page-space scale (not a
    // local glyph space to be re-scaled), so the run's box is simply the
    // rectangle from that origin out by width/height.
    const ex = item.transform[4], ey = item.transform[5];
    const corners = [
      [ex, ey],
      [ex + item.width, ey],
      [ex, ey + item.height],
      [ex + item.width, ey + item.height],
    ].map(([px, py]) => [
      viewport.transform[0] * px + viewport.transform[2] * py + viewport.transform[4],
      viewport.transform[1] * px + viewport.transform[3] * py + viewport.transform[5],
    ]);
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    rects.push({ minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) });
  }
  return rects;
}

async function detectCards() {
  const loadingTask = pdfjsLib.getDocument({ data: currentFileBytes.slice(), ...PDFJS_DOC_OPTIONS });
  const doc = await loadingTask.promise;

  const result = [];
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page = await doc.getPage(pageNum);
    const viewport = page.getViewport({ scale: RENDER_SCALE });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    await page.render({ canvasContext: ctx, viewport }).promise;

    setStatus(`${pageNum}ページ目のカードを検出しています…`, null);
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const excludeRects = await getExcludedTextRects(page, viewport);
    const boxesPx = detectCardBoxes(imgData, canvas.width, canvas.height, excludeRects);
    if (boxesPx.length === 0) {
      throw new Error(
        `${pageNum}ページ目で商品カードを検出できませんでした。フォーマットが対応していない可能性があります。`
      );
    }
    const pageHeightPt = viewport.height / RENDER_SCALE;
    const THUMB_W = 160;
    const sortedBoxes = boxesPx.sort((a, b) => a.minY - b.minY || a.minX - b.minX);
    const cardsPt = sortedBoxes.map((b) => {
      const wPx = b.maxX - b.minX, hPx = b.maxY - b.minY;
      const thumbCanvas = document.createElement("canvas");
      thumbCanvas.width = THUMB_W;
      thumbCanvas.height = Math.round((hPx / wPx) * THUMB_W);
      thumbCanvas
        .getContext("2d")
        .drawImage(canvas, b.minX, b.minY, wPx, hPx, 0, 0, thumbCanvas.width, thumbCanvas.height);
      return {
        x0: b.minX / RENDER_SCALE,
        x1: b.maxX / RENDER_SCALE,
        top: b.minY / RENDER_SCALE,
        bottom: b.maxY / RENDER_SCALE,
        thumbUrl: thumbCanvas.toDataURL("image/png"),
      };
    });
    if (!trimPreviewSource) {
      // keep a real, full-resolution, uncropped copy of one card so
      // "カードのふちを削る" can show the actual crop instead of a mock-up
      const b = sortedBoxes[0];
      const src = document.createElement("canvas");
      src.width = b.maxX - b.minX;
      src.height = b.maxY - b.minY;
      src.getContext("2d").drawImage(canvas, b.minX, b.minY, src.width, src.height, 0, 0, src.width, src.height);
      trimPreviewSource = src;
      trimPreviewCardWpt = src.width / RENDER_SCALE;
      trimPreviewCardHpt = src.height / RENDER_SCALE;
    }
    result.push({ pageIndex: pageNum - 1, pageHeightPt, cards: cardsPt });
  }
  return result;
}


// ---- お会計票（合計の紙）----
// イベント出店で、売れた商品のタグをホチキスでまとめるときの「最後の1枚」。
// 小計・値引き・合計・お預かり・おつりを手で書き込む欄と、領収書として
// 使えるよう宛名・但し書き・受領文・店名を入れる。日本語はpdf-libだけでは
// 描けないので、設定フッターと同じくcanvasで画像にしてから貼る。
// 幅はタグ（カード部分）と同じ。高さは項目が入るぶんだけタグのマス単位で
// 確保する（余白を大きく取っている場合は1マスで済むこともある）。
const RECEIPT_STORAGE_KEY = "hacoichi-tag-tool:receipt";
const RECEIPT_HEIGHT_RATIO = 1.55; // 書き込み欄が窮屈にならない、カード幅に対する高さの目安
const RECEIPT_RENDER_SCALE = 4; // 約300dpi
const receiptCountInput = document.getElementById("receiptCount");
const receiptShopInput = document.getElementById("receiptShop");
const receiptDateInput = document.getElementById("receiptDate");
const receiptThumb = document.getElementById("receiptThumb");

function getReceiptCount() {
  return Math.max(0, Math.round(numOr(receiptCountInput.value, 0)));
}

function loadReceiptFields() {
  try {
    const v = JSON.parse(localStorage.getItem(RECEIPT_STORAGE_KEY) || "{}");
    if (typeof v.shop === "string") receiptShopInput.value = v.shop;
    if (typeof v.date === "string") receiptDateInput.value = v.date;
  } catch (e) { /* 保存できない環境でも動くように無視 */ }
}
function saveReceiptFields() {
  try {
    localStorage.setItem(RECEIPT_STORAGE_KEY, JSON.stringify({
      shop: receiptShopInput.value, date: receiptDateInput.value,
    }));
  } catch (e) { /* 無視 */ }
}

// draws the slip into a w x h box (in the ctx's own units)
function drawReceipt(ctx, w, h, shop, date) {
  const pad = w * 0.07;
  const innerW = w - 2 * pad;
  const rows = [
    { t: "title" }, { t: "date" }, { t: "atena" }, { t: "space" },
    { t: "amt", label: "小計" }, { t: "amt", label: "値引き", minus: true }, { t: "amt", label: "合計", bold: true },
    { t: "space" },
    { t: "amt", label: "お預かり" }, { t: "amt", label: "おつり" },
    { t: "space" },
    { t: "tadashi" }, { t: "juryo" }, { t: "shop" },
  ];
  const units = rows.reduce((s, r) => s + (r.t === "space" ? 0.35 : 1), 0);
  const L = (h - 2 * pad) / units;
  const f = Math.min(L * 0.62, w * 0.078);
  const font = (size, bold) => `${bold ? "bold " : ""}${size}px sans-serif`;
  const black = "#222";
  const lineColor = "#555";
  const lw = Math.max(0.4, w * 0.004);

  ctx.save();
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  // frame, in the same light gray as a ハコイチ card's border
  const r = w * 0.04, inset = lw;
  ctx.strokeStyle = "#9a9a9a";
  ctx.lineWidth = lw * 1.2;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(inset, inset, w - 2 * inset, h - 2 * inset, r);
  else ctx.rect(inset, inset, w - 2 * inset, h - 2 * inset);
  ctx.stroke();

  ctx.fillStyle = black;
  ctx.textBaseline = "alphabetic";
  const underline = (x1, x2, y, double) => {
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = lw;
    ctx.beginPath(); ctx.moveTo(x1, y); ctx.lineTo(x2, y); ctx.stroke();
    if (double) { ctx.beginPath(); ctx.moveTo(x1, y + lw * 2.5); ctx.lineTo(x2, y + lw * 2.5); ctx.stroke(); }
  };

  // the label column is as wide as the widest amount label
  ctx.font = font(f, true);
  const labelW = Math.max(...rows.filter((x) => x.t === "amt").map((x) => ctx.measureText(x.label).width)) + f * 0.5;
  ctx.font = font(f, false);
  const yenW = ctx.measureText("円").width;

  let y = pad;
  for (const row of rows) {
    if (row.t === "space") { y += L * 0.35; continue; }
    const base = y + L * 0.72; // baseline within this row
    ctx.textAlign = "left";
    if (row.t === "title") {
      ctx.font = font(f * 1.08, true);
      ctx.fillText("お会計票・領収書", pad, base);
    } else if (row.t === "date") {
      ctx.font = font(f * 0.92, false);
      ctx.textAlign = "right";
      ctx.fillText(date && date.trim() ? date.trim() : "年　　 月　　 日", w - pad, base);
    } else if (row.t === "atena") {
      ctx.font = font(f, false);
      const samaW = ctx.measureText("様").width;
      ctx.textAlign = "right";
      ctx.fillText("様", w - pad, base);
      underline(pad, w - pad - samaW - f * 0.3, base + lw * 2);
    } else if (row.t === "amt") {
      ctx.font = font(f, !!row.bold);
      ctx.fillText(row.label, pad, base);
      ctx.font = font(f, false);
      ctx.textAlign = "right";
      ctx.fillText("円", w - pad, base);
      const x1 = pad + labelW, x2 = w - pad - yenW - f * 0.2;
      if (row.minus) { ctx.textAlign = "left"; ctx.fillText("−", x1, base); }
      underline(x1, x2, base + lw * 2, !!row.bold);
    } else if (row.t === "tadashi") {
      ctx.font = font(f * 0.92, false);
      ctx.fillText("但し　お品代として", pad, base);
    } else if (row.t === "juryo") {
      let size = f * 0.85;
      ctx.font = font(size, false);
      const text = "上記正に受領いたしました";
      const tw = ctx.measureText(text).width;
      if (tw > innerW) { size *= innerW / tw; ctx.font = font(size, false); }
      ctx.fillText(text, pad, base);
    } else if (row.t === "shop") {
      ctx.textAlign = "right";
      if (shop && shop.trim()) {
        let size = f * 1.05;
        ctx.font = font(size, true);
        const tw = ctx.measureText(shop.trim()).width;
        if (tw > innerW) { size *= innerW / tw; ctx.font = font(size, true); }
        ctx.fillText(shop.trim(), w - pad, base);
      } else {
        underline(pad + innerW * 0.35, w - pad, base + lw * 2);
      }
    }
    y += L;
  }
  ctx.restore();
}

function renderReceiptCanvas(wPt, hPt) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(wPt * RECEIPT_RENDER_SCALE);
  canvas.height = Math.ceil(hPt * RECEIPT_RENDER_SCALE);
  const ctx = canvas.getContext("2d");
  ctx.scale(RECEIPT_RENDER_SCALE, RECEIPT_RENDER_SCALE);
  drawReceipt(ctx, wPt, hPt, receiptShopInput.value, receiptDateInput.value);
  return canvas;
}

function renderReceiptThumb() {
  if (!receiptThumb) return;
  const W = 160;
  const H = Math.round(W * RECEIPT_HEIGHT_RATIO);
  const k = 2; // crisp on high-density screens
  receiptThumb.width = W * k;
  receiptThumb.height = H * k;
  const ctx = receiptThumb.getContext("2d");
  ctx.setTransform(k, 0, 0, k, 0, 0);
  drawReceipt(ctx, W, H, receiptShopInput.value, receiptDateInput.value);
}

loadReceiptFields();
renderReceiptThumb();
receiptShopInput.addEventListener("input", () => { saveReceiptFields(); renderReceiptThumb(); });
receiptDateInput.addEventListener("input", () => { saveReceiptFields(); renderReceiptThumb(); });

function renderCardsList() {
  let idx = 0;
  const items = [];
  for (const page of allCardsByPage) {
    for (const c of page.cards) {
      c.countInputId = `cardCount${idx}`;
      items.push(`
        <div class="card-item">
          <img class="card-thumb" src="${c.thumbUrl}" alt="検出したタグ ${idx + 1}">
          <span class="stepper">
            <button type="button" class="step-btn" data-target="${c.countInputId}" data-step="-1" aria-label="1枚減らす">－</button>
            <input type="number" id="${c.countInputId}" value="1" min="0" max="50" step="1">
            <button type="button" class="step-btn" data-target="${c.countInputId}" data-step="1" aria-label="1枚増やす">＋</button>
            <span class="unit">枚</span>
          </span>
        </div>
      `);
      idx++;
    }
  }
  cardsListEl.innerHTML = items.join("");
}


// ---- settings summary footer printed on every output page, so a sheet
// pulled out later still says what it was made with. Rendered via canvas
// (not pdf-lib's own text drawing) so it can show Japanese labels using
// whatever font the browser already has installed, without bundling or
// embedding a Japanese font file just for this ----
const FOOTER_FONT_PT = 7;
const FOOTER_LINE_GAP_PT = FOOTER_FONT_PT * 1.6;
const FOOTER_SIDE_MARGIN_PT = 10 * MM;
const FOOTER_RENDER_SCALE = 4; // oversample so the printed text stays crisp

function formatNowForFooter() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function wrapFooterItems(ctx, items, maxWidthPt, sep) {
  const lines = [];
  let line = "";
  for (const item of items) {
    const candidate = line ? line + sep + item : item;
    if (line && ctx.measureText(candidate).width > maxWidthPt) {
      lines.push(line);
      line = item;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

// builds the small raster image placed in the page's bottom margin; returns
// the canvas plus its height in PDF points (needed before layout, to reserve
// room for it) - canvas units below are treated 1:1 as PDF points, the same
// convention RENDER_SCALE already uses for the card-detection canvas
function renderFooterImage(items, pageWidthPt) {
  const sep = "　　";
  const maxWidthPt = pageWidthPt - 2 * FOOTER_SIDE_MARGIN_PT;
  const measureCtx = document.createElement("canvas").getContext("2d");
  measureCtx.font = `${FOOTER_FONT_PT}px sans-serif`;
  const lines = wrapFooterItems(measureCtx, items, maxWidthPt, sep);

  const heightPt = lines.length * FOOTER_LINE_GAP_PT;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(pageWidthPt * FOOTER_RENDER_SCALE);
  canvas.height = Math.ceil(heightPt * FOOTER_RENDER_SCALE);
  const ctx = canvas.getContext("2d");
  ctx.scale(FOOTER_RENDER_SCALE, FOOTER_RENDER_SCALE);
  ctx.font = `${FOOTER_FONT_PT}px sans-serif`;
  ctx.fillStyle = "#4a4a4a";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  lines.forEach((line, i) => {
    ctx.fillText(line, pageWidthPt / 2, i * FOOTER_LINE_GAP_PT + (FOOTER_LINE_GAP_PT - FOOTER_FONT_PT) / 2);
  });

  return { canvas, heightPt };
}

function canvasToPngBytes(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) { reject(new Error("設定情報の画像化に失敗しました。")); return; }
      resolve(new Uint8Array(await blob.arrayBuffer()));
    }, "image/png");
  });
}

processBtn.addEventListener("click", () => {
  if (!currentFileBytes || !allCardsByPage) return;
  process().catch((err) => {
    console.error(err);
    processBtn.disabled = false;
    setProcessStatus("エラーが発生しました：" + err.message, "error");
  });
});

// draws the トンボ for one output page holding `count` tags (the last page
// may be only partly filled). Every cut line - each tag's left/right and
// top/bottom edge, shared when gap is 0 - gets a short mark just outside
// the grid: above row 0 and below each column's lowest tag for vertical
// lines, left of column 0 and right of each row's last tag for horizontal
// ones. Marks shrink to the room actually available and are skipped when
// there's too little, so they never run off the printable area or into
// the footer text.
function drawCropMarks(page, o) {
  const { rects, page_w, page_h, page_margin_x, page_margin_y, min_page_margin, bottomLimit, rgb } = o;
  if (!rects.length) return;
  const color = rgb(0.65, 0.65, 0.65); // light, same gray as the staple mark
  const thickness = 0.5;
  const line = (x1, y1, x2, y2) => page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, color, thickness });
  const lenFor = (room) => {
    const len = Math.min(CROP_LEN, room - CROP_OFFSET);
    return len >= CROP_MIN_LEN ? len : 0;
  };
  const same = (a, b) => Math.abs(a - b) < 0.01;
  const gridTop = page_h - page_margin_y; // PDF y of row 0's top edge
  // PDF-space boxes
  const boxes = rects.map((r) => ({ left: r.ox, right: r.ox + r.w, top: page_h - r.oyTop, bottom: page_h - r.oyTop - r.h }));

  // vertical cut lines: a mark above the grid, and one below the lowest
  // tag/slip that has an edge on that line
  const xs = [];
  for (const b of boxes) for (const x of [b.left, b.right]) if (!xs.some((v) => same(v, x))) xs.push(x);
  for (const x of xs) {
    const upLen = lenFor(page_h - min_page_margin - gridTop);
    if (upLen) line(x, gridTop + CROP_OFFSET, x, gridTop + CROP_OFFSET + upLen);
    const bottom = Math.min(...boxes.filter((b) => same(b.left, x) || same(b.right, x)).map((b) => b.bottom));
    const downLen = lenFor(bottom - bottomLimit);
    if (downLen) line(x, bottom - CROP_OFFSET, x, bottom - CROP_OFFSET - downLen);
  }

  // horizontal cut lines: a mark left of the grid, and one right of the
  // rightmost tag/slip that has an edge on that line
  const ys = [];
  for (const b of boxes) for (const y of [b.top, b.bottom]) if (!ys.some((v) => same(v, y))) ys.push(y);
  for (const y of ys) {
    const leftLen = lenFor(page_margin_x - min_page_margin);
    if (leftLen) line(page_margin_x - CROP_OFFSET, y, page_margin_x - CROP_OFFSET - leftLen, y);
    const right = Math.max(...boxes.filter((b) => same(b.top, y) || same(b.bottom, y)).map((b) => b.right));
    const rightLen = lenFor(page_w - min_page_margin - right);
    if (rightLen) line(right + CROP_OFFSET, y, right + CROP_OFFSET + rightLen, y);
  }

  // a small dot on every tag corner: once the sheet is cut into strips the
  // outer marks only survive on the end strips, so these let every strip
  // still show where its next cut goes. Centered on the corner, so cutting
  // through it leaves just a tiny quarter-dot on each tag's corner, well
  // clear of the card itself
  const seenDots = [];
  for (const b of boxes) {
    for (const x of [b.left, b.right]) {
      for (const y of [b.top, b.bottom]) {
        if (seenDots.some((d) => same(d.x, x) && same(d.y, y))) continue;
        seenDots.push({ x, y });
        page.drawCircle({ x, y, size: CROP_DOT_R, color });
      }
    }
  }
}

async function process() {
  processBtn.disabled = true;
  setProcessStatus("タグPDFを作成しています…", null);

  const cutGuideMode = getCutGuideMode();
  const showCutGuide = cutGuideMode === "dashed";
  const stapleEnabled = stapleEnabledInput.checked;
  syncMarginRequirements();
  const { top: topMm, bottom: bottomMm, left: leftMm, right: rightMm } = getMargins();
  const { area: stapleAreaMm, cross: stapleCrossMm } = getStapleGeometry();
  const cardTrimMm = Math.max(0, numOr(cardTrimInput.value, 2));
  const cardScale = getCardScale();
  const gapMm = numOr(gapMmInput.value, 0);

  const totalCards = allCardsByPage.reduce(
    (s, p) => s + p.cards.reduce((s2, c) => s2 + Math.max(0, Math.round(numOr(document.getElementById(c.countInputId).value, 1))), 0),
    0
  );
  const receiptCount = getReceiptCount();
  if (totalCards === 0 && receiptCount === 0) {
    throw new Error("少なくとも1つのタグ（またはお会計票）の枚数を1枚以上にしてください。");
  }

  const { PDFDocument, rgb } = window.PDFLib;
  const srcDoc = await PDFDocument.load(currentFileBytes);
  const srcPages = srcDoc.getPages();

  const outDoc = await PDFDocument.create();

  const staple_area = stapleAreaMm * MM; // additional space above top_margin, only when staple is on
  const top_margin = topMm * MM;
  const bottom_margin = bottomMm * MM;
  const left_margin = leftMm * MM;
  const right_margin = rightMm * MM;
  const card_top_offset = staple_area + top_margin; // from tag top to card top
  const gap = gapMm * MM;
  const trim = cardTrimMm * MM; // shaves the source card's own border off by cropping it out of the embed
  const min_page_margin = 3 * MM; // printer-safe minimum, not a fixed layout margin
  const page_w = 595.0, page_h = 842.0; // A4

  // build the settings-summary footer image now (before the grid math below,
  // since its height has to be reserved as extra bottom margin) - unless the
  // user turned it off, in which case no extra space is reserved at all
  const footerEnabled = footerEnabledInput.checked;
  let footerImage = null;
  let footer_h = 0;
  let min_page_margin_bottom = min_page_margin;
  if (footerEnabled) {
    const footerItems = [
      `変換日時: ${formatNowForFooter()}`,
      `用紙: A4`,
      detailedMarginInput.checked
        ? `余白(上/下/左/右): ${topMm}/${bottomMm}/${leftMm}/${rightMm}mm`
        : `カードまわりの余白: ${topMm}mm`,
      `タグ間のすき間: ${gapMm}mm`,
      `カードの拡大率: ${Math.round(cardScale * 100)}%`,
      `カードのふちを削る: ${cardTrimMm}mm`,
      !stapleEnabled
        ? `ホチキスの目印: なし`
        : detailedMarginInput.checked
          ? `ホチキスの目印: あり(上${Math.max(0, numOr(stapleAboveInput.value, 8))}mm/下${Math.max(0, numOr(stapleBelowInput.value, 7))}mm)`
          : `ホチキスの目印: あり(${stapleAreaMm}mm)`,
      `カットガイド: ${{ dashed: "点線", crop: "トンボ", none: "なし" }[cutGuideMode]}`,
    ];
    const footerRender = renderFooterImage(footerItems, page_w);
    const footerPngBytes = await canvasToPngBytes(footerRender.canvas);
    footerImage = await outDoc.embedPng(footerPngBytes);
    footer_h = footerRender.heightPt;
    const footer_gap = 3 * MM; // space between the tag grid and the footer text
    min_page_margin_bottom = min_page_margin + footer_h + footer_gap;
  }

  // cards are usually a consistent size, but height can vary slightly row
  // to row depending on content (e.g. a longer category line), so size the
  // tag grid from the largest card rather than assuming uniform size; each
  // card is still drawn at its own true size below, so nothing gets
  // stretched or squished to fit
  const allCards = allCardsByPage.flatMap((p) => p.cards);
  const maxCardW = Math.max(...allCards.map((c) => Math.max(1, c.x1 - c.x0 - 2 * trim) * cardScale));
  const maxCardH = Math.max(...allCards.map((c) => Math.max(1, c.bottom - c.top - 2 * trim) * cardScale));
  const tag_w = left_margin + maxCardW + right_margin;
  const tag_h = card_top_offset + maxCardH + bottom_margin;

  // fit as many columns/rows as actually fit within a minimal margin, then
  // center the resulting grid so leftover space is spread evenly around it
  // instead of being dumped as one big unused strip on the right/bottom
  const fitGrid = (mx, mTop, mBottom) => ({
    cols: Math.max(1, Math.floor((page_w - 2 * mx + gap) / (tag_w + gap))),
    rows: Math.max(1, Math.floor((page_h - mTop - mBottom + gap) / (tag_h + gap))),
  });
  // トンボ need room of their own outside the grid. Reserve it only when that
  // doesn't cost a single column or row - fitting as many tags as before
  // comes first, and the marks just get shorter (or skipped) to fit instead
  let reserveTop = min_page_margin, reserveBottom = min_page_margin_bottom;
  let { cols, rows } = fitGrid(min_page_margin, reserveTop, reserveBottom);
  if (cutGuideMode === "crop") {
    const roomy = fitGrid(min_page_margin + CROP_ZONE, min_page_margin + CROP_ZONE, min_page_margin_bottom + CROP_ZONE);
    if (roomy.cols >= cols && roomy.rows >= rows) {
      reserveTop = min_page_margin + CROP_ZONE;
      reserveBottom = min_page_margin_bottom + CROP_ZONE;
    }
  }
  const grid_w = cols * tag_w + (cols - 1) * gap;
  const grid_h = rows * tag_h + (rows - 1) * gap;
  const page_margin_x = (page_w - grid_w) / 2;
  const leftover_y = Math.max(0, page_h - grid_h - reserveTop - reserveBottom);
  const page_margin_y = reserveTop + leftover_y / 2;

  // build the list of things to place first: every requested copy of each
  // card (span 1 cell), then the お会計票 (span as many cells down as its
  // write-in rows need). Placement is first-fit, row by row, on a per-page
  // grid of cells, so a taller slip simply takes the next spot where it fits.
  const items = [];
  for (const pageInfo of allCardsByPage) {
    const srcPage = srcPages[pageInfo.pageIndex];
    const pageHeight = pageInfo.pageHeightPt;
    for (const c of pageInfo.cards) {
      const count = Math.max(0, Math.round(numOr(document.getElementById(c.countInputId).value, 1)));
      if (count === 0) continue;

      // crop the trim amount off each edge before embedding, so the source
      // card's own border (baked into its vector artwork) is cropped away
      // rather than just covered up
      const cropX0 = c.x0 + trim, cropX1 = c.x1 - trim;
      const cropTop = c.top + trim, cropBottom = c.bottom - trim;
      // the embed's source crop box stays at its real (unscaled) size -
      // only how large it's drawn on the output page is scaled up
      const card_w = Math.max(1, cropX1 - cropX0) * cardScale;
      const card_h = Math.max(1, cropBottom - cropTop) * cardScale;
      // embedding is the same regardless of how many times this card repeats
      const embedded = await outDoc.embedPage(srcPage, {
        left: cropX0, right: cropX1,
        top: pageHeight - cropTop, bottom: pageHeight - cropBottom,
      });
      for (let n = 0; n < count; n++) {
        items.push({
          span: 1,
          draw: (page, destX, destYTopOffset) => {
            page.drawPage(embedded, { x: destX, y: page_h - (destYTopOffset + card_h), width: card_w, height: card_h });
          },
        });
      }
    }
  }
  if (receiptCount > 0) {
    const needH = maxCardW * RECEIPT_HEIGHT_RATIO;
    const span = Math.min(rows, Math.max(1, Math.ceil((card_top_offset + needH + bottom_margin + gap) / (tag_h + gap))));
    const slipW = maxCardW;
    const slipH = span * tag_h + (span - 1) * gap - card_top_offset - bottom_margin;
    const slipPng = await outDoc.embedPng(await canvasToPngBytes(renderReceiptCanvas(slipW, slipH)));
    for (let n = 0; n < receiptCount; n++) {
      items.push({
        span,
        draw: (page, destX, destYTopOffset) => {
          page.drawImage(slipPng, { x: destX, y: page_h - (destYTopOffset + slipH), width: slipW, height: slipH });
        },
      });
    }
  }

  const placedPages = []; // { page, occ: boolean[rows][cols], rects: [] }
  const newPlacedPage = () => {
    const pp = {
      page: outDoc.addPage([page_w, page_h]),
      occ: Array.from({ length: rows }, () => new Array(cols).fill(false)),
      rects: [],
    };
    placedPages.push(pp);
    return pp;
  };
  const findSlot = (pp, span) => {
    for (let r = 0; r + span <= rows; r++) {
      for (let c = 0; c < cols; c++) {
        let free = true;
        for (let k = 0; k < span; k++) if (pp.occ[r + k][c]) { free = false; break; }
        if (free) return { r, c };
      }
    }
    return null;
  };

  let pageCursor = 0; // never go back to earlier pages, so output order follows the input order
  for (const item of items) {
    let pp = null, slot = null;
    for (let i = pageCursor; i < placedPages.length; i++) {
      slot = findSlot(placedPages[i], item.span);
      if (slot) { pp = placedPages[i]; pageCursor = i; break; }
    }
    if (!pp) {
      pp = newPlacedPage();
      pageCursor = placedPages.length - 1;
      slot = findSlot(pp, item.span);
    }
    for (let k = 0; k < item.span; k++) pp.occ[slot.r + k][slot.c] = true;
    const ox = page_margin_x + slot.c * (tag_w + gap);
    const oyTop = page_margin_y + slot.r * (tag_h + gap);
    const h = item.span * tag_h + (item.span - 1) * gap;
    pp.rects.push({ ox, oyTop, w: tag_w, h, r: slot.r, c: slot.c, span: item.span });

    item.draw(pp.page, ox + left_margin, oyTop + card_top_offset);

    if (stapleEnabled) {
      // the fold line sits at the bottom edge of the staple flap - the
      // flap gets folded back behind the tag along this line, so it's
      // above the card's own top margin, not on the card itself. Still
      // drawn after the card image in case top_margin is 0 and the two
      // coincide.
      const foldYBottom = page_h - (oyTop + staple_area);
      pp.page.drawLine({
        start: { x: ox + 2, y: foldYBottom }, end: { x: ox + tag_w - 2, y: foldYBottom },
        color: rgb(0.7, 0.7, 0.7), thickness: 0.5, dashArray: [1, 2],
      });
      // crosshair sits at its configured position within the staple
      // flap (centered in simple mode, or the exact 上/下 split in
      // detailed mode)
      const cx = ox + tag_w / 2;
      const cyBottom = page_h - (oyTop + stapleCrossMm * MM);
      const rr = 4.5;
      pp.page.drawEllipse({ x: cx, y: cyBottom, xScale: rr, yScale: rr, borderColor: rgb(0.65, 0.65, 0.65), borderWidth: 0.5 });
      pp.page.drawLine({ start: { x: cx - rr - 2, y: cyBottom }, end: { x: cx + rr + 2, y: cyBottom }, color: rgb(0.65, 0.65, 0.65), thickness: 0.5 });
      pp.page.drawLine({ start: { x: cx, y: cyBottom - rr - 2 }, end: { x: cx, y: cyBottom + rr + 2 }, color: rgb(0.65, 0.65, 0.65), thickness: 0.5 });
    }
  }

  if (showCutGuide) {
    // dashed frame around every placed tag/slip. When tags touch (gap 0) two
    // neighbors share an edge; drawing it from both sides would just stack
    // two dash patterns on the same line, so split every edge into one-cell
    // pieces and draw each piece only once.
    const guideColor = rgb(0.65, 0.65, 0.65);
    const guideWidth = 0.7;
    const dashArray = [4, 2.5];
    for (const pp of placedPages) {
      const seen = new Set();
      const seg = (x1, y1, x2, y2) => {
        const key = [x1, y1, x2, y2].map((v) => v.toFixed(2)).join(",");
        if (seen.has(key)) return;
        seen.add(key);
        pp.page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, color: guideColor, thickness: guideWidth, dashArray });
      };
      for (const rc of pp.rects) {
        const left = rc.ox, right = rc.ox + rc.w;
        const top = page_h - rc.oyTop, bottom = top - rc.h;
        seg(left, top, right, top);
        seg(left, bottom, right, bottom);
        if (gap === 0) {
          for (let k = 0; k < rc.span; k++) {
            const t = top - k * tag_h, b = t - tag_h;
            seg(left, b, left, t);
            seg(right, b, right, t);
          }
        } else {
          seg(left, bottom, left, top);
          seg(right, bottom, right, top);
        }
      }
    }
  }

  if (cutGuideMode === "crop") {
    // the lowest point a bottom mark may reach: above the footer text when
    // it's printed, otherwise the printer-safe margin
    const bottomLimit = footerEnabled ? min_page_margin + footer_h + 1 * MM : min_page_margin;
    for (const pp of placedPages) {
      drawCropMarks(pp.page, {
        rects: pp.rects, page_w, page_h,
        page_margin_x, page_margin_y, min_page_margin, bottomLimit, rgb,
      });
    }
  }

  // stamp the settings summary onto every page produced, not just the first
  if (footerEnabled) {
    for (const p of outDoc.getPages()) {
      p.drawImage(footerImage, { x: 0, y: min_page_margin, width: page_w, height: footer_h });
    }
  }

  const outBytes = await outDoc.save();
  const blob = new Blob([outBytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  downloadLink.href = url;
  downloadLink.hidden = false;

  await renderPreview(outBytes);
  await preparePrintPages(outBytes);

  setProcessStatus(receiptCount > 0 ? `完成しました！${totalCards}件のタグと${receiptCount}枚のお会計票を作成しました。` : `完成しました！${totalCards}件のタグを作成しました。`, "ok");
  processBtn.disabled = false;
}

// 「このまま印刷する」用に、完成したPDFを高解像度の画像にして印刷専用の
// エリアに並べておく。PDFそのものをスマホのブラウザから印刷に回すのは
// 不安定（AndroidのChromeはPDFを表示できずダウンロードになる等）なので、
// ハコイチの管理画面と同じく「ページを印刷する」方式にする。押した瞬間に
// 印刷画面を開けるよう、画像は変換の時点で作っておく。
const PRINT_DPI = 300;
const printUrls = [];
async function preparePrintPages(pdfBytes) {
  printBtn.hidden = true;
  printNote.hidden = true;
  printUrls.forEach((u) => URL.revokeObjectURL(u));
  printUrls.length = 0;
  printArea.innerHTML = "";

  const doc = await pdfjsLib.getDocument({ data: pdfBytes.slice(), ...PDFJS_DOC_OPTIONS }).promise;
  let pageSizeMm = null;
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page = await doc.getPage(pageNum);
    const base = page.getViewport({ scale: 1 }); // 1 = 1pt
    const wMm = (base.width * 25.4) / 72, hMm = (base.height * 25.4) / 72;
    if (!pageSizeMm) pageSizeMm = { w: wMm, h: hMm };
    const viewport = page.getViewport({ scale: PRINT_DPI / 72 });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
    canvas.width = canvas.height = 0; // free the big canvas right away (iPhone has a tight limit)
    const url = URL.createObjectURL(blob);
    printUrls.push(url);

    const sheet = document.createElement("div");
    sheet.className = "print-sheet";
    sheet.style.width = `${wMm}mm`;
    sheet.style.height = `${hMm}mm`;
    const img = document.createElement("img");
    img.src = url;
    img.alt = "";
    sheet.appendChild(img);
    printArea.appendChild(sheet);
    await img.decode().catch(() => {});
  }

  // the printed sheet must come out at exactly 100% so the mm-based staple
  // marks and cut guides stay true, so pin the paper size and zero margins
  let pageStyle = document.getElementById("printPageStyle");
  if (!pageStyle) {
    pageStyle = document.createElement("style");
    pageStyle.id = "printPageStyle";
    document.head.appendChild(pageStyle);
  }
  pageStyle.textContent = `@page { size: ${pageSizeMm.w.toFixed(2)}mm ${pageSizeMm.h.toFixed(2)}mm; margin: 0; }`;

  printBtn.hidden = false;
  printNote.hidden = false;
}

printBtn.addEventListener("click", () => {
  window.print();
});

async function renderPreview(pdfBytes) {
  const loadingTask = pdfjsLib.getDocument({ data: pdfBytes.slice(), ...PDFJS_DOC_OPTIONS });
  const doc = await loadingTask.promise;
  previewPagesEl.innerHTML = "";
  // show every output page, not just the first - otherwise a multi-page
  // result looks like only one sheet was produced until you download it
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page = await doc.getPage(pageNum);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement("canvas");
    canvas.className = "preview-page-canvas";
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;

    const wrapper = document.createElement("div");
    if (doc.numPages > 1) {
      const label = document.createElement("p");
      label.className = "preview-page-label";
      label.textContent = `${pageNum} / ${doc.numPages} ページ目`;
      wrapper.appendChild(label);
    }
    wrapper.appendChild(canvas);
    previewPagesEl.appendChild(wrapper);
  }
  previewArea.hidden = false;
}

// ---- card detection: binarize -> dilate -> connected components -> pick repeating box size ----
function detectCardBoxes(imgData, width, height, excludeRects) {
  const { data } = imgData;
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const idx = (rowOff + x) << 2;
      const r = data[idx], g = data[idx + 1], b = data[idx + 2], a = data[idx + 3];
      mask[rowOff + x] = a > 10 && (r < 245 || g < 245 || b < 245) ? 1 : 0;
    }
  }

  const R = 10; // px, merges nearby glyphs/lines while keeping distinct cards separate
  const dil = dilateVert(dilateHoriz(mask, width, height, R), width, height, R);

  const labels = new Int32Array(width * height).fill(-1);
  const boxes = [];
  const stackX = new Int32Array(width * height);
  const stackY = new Int32Array(width * height);
  let nextLabel = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (dil[idx] !== 1 || labels[idx] !== -1) continue;
      let sp = 0;
      stackX[sp] = x; stackY[sp] = y; sp++;
      labels[idx] = nextLabel;
      let minX = x, maxX = x, minY = y, maxY = y, area = 0;
      while (sp > 0) {
        sp--;
        const cx = stackX[sp], cy = stackY[sp];
        area++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        if (cx > 0) { const n = cy * width + (cx - 1); if (dil[n] === 1 && labels[n] === -1) { labels[n] = nextLabel; stackX[sp] = cx - 1; stackY[sp] = cy; sp++; } }
        if (cx < width - 1) { const n = cy * width + (cx + 1); if (dil[n] === 1 && labels[n] === -1) { labels[n] = nextLabel; stackX[sp] = cx + 1; stackY[sp] = cy; sp++; } }
        if (cy > 0) { const n = (cy - 1) * width + cx; if (dil[n] === 1 && labels[n] === -1) { labels[n] = nextLabel; stackX[sp] = cx; stackY[sp] = cy - 1; sp++; } }
        if (cy < height - 1) { const n = (cy + 1) * width + cx; if (dil[n] === 1 && labels[n] === -1) { labels[n] = nextLabel; stackX[sp] = cx; stackY[sp] = cy + 1; sp++; } }
      }
      boxes.push({ minX, minY, maxX, maxY, area });
      nextLabel++;
    }
  }

  // Drop any blob that covers known non-card text (e.g. a "ログアウト" link
  // or the browser print footer's URL/page-number, baked into the exported
  // page): whether that text ends up as its own tight blob, or as part of a
  // larger bordered "button" blob around it,
  // the blob's bounds will contain the text's own center point either way.
  const excluded = (excludeRects || []).length
    ? boxes.filter((b) => {
        return (excludeRects || []).some((r) => {
          const cx = (r.minX + r.maxX) / 2, cy = (r.minY + r.maxY) / 2;
          return cx >= b.minX && cx <= b.maxX && cy >= b.minY && cy <= b.maxY;
        });
      })
    : [];
  const boxesFiltered = excluded.length ? boxes.filter((b) => !excluded.includes(b)) : boxes;

  const minArea = (30 * RENDER_SCALE) * (30 * RENDER_SCALE);
  const big = boxesFiltered.filter((b) => b.area > minArea);
  if (big.length === 0) return [];

  // Group by rounded WIDTH, not height: this format lays cards out in fixed-
  // width columns, so a card's width stays the same across every row even
  // when a row's height varies with content (a longer category line, an
  // extra note, etc). Grouping by height would split rows with different
  // content into separate groups, at risk of losing a row entirely - or, for
  // a lone leftover card in a partial last row, losing just that one card -
  // whenever the "most common group" heuristic below picks another row's
  // height. Width doesn't have that problem, so a single group is normally
  // enough to capture every real card regardless of row/column count.
  const buckets = {};
  for (const b of big) {
    const w = b.maxX - b.minX;
    const key = Math.round(w / 15) * 15;
    (buckets[key] = buckets[key] || []).push(b);
  }
  let bestKey = null, bestCount = 0;
  for (const k in buckets) {
    const cnt = buckets[k].length;
    if (cnt > bestCount || (cnt === bestCount && bestKey !== null && Number(k) > Number(bestKey))) {
      bestCount = cnt; bestKey = k;
    }
  }
  if (bestCount < 1) return [];

  // Still keep any other group with 2+ members as a safety net, in case
  // width isn't perfectly uniform (rendering jitter, or a format where it
  // legitimately varies) - same reasoning as above, just belt-and-braces.
  const candidates = [];
  for (const k in buckets) {
    if (buckets[k].length >= 2 || k === bestKey) candidates.push(...buckets[k]);
  }

  // Each card's outer border and its denser inner content (barcode + text)
  // can end up as two separate connected components landing in two
  // different (both legitimately repeating) buckets, double-counting the
  // same physical card. Keep only the outermost box of any such overlap.
  const boxArea = (b) => (b.maxX - b.minX) * (b.maxY - b.minY);
  const containedFraction = (inner, outer) => {
    const ix0 = Math.max(inner.minX, outer.minX);
    const iy0 = Math.max(inner.minY, outer.minY);
    const ix1 = Math.min(inner.maxX, outer.maxX);
    const iy1 = Math.min(inner.maxY, outer.maxY);
    if (ix1 <= ix0 || iy1 <= iy0) return 0;
    return ((ix1 - ix0) * (iy1 - iy0)) / boxArea(inner);
  };
  const byAreaDesc = candidates.slice().sort((a, b) => boxArea(b) - boxArea(a));
  const kept = [];
  for (const b of byAreaDesc) {
    if (!kept.some((k) => containedFraction(b, k) > 0.8)) kept.push(b);
  }
  return kept;
}

function dilateHoriz(src, w, h, r) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const off = y * w;
    let count = 0;
    for (let x = 0; x < w; x++) {
      const addIdx = x + r, remIdx = x - r - 1;
      if (addIdx < w && src[off + addIdx]) count++;
      if (remIdx >= 0 && src[off + remIdx]) count--;
      out[off + x] = count > 0 ? 1 : 0;
    }
  }
  return out;
}
function dilateVert(src, w, h, r) {
  const out = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    let count = 0;
    for (let y = 0; y < h; y++) {
      const addIdx = y + r, remIdx = y - r - 1;
      if (addIdx < h && src[addIdx * w + x]) count++;
      if (remIdx >= 0 && src[remIdx * w + x]) count--;
      out[y * w + x] = count > 0 ? 1 : 0;
    }
  }
  return out;
}
