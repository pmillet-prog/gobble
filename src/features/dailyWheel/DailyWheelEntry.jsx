import React from 'react';
import { useOptionalApplicationKernel } from '../../app/react/ApplicationRuntimeProvider.jsx';
import { createDailyWheelController } from './createDailyWheelController.js';
import './dailyWheel.css';

const DailyWheelDialog = React.lazy(() => import('./DailyWheelDialog.jsx'));
export default function DailyWheelEntry() {
  const kernel = useOptionalApplicationKernel();
  const [opened, setOpened] = React.useState(false);
  const controller = React.useMemo(() => createDailyWheelController({ onBalance(balance) {
    kernel?.features.prepare('preferences').set('gobblarsBalance', balance);
  } }), [kernel]);
  const state = React.useSyncExternalStore(controller.store.subscribe, controller.store.getState, controller.store.getState);
  React.useEffect(() => controller.start(), [controller]);
  const close = () => { controller.finishPresentation(); setOpened(false); };
  return <>
    {!state.reward && (state.dateId || !state.loading) && <section className="daily-wheel-entry" aria-label="Roue quotidienne">
      <span className="daily-wheel-entry__icon" aria-hidden="true">✦</span>
      <div><strong>La roue quotidienne</strong><p>Un lancer par jour · de 10 à 500 gobblars à gagner</p></div>
      <button type="button" onClick={() => setOpened(true)}>Ouvrir la roue</button>
    </section>}
    {opened && <React.Suspense fallback={<div className="daily-wheel-opening" role="status">La roue se prépare… <button type="button" onClick={close}>Fermer</button></div>}>
      <DailyWheelDialog controller={controller} state={state} onClose={close} />
    </React.Suspense>}
  </>;
}
