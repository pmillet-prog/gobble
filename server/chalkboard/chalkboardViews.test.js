import test from "node:test";
import assert from "node:assert/strict";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { createPersistentChalkboard } from "./chalkboardRuntime.js";
import { renderChalkboardInk } from "./chalkboardInk.js";
import { drawChalkStroke } from "../../src/features/chalkboard/chalkboardPaint.js";

const stroke = (color, x = 20) => ({
  type: "stroke", seed: 32, color, size: 12, points: [{ x, y: 80 }, { x: x + 120, y: 80 }],
});

test("cached strips respect ownership, masks, deletion, undo and weekly resets", async () => {
  let time = Date.parse("2026-12-10T12:00Z");
  const service = await createPersistentChalkboard({ now: () => time, repository: {
    load: async () => null, save: async () => {}, close: async () => {},
  } });
  try {
    const me = { userId: 7 }, other = { userId: 8 };
    const add = (element, author) => service.addIntervention("free", { elements: [element] }, author);
    const view = async () => service.views.describe(await service.getSnapshot("free", me));
    const red = await add(stroke("#ff0000"), other);
    const blue = await add(stroke("#0000ff"), me);
    await add(stroke("#ffffff", 1400), other);
    const before = await view();
    assert.equal(before.strips.length, 2);
    assert.equal(before.interventions[0].elements, undefined);
    assert.deepEqual(before.interventions.map(entry => entry.canErase), [false, true, false]);
    const erase = id => service.addIntervention("free", { weekId: before.weekId,
      elements: [{ type: "erase", size: 60, targetIds: [id], points: [{ x: 80, y: 80 }] }] }, me);
    assert.equal((await erase(red.intervention.id)).error, "erasure_forbidden");
    assert.equal((await erase(blue.intervention.id)).ok, true);
    const after = await view();
    assert.equal(await service.views.read(before.strips[0].token), null);
    assert.equal(before.strips[1].token, after.strips[1].token);
    const bytes = await service.views.read(after.strips[0].token);
    assert.ok(bytes?.length);
    assert.equal(bytes, await service.views.read(after.strips[0].token));
    const ctx = createCanvas(200, 150).getContext("2d");
    ctx.drawImage(await loadImage(bytes), 0, 0);
    const pixel = x => ctx.getImageData(x, 80, 1, 1).data;
    assert.ok(pixel(80)[0] > 200 && pixel(80)[2] < 30, "erasing blue exposes red");
    assert.ok(pixel(30)[2] > pixel(30)[0], "blue remains outside the mask");
    assert.equal(pixel(180)[3], 0);
    await service.deleteIntervention(blue.intervention.id, me);
    const deleted = await view();
    assert.notEqual(deleted.strips[0].token, after.strips[0].token);
    await service.undoLastDeletion("free", me);
    assert.notEqual((await view()).strips[0].token, deleted.strips[0].token);
    time += 7 * 86400000;
    assert.deepEqual((await view()).strips, []);
    assert.equal(await service.views.read(after.strips[1].token), null);
  } finally { await service.close(); }
});

test("fast server ink follows the original grain on both sides of a strip boundary", () => {
  const element = stroke("#ffffff", 960);
  const reference = createCanvas(1150, 150).getContext("2d");
  drawChalkStroke(reference, element);
  const actual = createCanvas(1150, 150).getContext("2d");
  for (const x of [0, 1024]) actual.drawImage(renderChalkboardInk(x, 1024, [[element]]), x, 0);
  const alpha = ctx => ctx.getImageData(940, 55, 180, 50).data;
  const a = alpha(actual), b = alpha(reference);
  let error = 0, ink = 0;
  for (let i = 3; i < a.length; i += 4) {
    error += Math.abs(a[i] - b[i]);
    ink += b[i];
  }
  assert.ok(error / ink < .12, `relative alpha error: ${error / ink}`);
});
