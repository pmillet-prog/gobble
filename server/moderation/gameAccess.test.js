import test from "node:test";
import assert from "node:assert/strict";
import { installationKey } from "../auth/sessionInstallation.js";
import { gameAccessMiddleware, socketAccessError, guardGamePackets, disconnectBannedSockets } from "./gameAccess.js";
import { gameAccess, reportGameBan } from "../../src/features/auth/gameAccess.js";

const blocked = installationKey("blocked");
const accountBan = { action: "ban_permanent" };
const temporary = { action: "ban_5m", expiresAt: Date.now() + 300000 };
function getBan({ userId, deviceKey }) {
  if (userId === 7) return accountBan;
  if (deviceKey === blocked) return { ...accountBan, installationOnly: true };
  return userId === 8 ? temporary : null;
}

test("the API blocks all identified sanctions, even on public reads, and permits logout", async () => {
  const gate = gameAccessMiddleware({
    readAuth: req => req.auth, getBan, rememberInstallation: (_, res, key) => { res.key = key; },
  });
  async function run(path, auth, method = "GET", body) {
    const res = {
      status(code) { this.code = code; return this; }, set() {}, json(value) { this.body = value; },
    };
    await gate({ path, method, auth, body }, res, () => { res.allowed = true; });
    return res;
  }
  for (const path of ["/chalkboard/free", "/chalkboard/view/token", "/chalkboard/archives", "/auth/me", "/auth/socket-ticket",
    "/vault/words", "/players", "/daily/status", "/auth/avatar/purchase", "/admin/capabilities", "/chalkboard/free/interventions"]) {
    for (const auth of [{ user: { id: 7 } }, { user: { id: 8 } }, { user: { id: 9 }, session: { deviceKey: blocked } },
      { browserKey: blocked }, { user: { id: 9 }, browserKey: blocked, session: { deviceKey: "new" } }]) {
      const res = await run(path, auth);
      assert.equal(res.allowed, undefined);
      assert.equal(res.code, 403);
      assert.equal(res.body.error, "moderation_banned");
    }
    assert.ok((await run(path, { user: { id: 9 } })).allowed);
  }
  assert.ok((await run("/auth/logout", { user: { id: 7 } }, "POST")).allowed);
  assert.ok((await run("/chalkboard/free", {})).allowed);
  for (const name of ["status", "login", "register", "claim-legacy"]) {
    const res = await run("/auth/"+name, {}, "POST", { installId: "blocked", userId: 99 });
    assert.equal(res.key, blocked);
    assert.equal(res.code, 403);
    assert.match(res.body.message, /installation/);
  }
  assert.equal((await run("/players", null)).code, 503);
});

test("socket admission, existing subscriptions and packets all use the current ban", () => {
  const make = data => ({
    data, use(fn) { this.guard = fn; }, disconnect() { this.closed = true; },
    emit(event, notice) { this.event = event; this.notice = notice; },
  });
  const user = make({ authUser: { id: 7 } }), shared = make({ authUser: { id: 9 }, browserKey: blocked });
  const other = make({ authUser: { id: 9 } });
  for (const client of [user, shared, other]) {
    const result = socketAccessError(client, getBan)?.data.error || "ok";
    assert.equal(result, client === other ? "ok" : "moderation_banned");
  }
  disconnectBannedSockets(new Map([[1, user], [2, shared], [3, other]]), getBan);
  assert.ok(user.closed && shared.closed && !other.closed);
  assert.equal(shared.event, "moderation:notice");
  guardGamePackets(other, getBan);
  let allowed = 0, ack;
  other.guard(["anything"], () => allowed++);
  other.data.deviceKey = blocked;
  other.guard(["anything", {}, r => { ack = r; }], () => allowed++);
  assert.equal(allowed, 1);
  assert.equal(ack.error, "moderation_banned");
  assert.ok(other.closed);
});

test("the client distinguishes bans from a kick or a contribution age limit", () => {
  reportGameBan({ action: "kick" });
  reportGameBan({ error: "chalkboard_account_too_new" });
  assert.equal(gameAccess.getSnapshot(), null);
  reportGameBan({ action: "ban_5m", until: temporary.expiresAt });
  assert.equal(gameAccess.getSnapshot().until, temporary.expiresAt);
  reportGameBan({ error: "moderation_banned", permanent: true, message: "Bloqué" });
  assert.deepEqual(gameAccess.getSnapshot(), { message: "Bloqué", until: null });
});
