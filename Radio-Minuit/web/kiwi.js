/* Radio Minuit – standalone KiwiSDR audio client. ES5 for iOS 6. */
(function(root){
  'use strict';
  var modes={am:[-4900,4900],usb:[300,2700],lsb:[-2700,-300],cw:[300,900]};
  function frequency(s){
    var m=String(s).replace(',', '.').match(/^\s*(\d+(?:\.\d+)?)\s*(mhz|khz)?\s*$/i);
    if(!m) return null;
    var n=Number(m[1])*(m[2]&&m[2].toLowerCase()==='mhz'?1000:1);
    return n>=0.1&&n<=30000?Math.round(n*100)/100:null;
  }
  function receiver(s){
    var m=String(s).replace(/^\s+|\s+$/g,'').match(/^(?:(http|https|ws|wss):\/\/)?([a-z0-9.-]+)(?::(\d{1,5}))?(\/[a-z0-9_\/-]*)?$/i);
    if(!m||m[2].indexOf('..')!==-1||m[2].charAt(0)==='.'||m[2].charAt(m[2].length-1)==='.')return null;
    var p=m[3]?Number(m[3]):null;
    if(p!==null&&(p<1||p>65535))return null;
    var scheme=(m[1]||'ws').toLowerCase();
    var path=(m[4]||'').replace(/\/+$/,'');
    return (scheme==='https'||scheme==='wss'?'wss':'ws')+'://'+m[2]+(p!==null?':'+p:(m[1]?'':':8073'))+path;
  }
  function tune(freq, mode){
    if(!Object.prototype.hasOwnProperty.call(modes,mode)||frequency(freq)===null)return null;
    return 'SET mod='+mode+' low_cut='+modes[mode][0]+' high_cut='+modes[mode][1]+' freq='+Number(freq).toFixed(2);
  }
  function pcm(bytes){
    if(bytes.length<12||bytes[0]!==83||bytes[1]!==78||bytes[2]!==68||(bytes[3]&24)||((bytes.length-10)%2))return null;
    var v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    var out=new Float32Array((bytes.length-10)/2),i;
    for(i=0;i<out.length;i++)out[i]=v.getInt16(10+i*2,Boolean(bytes[3]&128))/32768;
    return {samples:out,rssi:v.getUint16(8,false)*0.1-127};
  }
  function Mixer(){
    this.q=new Float32Array(32768);
    this.reset();
  }
  Mixer.prototype.reset=function(){
    this.get=0;this.put=0;this.n=0;this.phase=0;this.play=false;
  };
  Mixer.prototype.write=function(samples){
    var i;
    if(this.n+samples.length>this.q.length)this.reset();
    for(i=0;i<samples.length&&this.n<this.q.length;i++){
      this.q[this.put]=samples[i];this.put=(this.put+1)%this.q.length;this.n++;
    }
  };
  Mixer.prototype.render=function(out, inputRate, outputRate){
    var ratio=inputRate/outputRate,i,k,advance;
    if(!this.play&&this.n>=inputRate*0.22)this.play=true;
    for(i=0;i<out.length;i++){
      if(!this.play||this.n<2){out[i]=0;this.play=false;this.phase=0;continue;}
      k=(this.get+1)%this.q.length;
      out[i]=this.q[this.get]*(1-this.phase)+this.q[k]*this.phase;
      this.phase+=ratio;advance=Math.min(this.n,Math.floor(this.phase));
      this.phase-=advance;this.get=(this.get+advance)%this.q.length;this.n-=advance;
    }
  };
  function Session(socket, cb){
    this.socket=socket;this.cb=cb;this.ready=false;
  }
  Session.prototype.send=function(x){if(this.socket.readyState===1)this.socket.send(x);};
  Session.prototype.open=function(){this.send('SET auth t=kiwi p=');};
  Session.prototype.keep=function(){this.send('SET keepalive');};
  Session.prototype.adjust=function(khz,mode){var s=tune(khz,mode);if(this.ready&&s)this.send(s);};
  Session.prototype.read=function(raw){
    var b=typeof raw==='string'?null:new Uint8Array(raw),s='',i,m,x;
    if(!b)s=raw;
    else if(b[0]===77&&b[1]===83&&b[2]===71){
      for(i=0;i<b.length&&i<32768;i++)s+=String.fromCharCode(b[i]);
    }else if(b[0]===83&&b[1]===78&&b[2]===68){
      x=pcm(b); if(x&&this.ready)this.cb.audio(x);return;
    }
    if(s.substr(0,3)!=='MSG')return;
    if(/\btoo_busy=/.test(s))return this.cb.fail('Récepteur complet. Essaie un autre.');
    if(/\bbadp=[1-9]/.test(s))return this.cb.fail('Accès indisponible ou protégé.');
    if(/\b(?:down|redirect)=/.test(s))return this.cb.fail('Récepteur indisponible. Essaie un autre.');
    m=s.match(/\baudio_rate=(\d+)/);
    if(m)this.send('SET AR OK in='+m[1]+' out='+this.cb.outputRate());
    m=s.match(/\bsample_rate=([0-9.]+)/);
    if(m&&Number(m[1])>=4000&&Number(m[1])<=48000){
      this.cb.rate(Number(m[1]));
      if(!this.ready){
        this.ready=true;
        this.send('SET ident_user=Radio%20Minuit');
        this.send('SET compression=0');
        this.send('SET agc=1 hang=0 thresh=-100 slope=6 decay=1000 manGain=50');
        this.adjust(this.cb.freq(),this.cb.mode());
        this.keep();
      }
    }
  };
  var api={frequency:frequency,receiver:receiver,tune:tune,pcm:pcm,Mixer:Mixer,Session:Session};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else root.Kiwi=api;
}(this));
