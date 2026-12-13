(function(){
  'use strict';
  function el(id){return document.getElementById(id);}
  function say(s){el('status').textContent=s;}
  function remember(k,v){try{window.localStorage.setItem('radio-'+k,v);}catch(e){}}
  function recalled(k){try{return window.localStorage.getItem('radio-'+k);}catch(e){return null;}}
  var dial=el('dial'), freq=el('freq'), mode=el('mode'), receiver=el('receiver');
  var custom=el('custom'), button=el('play'), mixer=new Kiwi.Mixer();
  var native=window.RadioMinuitNative;
  function makeSocket(endpoint){
    if(native)return native.socket(endpoint);
    var connection=new WebSocket(endpoint);connection.binaryType='arraybuffer';return connection;
  }
  var record=el('record'), share=el('shareRecording'), recordStatus=el('recordStatus');
  el('recordControls').hidden=!native;
  if(native){
    record.onclick=function(){if(socket&&lastPacket)socket.record();};
    share.onclick=function(){native.shareRecording();};
    window.RadioMinuitRecording=function(event){
      record.textContent=event.active?'■ Terminer le WAV':'● Enregistrer';
      share.hidden=event.active||!event.saved;
      recordStatus.textContent=event.status;
    };
  }
  var spectrum=window.RadioSpectrum && new RadioSpectrum(el('cascade'),el('cascadeStatus'),makeSocket);
  var hz=Kiwi.frequency(recalled('frequency'))||6070, rate=12000;
  var ac=null, player=null, gain=null, wake=null, socket=null, session=null, timeout=null, watchdog=null, last=0, lastPacket=0;
  function allowed(select,value){
    var j;for(j=0;j<select.options.length;j++)if(select.options[j].value===value)return value;
    return select.options[0].value;
  }
  mode.value=allowed(mode,recalled('mode'));
  receiver.value=allowed(receiver,recalled('receiver'));
  custom.value=recalled('custom')||'';
  el('customRow').hidden=receiver.value!=='custom';
  function show(){
    freq.value=String(hz);
    dial.firstChild.nodeValue=hz.toFixed(2)+' ';
    el('modeLabel').textContent=mode.options[mode.selectedIndex].text;
  }
  function setFrequency(input){
    var n=Kiwi.frequency(input);
    if(n===null){say('Saisis une fréquence entre 0,1 et 30 000 kHz, ex. 6,07 MHz.');return false;}
    hz=n;show();remember('frequency',hz);remember('mode',mode.value);
    if(session)session.adjust(hz,mode.value);
    if(spectrum)spectrum.tune(hz);
    if(document.activeElement===freq)freq.blur();
    return true;
  }
  function engine(){
    if(!ac){
      var AC=window.AudioContext||window.webkitAudioContext;
      if(!AC)throw new Error('Audio Web indisponible.');
      ac=new AC();
      var make=ac.createScriptProcessor||ac.createJavaScriptNode;
      if(!make)throw new Error('Audio Web indisponible.');
      player=make.call(ac,2048,1,1);
      gain=(ac.createGain||ac.createGainNode).call(ac);
      player.onaudioprocess=function(e){mixer.render(e.outputBuffer.getChannelData(0),rate,ac.sampleRate);};
      player.connect(gain);gain.connect(ac.destination);
    }
    if(ac.resume){var p=ac.resume();if(p&&p.catch)p.catch(function(){});}
    var silent=ac.createBufferSource();
    silent.buffer=ac.createBuffer(1,128,ac.sampleRate);
    silent.connect(gain);
    (silent.start||silent.noteOn).call(silent,0);
    gain.gain.value=Number(el('volume').value)/100;
  }
  function stop(why){
    var old=socket;socket=null;session=null;clearInterval(wake);clearTimeout(timeout);clearInterval(watchdog);
    if(old){old.onopen=old.onmessage=old.onaudio=old.onerror=old.onclose=null;try{old.close();}catch(e){}}
    record.disabled=true;
    if(spectrum)spectrum.stop();
    mixer.reset();el('lamp').className='lamp';el('signal').textContent='— dBm';el('meter').style.width='0%';button.textContent='▶ ÉCOUTER';
    if(why)say(why);
  }
  function connect(){
    if(socket){stop('Écoute arrêtée.');return;}
    if(!setFrequency(freq.value))return;
    var url=Kiwi.receiver(receiver.value==='custom'?custom.value:receiver.value);
    if(!url){say('Entre une adresse Kiwi valide, avec son port.');return;}
    if(!native&&!window.WebSocket){say('WebSocket indisponible sur cet appareil.');return;}
    try{if(!native)engine();}catch(e){say('Lecture audio non prise en charge.');return;}
    var ws,timestamp=new Date().getTime();
    try{
      ws=makeSocket(url+'/'+timestamp+'/SND');
      if(native)ws.volume(Number(el('volume').value)/100);
    }
    catch(e){say('Connexion impossible. Vérifie l’adresse ou choisis un autre Kiwi.');return;}
    socket=ws;lastPacket=0;last=0;button.textContent='■ STOP';say('Connexion au récepteur…');
    var s=new Kiwi.Session(ws,{
      rate:function(n){rate=n;if(native)ws.rate(n);else mixer.reset();},
      outputRate:function(){return native?44100:ac.sampleRate;},
      freq:function(){return hz;},mode:function(){return mode.value;},
      fail:function(msg){if(socket===ws)stop(msg);},
      audio:function(p){
        if(socket!==ws)return;
        if(!native)mixer.write(p.samples);
        var now=new Date().getTime();
        if(!lastPacket){record.disabled=!native;if(spectrum)spectrum.start(url,timestamp,hz);clearTimeout(timeout);el('lamp').className='lamp on';say('En direct.');}
        lastPacket=now;
        if(now-last>=160){el('signal').textContent=Math.round(p.rssi)+' dBm';el('meter').style.width=Math.min(100,Math.max(0,(p.rssi+120)*1.2))+'%';last=now;}
      }
    });
    session=s;
    ws.onopen=function(){if(socket===ws){s.open();wake=setInterval(function(){s.keep();},5000);}};
    ws.onmessage=function(e){if(socket===ws)s.read(e.data);};
    if(native)ws.onaudio=function(p){if(socket===ws&&s.ready)s.cb.audio(p);};
    ws.onerror=function(e){if(socket===ws)stop(e.message||'Connexion impossible. Récepteur hors ligne, complet ou TLS incompatible.');};
    ws.onclose=function(){if(socket===ws)stop('Le récepteur a fermé la connexion.');};
    timeout=setTimeout(function(){if(socket===ws)stop('Pas d’audio. Essaie un autre récepteur.');},12000);
    watchdog=setInterval(function(){if(socket===ws&&lastPacket&&new Date().getTime()-lastPacket>10000)stop('Flux interrompu. Appuie sur Écouter pour réessayer.');},4000);
  }
  el('tuneForm').onsubmit=function(e){e.preventDefault();setFrequency(freq.value);};
  el('up').onclick=function(){setFrequency(Math.min(30000,hz+Number(el('step').value)).toFixed(2));};
  el('down').onclick=function(){setFrequency(Math.max(0.1,hz-Number(el('step').value)).toFixed(2));};
  mode.onchange=function(){setFrequency(hz);};
  receiver.onchange=function(){
    if(socket)stop('Nouveau récepteur sélectionné. Appuie sur Écouter.');
    el('customRow').hidden=receiver.value!=='custom';remember('receiver',receiver.value);
  };
  custom.onchange=function(){remember('custom',custom.value);};
  el('preset').onchange=function(){
    var v=this.value.split(',');if(v.length!==2)return;mode.value=v[1];setFrequency(v[0]);this.selectedIndex=0;
  };
  el('volume').oninput=el('volume').onchange=function(){var level=Number(this.value)/100;if(native&&socket)socket.volume(level);if(gain)gain.gain.value=level;};
  button.onclick=connect;
  window.addEventListener('pagehide',function(){stop();},false);
  window.RadioMinuitStop=function(){stop('Écoute arrêtée.');};
  window.RadioMinuitTune=setFrequency;
  show();
}());
