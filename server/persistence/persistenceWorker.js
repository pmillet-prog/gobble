import { parentPort } from "worker_threads";
import { achievementCollectionJob } from "../stats/achievementCollectionStore.js";
import { recordGotusWin, getGotusProfile } from "../stats/gotusStatsService.js";
import { avatarInventory } from "../auth/authService.js";
import { loadTargetQuizProgress, saveTargetQuizProgress, loadTargetQuizPoints, saveTargetQuizAnswer, finishTargetQuizPoints, getPlayerProgressBoards } from "../targetMiniGame/targetQuizProgressStore.js";

import {
  initPlayerProfileService,
  recordLiveHeadToHeadOutcomes,
  recordPlayerRoundStats,
} from "../stats/playerProfileService.js";
import {
  initVocabularyService,
  upsertVocabularyProfile,
} from "../stats/vocabularyService.js";
import {
  addGobblars,
  dailyWheel,
  payFinaleLetter,
  getGobblarProfileReadOnly,
  getGobblarsHistory,
  applyThemeSelection,
  grantWeeklyWinnerGobblars,
  initGobblarsService,
} from "../stats/gobblarsService.js";

process.on("unhandledRejection", (reason) => {
  console.error("[persistence-worker] unhandled rejection", reason);
});

let readyPromise = null;

function ensureReady() {
  if (!readyPromise) {
    readyPromise = Promise.all([
      initPlayerProfileService(),
      initVocabularyService(),
      initGobblarsService(),
    ]);
  }
  return readyPromise;
}

async function handleJob(type, payload) {
  if (type === "loadTargetQuizProgress") return loadTargetQuizProgress(payload);
  if (type === "saveTargetQuizProgress") return saveTargetQuizProgress(payload);
  await ensureReady();
  if (type === "achievementCollection") return achievementCollectionJob(payload);
  if (type === "recordGotusWin") return recordGotusWin(payload);
  if (type === "getGotusProfile") return getGotusProfile(payload);
  if (type === "loadTargetQuizPoints") return loadTargetQuizPoints(payload);
  if (type === "finishTargetQuizPoints") return finishTargetQuizPoints(payload);
  if (type === "saveTargetQuizAnswer") return saveTargetQuizAnswer(payload);
  if (type === "getPlayerProgressBoards") {
    const result = await getPlayerProgressBoards(payload);
    const achievementPoints = await achievementCollectionJob({ action: "leaderboard", topN: payload?.topN, extraSlots: payload?.extraSlots });
    return achievementPoints === null ? result : { ...result, allTimeBoards: { ...result.allTimeBoards, achievementPoints } };
  }
  if (type === "recordAvatarObjectives") return avatarInventory.objectives.recordBatch(payload);
  if (type === "recordPlayerRoundStats") {
    return recordPlayerRoundStats(payload || {});
  }
  if (type === "recordLiveHeadToHeadOutcomes") {
    return recordLiveHeadToHeadOutcomes(payload || {});
  }
  if (type === "upsertVocabularyProfile") {
    return upsertVocabularyProfile(
      payload?.installId,
      payload?.nick,
      Number(payload?.updatedAt) || Date.now()
    );
  }
  if (type === "addGobblars") {
    return addGobblars(payload || {});
  }
  if (type === 'dailyWheel') return dailyWheel(payload);
  if (type === 'payFinaleLetter') return payFinaleLetter(payload);
  if (type === 'readFinaleWallet') return getGobblarProfileReadOnly(payload?.installId);
  if (type === "getGobblarsHistory") return getGobblarsHistory(payload || {});
  if (type === "grantWeeklyWinnerGobblars") {
    return grantWeeklyWinnerGobblars(payload || {});
  }
  if (type === "applyThemeSelection") {
    return applyThemeSelection(payload || {});
  }
  if (type === "health") {
    return { ok: true, worker: "persistence" };
  }
  throw new Error(`unknown_persistence_job:${type}`);
}

function respond(message) {
  if (!parentPort) return;
  parentPort.postMessage(message);
}

if (parentPort) {
  parentPort.on("message", async (message) => {
    const { id, type, payload } = message || {};
    if (!id || !type) return;
    try {
      const result = await handleJob(type, payload);
      respond({ id, ok: true, result });
    } catch (err) {
      respond({
        id,
        ok: false,
        error: err?.message || String(err || "persistence_worker_error"),
      });
    }
  });
  void ensureReady().catch((err) => {
    console.warn("[persistence-worker] init failed", err?.message || err);
  });
}
