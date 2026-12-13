(function () {
  'use strict';
  var status = document.getElementById('discoverStatus');
  var list = document.getElementById('stationList');
  var override = list.getAttribute('data-api-origin');
  var target = override === null ? 'https://minuit-sdr.vercel.app' : override;
  var pending;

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
    if (window.RadioMinuitTune) {
      var tune = append(item, 'button', 'Accorder');
      tune.type = 'button';
      tune.onclick = function () {
        var mode = document.getElementById('mode');
        if (/^(am|usb|lsb|cw)$/.test(row.mode)) mode.value = row.mode;
        window.RadioMinuitTune(kind === 'wspr' ? Math.max(0.1, khz - 1.5) : khz);
      };
    }
    if (/^https:\/\//i.test(row.source || '')) link(item, 'Source', row.source);
    if (typeof row.lat === 'number' && Math.abs(row.lat) <= 90 &&
        typeof row.lon === 'number' && Math.abs(row.lon) <= 180) {
      link(item, kind === 'wspr' ? 'Locator sur Maps' : 'Émetteur sur Maps',
        'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(row.lat + ',' + row.lon));
    }
  }

  function search(kind) {
    var frequency = Kiwi.frequency(document.getElementById('freq').value);
    if (frequency === null) {
      status.textContent = 'Entre une fréquence valide.';
      return;
    }
    if (pending) pending.abort();
    list.innerHTML = '';
    status.textContent = kind === 'wspr' ? 'Recherche des balises…' : 'Recherche des stations…';
    var request = pending = new XMLHttpRequest();
    var bucket = Math.max(0.1, Math.round(frequency / 500) * 500);
    request.open('GET', target + '/api/stations?kind=' + kind + '&freq=' + bucket, true);
    request.timeout = 55000;
    request.onload = function () {
      if (pending !== request) return;
      try {
        var response = JSON.parse(request.responseText);
        if (response.error) { status.textContent = response.error; return; }
        for (var i = 0; i < response.stations.length; i++) display(response.stations[i], kind);
        status.textContent = list.children.length ?
          (kind === 'wspr' ? 'Réceptions signalées dans les 30 dernières minutes.' : 'Correspondances possibles d’après les sources.') :
          'Aucun résultat pour cette bande.';
      } catch (error) {
        status.textContent = 'Réponse du serveur illisible.';
      }
    };
    request.onerror = request.ontimeout = function () {
      if (pending === request) status.textContent = 'Recherche indisponible. Réessaie dans un instant.';
    };
    request.send();
  }

  document.getElementById('findStations').onclick = function () { search('web'); };
  document.getElementById('findSpots').onclick = function () { search('wspr'); };
}());
