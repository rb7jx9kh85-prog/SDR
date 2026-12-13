// Un seul canal de réception sur un Kiwi public. Node.js 22+.
const { Session, receiver } = require('../web/kiwi');
const url = process.argv[2] && receiver(process.argv[2]);
if (!url) {
  console.error('Usage : node tests/public-probe.cjs ws://hote:8073');
  process.exit(2);
}

const steps = [
  { khz: 6070, mode: 'am' },
  { khz: 9570, mode: 'am' },
  { khz: 14200, mode: 'usb' }
];
const ws = new WebSocket(url + '/' + Date.now() + '/SND');
ws.binaryType = 'arraybuffer';
let stage = 0, packets = 0, settle = 0, peak = 0, finished = false;
let closing = false, watchdog;
const limit = setTimeout(() => finish(false, 'Délai WebSocket/audio dépassé.'), 20000);

function finish(ok, message) {
  if (finished) return;
  finished = true;
  clearInterval(watchdog);
  clearTimeout(limit);
  if (ws.readyState < WebSocket.CLOSING) ws.close();
  console[ok ? 'log' : 'error'](message);
  process.exitCode = ok ? 0 : 1;
}

const session = new Session(ws, {
  outputRate: () => 44100, rate: () => {},
  freq: () => steps[stage].khz, mode: () => steps[stage].mode,
  fail: message => finish(false, message),
  audio: packet => {
    if (closing || finished) return;
    if (settle > 0) { settle--; return; }
    for (const sample of packet.samples) peak = Math.max(peak, Math.abs(sample));
    if (++packets < 8) return;
    if (peak === 0) return finish(false, 'Le PCM reçu est silencieux.');
    const { khz, mode } = steps[stage];
    console.log(khz + ' kHz ' + mode.toUpperCase() +
      ' • 8 trames SND PCM après commande • ' + packet.rssi.toFixed(1) + ' dBm');
    if (++stage === steps.length) {
      closing = true;
      ws.close(1000, 'STOP');
    } else {
      packets = peak = 0;
      settle = 12;
      session.adjust(steps[stage].khz, steps[stage].mode);
    }
  }
});
ws.onopen = () => {
  session.open();
  watchdog = setInterval(() => session.keep(), 5000);
};
ws.onmessage = event => session.read(event.data);
ws.onerror = event => finish(false, 'WebSocket indisponible : ' +
  (event.error?.message || event.message || 'pas de réponse utilisable'));
ws.onclose = event => finish(closing && event.wasClean, closing && event.wasClean ?
  'Une connexion SND, deux commandes d’accord et fermeture WebSocket confirmée après STOP.' :
  'Connexion fermée sans confirmation de STOP (code ' + event.code + ').');
