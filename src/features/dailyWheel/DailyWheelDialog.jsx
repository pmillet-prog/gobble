import React from 'react';
import ViewportOverlay from '../../components/overlays/ViewportOverlay.jsx';
import InfortuneWheelLoading from '../../components/infortune/InfortuneWheelLoading.jsx';
import { DAILY_WHEEL_SECTORS } from '../../../shared/dailyWheel.js';
import { usePerspectiveWheel } from '../../../dev/infortune-perspective/usePerspectiveWheel.js';
import { WheelCanvas } from '../../../dev/infortune-perspective/WheelCanvas.jsx';
import { useCameraTimeline } from '../../../dev/infortune-perspective/useCameraTimeline.js';
import { useWheelSoundtrack } from '../../../dev/infortune-perspective/useWheelSoundtrack.js';
import { DEFAULT_REFLECTIONS } from '../../../dev/infortune-perspective/sphericalReflections.js';

const NO_CONTESTANTS = Object.freeze([]);
const HUB_TITLE = Object.freeze(['LA ROUE', 'QUOTIDIENNE']);
const noop = () => {};
const errors = {
  auth_required: 'Connecte-toi à ton compte pour profiter du lancer quotidien.',
  day_changed: 'Une nouvelle journée a commencé. Actualise la roue pour ton lancer du jour.',
};

function DailyWheelStage({ receipt, onFinished, onReady, onPlaybackError, onClaim, disabled }) {
  const [size, setSize] = React.useState({ width: 960, height: 640 });
  const [introLocked, setIntroLocked] = React.useState(true);
  const started = React.useRef(false);
  const wheel = usePerspectiveWheel(size, DEFAULT_REFLECTIONS, { sectors: DAILY_WHEEL_SECTORS,
    hubTitle: HUB_TITLE, recorded: true, onSpinRequest: onClaim, inputDisabled: disabled, contestants: NO_CONTESTANTS });
  const sound = useWheelSoundtrack(wheel.muted, wheel.audioEvents);
  const ready = wheel.stageStatus.phase === 'ready' && !wheel.renderError;
  const lockIntro = React.useCallback(value => {
    setIntroLocked(value); wheel.setInputLocked(value);
  }, [wheel.setInputLocked]);
  useCameraTimeline({ applyCamera: wheel.setCamera, commitCamera: noop,
    stageReady: ready && sound.ready, spinProgress: wheel.spinProgress,
    setInputLocked: lockIntro, syncIntroAudio: sound.sync, onResultPresented: onFinished });
  React.useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(wheel.scene.current);
    return () => observer.disconnect();
  }, [wheel.scene]);
  React.useEffect(() => { onReady(ready && sound.ready && !introLocked && wheel.view.phase === 'ready'); }, [ready, sound.ready, introLocked, wheel.view.phase, onReady]);
  React.useEffect(() => {
    if (!receipt || !ready || started.current) return;
    if (wheel.playRecordedSpin(receipt.spin)) started.current = true;
  }, [receipt, ready, wheel.playRecordedSpin]);
  React.useEffect(() => { if (wheel.renderError && receipt) onPlaybackError(); }, [wheel.renderError, receipt, onPlaybackError]);
  return <div className="daily-wheel-visual"><div ref={wheel.scene} className="daily-wheel-stage" data-phase={wheel.view.phase}
    {...wheel.wheelEvents}>
    <WheelCanvas wheel={{ ...wheel, daily: true }} label="Roue quotidienne : fais glisser la roue puis relâche pour gagner de 10 à 500 gobblars" />
    <button type="button" className="daily-wheel-stage__sound" onPointerDown={event => event.stopPropagation()} onClick={wheel.toggleSound} aria-label={wheel.muted ? 'Activer le son' : 'Couper le son'}>{wheel.muted ? 'Son coupé' : 'Son activé'}</button>
    {wheel.view.message && <p className="daily-wheel-stage__hint" role="status">{wheel.view.message}</p>}
    {(!ready || !sound.ready) && <div className="daily-wheel-stage__notice">
      {wheel.renderError ? <p role="alert">La roue n’a pas pu s’afficher.</p> : sound.status === 'blocked'
        ? <button type="button" onClick={sound.unlock}>Entrer sur le plateau</button> : <InfortuneWheelLoading />}
      {!wheel.flat && <button type="button" onClick={() => wheel.performance.choose('flat')}>Continuer en 2D</button>}
    </div>}
  </div></div>;
}

export default function DailyWheelDialog({ controller, state, onClose }) {
  const [ready, setReady] = React.useState(false);
  const finished = React.useCallback(() => controller.finishPresentation(), [controller]);
  const showResult = state.reward && !state.presentation;
  return <ViewportOverlay label="Roue quotidienne" onClose={onClose} className="daily-wheel-dialog">
    <header><div><h1>La roue quotidienne</h1><p>Un lancer par jour · 10 à 500 gobblars · renouvelé à minuit, heure de Paris</p></div>
      <button type="button" onClick={onClose} aria-label="Fermer la roue quotidienne">✕</button></header>
    {showResult ? <div className="daily-wheel-prize" role="status"><span aria-hidden="true">✦</span><p>Ton gain du jour</p>
      <strong>{state.reward.amount.toLocaleString('fr-FR')} <small>gobblars</small></strong>
      <p>Ils ont été ajoutés à ton compte. Reviens après minuit pour un nouveau lancer !</p>
      <button type="button" onClick={onClose}>Retour aux grilles quotidiennes</button></div>
      : state.error || state.loading && !state.dateId ? <div className="daily-wheel-prize" role="status">
        <p>{state.error ? errors[state.error] || 'Impossible de vérifier ton lancer. Réessaie : un gain déjà enregistré sera conservé.' : 'Vérification de ton lancer du jour…'}</p>
        {state.error && state.error !== 'auth_required' && <button type="button" onClick={controller.refresh}>Actualiser</button>}
      </div> : <>
        <DailyWheelStage key={state.dateId} receipt={state.presentation} onFinished={finished} onPlaybackError={finished} onReady={setReady}
          onClaim={controller.claim} disabled={state.loading || state.busy || !!state.presentation} />
        <footer><p role="status">{state.presentation ? 'La roue tourne…' : state.busy ? 'Enregistrement de ton lancer…' : 'Fais glisser la roue puis relâche. Toutes les cases sont gagnantes !'}</p>
          <button type="button" disabled={!ready || state.loading || state.busy || !!state.presentation} onClick={() => controller.claim()}>
            {state.presentation ? 'Bonne chance !' : state.busy ? 'Un instant…' : 'Lancer automatiquement'}
          </button></footer>
      </>}
  </ViewportOverlay>;
}
