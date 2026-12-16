import { randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import { CHALKBOARD_WORLD } from "../../src/features/chalkboard/chalkboardModel.js";

export const STRIP_WIDTH = 1024;

// Keep only the current board's compressed strips. One background worker warms
// changed areas after commit, prioritising any strip a reader is waiting for.
export function createChalkboardViews() {
  let strips = new Map(), worker, active, idle, watchdog, revision, weekId;
  const pending = new Set();

  function stop() {
    clearTimeout(idle);
    clearTimeout(watchdog);
    const retired = worker;
    worker = null;
    return retired?.terminate();
  }

  function complete(bytes) {
    clearTimeout(watchdog);
    if (!bytes) active.retryAt = Date.now() + 60_000;
    active.resolve(bytes ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null);
    active = null;
    pump();
  }

  function fail() {
    stop();
    if (active) pending.add(active);
    active = null;
    for (const strip of pending) {
      strip.retryAt = Date.now() + 60_000;
      strip.resolve(null);
    }
    pending.clear();
  }

  function pump() {
    if (active) return;
    clearTimeout(idle);
    if (!pending.size) {
      if (worker) idle = setTimeout(stop, 30_000).unref();
      return;
    }
    active = [...pending].find(strip => strip.requested) || pending.values().next().value;
    pending.delete(active);
    try {
      if (!worker) {
        const current = new Worker(new URL("./chalkboardViewWorker.js", import.meta.url));
        worker = current;
        current.on("message", bytes => { if (worker === current) complete(bytes); });
        current.on("error", () => { if (worker === current) fail(); });
        current.on("exit", () => { if (worker === current) fail(); });
      }
      const { left, width, groups } = active;
      watchdog = setTimeout(fail, 30_000).unref();
      worker.postMessage({ left, width, groups });
    } catch { fail(); }
  }

  function update(snapshot) {
    if (snapshot.weekId === weekId && snapshot.revision === revision) return;
    const next = new Map();
    for (let left = 0; left < CHALKBOARD_WORLD.width; left += STRIP_WIDTH) {
      const width = Math.min(STRIP_WIDTH, CHALKBOARD_WORLD.width - left);
      const groups = snapshot.interventions
        .filter(({ bounds }) => bounds.maxX >= left && bounds.minX <= left + width)
        .map(entry => entry.elements);
      if (!groups.length) continue;
      // Stored elements are immutable. Masks replace only the affected arrays.
      const previous = strips.get(left);
      if (weekId === snapshot.weekId && previous?.groups.length === groups.length &&
          groups.every((group, i) => previous.groups[i] === group)) {
        next.set(left, previous);
        continue;
      }
      const strip = { left, width, groups, token: randomUUID() };
      enqueue(strip);
      next.set(left, strip);
    }
    for (const strip of strips.values()) {
      if (next.get(strip.left) === strip) continue;
      pending.delete(strip);
      strip.resolve(null);
    }
    strips = next;
    revision = snapshot.revision;
    weekId = snapshot.weekId;
    pump();
  }

  function enqueue(strip) {
    strip.retryAt = 0;
    strip.ready = new Promise(resolve => { strip.resolve = resolve; });
    pending.add(strip);
  }

  return {
    update,
    describe(snapshot) {
      if (snapshot.weekId !== weekId || snapshot.revision !== revision) return snapshot;
      return { ...snapshot,
        interventions: snapshot.interventions.map(({ id, z, canErase, bounds }) => ({ id, z, canErase, bounds })),
        strips: [...strips.values()].map(({ left, width, token }) => ({ left, width, token })),
      };
    },
    async read(token) {
      const strip = [...strips.values()].find(item => item.token === token);
      if (!strip) return null;
      strip.requested = true;
      if (strip.retryAt && Date.now() >= strip.retryAt) {
        enqueue(strip);
        pump();
      }
      const bytes = await strip.ready;
      return strips.get(strip.left) === strip ? bytes : null;
    },
    close() {
      const stopping = stop();
      active?.resolve(null);
      for (const strip of pending) strip.resolve(null);
      pending.clear();
      strips.clear();
      return stopping;
    },
  };
}
