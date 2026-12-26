import { installationBanMessage, permanentBanMessage } from "../moderation/permanentBans.js";
import { installationKey } from "../auth/sessionInstallation.js";

export function registerPermanentBanHandlers(socket, {
  disconnectBanned,
  requireModerationAccess, permanentBans, chatAudit, rooms, findModerationTarget, hideChatMessages,
  appendModerationLog, removeSocketPlayerFromRoom, getDeviceKey, listDevicesForUser, onBansChanged,
}) {
  socket.on("moderation:permanent-bans", (_payload, cb) => {
    if (typeof cb !== "function" || !requireModerationAccess(socket, cb)) return;
    cb({ ok: true, bans: permanentBans.list() });
  });

  async function resolveTarget(payload) {
    if (Number.isSafeInteger(payload.seq) && payload.seq > 0) {
      const room = rooms.get(payload.roomId);
      if (!room) return null;
      const author = await chatAudit.findAuthor(room.id, payload.seq);
      return author && { ...author, roomId: room.id, seq: payload.seq };
    }
    if (typeof payload.socketId !== "string" || !payload.socketId.trim()) return null;
    for (const room of rooms.values()) {
      const target = findModerationTarget(room, { socketId: payload.socketId, userId: payload.userId });
      if (target && target.player.connected !== false) {
        return { userId: Number(target.player.userId), nick: target.player.nick, roomId: room.id,
          deviceKey: getDeviceKey(target.socketId) };
      }
    }
    return null;
  }

  socket.on("moderation:permanent-ban", async (payload, cb) => {
    if (typeof cb !== "function" || !requireModerationAccess(socket, cb)) return;
    if (!Number.isSafeInteger(payload?.userId) || payload.userId <= 0) {
      return cb({ ok: false, error: "target_not_found" });
    }
    try {
      const target = await resolveTarget(payload);
      if (target && !target.deviceKey && target.userId === payload.userId) {
        // Old messages lack a session key. Never guess between multiple installations.
        const devices = await listDevicesForUser(target.userId);
        const known = devices.filter(device => !target.at || device.createdAt <= target.at);
        if (known.length === 1) target.deviceKey = installationKey(known[0].installId);
      }
      const moderator = requireModerationAccess(socket, cb);
      if (!moderator) return;
      if (!target || target.userId !== payload.userId || target.nick !== payload.nick) {
        return cb({ ok: false, error: "target_not_found" });
      }
      if (Number(moderator.userId) === target.userId) {
        return cb({ ok: false, error: "cannot_target_self" });
      }
      const now = Date.now();
      const ban = await permanentBans.ban(target, moderator.userId, now);
      if (!ban) return cb({ ok: false, error: "already_banned" });
      onBansChanged?.(ban.userId);
      appendModerationLog({
        t: now, action: ban.action, banId: ban.id, until: null,
        installationBlocked: ban.installationBlocked,
        moderatorUserId: moderator.userId, moderator: moderator.label,
        targetUserId: ban.userId, targetNick: ban.nick, roomId: target.roomId, chatSeq: target.seq,
      });
      const hiding = hideChatMessages(ban.userId);
      for (const room of rooms.values()) {
        for (const [socketId, player] of room.players) {
          const sameAccount = Number(player.userId) === ban.userId;
          if (!sameAccount && (!target.deviceKey || getDeviceKey(socketId) !== target.deviceKey)) continue;
          removeSocketPlayerFromRoom(room, socketId, {
            action: ban.action, roomId: room.id, targetNick: player.nick,
            message: sameAccount ? permanentBanMessage : installationBanMessage, until: null, durationMs: null,
          });
        }
      }
      disconnectBanned?.();
      cb({ ok: true, installationBlocked: ban.installationBlocked, chatHidden: await hiding });
    } catch (error) {
      console.error("[moderation] permanent ban failed", error.code || error.message);
      cb({ ok: false, error: "ban_unavailable" });
    }
  });

  socket.on("moderation:unban", async (payload, cb) => {
    if (typeof cb !== "function") return;
    const moderator = requireModerationAccess(socket, cb);
    if (!moderator) return;
    try {
      const now = Date.now();
      const ban = await permanentBans.revoke(payload?.userId, payload?.id, moderator.userId, now);
      if (!ban) return cb({ ok: false, error: "ban_not_found" });
      onBansChanged?.(ban.userId);
      appendModerationLog({
        t: now, action: "unban", banId: ban.id, targetUserId: ban.userId, targetNick: ban.nick,
        moderatorUserId: moderator.userId, moderator: moderator.label, durationMs: now - ban.createdAt,
      });
      cb({ ok: true, bans: permanentBans.list() });
    } catch (error) {
      console.error("[moderation] unban failed", error.code || error.message);
      cb({ ok: false, error: "ban_unavailable" });
    }
  });
}
