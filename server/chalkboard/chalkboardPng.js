import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { prepareChalkboardExportFonts } from './chalkboardExportFonts.js';
import { renderChalkboardInk } from "./chalkboardInk.js";
import { STRIP_WIDTH } from "./chalkboardViews.js";
import { CHALKBOARD_WORLD } from "../../src/features/chalkboard/chalkboardModel.js";

const PUBLIC_DIR = fileURLToPath(new URL("../../public/", import.meta.url));

export async function renderChalkboardPng(snapshot, filename, onStripRendered) {
  prepareChalkboardExportFonts();
  const board = createCanvas(CHALKBOARD_WORLD.width, CHALKBOARD_WORLD.height);
  const context = board.getContext("2d");
  context.fillStyle = "#263c2c";
  context.fillRect(0, 0, board.width, board.height);
  const surface = await loadImage(path.join(PUBLIC_DIR, "chalkboard/surface/patinee-v2.webp"));
  const panelWidth = surface.width * board.height / surface.height;
  for (let x = 0; x < board.width; x += panelWidth) context.drawImage(surface, x, 0, panelWidth, board.height);
  for (let left = 0; left < board.width; left += STRIP_WIDTH) {
    const width = Math.min(STRIP_WIDTH, board.width - left);
    const groups = snapshot.interventions.filter(({ bounds }) => bounds.maxX >= left && bounds.minX <= left + width)
      .map(entry => entry.elements);
    if (!groups.length) continue;
    context.drawImage(renderChalkboardInk(left, width, groups), left, 0);
    onStripRendered?.();
  }
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(`${filename}.tmp`, await board.encode("png"));
  await rename(`${filename}.tmp`, filename);
  return { filename, width: board.width, height: board.height };
}
