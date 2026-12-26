const listeners = new Set();
let restriction = null;

export const gameAccess = {
  getSnapshot: () => restriction,
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export function reportGameBan(payload) {
  if (payload?.error !== "moderation_banned" && !["ban_permanent", "ban_5m"].includes(payload?.action)) return;
  restriction = {
    message: payload.message || "La modération a suspendu ton accès à Gobble.",
    until: payload.permanent || payload.action === "ban_permanent" ? null : Number(payload.until) || null,
  };
  for (const listener of listeners) listener();
}
