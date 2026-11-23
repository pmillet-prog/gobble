import { createFeatureStore } from '../../app/core/createFeatureStore.js';
import { dailyWheelDate, nextDailyWheelReset } from '../../../shared/dailyWheel.js';
import { dailyWheelApi } from './dailyWheelApi.js';

export function createDailyWheelController({ api = dailyWheelApi, onBalance = () => {},
  timers = globalThis, documentTarget = globalThis.document, now = Date.now } = {}) {
  const store = createFeatureStore({ loading: true, busy: false, error: '', dateId: null, reward: null, presentation: null });
  let active = false, pending = null, midnightTimer = null, generation = 0, presentationGeneration = 0;
  async function request(claim = false, velocity) {
    if (!active || pending || claim && (!store.getState().dateId || store.getState().reward)) return;
    const token = generation, presentationToken = presentationGeneration;
    const abort = new AbortController(); pending = abort;
    store.patch({ error: '', ...(claim ? { busy: true } : { loading: true }) });
    const timeout = timers.setTimeout(() => abort.abort(), 15000);
    try {
      const value = await api({ claim, dateId: store.getState().dateId, signal: abort.signal,
        ...(claim && Number.isFinite(velocity) ? { velocity } : {}) });
      if (!active || token !== generation) return;
      if (Number.isSafeInteger(value.balance)) onBalance(value.balance);
      store.patch({ dateId: value.dateId, reward: value.reward,
        ...(claim && presentationToken === presentationGeneration ? { presentation: value.reward } : {}) });
    } catch (error) {
      if (active && token === generation) store.patch({ error: error.message || 'daily_wheel_unavailable' });
    } finally {
      timers.clearTimeout(timeout);
      if (pending === abort) pending = null;
      if (active && token === generation) store.patch({ busy: false, loading: false });
    }
  }
  function refresh() { if (!store.getState().presentation) return request(); }
  function scheduleMidnight() {
    timers.clearTimeout(midnightTimer);
    midnightTimer = timers.setTimeout(() => {
      if (!active) return;
      void refresh(); scheduleMidnight();
    }, Math.max(1000, nextDailyWheelReset(now()) - now()));
  }
  const foreground = () => { if (!documentTarget?.hidden) { void refresh(); scheduleMidnight(); } };
  return { store, refresh, claim: spin => request(true, spin?.velocity),
    finishPresentation() {
      presentationGeneration++; store.patch({ presentation: null });
      if (store.getState().dateId !== dailyWheelDate(now())) void refresh();
    },
    start() {
      active = true; generation++; void refresh();
      documentTarget?.addEventListener('visibilitychange', foreground);
      scheduleMidnight();
      return () => {
        active = false; generation++; presentationGeneration++; pending?.abort(); pending = null;
        timers.clearTimeout(midnightTimer); documentTarget?.removeEventListener('visibilitychange', foreground);
      };
    },
  };
}
