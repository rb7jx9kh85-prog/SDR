/* KiwiSDR waterfall, a second stream paired to SND by the same timestamp. */
(function (root) {
  'use strict';
  function Spectrum(canvas, status, createSocket) {
    var ctx = canvas.getContext('2d'), width = canvas.width, height = canvas.height;
    var line = ctx.createImageData(width, 1), socket, keep, deadline;
    var frequency, ready, bandwidth;
    var zoom = 5;
    function clear() { ctx.clearRect(0, 0, width, height); }
    function send(text) { if (socket && socket.readyState === 1) socket.send(text); }
    function setZoom() {
      var half = bandwidth / Math.pow(2, zoom + 1);
      var center = Math.max(half, Math.min(bandwidth - half, frequency));
      send('SET zoom=' + zoom + ' cf=' + center.toFixed(2));
    }
    function finish(text) {
      var old = socket;
      socket = null;
      clearInterval(keep);
      clearTimeout(deadline);
      if (old) { old.onopen = old.onmessage = old.onrow = old.onclose = old.onerror = null; old.close(); }
      status.textContent = text;
    }
    function row(bytes, offset) {
      if (bytes.length - offset !== 1024) return;
      clearTimeout(deadline);
      ctx.drawImage(canvas, 0, 0, width, height - 1, 0, 1, width, height - 1);
      for (var i = 0; i < width; i++) {
        var start = Math.floor(i * 1024 / width), end = Math.floor((i + 1) * 1024 / width);
        var peak = 0;
        for (var j = start; j < end; j++) peak = Math.max(peak, bytes[offset + j]);
        var t = Math.max(0, Math.min(1, (peak - 105) / 95));
        line.data[i * 4] = Math.round(8 + 237 * Math.pow(t, 2.6));
        line.data[i * 4 + 1] = Math.round(22 + 231 * Math.pow(t, 1.45));
        line.data[i * 4 + 2] = Math.round(46 + 209 * Math.sqrt(t));
        line.data[i * 4 + 3] = 255;
      }
      ctx.putImageData(line, 0, 0);
      status.textContent = 'Cascade Kiwi · ' + Math.round(bandwidth / Math.pow(2, zoom)) + ' kHz';
    }
    function message(text) {
      if (/\b(?:too_busy|badp=[1-9]|down|redirect)/.test(text)) {
        finish('Cascade indisponible sur ce Kiwi.');
        return;
      }
      var bw = text.match(/\bbandwidth=(\d+)/);
      if (bw && Number(bw[1]) >= 1000) bandwidth = Number(bw[1]) / 1000;
      if (!ready && /\bwf_setup(?:=|\s|$)/.test(text)) {
        ready = true;
        send('SET wf_comp=0');
        setZoom();
        send('SET maxdb=-10 mindb=-110');
        send('SET wf_speed=1');
        send('SET wf_interp=13');
        send('SET keepalive');
      }
    }
    this.tune = function (khz) {
      if (khz !== frequency) {
        frequency = khz;
        if (ready && socket) { clear(); setZoom(); }
      }
    };
    this.stop = function () { finish('Cascade arrêtée'); clear(); };
    this.start = function (base, timestamp, khz) {
      this.stop();
      frequency = khz;
      bandwidth = 30000;
      ready = false;
      status.textContent = 'Connexion de la cascade…';
      try { socket = createSocket(base + '/' + timestamp + '/W/F'); }
      catch (error) { finish('Cascade indisponible.'); return; }
      socket.onopen = function () {
        send('SET auth t=kiwi p=');
        keep = setInterval(function () { send('SET keepalive'); }, 5000);
      };
      socket.onmessage = function (event) {
        if (typeof event.data === 'string') { message(event.data); return; }
        var bytes = new Uint8Array(event.data);
        var tag = String.fromCharCode(bytes[0], bytes[1], bytes[2]);
        if (tag === 'W/F') row(bytes, 16);
        if (tag === 'MSG') {
          var text = '';
          for (var i = 3; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
          message(text);
        }
      };
      socket.onrow = function (event) {
        var data = event.data, bytes = new Uint8Array(data.length / 2);
        for (var i = 0; i < bytes.length; i++) bytes[i] = parseInt(data.substr(i * 2, 2), 16);
        row(bytes, 0);
      };
      socket.onclose = socket.onerror = function () { finish('Cascade indisponible sur ce Kiwi.'); };
      deadline = setTimeout(function () { finish('Aucune trame de cascade reçue.'); }, 12000);
    };
  }
  root.RadioSpectrum = Spectrum;
}(this));
