import { build, createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile, lstat, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { drawDailyWheelSpin } from '../server/daily/dailyWheelReward.js';
import { dailyWheelDate } from '../shared/dailyWheel.js';

const workspace = process.cwd(), testsRoot = path.resolve(workspace, '.tmp/codex-tests');
const run = path.join(testsRoot, `daily-wheel-${Date.now()}`), profile = path.join(run, 'browser');
const reportDir = path.resolve(workspace, '.tmp/daily-wheel-review');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let preview, chrome, connection;
async function noLinks(directory) {
  const stat = await lstat(directory);
  if (stat.isSymbolicLink()) throw new Error(`Refusing reparse point: ${directory}`);
  if (stat.isDirectory()) for (const entry of await readdir(directory)) await noLinks(path.join(directory, entry));
}
async function cleanup() {
  if (connection?.readyState === WebSocket.OPEN) connection.close();
  if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
    const closed = once(chrome, 'exit'); chrome.kill(); await closed;
  }
  await preview?.close();
  const relative = path.relative(testsRoot, path.resolve(run));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Unsafe cleanup path');
  for (const directory of [workspace, path.dirname(testsRoot), testsRoot])
    if ((await lstat(directory)).isSymbolicLink()) throw new Error(`Refusing reparse point: ${directory}`);
  await noLinks(run);
  await rm(run, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
try {
  await mkdir(profile, { recursive: true }); await mkdir(reportDir, { recursive: true });
  if (!process.argv.includes('--browser-only')) {
    await build({ cacheDir: path.join(run, 'build-cache'), logLevel: 'error',
      build: { outDir: path.join(run, 'build'), copyPublicDir: false } });
    console.log('Production compilation passed.');
  }
  let reward = null, claims = 0, statusReads = 0;
  const gestures = [];
  function goldenSpin(velocity) {
    for (let index = 0; index < 24; index++) {
      let n = 0; const value = drawDailyWheelSpin(() => n++ === 0 ? index : 1500, velocity);
      if (value.amount === 500) return value;
    }
    throw new Error('Missing golden sector');
  }
  preview = await createServer({ configFile: false, plugins: [react(), { name: 'daily-wheel-test-api', configureServer(server) {
    server.middlewares.use('/api', async (request, response) => {
      response.setHeader('Content-Type', 'application/json');
      if (request.url !== '/daily/wheel') return response.end(JSON.stringify({ ok: true }));
      if (request.method === 'POST') {
        let raw = ''; for await (const chunk of request) raw += chunk;
        const body = JSON.parse(raw); gestures.push(body.velocity ?? null);
        claims++; reward ||= { ...goldenSpin(body.velocity), awardedAt: Date.now() };
      }
      else statusReads++;
      response.end(JSON.stringify({ ok: true, dateId: dailyWheelDate(), played: !!reward, reward,
        ...(reward ? { balance: 600, claimed: request.method === 'POST' } : {}) }));
    });
  } }], worker: { format: 'es' }, cacheDir: path.join(run, 'vite-cache'), logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/.tmp/**', '**/public/emojis/**'] } },
    optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'react/jsx-dev-runtime', 'three', '@react-three/fiber'] } });
  await preview.listen();
  const origin = `http://127.0.0.1:${preview.httpServer.address().port}`;
  console.log('Isolated fixture preview ready.');
  chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  let port;
  for (let attempt = 0; attempt < 120; attempt++) {
    try { port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); break; } catch { await pause(100); }
  }
  assert.ok(port);
  const targets = await fetch(`http://127.0.0.1:${port}/json`).then(response => response.json());
  connection = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  await once(connection, 'open');
  let sequence = 0; const pending = new Map(), errors = [], failures = [];
  connection.on('message', raw => {
    const message = JSON.parse(raw);
    if (message.id) { const call = pending.get(message.id); pending.delete(message.id); if (message.error) call?.reject(message.error); else call?.resolve(message.result); }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
    if (message.method === 'Network.loadingFailed') failures.push(message.params.errorText);
    if (message.method === 'Network.responseReceived' && message.params.response.status >= 400)
      failures.push(`${message.params.response.status}: ${message.params.response.url}`);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; pending.set(id, { resolve, reject }); connection.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result?.value;
  };
  const waitFor = async (expression, ms = 45000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) { if (await evaluate(expression)) return; await pause(150); }
    throw new Error(`Timed out: ${expression}\n${JSON.stringify(await evaluate('document.body.innerText.slice(-2000)'))}\n${JSON.stringify(errors)}\n${JSON.stringify(failures)}`);
  };
  const click = text => evaluate(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === ${JSON.stringify(text)}).click()`);
  let screenshots = 0;
  const screenshot = async name => { const value = await send('Page.captureScreenshot', { format: 'png' }); await writeFile(path.join(reportDir, name), Buffer.from(value.data, 'base64')); screenshots++; };
  const wheelReady = async (timeout = 45000) => {
    await waitFor(`Array.from(document.querySelectorAll('button')).some(button => button.textContent === 'Entrer sur le plateau' || button.textContent === 'Lancer automatiquement' && !button.disabled)`, timeout);
    if (await evaluate(`Array.from(document.querySelectorAll('button')).some(button => button.textContent === 'Entrer sur le plateau')`)) await click('Entrer sur le plateau');
    await waitFor(`Array.from(document.querySelectorAll('button')).some(button => button.textContent === 'Lancer automatiquement' && !button.disabled)`, timeout);
  };
  const manualSpin = async (touch = false, direction = 1) => {
    const points = await evaluate(`(async () => {
      const stage = document.querySelector('.daily-wheel-stage'), bounds = stage.getBoundingClientRect();
      const angles = Array.from({ length: 7 }, (_, i) => -Math.PI / 2 + ${direction} * i * .4);
      if (stage.dataset.wheelMode === 'flat') {
        const { flatWheelLayout } = await import('/dev/infortune-perspective/flatWheelGeometry.js');
        const layout = flatWheelLayout(bounds.width, bounds.height), scale = layout.side / 640;
        return angles.map(a => ({ x: bounds.left + layout.left + (320 + 192 * Math.cos(a)) * scale,
          y: bounds.top + layout.top + (334 + 192 * Math.sin(a)) * scale }));
      }
      const { createProjection, projectPoint } = await import('/dev/infortune-perspective/projection.js');
      const { cameraAt } = await import('/dev/infortune-perspective/cameraTimeline.js');
      const saved = await fetch('/dev/infortune-perspective/cameraTimeline.saved.json').then(response => response.json());
      const projection = createProjection(bounds.width, bounds.height, cameraAt(saved, 'intro', 5));
      return angles.map(a => { const p = projectPoint(320 + 192 * Math.cos(a), 334 + 192 * Math.sin(a), projection);
        return { x: bounds.left + p.x, y: bounds.top + p.y }; });
    })()`);
    const previousClaims = claims;
    if (touch) await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...points[0], id: 1 }] });
    else await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...points[0], button: 'left', buttons: 1, clickCount: 1 });
    assert.equal(await evaluate(`document.querySelector('.daily-wheel-stage').dataset.phase`), 'dragging');
    for (const point of points.slice(1)) {
      await pause(12);
      if (touch) await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...point, id: 1 }] });
      else await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point, button: 'left', buttons: 1 });
    }
    if (touch) await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    else await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...points.at(-1), button: 'left', buttons: 0, clickCount: 1 });
    await waitFor(`['awaiting', 'launching', 'spinning'].includes(document.querySelector('.daily-wheel-stage')?.dataset.phase)`);
    await waitFor(`document.querySelector('.daily-wheel-prize strong')?.textContent.includes('500')`, 60000);
    assert.equal(claims, previousClaims + 1);
    assert.ok(Number.isFinite(gestures.at(-1)));
    assert.equal(Math.sign(gestures.at(-1)), direction);
    assert.equal(await evaluate(`!!document.querySelector('.daily-wheel-entry')`), false);
  };
  const reload = async () => {
    const previous = await evaluate('window.dailyWheelFixture.instance');
    await send('Page.reload');
    await waitFor(`window.dailyWheelFixture?.instance && window.dailyWheelFixture.instance !== ${JSON.stringify(previous)}`);
  };
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${origin}/scripts/fixtures/daily-wheel.html` });
  await waitFor(`!!document.querySelector('.daily-wheel-entry')`);
  console.log('Daily hub rendered.');
  await screenshot('hub-desktop.png');
  await click('Ouvrir la roue');
  await wheelReady();
  await screenshot('wheel-desktop.png');
  const dimensions = await evaluate(`(() => { const b = document.querySelector('.daily-wheel-stage').getBoundingClientRect(); return { width: b.width, height: b.height }; })()`);
  assert.ok(dimensions.width >= 1000 && dimensions.height >= 500, JSON.stringify(dimensions));
  await manualSpin();
  assert.equal(claims, 1); await screenshot('prize-desktop.png');
  console.log('Desktop manual daily spin, credit and hidden hub entry passed.');
  await click('Retour aux grilles quotidiennes');
  await waitFor(`!document.querySelector('.daily-wheel-dialog') && !document.querySelector('.daily-wheel-entry')`);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await reload();
  await pause(500);
  assert.equal(await evaluate(`!!document.querySelector('.daily-wheel-entry')`), false);
  await screenshot('hub-mobile.png');
  assert.equal(claims, 1);
  reward = null;
  await reload(); await waitFor(`document.querySelector('.daily-wheel-entry')?.textContent.includes('Ouvrir la roue')`);
  await click('Ouvrir la roue');
  await wheelReady();
  await screenshot('wheel-mobile.png');
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await manualSpin(true, -1); await screenshot('prize-mobile.png');
  await click('Retour aux grilles quotidiennes');
  console.log('Mobile touch spin in the reverse direction and hidden receipt after reload passed.');
  await evaluate(`window.dailyWheelFixture.intro(true)`); await pause(500); await screenshot('wheel-announcement-mobile.png');
  assert.equal(await evaluate(`document.querySelector('.mini-tournament-start-title').textContent`), 'Tournoi avec la roue');
  await evaluate(`window.dailyWheelFixture.intro(false)`); await pause(50);
  assert.equal(await evaluate(`document.querySelector('.mini-tournament-start-title').textContent`), 'Début du mini-tournoi');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  reward = null;
  await send('Page.navigate', { url: `${origin}/scripts/fixtures/daily-wheel.html?graphics=light` });
  await waitFor(`window.dailyWheelFixture?.graphics === 'light' && !!document.querySelector('.daily-wheel-entry')`); await click('Ouvrir la roue');
  await wheelReady(120000);
  assert.equal(await evaluate(`document.querySelector('.daily-wheel-stage').dataset.wheelMode`), '3d');
  await screenshot('wheel-3d.png');
  await manualSpin();
  assert.equal(claims, 3);
  console.log('3D manual daily spin passed.');
  await click('Retour aux grilles quotidiennes');
  reward = null; await reload();
  await waitFor(`!!document.querySelector('.daily-wheel-entry')`); await click('Ouvrir la roue'); await wheelReady(120000);
  await click('Lancer automatiquement');
  await waitFor(`document.querySelector('.daily-wheel-prize strong')?.textContent.includes('500')`, 60000);
  assert.equal(claims, 4); assert.equal(gestures.at(-1), null);
  assert.deepEqual(errors, []);
  await writeFile(path.join(reportDir, 'report.json'), JSON.stringify({ passed: true, claims, gestures, statusReads, dimensions, screenshots }, null, 2));
  console.log('Browser checks passed: mouse/touch manual spins, 2D/3D, automatic alternative, exact gold 500, hidden daily entry after credit/reload, classic/special announcement.');
} catch (error) { console.error(error); throw error; }
finally { try { await cleanup(); } catch (error) { console.error(`Cleanup failed; remaining disposable directory: ${run}`); throw error; } }
