import { createChalkboardService, getChalkboardWeekId } from "../../server/chalkboard/chalkboardService.js";
import { createChalkboardViews } from "../../server/chalkboard/chalkboardViews.js";
import { CHALKBOARD_BOARD as board } from "../../shared/chalkboardRules.js";

const visitor = { userId: "atelier" };

// The only connection to the public board. Never relay browser headers, cookies
// or request bodies. Fetch geometry so the local renderer can build its own views.
export async function readPublicBoard(previous) {
  const url = new URL("/api/chalkboard/free", "https://gobble.fr");
  if (previous) url.search = new URLSearchParams({ weekId: previous.weekId, revision: previous.revision });
  const response = await fetch(url, { method: "GET", redirect: "error", signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error("live_unavailable");
  return response.json();
}

export function createMirror({ read = readPublicBoard, now = Date.now, views = createChalkboardViews() } = {}) {
  const local = createChalkboardService({ now });
  let live, pending, lastSync = 0, failed = false;

  function snapshot() {
    const data = local.getSnapshot(board, visitor);
    views.update(data);
    return data;
  }

  function rebuild(source, keepTrials) {
    const state = local.exportState();
    const trials = keepTrials && state.weekId === source.weekId
      ? state.boards[board].filter(entry => entry.ownerId === visitor.userId) : [];
    const entries = source.interventions.map(entry => ({ ...entry, ownerId: null }));
    let zSequence = entries.reduce((max, entry) => Math.max(max, entry.z), 0);
    for (const trial of trials) entries.push({ ...trial, z: ++zSequence });
    local.restoreState({
      ...state, weekId: source.weekId, revision: Math.max(source.revision, state.revision + 1),
      zSequence, boards: { [board]: entries },
    });
  }

  async function refresh() {
    try {
      const source = await read(live);
      if (!source.ok || source.board !== board || source.weekId !== getChalkboardWeekId(now()) ||
          !Number.isSafeInteger(source.revision)) throw new Error("invalid_live_board");
      if (source.unchanged) {
        if (source.weekId !== live?.weekId || source.revision !== live.revision) throw new Error("invalid_revision");
      } else {
        if (!Array.isArray(source.interventions) || source.interventions.some(entry => !Array.isArray(entry.elements))) {
          throw new Error("missing_live_geometry");
        }
        rebuild(source, true);
        live = source;
      }
      failed = false;
      lastSync = now();
    } catch (error) {
      failed = true;
      throw error;
    }
  }

  return {
    views, getFonts: local.getFonts,
    status() {
      const trials = local.exportState().boards[board].filter(entry => entry.ownerId === visitor.userId).length;
      return { workshop: true, failed, lastSync, trials, count: live?.interventions.length, weekId: live?.weekId };
    },
    async getSnapshot() {
      if (!live || failed || now() - lastSync > 1500) {
        pending ??= refresh().finally(() => { pending = null; });
        await pending;
      }
      return snapshot();
    },
    addIntervention(_, draft) {
      if (!live || draft?.weekId !== live.weekId || live.weekId !== getChalkboardWeekId(now())) {
        return { ok: false, error: "stale_week" };
      }
      const result = local.addIntervention(board, draft, visitor);
      if (result.ok) snapshot();
      return result;
    },
    reset() {
      if (!live || live.weekId !== getChalkboardWeekId(now())) return false;
      rebuild(live, false);
      snapshot();
      return true;
    },
  };
}
