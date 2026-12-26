import { mkdir } from "node:fs/promises";
import path from "node:path";
import sqlite3 from "sqlite3";
import { open } from "sqlite";

export const permanentBanMessage = "La modération a banni définitivement ton compte de Gobble.";
export const installationBanMessage = "La modération a bloqué définitivement l’accès à Gobble depuis cette installation.";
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
      : `Accès à Gobble suspendu temporairement (${Math.max(1, Math.ceil(remainingMs / 1000))} s restantes).`,
  };
}

export async function openPermanentBans(filename) {
  await mkdir(path.dirname(filename), { recursive: true });
  const db = await open({ filename, driver: sqlite3.Database });
  // Only active bans are needed on the login and chat paths.
  const active = new Map();
  // Several account bans can independently cover the same installation.
  const devices = new Map();
  function attach(entry, key) {
    if (!key || entry.keys.has(key)) return;
    entry.keys.add(key);
    devices.set(key, (devices.get(key) || 0) + 1);
    entry.ban.installationBlocked = true;
    entry.ban.installationCount = entry.keys.size;
  }
  function remember({ deviceKey, ...row }) {
    const ban = { ...row, action: "ban_permanent", installationBlocked: false, installationCount: 0 };
    const entry = { ban, keys: new Set() };
    active.set(ban.userId, entry);
    attach(entry, deviceKey);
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
        ON permanent_bans(user_id) WHERE revoked_at IS NULL;
      CREATE TABLE IF NOT EXISTS additional_ban_installations (
        ban_id INTEGER NOT NULL REFERENCES permanent_bans(id),
        installation_key TEXT NOT NULL, added_at INTEGER NOT NULL, added_by TEXT NOT NULL,
        PRIMARY KEY (ban_id, installation_key)
      );
      CREATE TRIGGER IF NOT EXISTS release_ban_installations
        AFTER UPDATE OF revoked_at ON permanent_bans WHEN NEW.revoked_at IS NOT NULL
        BEGIN DELETE FROM additional_ban_installations WHERE ban_id=NEW.id; END;`);
    const columns = await db.all("PRAGMA table_info(permanent_bans)");
    if (!columns.some(column => column.name === "installation_key")) {
      await db.exec("ALTER TABLE permanent_bans ADD COLUMN installation_key TEXT");
    }
    const rows = await db.all(`SELECT id, user_id AS userId, nick, created_at AS createdAt, installation_key AS deviceKey
      FROM permanent_bans WHERE revoked_at IS NULL ORDER BY id`);
    for (const row of rows) remember(row);
    const additions = await db.all(`SELECT b.user_id, a.installation_key
      FROM additional_ban_installations a JOIN permanent_bans b ON b.id=a.ban_id
      WHERE b.revoked_at IS NULL`);
    for (const row of additions) attach(active.get(row.user_id), row.installation_key);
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
    // Server administration only. Keep the original account sanction in force.
    async extendInstallations(userId, id, keys, actor, now = Date.now()) {
      const entry = active.get(userId);
      if (!entry || entry.ban.id !== id) throw new Error("ban_not_found");
      if (!Array.isArray(keys) || !keys.length ||
          keys.some(key => typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key))) {
        throw new Error("invalid_installation_keys");
      }
      const additions = [...new Set(keys)].filter(key => !entry.keys.has(key));
      if (!additions.length) return entry.ban;
      await db.run(`INSERT INTO additional_ban_installations (ban_id, installation_key, added_at, added_by)
        SELECT b.id, k.value, ?, ? FROM permanent_bans b, json_each(?) k
        WHERE b.id=? AND b.user_id=? AND b.revoked_at IS NULL
        ON CONFLICT(ban_id,installation_key) DO NOTHING`, now, actor, JSON.stringify(additions), id, userId);
      if (active.get(userId) !== entry) throw new Error("ban_not_found");
      for (const key of additions) attach(entry, key);
      return entry.ban;
    },
    async revoke(userId, id, moderatorId, now) {
      const entry = active.get(userId);
      // An old panel must never revoke a later sanction for the same account.
      if (!entry || entry.ban.id !== id) return null;
      const result = await db.run(`UPDATE permanent_bans SET revoked_at=?, revoked_by=?, installation_key=NULL
        WHERE id=? AND user_id=? AND revoked_at IS NULL`, now, moderatorId, id, userId);
      if (!result.changes) return null;
      if (active.get(userId) === entry) active.delete(userId);
      for (const key of entry.keys) {
        const remaining = devices.get(key) - 1;
        if (remaining > 0) devices.set(key, remaining);
        else devices.delete(key);
      }
      return entry.ban;
    },
    close: () => db.close(),
  };
}
