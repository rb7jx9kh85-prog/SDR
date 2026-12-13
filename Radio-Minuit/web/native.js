/* UIWebView adapter. The Kiwi handshake stays in kiwi.js; PCM stays native. */
(function () {
  'use strict';
  if (location.protocol !== 'file:' || location.hash !== '#ios') return;

  var queue = [], nextId = 0, wakeup = 0, sockets = {}, pending = false;
  var bridge = document.createElement('iframe');
  bridge.hidden = true;
  document.body.appendChild(bridge);

  function command(id, name, value) {
    queue.push({ id: id, name: name, value: value });
    if (!pending) {
      pending = true;
      // Return to the event loop before requesting a UIWebView delegate callback.
      setTimeout(function () { bridge.src = 'radiominuit://commands/' + (++wakeup); }, 0);
    }
  }

  window.RadioMinuitNative = {
    drain: function () {
      var batch = queue;
      queue = [];
      pending = false;
      return JSON.stringify(batch);
    },
    event: function (event) {
      if (event.id === 0 && event.type === 'recording' && window.RadioMinuitRecording) {
        window.RadioMinuitRecording(event);
        return;
      }
      var socket = sockets[event.id];
      if (!socket || event.id !== socket.id) return;
      if (event.type === 'open') socket.readyState = 1;
      if (event.type === 'error' || event.type === 'close') socket.readyState = 3;
      var callback = socket['on' + event.type];
      if (callback) callback(event);
    },
    shareRecording: function () { command(0, 'shareRecording', null); },
    socket: function (url) {
      var socket = {
        id: ++nextId,
        readyState: 0,
        send: function (message) { command(this.id, 'send', message); },
        rate: function (rate) { command(this.id, 'rate', rate); },
        record: function () { command(this.id, 'record', null); },
        volume: function (volume) { command(this.id, 'volume', volume); },
        close: function () {
          this.readyState = 3;
          delete sockets[this.id];
          command(this.id, 'close', null);
        }
      };
      sockets[socket.id] = socket;
      command(socket.id, 'open', url);
      return socket;
    }
  };
}());
