import { createHash } from "node:crypto";

// Use the browser ID before alias resolution, never the account's live player ID.
export function installationKey(rawId) {
  const id = typeof rawId === "string" ? rawId.trim() : "";
  if (!id || id.length > 128) return null;
  return createHash("sha256").update("gobble-installation:" + id).digest("hex");
}

export async function ensureSessionInstallationColumn(db) {
  const columns = await db.all("PRAGMA table_info(user_sessions)");
  if (!columns.some(column => column.name === "installation_key")) {
    await db.exec("ALTER TABLE user_sessions ADD COLUMN installation_key TEXT");
  }
}
