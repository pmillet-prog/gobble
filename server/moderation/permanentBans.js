import { mkdir } from "node:fs/promises";
import path from "node:path";
import sqlite3 from "sqlite3";
import { open } from "sqlite";

export const permanentBanMessage = "La modération a banni définitivement ton compte du live et du chat.";
export const installationBanMessage = "La modération a bloqué définitivement l’accès au live et au chat depuis cette installation.";
const installationBan = { action: "ban_permanent", installationOnly: true };

export function buildModerationBanResponse(ban, now = Date.now()) {
  const permanent = ban.action === "ban_permanent";
  const remainingMs = permanent ? null : Math.max(0, ban.expiresAt - now);
  return {
    ok: false,
    error: "moderation_banned",
    permanent,
    until: permanent ? null : ban.expiresAt,
    remainingMs,
    message: ban.installationOnly ? installationBanMessage : permanent ? permanentBanMessage
      : `Accès au live et au chat suspendu temporairement (${Math.max(1, Math.ceil(remainingMs / 1000))} s restantes).`,
  };
}

export async function openPermanentBans(filename) {
  await mkdir(path.dirname(filename), { recursive: true });
  const db = await open({ filename, driver: sqlite3.Database });
  // Only active bans are needed on the login and chat paths.
  const active = new Map();
  // Several account bans can independently cover the same installation.
  const devices = new Map();
  function remember({ deviceKey, ...row }) {
    const ban = { ...row, action: "ban_permanent", installationBlocked: !!deviceKey };
    active.set(ban.userId, { ban, deviceKey });
    if (deviceKey) devices.set(deviceKey, (devices.get(deviceKey) || 0) + 1);
    return ban;
  }
  try {
    await db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS permanent_bans (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL CHECK(user_id > 0),
        nick TEXT NOT NULL, created_at INTEGER NOT NULL, moderator_id INTEGER NOT NULL,
        revoked_at INTEGER, revoked_by INTEGER, installation_key TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS active_account_ban
        ON permanent_bans(user_id) WHERE revoked_at IS NULL;`);
    const columns = await db.all("PRAGMA table_info(permanent_bans)");
    if (!columns.some(column => column.name === "installation_key")) {
      await db.exec("ALTER TABLE permanent_bans ADD COLUMN installation_key TEXT");
    }
    const rows = await db.all(`SELECT id, user_id AS userId, nick, created_at AS createdAt, installation_key AS deviceKey
      FROM permanent_bans WHERE revoked_at IS NULL ORDER BY id`);
    for (const row of rows) remember(row);
  } catch (error) {
    await db.close();
    throw error;
  }

  return {
    get: (userId, deviceKey) => active.get(Number(userId))?.ban ||
      (devices.has(deviceKey) ? installationBan : undefined),
    list: () => Array.from(active.values(), entry => entry.ban).reverse(),
    async ban({ userId, nick, deviceKey = null }, moderatorId, createdAt) {
      const result = await db.run(`INSERT INTO permanent_bans (user_id,nick,created_at,moderator_id,installation_key)
        VALUES (?,?,?,?,?) ON CONFLICT(user_id) WHERE revoked_at IS NULL DO NOTHING`,
      userId, nick, createdAt, moderatorId, deviceKey);
      if (!result.changes) return null;
      return remember({ id: result.lastID, userId, nick, createdAt, deviceKey });
    },
    async revoke(userId, id, moderatorId, now) {
      const entry = active.get(userId);
      // An old panel must never revoke a later sanction for the same account.
      if (!entry || entry.ban.id !== id) return null;
      const result = await db.run(`UPDATE permanent_bans SET revoked_at=?, revoked_by=?, installation_key=NULL
        WHERE id=? AND user_id=? AND revoked_at IS NULL`, now, moderatorId, id, userId);
      if (!result.changes) return null;
      if (active.get(userId) === entry) active.delete(userId);
      if (entry.deviceKey) {
        const remaining = devices.get(entry.deviceKey) - 1;
        if (remaining > 0) devices.set(entry.deviceKey, remaining);
        else devices.delete(entry.deviceKey);
      }
      return entry.ban;
    },
    close: () => db.close(),
  };
}
