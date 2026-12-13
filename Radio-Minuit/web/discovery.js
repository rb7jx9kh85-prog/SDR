(function () {
  'use strict';
  var server = document.getElementById('discoverServer');
  var token = document.getElementById('discoverToken');
  var status = document.getElementById('discoverStatus');
  var list = document.getElementById('stationList');
  var pending;
  try { server.value = localStorage.getItem('radio-discovery') || ''; } catch (error) {}

  function append(parent, tag, text) {
    var node = document.createElement(tag);
    node.textContent = text;
    parent.appendChild(node);
    return node;
  }
  function link(parent, label, url) {
    append(parent, 'a', label).href = url;
  }
  function display(row, kind) {
    var khz = Kiwi.frequency(row.khz);
    if (khz === null) return;
    var item = append(list, 'li', '');
    append(item, 'strong', String(row.name || 'Station') + ' · ' + row.khz + ' kHz');
    append(item, 'p', row.detail || '');
    var tune = append(item, 'button', 'Accorder');
    tune.type = 'button';
    tune.onclick = function () {
      var mode = document.getElementById('mode');
      if (/^(am|usb|lsb|cw)$/.test(row.mode)) mode.value = row.mode;
      window.RadioMinuitTune(kind === 'wspr' ? Math.max(0.1, khz - 1.5) : khz);
    };
    if (/^https:\/\//i.test(row.source || '')) link(item, 'Source', row.source);
    if (typeof row.lat === 'number' && Math.abs(row.lat) <= 90 &&
        typeof row.lon === 'number' && Math.abs(row.lon) <= 180) {
      link(item, kind === 'wspr' ? 'Locator sur Maps' : 'Émetteur sur Maps',
        'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(row.lat + ',' + row.lon));
    }
  }
  function wsprQuery(frequency) {
    var low = Math.max(0, Math.floor((frequency - 500) * 1000));
    var high = Math.floor((frequency + 500) * 1000);
    return 'SELECT tx_sign,tx_loc,tx_lat,tx_lon,frequency,time,rx_sign,snr FROM wspr.rx ' +
      'WHERE time>=now()-INTERVAL 30 MINUTE AND frequency BETWEEN ' + low + ' AND ' + high +
      ' ORDER BY time DESC LIMIT 1 BY tx_sign LIMIT 12 FORMAT JSON';
  }
  function spotRecord(spot) {
    return {name:spot.tx_sign, khz:Number(spot.frequency)/1000, mode:'usb', source:'https://wspr.live/',
      detail:'Reçue à ' + spot.time + ' UTC par ' + spot.rx_sign + ' (' + spot.snr +
        ' dB). Locator : ' + (spot.tx_loc || 'inconnu') + '.',
      lat:spot.tx_loc ? spot.tx_lat : null, lon:spot.tx_loc ? spot.tx_lon : null};
  }
  function search(kind) {
    var base = server.value.replace(/^\s+|\s+$/g, '').replace(/\/+$/, '');
    var direct = kind === 'wspr' && !base;
    if (!direct && !/^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?(?:\/[a-z0-9_/-]*)?$/i.test(base)) {
      status.textContent = 'Entre l’adresse de ton serveur de recherche.';
      return;
    }
    var frequency = Kiwi.frequency(document.getElementById('freq').value);
    if (frequency === null) { status.textContent = 'Entre une fréquence valide.'; return; }
    try { localStorage.setItem('radio-discovery', base); } catch (error) {}
    if (pending) pending.abort();
    list.innerHTML = '';
    status.textContent = kind === 'wspr' ? 'Recherche des réceptions WSPR…' : 'Recherche des horaires publiés…';
    var request = pending = new XMLHttpRequest();
    var url = direct ? 'https://db1.wspr.live/?' + 'query=' + encodeURIComponent(wsprQuery(frequency)) :
      base + '/api/discover?kind=' + kind + '&freq=' + frequency;
    request.open('GET', url, true);
    request.timeout = 55000;
    if (!direct && token.value) request.setRequestHeader('X-Radio-Token', token.value);
    request.onload = function () {
      if (pending !== request) return;
      try {
        var response = JSON.parse(request.responseText);
        if (response.error) { status.textContent = response.error; return; }
        var rows = direct ? response.data.map(spotRecord) : response.stations;
        for (var i = 0; i < rows.length; i++) display(rows[i], kind);
        status.textContent = list.children.length ?
          (kind === 'wspr' ? 'Balises signalées dans les 30 dernières minutes.' : 'Correspondances possibles d’après les sources.') :
          'Aucun résultat proche de cette fréquence.';
      } catch (error) {
        status.textContent = 'Réponse du serveur illisible.';
      }
    };
    request.onerror = request.ontimeout = function () {
      if (pending === request) status.textContent = direct
        ? 'WSPR.live injoignable. Essaie via ton serveur de recherche.'
        : 'Serveur de recherche injoignable.';
    };
    request.send();
  }
  document.getElementById('findStations').onclick = function () { search('web'); };
  document.getElementById('findSpots').onclick = function () { search('wspr'); };
}());
