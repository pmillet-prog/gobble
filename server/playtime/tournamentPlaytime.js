// A retained room presence was admitted before the limit expired. Restoring
// its socket must not be treated as joining a new tournament. No client flag
// can grant this exception, and the normal disconnect/idle grace still applies.
export function canFinishCurrentTournament(room, player, identity) {
  const userId = Number(identity?.userId);
  if (!player || !Number.isInteger(userId) || userId <= 0 || Number(player.userId) !== userId) return false;
  if (player.trainingPresenceOnly || player.standaloneTraining?.sessionId) return false;

  const preparingRound = Number(room?.roundPreparingSnapshot?.tournament?.round);
  if (room?.roundStartPending && preparingRound > 0) return true;

  const round = room?.currentRound;
  // The last round remains present through the wheel finale and podium, even
  // after room.tournament has been reset to prepare the next tournament.
  return !!round && !round.training && Number(round.tournamentRound) > 0;
}

export function enforcePlaytimeLimitsBetweenTournaments(room, {
  getPlaytimeLimitStatus,
  isBotToken,
  removeSocketPlayerFromRoom,
}) {
  if (!room?.players?.size) return;
  const removals = [];
  for (const [socketId, player] of room.players) {
    if (isBotToken(player?.token)) continue;
    const userId = Number(player?.userId);
    if (!Number.isInteger(userId) || userId <= 0) continue;
    const status = getPlaytimeLimitStatus(userId);
    if (!status?.active || !status.exhausted) continue;
    removals.push({ socketId, notice: {
      type: "playtime_limit",
      action: "playtime_limit_exhausted",
      roomId: room.id,
      message: "Ton contrôle de temps est arrivé à zéro. Tu peux revenir au live demain.",
      playtimeLimit: status,
    } });
  }
  for (const { socketId, notice } of removals) {
    removeSocketPlayerFromRoom(room, socketId, notice);
  }
}
