import test from "node:test";
import assert from "node:assert/strict";
import { competitionBan, configureCompetitionBans, eligibleBoards, isCompetitionEligible } from "./competitionEligibility.js";
import { buildDailyBoardEntries } from "../daily/dailyService.js";
import { registerDailyWheelRoutes } from "../daily/registerDailyWheelRoutes.js";
import { registerPlayerProgressHandlers } from "../realtime/registerPlayerProgressHandlers.js";
import { buildWeeklyTop3Boards, createWeeklyTop3Maps } from "../stats/weeklyTop3.js";
import { createAchievementRuntime } from "../stats/achievementRuntime.js";

function fixture(t) {
  const ban = { userId: 7, action: "ban_permanent" };
  const accounts = new Map([[7, ban]]);
  configureCompetitionBans({
    get: (id, device) => accounts.get(Number(id)) || (device === "blocked" && { ...ban, installationOnly: true }),
    list: () => [...accounts.values()],
  }, key => key === "legacy" ? "7" : key);
  t.after(() => configureCompetitionBans(null));
  return accounts;
}

test("permanent bans exclude account keys before truncation and revocation restores the same inputs", t => {
  const accounts = fixture(t);
  for (const id of [7, "7", "user:7", "install:7", "legacy", { playerKey: "install:7" }]) {
    assert.equal(isCompetitionEligible(id), false);
  }
  const rows = [{ userId: 7, nick: "A" }, { userId: 8, nick: "A" }, { userId: 9 }];
  const maps = createWeeklyTop3Maps({ normal: {
    "install:7": { nick: "A", roundsPlayed: 3, top3Count: 3 },
    "install:8": { nick: "B", roundsPlayed: 3, top3Count: 2 },
  } });
  assert.deepEqual(eligibleBoards({ scores: rows }, 1).scores, [rows[1]]);
  assert.equal(buildWeeklyTop3Boards(maps, 1).normal[0].nick, "B");
  accounts.delete(7);
  assert.deepEqual(eligibleBoards({ scores: rows }, 1).scores, [rows[0]]);
  assert.equal(buildWeeklyTop3Boards(maps, 1).normal[0].nick, "A");
});

test("daily board hides all attempts on a banned account and keeps shared-device accounts' prior results", t => {
  const accounts = fixture(t);
  const results = [{ installId: "7", score: 900 }, { installId: "8", score: 100 }, { installId: "7", score: 50 }];
  const players = () => buildDailyBoardEntries(results).filter(entry => !entry.isPalier).map(entry => entry.installId);
  assert.deepEqual(players(), ["8"]);
  accounts.clear();
  assert.deepEqual(players(), ["7", "8", "7"]);
});

test("daily launch and submission use authenticated IDs even with forged payloads", async t => {
  fixture(t);
  const handlers = {};
  const flow = ({ installId, deviceKey }) => ({ blocked: Boolean(competitionBan(installId, deviceKey)) });
  const identity = { installId: "8", deviceKey: "blocked" };
  registerPlayerProgressHandlers({ on: (key, fn) => { handlers[key] = fn; } }, {
    requireSocketPlayerIdentity: () => identity, sanitizeDailyNick: String, sanitizeDailyMode: String,
    runDailyStartFlow: flow, runDailySubmitFlow: flow,
  });
  for (const key of ["daily:start", "daily:submit"]) {
    for (const [id, device, blocked] of [["8", "blocked", true], ["7", "other", true], ["8", "other", false]]) {
      Object.assign(identity, { installId: id, deviceKey: device });
      let result;
      await handlers[key]({ pseudo: "P", deviceKey: "other", installId: "99" }, value => { result = value; });
      assert.deepEqual(result, { blocked });
    }
  }
});

test("a blocked installation cannot collect daily wheel rewards", async t => {
  fixture(t);
  let claim, calls = 0;
  registerDailyWheelRoutes({ get() {}, post: (_, handler) => { claim = handler; } }, {
    readAccount: () => ({ id: 8, deviceKey: "blocked" }),
    persistence: { dailyWheel() { calls++; } },
  });
  const response = { setHeader() {}, status(code) { this.code = code; return this; }, json(value) { return value; } };
  const result = await claim({ headers: { "content-type": "application/json" } }, response);
  assert.equal(response.code, 403);
  assert.equal(result.error, "moderation_banned");
  assert.equal(result.permanent, true);
  assert.equal(calls, 0);
});

test("weekly awards and public recaps skip banned accounts", async t => {
  fixture(t);
  const paid = [];
  const runtime = createAchievementRuntime({
    getIo: () => ({ sockets: { sockets: new Map() } }),
    getWeeklyPodiums: () => [{ rank: 1, installId: "7" }, { rank: 2, installId: "8" }],
    persistence: { achievementCollection({ action, userId }) {
      if (action === "weeklyRecap") return [{ recipients: [{ userId: 7 }, { userId: 8 }] }, { recipients: [{ userId: 7 }] }];
      paid.push(userId);
      return [];
    } },
  });
  await runtime.reconcileWeekly({ weekStartTs: 100 });
  assert.deepEqual(paid, [8]);
  assert.deepEqual(await runtime.weeklyRecap(100), [{ recipients: [{ userId: 8 }] }]);
});
