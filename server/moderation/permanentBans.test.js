import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import { openPermanentBans, buildModerationBanResponse } from "./permanentBans.js";
import { openChatAuditRepository } from "../chat/chatAuditRepository.js";
import { createChatModeration } from "../chat/chatModeration.js";
import { registerPermanentBanHandlers } from "../realtime/registerPermanentBanHandlers.js";
import { registerChatHandlers } from "../realtime/registerChatHandlers.js";
import { registerSessionHandlers } from "../realtime/registerSessionHandlers.js";
import { registerTrainingHandlers } from "../realtime/registerTrainingHandlers.js";
import { installationKey } from "../auth/sessionInstallation.js";

const target = { userId: 7, nick: "Joueur" };
const moderator = { userId: "1", label: "Mod" };

test("permanent bans survive reopening, reject duplicates and stale revocations", async () => {
  const root = path.resolve(".tmp/codex-tests");
  await mkdir(root, { recursive: true });
  assert.equal(await realpath(root), root);
  const directory = await mkdtemp(path.join(root, "bans-"));
  const file = path.join(directory, "moderation.sqlite");
  let db;
  try {
    db = await openPermanentBans(file);
    const ban = await db.ban({ ...target, deviceKey: "browser" }, 1, 1000);
    assert.equal(await db.ban(target, 2, 2000), null);
    await db.close();
    db = await openPermanentBans(file);
    assert.deepEqual(db.get("7"), ban);
    assert.equal(db.get(8), undefined);
    assert.equal(db.get(8, "browser").installationOnly, true);
    assert.equal(db.get(7, "other"), db.get(7));
    assert.deepEqual(await db.revoke(7, ban.id, 1, 3000), ban);
    await db.close();
    db = await openPermanentBans(file);
    assert.deepEqual(db.list(), []);
    assert.equal(db.get(8, "browser"), undefined);
    const next = await db.ban(target, 1, 4000);
    assert.equal(await db.revoke(7, ban.id, 1, 5000), null);
    assert.deepEqual(db.list(), [next]);
    const keys = ["first", "second"].map(installationKey);
    await assert.rejects(db.extendInstallations(7, ban.id, keys, "test"), /ban_not_found/);
    await assert.rejects(db.extendInstallations(7, next.id, [keys[0], ""], "test"), /invalid_installation/);
    assert.equal(db.get(8, keys[0]), undefined);
    await db.extendInstallations(7, next.id, [...keys, keys[0]], "test");
    await db.extendInstallations(7, next.id, keys, "test");
    await db.close();
    db = await openPermanentBans(file);
    assert.equal(db.get(7).id, next.id);
    assert.equal(db.get(7).installationCount, 2);
    assert.equal(db.get(7).installationBlocked, true);
    assert.equal(JSON.stringify(db.list()).includes(keys[0]), false);
    for (const key of keys) assert.equal(db.get(8, key).installationOnly, true);
    assert.equal(db.get(8, installationKey("unrelated")), undefined);
    const shared = await db.ban({ userId: 9, nick: "Shared", deviceKey: keys[0] }, 1, 6000);
    await db.revoke(7, next.id, 1, 7000);
    assert.equal(db.get(8, keys[0]).installationOnly, true);
    assert.equal(db.get(8, keys[1]), undefined);
    await db.revoke(9, shared.id, 1, 8000);
    await db.close();
    db = await openPermanentBans(file);
    for (const key of keys) assert.equal(db.get(8, key), undefined);
  } finally {
    try {
      await db?.close();
      assert.equal(await realpath(directory), directory);
      assert.equal(path.dirname(directory), root);
      await unlink(file).catch(error => { if (error.code !== "ENOENT") throw error; });
      await rmdir(directory);
    } catch (error) {
      console.error("Remaining test directory", directory);
      throw error;
    }
  }
});

