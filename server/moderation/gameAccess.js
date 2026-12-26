import { installationKey } from "../auth/sessionInstallation.js";
import { buildModerationBanResponse } from "./permanentBans.js";

// Account IDs and physical installation keys are separate. A shared browser
// must remain blocked without banning the other users of that browser.
export function gameBan(getBan, userId, deviceKey, browserKey) {
  const ban = getBan({ userId, installId: userId ? String(userId) : "", deviceKey });
  return ban || (browserKey && browserKey !== deviceKey ? getBan({ deviceKey: browserKey }) : null);
}

export function denyGameAccess(res, ban) {
  res.set("Cache-Control", "no-store");
  return res.status(403).json(buildModerationBanResponse(ban));
}

export function gameAccessMiddleware({ readAuth, getBan, rememberInstallation }) {
  return async (req, res, next) => {
    // Logout must remain available, including on a shared device.
    if (req.method === "POST" && /^\/auth\/logout\/?$/i.test(req.path)) return next();
    try {
      const { user, session, browserKey } = await readAuth(req);
      const ban = gameBan(getBan, user?.id, session?.deviceKey, browserKey);
      if (ban) return denyGameAccess(res, ban);
      if (req.method === "POST" && /^\/auth\/(status|login|register|claim-legacy)\/?$/i.test(req.path)) {
        const key = installationKey(req.body?.installId);
        if (key) {
          if (key !== browserKey) rememberInstallation(req, res, key);
          const blockedDevice = getBan({ deviceKey: key });
          if (blockedDevice) return denyGameAccess(res, blockedDevice);
        }
      }
    } catch {
      return res.status(503).json({ ok: false, error: "access_unavailable" });
    }
    next();
  };
}

export function socketBan(socket, getBan) {
  const { authUser, deviceKey, browserKey } = socket.data;
  return gameBan(getBan, authUser?.id, deviceKey, browserKey);
}

export function socketAccessError(socket, getBan) {
  const ban = socketBan(socket, getBan);
  if (!ban) return undefined;
  const error = new Error("moderation_banned");
  error.data = buildModerationBanResponse(ban);
  return error;
}

export function guardGamePackets(socket, getBan) {
  socket.use((packet, next) => {
    const ban = socketBan(socket, getBan);
    if (!ban) return next();
    const ack = packet.at(-1);
    if (typeof ack === "function") ack(buildModerationBanResponse(ban));
    disconnectBannedSocket(socket, ban);
  });
}

function disconnectBannedSocket(socket, ban) {
  socket.emit("moderation:notice", { ...buildModerationBanResponse(ban), action: ban.action });
  socket.disconnect(true);
}

// Catch every open session, even on a different tab, in training or in the lobby.
export function disconnectBannedSockets(sockets, getBan) {
  for (const socket of sockets.values()) {
    const ban = socketBan(socket, getBan);
    if (ban) disconnectBannedSocket(socket, ban);
  }
}
