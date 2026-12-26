import { mkdir, open, readFile, rename } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

// Local operator request only. Apply before building the in-memory board and
// before Monday's archive. No HTTP endpoint and no nickname-based deletion.
export async function applyPendingRemoval({ dataDir, permanentBans, store, state, now }) {
  const folder = path.join(dataDir, "chalkboard-moderation");
  const pending = path.join(folder, "pending.json");
  let request;
  try { request = JSON.parse(await readFile(pending, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return state;
    throw error;
  }
  const { weekId, userId, banId } = request;
  if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(banId) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(weekId)) throw new Error("invalid_chalkboard_removal");
  const stamp = randomUUID();
  const ban = permanentBans.get(userId);
  if (state.weekId !== weekId || ban?.id !== banId || ban.userId !== userId) {
    await rename(pending, path.join(folder, `stale-${stamp}.json`));
    return state;
  }
  const matches = entry => entry?.ownerId === String(userId);
  const interventions = state.boards.free.filter(matches);
  const undoEntries = (state.lastDeletions || []).filter(([, entry]) => matches(entry)).map(([, entry]) => entry);
  if (!interventions.length && !undoEntries.length) {
    await rename(pending, path.join(folder, `empty-${stamp}.json`));
    return state;
  }
  const removedAt = now();
  const evidence = JSON.stringify({ weekId, revision: state.revision, userId, banId,
    username: ban.nick, bannedAt: ban.createdAt, removedAt, interventions, undoEntries });
  const digest = createHash("sha256").update(evidence).digest("hex");
  const archive = path.join(folder, "evidence");
  await mkdir(archive, { recursive: true, mode: 0o700 });
  const handle = await open(path.join(archive, `${weekId}-${digest}.json`), "wx", 0o600);
  try { await handle.writeFile(evidence); await handle.sync(); }
  finally { await handle.close(); }
  const next = {
    ...state, revision: state.revision + 1,
    boards: { ...state.boards, free: state.boards.free.filter(entry => !matches(entry)) },
    lastDeletions: (state.lastDeletions || []).filter(([, entry]) => !matches(entry)),
  };
  await store.save(state, next, removedAt);
  await rename(pending, path.join(folder, `done-${digest}.json`));
  console.info("[chalkboard] moderation", { weekId, userId, banId, removed: interventions.length, digest });
  return next;
}
