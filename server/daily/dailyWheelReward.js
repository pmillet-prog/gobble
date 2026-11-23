import { randomInt } from 'node:crypto';
import { DAILY_WHEEL_SECTORS, dailyWheelDate } from '../../shared/dailyWheel.js';
import { createWheelState, launchWheel, stepWheel } from '../../src/features/infortune/wheelPhysics.js';
import { FIXED_STEP, MIN_LAUNCH_SPEED, MAX_LAUNCH_SPEED, PEG_PITCH, TAU, sectorAtPointer } from '../../src/features/infortune/wheelConfig.js';
import { NEEDLE_PAWL } from '../../src/features/infortune/wheelPawlModels.js';

export const DAILY_WHEEL_SCHEMA = `CREATE TABLE IF NOT EXISTS daily_wheel_rewards (
  userId INTEGER NOT NULL, dateId TEXT NOT NULL, sectorIndex INTEGER NOT NULL,
  amount INTEGER NOT NULL, spin TEXT NOT NULL, awardedAt INTEGER NOT NULL,
  PRIMARY KEY (userId, dateId)
);`;

// The gesture supplies speed and direction, never a winning wedge or amount.
// A fresh, uniformly shifted starting wedge keeps every sector equally likely.
export function drawDailyWheelSpin(random = max => randomInt(max), velocity) {
  const angle = PEG_PITCH / 2 + random(24) * TAU / 24;
  const speed = Number.isFinite(velocity) && velocity !== 0
    ? Math.sign(velocity) * Math.max(MIN_LAUNCH_SPEED, Math.min(MAX_LAUNCH_SPEED, Math.abs(velocity)))
    : 9 + random(6001) / 1000;
  const spin = { angle, velocity: speed };
  const state = createWheelState(spin.angle, 0, 1, 1.3, NEEDLE_PAWL);
  launchWheel(state, spin.velocity);
  for (let step = 0; !state.settled && step < 240 * 60; step++) stepWheel(state, FIXED_STEP);
  if (!state.settled) throw new Error('daily_wheel_unsettled');
  const sector = sectorAtPointer(state.angle, state.pawl, NEEDLE_PAWL, DAILY_WHEEL_SECTORS);
  return { spin, sectorIndex: sector.index, amount: sector.amount };
}

// Runs inside the wallet's serialized IMMEDIATE transaction: receipt, balance
// and history commit together, including concurrent requests and lost replies.
export async function dailyWheelReward({ db, readProfile, updateProfile, ledger, now = Date.now, draw = drawDailyWheelSpin },
  { userId, claim = false, expectedDate, velocity } = {}) {
  if (!Number.isSafeInteger(userId) || userId <= 0) return { ok: false, error: 'auth_required' };
  const ts = now(), dateId = dailyWheelDate(ts);
  if (claim && expectedDate !== dateId) return { ok: false, error: 'day_changed', dateId };
  const existing = await db.get('SELECT sectorIndex, amount, spin, awardedAt FROM daily_wheel_rewards WHERE userId = ? AND dateId = ?', userId, dateId);
  if (existing) return { ok: true, dateId, played: true, claimed: false,
    balance: (await readProfile(String(userId)))?.balance,
    reward: { ...existing, spin: JSON.parse(existing.spin) } };
  if (!claim) return { ok: true, dateId, played: false, reward: null };
  const installId = String(userId), profile = await readProfile(installId);
  if (!profile) throw new Error('profile_missing');
  const reward = { ...draw(undefined, velocity), awardedAt: ts }, balance = profile.balance + reward.amount;
  await db.run('INSERT INTO daily_wheel_rewards VALUES (?, ?, ?, ?, ?, ?)',
    userId, dateId, reward.sectorIndex, reward.amount, JSON.stringify(reward.spin), ts);
  await updateProfile(installId, { ...profile, balance, now: ts });
  await ledger(installId, reward.amount, 'daily_wheel', { dateId, sectorIndex: reward.sectorIndex }, ts);
  return { ok: true, dateId, played: true, claimed: true, reward, balance };
}
