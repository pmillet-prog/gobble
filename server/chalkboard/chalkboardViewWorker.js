import { parentPort } from "node:worker_threads";
import { prepareChalkboardExportFonts } from "./chalkboardExportFonts.js";
import { renderChalkboardInk } from "./chalkboardInk.js";

prepareChalkboardExportFonts();
parentPort.on("message", async ({ left, width, groups }) => {
  try {
    const strip = renderChalkboardInk(left, width, groups);
    parentPort.postMessage(await strip.encode("webp", 92));
  } catch {
    parentPort.postMessage(null);
  }
});
