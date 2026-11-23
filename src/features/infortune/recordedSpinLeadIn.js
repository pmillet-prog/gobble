import { TAU, normalizeAngle } from './wheelConfig.js';

// Continue the hand's motion into the server's randomly oriented spin without
// teleporting the wheel. Only the recorded physics decides the winning sector.
export function createRecordedSpinLeadIn(angle, spin, startedAt) {
  const direction = Math.sign(spin.velocity);
  const distance = TAU + normalizeAngle(direction * (spin.angle - angle));
  const duration = distance / Math.abs(spin.velocity) * 1000;
  return {
    spin,
    sample(time) {
      const elapsed = Math.max(0, Math.min(duration, time - startedAt));
      return { angle: angle + spin.velocity * elapsed / 1000, done: elapsed >= duration };
    },
  };
}
