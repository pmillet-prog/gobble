import { createCanvas } from "@napi-rs/canvas";
import { drawChalkElement, drawChalkStroke } from "../../src/features/chalkboard/chalkboardPaint.js";
import { boundsIntersect, getElementBounds, CHALKBOARD_WORLD } from "../../src/features/chalkboard/chalkboardModel.js";
import { CHALKBOARD_EXPORT_FONT_FALLBACK } from "./chalkboardExportFonts.js";

// Server renderers work at one pixel per world unit. Blend a run of chalk
// directly into RGBA pixels instead of issuing a native path per grain.
class ChalkPixels {
  constructor(context, width, height) {
    this.image = context.getImageData(0, 0, width, height);
    this.data = this.image.data;
    this.width = width;
    this.height = height;
  }

  color({ r, g, b }) {
    this.r = r;
    this.g = g;
    this.b = b;
  }

  blend(x, y, alpha) {
    const data = this.data;
    const i = (y * this.width + x) * 4;
    const out = alpha + (1 - alpha) * data[i + 3] / 255;
    const weight = alpha / out;
    data[i] += (this.r - data[i]) * weight;
    data[i + 1] += (this.g - data[i + 1]) * weight;
    data[i + 2] += (this.b - data[i + 2]) * weight;
    data[i + 3] = out * 255;
  }

  dot(cx, cy, radius, alpha) {
    const endX = Math.min(this.width, Math.ceil(cx + radius));
    const endY = Math.min(this.height, Math.ceil(cy + radius));
    for (let y = Math.max(0, Math.floor(cy - radius)); y < endY; y++) {
      const dy = y + .5 - cy;
      for (let x = Math.max(0, Math.floor(cx - radius)); x < endX; x++) {
        const dx = x + .5 - cx;
        const coverage = radius + .5 - Math.sqrt(dx * dx + dy * dy);
        if (coverage > 0) this.blend(x, y, alpha * Math.min(1, coverage, radius * 2));
      }
    }
  }

  segment(cx, cy, dx, dy, radius) {
    const lengthSq = dx * dx + dy * dy;
    const endX = Math.min(this.width, Math.ceil(cx + Math.max(0, dx) + radius));
    const endY = Math.min(this.height, Math.ceil(cy + Math.max(0, dy) + radius));
    const startX = Math.max(0, Math.floor(cx + Math.min(0, dx) - radius));
    const startY = Math.max(0, Math.floor(cy + Math.min(0, dy) - radius));
    for (let y = startY; y < endY; y++) {
      for (let x = startX; x < endX; x++) {
        const u = x + .5 - cx, v = y + .5 - cy;
        const t = Math.max(0, Math.min(1, (u * dx + v * dy) / lengthSq));
        const coverage = radius + .5 - Math.sqrt((u - dx * t) ** 2 + (v - dy * t) ** 2);
        if (coverage > 0) this.blend(x, y, .30 * Math.min(1, coverage));
      }
    }
  }
}

export function renderChalkboardInk(left, width, groups) {
  const height = CHALKBOARD_WORLD.height;
  const bounds = { minX: left, minY: 0, maxX: left + width, maxY: height };
  const strip = createCanvas(width, height);
  const output = strip.getContext("2d");
  let layer, pixels;
  function flush(context) {
    if (pixels) context.putImageData(pixels.image, 0, 0);
    pixels = null;
  }
  for (const elements of groups) {
    // Isolate each masked contribution before compositing it in z-order.
    const masked = elements.some(element => element.type === "erase");
    if (masked) {
      flush(output);
      layer ??= createCanvas(width, height);
    }
    const target = masked ? layer.getContext("2d") : output;
    if (masked) target.clearRect(0, 0, width, height);
    for (const element of elements) {
      if (!boundsIntersect(bounds, getElementBounds(element))) continue;
      if (element.type === "stroke") {
        pixels ??= new ChalkPixels(target, width, height);
        drawChalkStroke(null, element, left, 0, bounds, 1, pixels);
      } else {
        flush(target);
        drawChalkElement(target, element, left, 0, bounds, 1, CHALKBOARD_EXPORT_FONT_FALLBACK);
      }
    }
    if (masked) {
      flush(target);
      output.drawImage(layer, 0, 0);
    }
  }
  flush(output);
  return strip;
}
