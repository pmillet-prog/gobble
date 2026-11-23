export function registerDailyWheelRoutes(app, { readAccount, persistence, onBalance = () => {} }) {
  const route = claim => async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    try {
      const account = await readAccount(request);
      if (!account) return response.status(401).json({ ok: false, error: 'auth_required' });
      if (claim && request.headers['sec-fetch-site'] === 'cross-site')
        return response.status(403).json({ ok: false, error: 'cross_site' });
      if (claim && !String(request.headers['content-type'] || '').startsWith('application/json'))
        return response.status(415).json({ ok: false, error: 'invalid_request' });
      const result = await persistence.dailyWheel({ userId: Number(account.id), claim,
        expectedDate: claim ? request.body?.dateId : undefined,
        ...(claim && Number.isFinite(request.body?.velocity) ? { velocity: request.body.velocity } : {}) });
      if (!result?.ok) return response.status(result?.error === 'day_changed' ? 409 : 503).json(result || { ok: false });
      if (result.claimed) onBalance(account.id, result.balance);
      return response.json(result);
    } catch (error) {
      console.warn('[daily-wheel]', error.message);
      return response.status(503).json({ ok: false, error: 'daily_wheel_unavailable' });
    }
  };
  app.get('/api/daily/wheel', route(false));
  app.post('/api/daily/wheel', route(true));
}
