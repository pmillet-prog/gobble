import fs from 'node:fs';

const paris = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
export function tournamentWheelSlot(now) {
  const parts = Object.fromEntries(paris.formatToParts(new Date(now)).map(part => [part.type, part.value]));
  return Number(parts.hour) % 2 === 0 ? `${parts.year}-${parts.month}-${parts.day}T${parts.hour}` : null;
}

// One reservation per room and even Paris hour, retained across server restarts.
// The choice is frozen at the introduction, before announcing the tournament.
export function createTournamentWheelSchedule({ filename, startedAt = Date.now(), read = () => {
  try { return JSON.parse(fs.readFileSync(filename, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
}, write = state => {
  fs.writeFileSync(`${filename}.tmp`, JSON.stringify(state));
  fs.renameSync(`${filename}.tmp`, filename);
} }) {
  // Starting midway through an even hour must not catch up its unused slot.
  // Capture this at server startup, not when the first tournament is selected.
  const startupSlot = tournamentWheelSlot(startedAt);
  let state;
  return { select(room, { enabled, now = Date.now() }) {
    const tournament = room.tournament;
    if (typeof tournament.wheelEnabled === 'boolean') return tournament.wheelEnabled;
    const slot = enabled ? tournamentWheelSlot(now) : null;
    state ??= read();
    const previous = state[room.id];
    const selected = !!slot && slot !== startupSlot &&
      (previous?.slot !== slot || previous?.tournamentId === tournament.id);
    if (selected) {
      const next = { ...state, [room.id]: { slot, tournamentId: tournament.id } };
      write(next); state = next;
    }
    tournament.wheelEnabled = selected;
    return selected;
  } };
}
