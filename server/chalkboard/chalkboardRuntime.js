import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { createChalkboardService } from "./chalkboardService.js";
import { openChalkboardRepository } from "./chalkboardRepository.js";
import { createChalkboardViews } from "./chalkboardViews.js";
import { applyPendingRemoval } from "./pendingRemoval.js";
import { CHALKBOARD_BOARD } from "../../shared/chalkboardRules.js";

export async function createPersistentChalkboard({
  dataDir = process.env.GOBBLE_DATA_DIR || fileURLToPath(new URL("../../data/", import.meta.url)),
  now = () => Date.now(), repository, permanentBans, ...options
} = {}) {
  const store = repository || await openChalkboardRepository(path.join(dataDir, "chalkboard.sqlite"));
  const core = createChalkboardService({ ...options, now });
  try {
    const saved = await store.load();
    if (saved) {
      core.restoreState(saved);
      if (permanentBans) {
        const moderated = await applyPendingRemoval({ dataDir, permanentBans, store, state: saved, now });
        if (moderated !== saved) core.restoreState(moderated);
      }
    } else await store.save(null, core.exportState(), now());
  } catch (error) {
    await store.close();
    throw error;
  }
  const views = createChalkboardViews();
  let queue = Promise.resolve();
  const exclusive = operation => {
    const result = queue.then(operation);
    queue = result.catch(() => {});
    return result;
  };
  const execute = (method, args) => exclusive(async () => {
    const before = core.exportState();
    let result, after;
    try {
      result = core[method](...args);
      after = core.exportState();
      if (before.revision !== after.revision || before.weekId !== after.weekId) await store.save(before, after, now());
    } catch (error) { core.restoreState(before); throw error; }
    views.update({ weekId: after.weekId, revision: after.revision, interventions: after.boards[CHALKBOARD_BOARD] });
    return result;
  });
  const runtime = Object.fromEntries(["getSnapshot", "getActivity", "addIntervention", "deleteIntervention", "undoLastDeletion", "canUndoDeletion", "exportSealedAudit"].map(method => [method, (...args) => execute(method, args)]));
  runtime.getFonts = core.getFonts;
  runtime.queueExport = async identity => {
    await runtime.getSnapshot("free");
    return exclusive(() => store.enqueue(core.exportState(), `manual-${randomUUID()}`, now(), String(identity.userId)));
  };
  runtime.repository = Object.fromEntries(["nextExport", "setPng", "markSent", "markFailed", "exportStatus", "listArchives", "getArchive"].map(method => [method, (...args) => exclusive(() => store[method](...args))]));
  runtime.views = views;
  runtime.close = async () => { await queue; await views.close(); await store.close(); };
  // Reconcile a Monday crossed while the process was offline, before serving.
  await runtime.getSnapshot("free");
  return runtime;
}