async function fixture(t) {
  const permanentBans = await openPermanentBans(":memory:");
  t.after(() => permanentBans.close());
  const chatAudit = await openChatAuditRepository(":memory:");
  t.after(() => chatAudit.close());
  const handlers = {};
  const socket = { id: "s", on: (event, handler) => { handlers[event] = handler; } };
  const rooms = new Map(["a", "b"].map(id => [id, { id, players: new Map(), chatMessages: [] }]));
  const logs = [], removed = [];
  const auth = { allowed: true, identity: target, devices: [], keys: new Map() };
  registerPermanentBanHandlers(socket, {
    permanentBans, chatAudit, rooms,
    hideChatMessages: createChatModeration({ archive: chatAudit, rooms, emit() {} }),
    getDeviceKey: id => auth.keys.get(id),
    listDevicesForUser: async () => auth.devices,
    requireModerationAccess: (_socket, cb) => {
      if (auth.allowed) return moderator;
      cb({ ok: false, error: "forbidden" });
      return null;
    },
    findModerationTarget: (room, { socketId }) => {
      const player = room.players.get(socketId);
      return player && { socketId, player };
    },
    appendModerationLog: row => logs.push(row),
    removeSocketPlayerFromRoom: (room, id, notice) => {
      removed.push({ id, notice });
      room.players.delete(id);
    },
  });
  const deps = {
    buildModerationBanResponse, getActiveModerationBan: identity => permanentBans.get(identity.userId, identity.deviceKey),
    getRoom: () => rooms.get("a"), requireSocketPlayerIdentity: () => auth.identity,
    normalizeChatReactionEmoji: emoji => emoji,
  };
  registerChatHandlers(socket, deps);
  registerSessionHandlers(socket, deps);
  registerTrainingHandlers(socket, deps);
  async function request(event, payload = {}) {
    let response;
    await handlers[event](payload, result => { response = result; });
    assert.ok(response, event);
    return response;
  }
  return { request, rooms, chatAudit, permanentBans, auth, logs, removed };
}

test("moderator-only operations, self protection and exact connected account across rooms", async t => {
  const { request, rooms, auth, logs, removed, permanentBans } = await fixture(t);
  const a = rooms.get("a").players;
  a.set("s1", target);
  a.set("s2", { ...target, userId: 8 });
  a.set("self", { userId: 1, nick: "Mod" });
  rooms.get("b").players.set("s3", { ...target, nick: "Autre" });
  const payload = { ...target, socketId: "s1" };
  const event = "moderation:permanent-ban";
  auth.allowed = false;
  for (const action of [event, "moderation:permanent-bans", "moderation:unban"]) {
    assert.deepEqual(await request(action, payload), { ok: false, error: "forbidden" });
  }
  auth.allowed = true;
  assert.equal((await request(event, { ...payload, userId: 8 })).error, "target_not_found");
  assert.equal((await request(event, { socketId: "self", userId: 1, nick: "Mod" })).error, "cannot_target_self");
  assert.equal((await request(event, payload)).ok, true);
  assert.deepEqual(removed.map(row => row.id), ["s1", "s3"]);
  assert.equal(removed[0].notice.until, null);
  assert.ok(a.has("s2"));
  const { bans } = await request("moderation:permanent-bans");
  assert.deepEqual(bans, [permanentBans.get(7)]);
  auth.allowed = false;
  assert.equal((await request("moderation:unban", bans[0])).ok, false);
  auth.allowed = true;
  assert.deepEqual(await request("moderation:unban", bans[0]), { ok: true, bans: [] });
  assert.deepEqual(logs.map(row => [row.action, row.moderatorUserId, row.targetUserId]),
    [["ban_permanent", "1", 7], ["unban", "1", 7]]);
});

