import { CHALKBOARD_WORLD } from "./chalkboardRules.js";

export const DEFAULT_CHALKBOARD_TEXT_COLOR = "#f5f2e8";

export function normalizeChalkboardTextColor(value) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
    ? value.toLowerCase() : DEFAULT_CHALKBOARD_TEXT_COLOR;
}

export function normalizeChalkboardLineBreaks(text, value) {
  if (!Array.isArray(value) || value.length >= text.length) return [];
  let start = 0;
  for (const end of value) {
    if (!Number.isInteger(end) || end <= start || end >= text.length ||
      !text.slice(start, end).trim() ||
      /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) return [];
    start = end;
  }
  return text.slice(start).trim() ? [...value] : [];
}

// Store offsets into the unchanged message: automatic breaks do not consume
// its 280-character allowance, even when a long word has to be split.
export function getChalkboardTextLines(element) {
  const text = String(element.text || "");
  let start = 0;
  return [...(element.lineBreaks || []), text.length].map(end => {
    const line = text.slice(start, end).trim();
    start = end;
    return line;
  });
}

export function getChalkboardLineHeight(element) {
  return Number(element?.fontSize || 64) * 1.32;
}

export function getChalkboardTextHeight(element) {
  return getChalkboardLineHeight(element) * ((element?.lineBreaks?.length || 0) + 1);
}

// Include the chalk fringe, even at the board edge. Project the whole
// paragraph onto the board axes, not just the unrotated first line.
const TEXT_MARGIN = 12;

function textExtents(element) {
  const cos = Math.abs(Math.cos(element.angle));
  const sin = Math.abs(Math.sin(element.angle));
  const height = getChalkboardTextHeight(element);
  return {
    x: (element.width * cos + height * sin) / 2,
    y: (element.width * sin + height * cos) / 2,
  };
}

export function getChalkboardTextBounds(element) {
  const { x, y } = textExtents(element);
  const dx = x * element.scale + TEXT_MARGIN;
  const dy = y * element.scale + TEXT_MARGIN;
  return { minX: element.cx - dx, maxX: element.cx + dx, minY: element.cy - dy, maxY: element.cy + dy };
}

export function chalkboardTextFits(element) {
  const bounds = getChalkboardTextBounds(element);
  return bounds.minX >= 0 && bounds.minY >= 0 &&
    bounds.maxX <= CHALKBOARD_WORLD.width && bounds.maxY <= CHALKBOARD_WORLD.height;
}

export function fitChalkboardText(element) {
  const { width, height } = CHALKBOARD_WORLD;
  const { x, y } = textExtents(element);
  const maxScale = Math.min((width / 2 - TEXT_MARGIN) / x, (height / 2 - TEXT_MARGIN) / y);
  // Round inwards at the precision used for storage. If even the minimum
  // scale is too large, keep an editable draft centred on the overflowing axis.
  const scale = Math.max(.3, Math.min(element.scale, Math.floor(maxScale * 1000) / 1000));
  const place = (center, extent, size) => {
    const inset = Math.min(size / 2, Math.ceil((extent * scale + TEXT_MARGIN) * 10) / 10);
    return Math.max(inset, Math.min(size - inset, Math.round(center * 10) / 10));
  };
  return { ...element, scale, cx: place(element.cx, x, width), cy: place(element.cy, y, height) };
}
