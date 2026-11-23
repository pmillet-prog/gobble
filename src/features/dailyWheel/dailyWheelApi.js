export async function dailyWheelApi({ claim = false, dateId, velocity, signal } = {}) {
  const response = await fetch('/api/daily/wheel', { credentials: 'include', cache: 'no-store', signal,
    ...(claim ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dateId, velocity }) } : {}),
  });
  const value = await response.json();
  if (!response.ok || !value.ok) throw new Error(value.error || 'daily_wheel_unavailable');
  return value;
}