test("archived message targets its author offline and blocks live, training and lobby writes", async t => {
  const { request, chatAudit, logs } = await fixture(t);
  await chatAudit.append({ roomId: "a", action: "sent", message: { ...target, id: "msg", t: Date.now(), text: "hello" } });
  const entry = (await chatAudit.list({ roomId: "a" })).entries[0];
  const event = "moderation:permanent-ban";
  assert.equal((await request(event, { ...entry, userId: 2 })).error, "target_not_found");
  assert.equal((await request(event, { ...entry, roomId: "b" })).error, "target_not_found");
  assert.equal((await request(event, entry)).ok, true);
  assert.deepEqual(await chatAudit.history({ roomId: "a" }), []);
  assert.equal((await chatAudit.list({ roomId: "a" })).entries[0].text, "hello");
  assert.equal((await request(event, entry)).error, "already_banned");
  assert.equal(logs.length, 1);
  assert.equal(logs[0].chatSeq, entry.seq);
  for (const action of ["login", "session:resume", "training:standalone:start", "training:standalone:presence",
    "training:standalone:status", "training:standalone:stop", "chat:send", "chat:edit", "chat:delete", "chat:react"]) {
    const result = await request(action, {
      userId: 99, lobby: true, joinLive: true, text: "test", messageId: "msg", emoji: "👍",
    });
    assert.equal(result.error, "moderation_banned", action);
    assert.equal(result.permanent, true);
    assert.equal(result.remainingMs, null);
    assert.match(result.message, /définitivement/);
  }
  const temporary = buildModerationBanResponse({ action: "ban_5m", expiresAt: 5500 }, 1000);
  assert.equal(temporary.remainingMs, 4500);
  assert.match(temporary.message, /5 s/);
});

test("the session installation blocks other accounts on it, leaving their other installations available", async t => {
  const { rooms, request, permanentBans, auth } = await fixture(t);
  rooms.get("a").players.set("one", target);
  rooms.get("b").players.set("two", { userId: 8, nick: "Autre" });
  auth.keys.set("one", "shared");
  auth.keys.set("two", "shared");
  const result = await request("moderation:permanent-ban", { ...target, socketId: "one", deviceKey: "spoofed" });
  assert.equal(result.installationBlocked, true);
  assert.equal(rooms.get("b").players.size, 0);
  assert.equal(permanentBans.get(8, "spoofed"), undefined);
  auth.identity = { userId: 8, deviceKey: "shared" };
  for (const action of ["login", "session:resume", "chat:send", "training:standalone:start"]) {
    const response = await request(action, { text: "hello", deviceKey: "other" });
    assert.equal(response.error, "moderation_banned");
    assert.match(response.message, /installation/);
  }
  const [ban] = (await request("moderation:permanent-bans")).bans;
  assert.equal(ban.deviceKey, undefined);
  const second = await permanentBans.ban({ userId: 10, nick: "Third", deviceKey: "shared" }, 1, 100);
  await request("moderation:unban", ban);
  assert.equal(permanentBans.get(8, "shared").installationOnly, true);
  await request("moderation:unban", second);
  assert.equal(permanentBans.get(8, "shared"), undefined);
});

test("chat uses the installation at the event, never a guess between legacy devices", async t => {
  const { request, chatAudit, permanentBans, auth } = await fixture(t);
  auth.devices = [{ installId: "A", createdAt: 1 }, { installId: "B", createdAt: 2 }];
  const message = { ...target, id: "m", t: Date.now(), text: "hello" };
  async function banFromChat(deviceKey) {
    await chatAudit.append({ roomId: "a", action: "sent", message, deviceKey });
    const [entry] = (await chatAudit.list({ roomId: "a" })).entries;
    return request("moderation:permanent-ban", { ...entry, deviceKey: "forged" });
  }
  assert.equal((await banFromChat("original")).installationBlocked, true);
  assert.equal(permanentBans.get(8, "original").installationOnly, true);
  await request("moderation:unban", permanentBans.get(7));
  assert.equal((await banFromChat(null)).installationBlocked, false);
  assert.equal(permanentBans.get(8, "forged"), undefined);
  await request("moderation:unban", permanentBans.get(7));
  auth.devices.pop();
  assert.equal((await banFromChat(null)).installationBlocked, true);
  assert.equal(permanentBans.get(8, installationKey("A")).installationOnly, true);
});
