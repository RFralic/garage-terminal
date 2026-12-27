// mic.js: Mic monitor (#mic), linked from the bottom of the BBS home. Plays a chosen
// microphone back live, e.g. the mic in the Nothing Ear (3) case through the earbuds.
// Sound stays on the device: nothing is recorded or sent. The mic turns off on Stop, when
// you go to another section, or when this view is taken off the screen.
import { el } from '../lib/ui.js';

export function renderMic(ctx) {
  let audio = null, stream = null, gain = null, wake = null, timer = 0, run = 0;

  const status = el('p', { class: 'muted', role: 'status', style: 'margin:0' }, 'Stopped');
  const go = el('button', { class: 'btn primary big', type: 'button' }, 'Start');
  const level = el('meter', { id: 'mic-level', min: '0', max: '1', value: '0', style: 'width:100%;height:24px' });
  const pick = el('select', { class: 'input', id: 'mic-pick' }, el('option', { value: '' }, 'Default microphone'));
  const volText = el('span', {}, '50%');
  const vol = el('input', { id: 'mic-vol', type: 'range', min: '0', max: '300', value: '50', style: 'width:100%;height:44px;accent-color:var(--b-orange)' });
  const call = el('input', { type: 'checkbox', style: 'width:22px;height:22px;accent-color:var(--b-orange)' });

  function stop(text = 'Stopped') {
    run++;
    clearInterval(timer);
    stream?.getTracks().forEach((t) => t.stop());
    audio?.close();
    wake?.release().catch(() => {});
    audio = stream = gain = wake = null;
    level.value = 0;
    go.textContent = 'Start';
    status.textContent = text;
  }

  async function listMics() {
    const current = pick.value;
    const mics = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId);
    pick.replaceChildren(el('option', { value: '' }, 'Default microphone'),
      ...mics.map((d, i) => el('option', { value: d.deviceId }, d.label || `Microphone ${i + 1}`)));
    pick.value = current;
    if (pick.selectedIndex < 0) pick.value = '';
  }

  async function start() {
    if (!navigator.mediaDevices) { status.textContent = 'This browser can’t use the microphone here.'; return; }
    stop('Starting…');
    const mine = run;
    try {
      audio = new AudioContext({ latencyHint: 'interactive' }); // made during the tap, so sound is allowed
      audio.resume();
      const on = call.checked;
      const want = { echoCancellation: on, noiseSuppression: on, autoGainControl: on };
      if (pick.value) want.deviceId = { exact: pick.value };
      const got = await navigator.mediaDevices.getUserMedia({ audio: want });
      if (mine !== run) { got.getTracks().forEach((t) => t.stop()); return; }
      stream = got;
      const source = audio.createMediaStreamSource(stream);
      const meter = audio.createAnalyser();
      gain = audio.createGain();
      gain.gain.value = vol.value / 100;
      const limiter = audio.createDynamicsCompressor(); // softens sudden loud sounds
      limiter.threshold.value = -12;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.003;
      source.connect(meter);
      source.connect(gain).connect(limiter).connect(audio.destination);

      const track = stream.getAudioTracks()[0];
      track.onended = () => { if (mine === run) stop('The microphone disconnected.'); };
      go.textContent = 'Stop';
      status.textContent = `Listening through: ${track.label || 'default microphone'}`;
      const data = new Float32Array(meter.fftSize);
      timer = setInterval(() => {
        if (!level.isConnected) { stop(); return; } // e.g. BBS access ended
        meter.getFloatTimeDomainData(data);
        level.value = Math.min(1, data.reduce((m, v) => Math.max(m, Math.abs(v)), 0));
      }, 60);
      await listMics();
      const lock = await navigator.wakeLock?.request('screen').catch(() => null);
      if (mine === run) wake = lock ?? null; else lock?.release();
    } catch (err) {
      if (mine !== run) return;
      stop(err.name === 'NotAllowedError'
        ? 'Microphone blocked. Allow it for this site in your browser, and for the browser in your phone’s settings, then try again.'
        : `Couldn’t start: ${err.message}`);
    }
  }

  go.addEventListener('click', () => { if (stream) stop(); else start(); });
  for (const c of [pick, call]) c.addEventListener('change', () => { if (stream) start(); });
  vol.addEventListener('input', () => {
    volText.textContent = `${vol.value}%`;
    if (gain) gain.gain.value = vol.value / 100;
  });
  ctx.cleanup = () => stop();

  ctx.main.replaceChildren(el('section', { class: 'b-sec' },
    el('a', { class: 'link', href: '#boards' }, '← Boards'),
    el('h2', { class: 'sh' }, 'Mic monitor'),
    el('p', { class: 'muted', style: 'margin:0' }, 'Put the earbuds in, press Start, then double-press TALK on the case. Nothing is recorded or sent.'),
    go, status,
    el('label', { for: 'mic-level' }, 'Mic level'), level,
    el('label', { for: 'mic-pick' }, 'Microphone (choose the earbuds or Bluetooth headset)'), pick,
    el('label', { for: 'mic-vol' }, 'Volume: ', volText), vol,
    el('label', { style: 'display:flex;gap:10px;align-items:center;min-height:44px' }, call, 'Call processing (try this if TALK does nothing)')));
}
