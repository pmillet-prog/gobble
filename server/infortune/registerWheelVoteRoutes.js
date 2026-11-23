import { WHEEL_VOTE_ID } from '../../shared/wheelVote.js';

// The poll is retired. Old clients have a mandatory vote dialog and would get
// stuck on an error if these URLs disappeared. A closed response releases that
// dialog, including an already-open ballot, without opening or writing its DB.
export function registerWheelVoteRoutes(app) {
  const closed = (_request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    return response.json({ ok: true, pollId: WHEEL_VOTE_ID, closed: true, eligible: false, vote: null });
  };
  app.get('/api/infortune/vote', closed);
  app.post('/api/infortune/vote', closed);
  app.get('/api/dev/infortune/votes', (_request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    return response.status(410).json({ ok: false, closed: true, error: 'vote_closed' });
  });
}
