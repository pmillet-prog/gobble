// Rankings belong to accounts. An installation block applies to new requests,
// never to another account's historical scores on a shared device.
let registry;
let canonicalId;

export function configureCompetitionBans(permanentBans, resolveInstallId = id => id) {
  registry = permanentBans;
  canonicalId = resolveInstallId;
}

export function isCompetitionEligible(player) {
  if (!registry || player?.isBot || player?.isPalier) return true;
  const raw = typeof player === "object"
    ? player?.userId || player?.installId || player?.playerKey
    : player;
  if (!raw) return true;
  const key = String(raw).replace(/^(install|user):/, "");
  const id = Number(player?.userId || (/^[1-9]\d*$/.test(key) ? key : canonicalId(key)));
  return !Number.isSafeInteger(id) || id <= 0 || !registry.get(id);
}

export function competitionBan(userId, deviceKey) {
  return registry?.get(userId, deviceKey) || null;
}

export function excludedCompetitionIds() {
  return registry?.list().map(ban => String(ban.userId)) || [];
}

export function eligibleBoards(boards, limit) {
  return Object.fromEntries(Object.entries(boards).map(([name, rows]) =>
    [name, rows.filter(isCompetitionEligible).slice(0, limit)]));
}
