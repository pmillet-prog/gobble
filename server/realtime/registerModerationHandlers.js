export function registerModerationHandlers(
  socket,
  {
    MODERATION_BAN_5_MIN_MS,
    disconnectBanned,
    chatAudit,
    hideChatMessages,
    sockets,
    appendModerationLog,
    buildModerationPayload,
    findModerationTarget,
    getClientIpFromSocket,
    getRoom,
    getSocketPlayerIdentity,
    listModerationPlayers,
    moderationInstallBans,
    moderationUserBans,
    normalizeInstallId,
    removeSocketPlayerFromRoom,
    requireModerationAccess,
  }
) {
  socket.on("moderation:state", (payload, cb) => {
    const account = requireModerationAccess(socket, cb);
    if (!account) return;
    const requestedRoomId =
      payload && typeof payload.roomId === "string" ? payload.roomId : null;
    const room = getRoom(requestedRoomId || socket.roomId || socket.data?.chatRoomId || "room-4x4");
    if (!room) {
      cb?.({ ok: false, error: "invalid_room", ...buildModerationPayload(socket) });
      return;
    }
    cb?.({
      ok: true,
      ...buildModerationPayload(socket),
      roomId: room.id,
      players: listModerationPlayers(room),
    });
  });

  socket.on("moderation:action", async (payload, cb) => {
    let moderator = requireModerationAccess(socket, cb);
    if (!moderator) return;
    const action = typeof payload?.action === "string" ? payload.action.trim() : "";
    if (action !== "kick" && action !== "ban_5m") {
      cb?.({ ok: false, error: "invalid_action", ...buildModerationPayload(socket) });
      return;
    }
    const requestedRoomId =
      payload && typeof payload.roomId === "string" ? payload.roomId : null;
    const room = getRoom(requestedRoomId || socket.roomId || socket.data?.chatRoomId || "room-4x4");
    if (!room) {
      cb?.({ ok: false, error: "invalid_room", ...buildModerationPayload(socket) });
      return;
    }
    const fromChat = Object.hasOwn(payload, "seq");
    let target;
    if (fromChat) {
      if (!Number.isSafeInteger(payload.seq) || payload.seq <= 0 || !requestedRoomId) {
        return cb?.({ ok: false, error: "target_not_found" });
      }
      let author;
      try {
        author = await chatAudit.findAuthor(room.id, payload.seq);
      } catch (error) {
        console.error("[moderation] chat author lookup failed", error.code || error.message);
        return cb?.({ ok: false, error: "chat_archive_unavailable" });
      }
      moderator = requireModerationAccess(socket, cb);
      if (!moderator) return;
      if (!Number.isSafeInteger(author?.userId) || author.userId <= 0 ||
          author.userId !== payload.userId || author.nick !== payload.nick) {
        return cb?.({ ok: false, error: "target_not_found" });
      }
      // The archived nickname may since have been reused by a different account.
      target = { player: author };
    } else {
      target = findModerationTarget(room, payload || {});
    }
    if (!target?.player) {
      cb?.({
        ok: false,
        error: "target_not_found",
        ...buildModerationPayload(socket),
        players: listModerationPlayers(room),
      });
      return;
    }
    const moderatorIdentity = getSocketPlayerIdentity(socket);
    const targetUserId = Number.isInteger(Number(target.player?.userId))
      ? Number(target.player.userId)
      : null;
    const targetInstallId = normalizeInstallId(target.player?.installId || "");
    if (
      (targetUserId && Number(moderatorIdentity?.userId) === targetUserId) ||
      (targetInstallId && normalizeInstallId(moderatorIdentity?.installId || "") === targetInstallId)
    ) {
      cb?.({ ok: false, error: "cannot_target_self", ...buildModerationPayload(socket) });
      return;
    }
    const sessions = [];
    if (fromChat) {
      for (const client of sockets.values()) {
        if (Number(client.data?.authUser?.id) !== targetUserId) continue;
        const liveRoom = getRoom(client.roomId);
        const activeRoom = liveRoom?.players.has(client.id) ? liveRoom : getRoom(client.data?.chatRoomId);
        if (activeRoom) sessions.push({ room: activeRoom, socketId: client.id });
      }
      if (action === "kick" && !sessions.length) {
        return cb?.({ ok: false, error: "target_offline" });
      }
    } else {
      sessions.push({ room, socketId: target.socketId });
    }
    const now = Date.now();
    const until = action === "ban_5m" ? now + MODERATION_BAN_5_MIN_MS : null;
    if (until) {
      if (targetInstallId) {
        moderationInstallBans.set(targetInstallId, {
          expiresAt: until,
          action,
          moderator: moderator.label || "",
          targetNick: target.player.nick || "",
        });
      }
      if (targetUserId) {
        moderationUserBans.set(String(targetUserId), {
          expiresAt: until,
          action,
          moderator: moderator.label || "",
          targetNick: target.player.nick || "",
        });
      }
    }
    const message =
      action === "ban_5m"
        ? "La modération a suspendu ton accès à Gobble pendant 5 minutes."
        : "Tu as été retiré du live par modération.";
    const notice = {
      action,
      roomId: room.id,
      message,
      until,
      durationMs: until ? MODERATION_BAN_5_MIN_MS : null,
      targetNick: target.player.nick || "",
    };
    appendModerationLog({
      t: now,
      roomId: room.id,
      action,
      moderatorUserId: moderator.userId || null,
      moderator: moderator.label || "",
      targetSocketId: sessions[0]?.socketId || null,
      chatSeq: fromChat ? payload.seq : undefined,
      durationMs: notice.durationMs,
      targetUserId,
      targetInstallId,
      targetNick: target.player.nick || "",
      until,
      ip: getClientIpFromSocket(socket),
    });
    const hiding = until && targetUserId ? hideChatMessages(targetUserId) : null;
    for (const session of sessions) {
      removeSocketPlayerFromRoom(session.room, session.socketId, { ...notice, roomId: session.room.id });
    }
    if (until) disconnectBanned?.();
    const chatHidden = hiding ? await hiding : undefined;
    if (fromChat) return cb?.({ ok: true, action, until, chatHidden });
    cb?.({
      ok: true,
      ...buildModerationPayload(socket),
      roomId: room.id,
      action,
      chatHidden,
      targetNick: target.player.nick || "",
      until,
      players: listModerationPlayers(room),
    });
  });
}
