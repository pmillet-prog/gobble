import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { createRunDirectory } from "../tests/helpers/createRunDirectory.js";
import { createChalkboardViews } from "../chalkboard/chalkboardViews.js";
import { createChalkboardExports, runChalkboardExportWorker } from "../chalkboard/chalkboardExports.js";
import { drawChalkStroke } from "../../src/features/chalkboard/chalkboardPaint.js";
import { createCanvas } from "@napi-rs/canvas";
import { renderChalkboardInk } from "../chalkboard/chalkboardInk.js";

function fixture(count) {
  const interventions = Array.from({ length: count }, (_, i) => {
    const left = (i % 23) * 1024;
    const elements = Array.from({ length: 100 }, (_, j) => ({
      id: String(j), type: "stroke", seed: i * 100 + j, size: 11, color: "#f4f0df",
      points: Array.from({ length: 50 }, (_, p) => ({
        x: left + 35 + j % 10 * 90 + p * 2, p: .5,
        y: Math.round(10 * (50 + Math.floor(j / 10) * 90 + 12 * (i % 3) + Math.sin(p * .17) * 22)) / 10,
      })),
    }));
    return { id: String(i), z: i + 1, elements, bounds: { minX: left + 10, maxX: left + 970, minY: 0, maxY: 980 } };
  });
  return { weekId: "2026-12-07", revision: count, interventions };
}

const { directory, cleanup } = await createRunDirectory("chalkboard-views");
const views = createChalkboardViews();
try {
  const sample = fixture(1).interventions[0].elements;
  const ctx = createCanvas(1024, 1000).getContext("2d");
  let start = performance.now();
  for (const element of sample) drawChalkStroke(ctx, element);
  ctx.getImageData(0, 0, 1024, 1000);
  const canvasMs = performance.now() - start;
  start = performance.now();
  renderChalkboardInk(0, 1024, [sample]).getContext("2d").getImageData(0, 0, 1024, 1000);
  console.log({ canvasMs, pixelMs: performance.now() - start });
  for (const count of [51, 96]) {
    const snapshot = fixture(count);
    const json = JSON.stringify(snapshot);
    const job = { id: "weekly-benchmark-" + count, snapshot: json, attempts: 68, error: "export_timeout" };
    const events = [];
    const exporter = createChalkboardExports({
      service: { getSnapshot: async () => {}, repository: {
        nextExport: async () => job,
        setPng: async (id, filename) => { assert.ok((await stat(filename)).size > 0); events.push("saved"); },
        markSent: async () => events.push("sent"),
        markFailed: async (id, now, attempts, error) => assert.fail(error),
      } },
      directory, mailEnabled: () => true, configured: () => true,
      runWorker: data => data.action === "render" ? runChalkboardExportWorker(data) : events.push("mock-delivery"),
    });
    start = performance.now();
    await exporter.tick();
    await exporter.stop();
    assert.deepEqual(events, ["saved", "mock-delivery", "sent"]);
    console.log({ points: count * 5000, bytes: json.length, pngMs: performance.now() - start });
    if (count === 96) {
      start = performance.now();
      views.update(snapshot);
      const description = views.describe(snapshot);
      const read = () => Promise.all(description.strips.slice(0, 2).map(strip => views.read(strip.token)));
      const images = await read();
      const coldMs = performance.now() - start;
      start = performance.now();
      await read();
      console.log({ coldMs, cachedMs: performance.now() - start, metadataBytes: JSON.stringify(description).length,
        firstTwoStripsBytes: images[0].length + images[1].length });
    }
  }
} finally {
  await views.close();
  await cleanup();
}
