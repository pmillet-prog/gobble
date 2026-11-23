import React from 'react';
import { createRoot } from 'react-dom/client';
import DailyHubScreen from '../../src/components/daily/DailyHubScreen.jsx';
import MiniTournamentStartOverlay from '../../src/components/live/MiniTournamentStartOverlay.jsx';
import { setWheelGraphicsPreference } from '../../src/features/infortune/graphics/wheelGraphicsStorage.js';
import '../../src/index.css';

const graphics = new URLSearchParams(location.search).get('graphics') || 'flat';
const instance = crypto.randomUUID();
setWheelGraphicsPreference(graphics);
const noop = () => {};
function Fixture() {
  const [section, setSection] = React.useState('overview');
  const [intro, setIntro] = React.useState(null);
  window.dailyWheelFixture = { graphics, instance, intro: value => setIntro({ phase: 'intro', introEndsAt: Date.now() + 30000, wheelEnabled: value }) };
  return <>
    {!intro && <DailyHubScreen view={{ appView: 'daily', isMobileLayout: innerWidth < 600 }}
      daily={{ dailyStatus: { ready: true, dateId: '2026-11-21' }, dailyBoard: { ready: true }, dailyEntries: [],
        dailySection: section, dailyRankingView: 'today', dailyHistory: { days: [] } }}
      identity={{ installId: 'fixture', selfNick: 'Alice' }}
      preparation={{ shouldPrepareDailyStandaloneView: true, shouldPrepareDailyOrDuelStandaloneView: true }}
      actions={{ setDailySection: setSection, setDailyHistoryIndex: noop, setAppView: noop }}
      renderers={{ renderCrownIcon: noop, renderGobbleBadge: noop, renderHumanDot: noop }} />}
    {intro && <div style={{ position: 'fixed', inset: 0, background: '#0c1d35' }}><MiniTournamentStartOverlay lobby={intro} serverNowMs={Date.now()} /></div>}
  </>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
