const CENTERS = 500;
const CACHE_MS = 10 * 60 * 1000;
const cache = new Map();
const callers = new Map();
let nextRequestTimes = [];

function allowRequest(req) {
  const now = Date.now();
  for (const [ip, time] of callers) if (time <= now) callers.delete(ip);
  nextRequestTimes = nextRequestTimes.filter(time => time > now);
  const ip = req.headers['x-vercel-forwarded-for'] || req.socket.remoteAddress;
  if (callers.has(ip) || nextRequestTimes.length >= 12) return false;
  callers.set(ip, now + 20_000);
  nextRequestTimes.push(now + 60_000);
  return true;
}

async function findWebStations(center) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('La recherche Web n’est pas configurée.');
  const prompt = [
    `Utilise la recherche Web pour trouver des émissions ondes courtes et balises publiques à ±500 kHz de ${center} kHz.`,
    'Consulte les grilles de radiodiffusion (ShortwaveSchedule, EiBi, HFCC ou le diffuseur). Inclue des horaires publiés même si l’émission ne passe pas à l’instant précis.',
    'Donne des correspondances possibles, jamais une identification certaine.',
    'Distingue horaires publiés et observations datées. Inclue les heures UTC si elles figurent dans la source.',
    'Réponds en JSON {stations:[{name,khz,mode,detail,source,lat,lon}]} avec au plus huit résultats.',
    'mode vaut am, usb, lsb ou cw. detail est en français. source est l’URL exacte du document consulté.',
    'lat et lon valent null sauf si la source donne explicitement des coordonnées du site d’émission.'
  ].join(' ');
  const models = process.env.OPENAI_MODEL ? [process.env.OPENAI_MODEL] :
    ['gpt-4.1-mini', 'gpt-4o-mini', 'gpt-5-mini', 'gpt-4.1'];
  let response;
  for (const model of models) {
    response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(40_000),
      body: JSON.stringify({
        model, tools: [{ type: 'web_search' }], tool_choice: 'required',
        include: ['web_search_call.action.sources'], input: prompt, max_output_tokens: 4000
      })
    });
    if (response.ok) break;
    const code = String((await response.json().catch(() => ({}))).error?.code || '');
    console.error('OpenAI search failed', response.status, code.replace(/[^a-z_]/gi, ''));
    if (response.status !== 404 && code !== 'unsupported_model') break;
  }
  if (!response.ok) throw new Error('OpenAI n’a pas pu effectuer la recherche.');

  const data = await response.json();
  const urls = new Set();
  let text = '';
  for (const entry of data.output || []) {
    for (const source of entry.action?.sources || []) if (source.url) urls.add(source.url);
    for (const part of entry.content || []) {
      if (part.type !== 'output_text') continue;
      text += part.text;
      for (const annotation of part.annotations || []) if (annotation.url) urls.add(annotation.url);
    }
  }
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  const records = JSON.parse(text.slice(start, end + 1)).stations;
  const verified = new Map(Array.from(urls).map(url => [sourceKey(url), url]).filter(([key]) => key));
  console.info('Station search', center, 'candidates', records.length, 'search URLs', verified.size);
  return records.filter(row =>
    row && typeof row.khz === 'number' && row.khz >= 0.1 && row.khz <= 30000 &&
    Math.abs(row.khz - center) <= 500 && typeof row.source === 'string' &&
    verified.has(sourceKey(row.source))
  ).slice(0, 8).map(row => ({
    name: String(row.name || 'Station').slice(0, 100), khz: row.khz,
    mode: ['am', 'usb', 'lsb', 'cw'].includes(row.mode) ? row.mode : 'am',
    detail: String(row.detail || '').slice(0, 380), source: verified.get(sourceKey(row.source)),
    ...location(row.lat, row.lon)
  }));
}

function sourceKey(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (key.startsWith('utm_')) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    return url.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

function location(lat, lon) {
  if (typeof lat === 'number' && Math.abs(lat) <= 90 &&
      typeof lon === 'number' && Math.abs(lon) <= 180) return {lat, lon};
  return {};
}

async function findSpots(center) {
  const lo = Math.max(0, (center - 500) * 1000);
  const hi = (center + 500) * 1000;
  const query = 'SELECT tx_sign,tx_loc,tx_lat,tx_lon,frequency,time,rx_sign,snr FROM wspr.rx ' +
    'WHERE time>=now()-INTERVAL 30 MINUTE AND frequency BETWEEN ' + lo + ' AND ' + hi +
    ' ORDER BY time DESC LIMIT 1 BY tx_sign LIMIT 12 FORMAT JSON';
  const response = await fetch('https://db1.wspr.live/?query=' + encodeURIComponent(query),
    {signal: AbortSignal.timeout(15_000)});
  if (!response.ok) throw new Error('WSPR.live ne répond pas.');
  const body = await response.json();
  return body.data.map(spot => ({
    name: spot.tx_sign, khz: Number(spot.frequency) / 1000, mode: 'usb',
    source: 'https://wspr.live/',
    detail: `Reçue à ${spot.time} UTC par ${spot.rx_sign} (${spot.snr} dB). Locator : ${spot.tx_loc || 'inconnu'}.`,
    ...(spot.tx_loc ? location(spot.tx_lat, spot.tx_lon) : {})
  }));
}

module.exports = async function stations(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({error:'Méthode indisponible.'});
  const {kind, freq} = req.query;
  const number = typeof freq === 'string' && /^\d+(?:\.\d+)?$/.test(freq) ? Number(freq) : NaN;
  if (!Number.isFinite(number) || number < 0.1 || number > 30000 ||
      !['web', 'wspr'].includes(kind) || Object.keys(req.query).length !== 2) {
    return res.status(400).json({error:'Fréquence ou recherche invalide.'});
  }
  const center = Math.round(number / CENTERS) * CENTERS;
  const cacheKey = kind + ':' + center;
  try {
    let entry = cache.get(cacheKey);
    if (!entry || entry.expires <= Date.now()) {
      if (kind === 'web' && !allowRequest(req)) return res.status(429).json({error:'Réessaie dans quelques instants.'});
      const promise = kind === 'web' ? findWebStations(center) : findSpots(center);
      entry = {promise, expires: Date.now() + (kind === 'web' ? CACHE_MS : 60_000)};
      cache.set(cacheKey, entry);
    }
    const stations = await entry.promise;
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=' + (kind === 'web' ? 300 : 60));
    return res.status(200).json({stations});
  } catch (error) {
    cache.delete(cacheKey);
    console.error('Station discovery:', error.message);
    return res.status(502).json({error: kind === 'web' ? 'Recherche Web indisponible. Réessaie dans un instant.' : 'WSPR.live indisponible.'});
  }
};
