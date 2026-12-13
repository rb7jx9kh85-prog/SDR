"""Radio Minuit discovery gateway. Python 3.9+, standard library only."""
import hmac
import json
import math
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen

OPENAI_URL = 'https://api.openai.com/v1/responses'
WSPR_URL = 'https://db1.wspr.live/'
WSPR_SOURCE = 'https://wspr.live/'


def get_json(request):
    with urlopen(request, timeout=40) as response:
        return json.loads(response.read(2_000_000))


def coordinates(lat, lon):
    if isinstance(lat, (int, float)) and isinstance(lon, (int, float)):
        if -90 <= lat <= 90 and -180 <= lon <= 180:
            return {'lat': lat, 'lon': lon}
    return {}


def wspr(freq):
    low = max(0, int((freq - 500) * 1000))
    high = int((freq + 500) * 1000)
    query = f"""
        SELECT tx_sign, tx_loc, tx_lat, tx_lon, frequency, time, rx_sign, snr
        FROM wspr.rx
        WHERE time >= now() - INTERVAL 30 MINUTE
          AND frequency BETWEEN {low} AND {high}
        ORDER BY time DESC
        LIMIT 1 BY tx_sign
        LIMIT 12
        FORMAT JSON
    """
    rows = get_json(WSPR_URL + '?' + urlencode({'query': query}))['data']
    return [{
        'name': spot['tx_sign'], 'khz': int(spot['frequency']) / 1000,
        'mode': 'usb', 'source': WSPR_SOURCE,
        'detail': (f"Reçue à {spot['time']} UTC par {spot['rx_sign']} "
                   f"({spot['snr']} dB). Locator déclaré : {spot['tx_loc'] or 'inconnu'}."),
        **(coordinates(spot['tx_lat'], spot['tx_lon']) if spot['tx_loc'] else {})
    } for spot in rows]


def openai(freq):
    key = os.environ.get('OPENAI_API_KEY')
    if not key:
        raise ValueError('OPENAI_API_KEY manque sur le serveur.')
    prompt = (
        f"Recherche des émissions publiques ou balises autour de {freq:.2f} kHz "
        "(±500 kHz) avec la recherche Web, selon les horaires et la date UTC actuels. "
        "Distingue les horaires publiés des observations datées. Une fréquence seule "
        "ne permet pas d’identifier le signal écouté. Donne uniquement des résultats "
        "sourcés, au plus huit. Réponds avec un objet JSON {stations:[{name,khz,mode,"
        "detail,source,lat,lon}]}. mode est am, usb, lsb ou cw. detail est en français. "
        "source est l’URL exacte du document consulté. lat et lon sont null sauf si "
        "la source localise explicitement le site d’émission avec ces coordonnées. "
        "Ne confonds jamais un siège, une zone de réception ou un studio avec le site émetteur."
    )
    payload = {
        'model': os.environ.get('OPENAI_MODEL', 'gpt-5-mini'),
        'tools': [{'type': 'web_search'}],
        'tool_choice': 'required',
        'include': ['web_search_call.action.sources'],
        'input': prompt,
        'max_output_tokens': 2400,
    }
    request = Request(OPENAI_URL, data=json.dumps(payload).encode(),
                      headers={'Authorization': 'Bearer ' + key,
                               'Content-Type': 'application/json'})
    result = get_json(request)
    urls, pieces = set(), []
    for item in result.get('output', []):
        if item.get('type') == 'web_search_call':
            urls.update(s.get('url') for s in item.get('action', {}).get('sources', [])
                        if s.get('url'))
        for part in item.get('content', []):
            if part.get('type') == 'output_text':
                pieces.append(part['text'])
                urls.update(a.get('url') for a in part.get('annotations', []) if a.get('url'))
    raw = ''.join(pieces).strip()
    start, end = raw.find('{'), raw.rfind('}')
    if start < 0 or end < start:
        raise ValueError('La recherche Web n’a pas fourni de résultats structurés.')
    rows = json.loads(raw[start:end + 1])['stations']
    stations = []
    for station in rows[:8]:
        if not isinstance(station, dict):
            continue
        khz, url = station.get('khz'), station.get('source')
        if not isinstance(khz, (int, float)) or not .1 <= khz <= 30000 or abs(khz-freq) > 500:
            continue
        if not isinstance(url, str) or url not in urls or urlsplit(url).scheme != 'https':
            continue
        mode = station.get('mode')
        stations.append({
            'name': str(station.get('name', 'Station'))[:100],
            'khz': khz, 'mode': mode if mode in ('am', 'usb', 'lsb', 'cw') else 'am',
            'detail': str(station.get('detail', 'Horaire publié'))[:300],
            'source': url,
            **coordinates(station.get('lat'), station.get('lon'))
        })
    return stations


class DiscoveryHandler(BaseHTTPRequestHandler):
    def reply(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'X-Radio-Token')
        self.send_header('Access-Control-Allow-Methods', 'GET, OPTIONS')
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.reply(200, {})

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path != '/api/discover':
            return self.reply(404, {'error': 'Route inconnue.'})
        token = os.environ.get('RADIO_DISCOVERY_TOKEN')
        supplied = self.headers.get('X-Radio-Token', '')
        if token and not hmac.compare_digest(token.encode(), supplied.encode()):
            return self.reply(403, {'error': 'Code d’accès du serveur incorrect.'})
        query = parse_qs(url.query)
        kind = query.get('kind', [''])[0]
        try:
            freq = float(query.get('freq', [''])[0])
            if not math.isfinite(freq) or not .1 <= freq <= 30000 or kind not in ('web', 'wspr'):
                raise ValueError()
        except ValueError:
            return self.reply(400, {'error': 'Fréquence ou service invalide.'})
        try:
            stations = wspr(freq) if kind == 'wspr' else openai(freq)
        except ValueError as exc:
            return self.reply(502, {'error': str(exc)})
        except (OSError, KeyError, TypeError):
            return self.reply(502, {'error': 'Le service de recherche ne répond pas.'})
        self.reply(200, {'stations': stations})


if __name__ == '__main__':
    bind = os.environ.get('RADIO_DISCOVERY_BIND', '127.0.0.1')
    if bind != '127.0.0.1' and not os.environ.get('RADIO_DISCOVERY_TOKEN'):
        raise SystemExit('Définis RADIO_DISCOVERY_TOKEN avant toute écoute réseau.')
    port = int(os.environ.get('RADIO_DISCOVERY_PORT', '8765'))
    ThreadingHTTPServer((bind, port), DiscoveryHandler).serve_forever()
