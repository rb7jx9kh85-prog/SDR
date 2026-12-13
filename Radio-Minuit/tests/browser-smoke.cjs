// Chromium local uniquement, sans connexion à un récepteur public.
const http=require('node:http');
const {createHash}=require('node:crypto');
const {spawn}=require('node:child_process');
const {mkdtempSync,readFileSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const types={'/':'text/html','/radio.css':'text/css','/kiwi.js':'text/javascript','/ui.js':'text/javascript','/native.js':'text/javascript','/spectrum.js':'text/javascript','/discovery.js':'text/javascript'};
const commands=[];const opened=[];const sockets=new Set();let closed=0;
const server=http.createServer((req,res)=>{
 if(req.url.startsWith('/api/stations?')){
  res.setHeader('Content-Type','application/json');
  return res.end(JSON.stringify({stations:[{name:'Station test',khz:7110,mode:'usb',lat:46.2,lon:6.1,source:'https://wspr.live/'}]}));
 }
 const type=types[req.url];if(!type){res.writeHead(404);return res.end();}
 res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});
 const file=readFileSync(join(__dirname,'..','web',req.url==='/'?'index.html':req.url.slice(1)),'utf8');
 res.end(req.url==='/'?file.replace('id="stationList"','id="stationList" data-api-origin=""'):file);
});
function frame(data,opcode=2){
 const b=Buffer.from(data);return Buffer.concat([b.length<126?Buffer.from([128|opcode,b.length]):Buffer.from([128|opcode,126,b.length>>8,b.length&255]),b]);
}
server.on('upgrade',(req,s)=>{
 if(!/^\/(?:busy\/)?\d+\/(SND|W\/F)$/.test(req.url))return s.destroy();
 const waterfall=req.url.endsWith('/W/F');opened.push(req.url);
 const accept=createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
 sockets.add(s);
 s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
 let input=Buffer.alloc(0),timer=null;
 const packet=waterfall?Buffer.alloc(1040,189):Buffer.alloc(1034);
 if(waterfall)packet.write('W/F');
 else {
  packet.write('SND');packet.writeUInt16BE(650,8);
  for(let i=0;i<512;i++)packet.writeInt16BE(Math.round(Math.sin(i/4)*10000),10+2*i);
 }
 s.on('data',d=>{
  input=Buffer.concat([input,d]);
  while(input.length>=6){
   let n=input[1]&127,h=2;
   if(n===126){if(input.length<8)return;n=input.readUInt16BE(2);h=4}
   if(n===127||!(input[1]&128))return s.destroy();
   if(input.length<h+4+n)return;
   const op=input[0]&15,k=input.subarray(h,h+4),b=Buffer.from(input.subarray(h+4,h+4+n));
   input=input.subarray(h+4+n);
   for(let j=0;j<n;j++)b[j]^=k[j%4];
   if(op===8){s.end(frame(b,8));return;}
   if(op!==1)continue;
   const text=b.toString();commands.push(text);
   if(text.startsWith('SET auth'))s.write(frame(req.url.startsWith('/busy/')?
    'MSG too_busy=4':waterfall?'MSG bandwidth=30000000 wf_setup=1':'MSG audio_rate=12000 sample_rate=12000'));
   if((text.startsWith('SET mod=')||text==='SET wf_speed=1')&&!timer)timer=setInterval(()=>{if(!s.destroyed)s.write(frame(packet));},42);
  }
 });
 s.on('error',()=>{});
 s.on('close',()=>{clearInterval(timer);sockets.delete(s);closed++;});
});
(async()=>{
 let browser,debug,profile;
 try{
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  const url='http://127.0.0.1:'+server.address().port;
  profile=mkdtempSync(join(tmpdir(),'radio-chrome-'));
  browser=spawn(process.env.CHROMIUM||'chromium',['--headless','--no-sandbox','--disable-dev-shm-usage','--mute-audio','--remote-debugging-port=0','--user-data-dir='+profile,url],{stdio:'ignore'});
  let port;
  for(let i=0;i<100&&!port;i++){try{port=readFileSync(join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];}catch{}if(!port)await delay(50);}
  assert.ok(port,'Chromium doit démarrer');
  const tabs=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  debug=new WebSocket(tabs.find(t=>t.url===url+'/').webSocketDebuggerUrl);
  await new Promise((ok,err)=>{debug.onopen=ok;debug.onerror=err;});
  let id=0;const pending={};
  debug.onmessage=e=>{const m=JSON.parse(e.data);if(pending[m.id]){pending[m.id](m);delete pending[m.id];}};
  const cdp=(method,params)=>new Promise(ok=>{id++;pending[id]=ok;debug.send(JSON.stringify({id,method,params}));});
  const js=async expression=>{
   const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,userGesture:true});
   assert.ifError(r.error);assert.ifError(r.result.exceptionDetails);
   return r.result.result.value;
  };
  async function waitFor(check) {
   for(let i=0;i<50;i++){if(await check())return;await delay(60);}
   assert.fail('Délai du test dépassé');
  }
  const status=()=>js("document.getElementById('status').textContent");
  await cdp('Emulation.setDeviceMetricsOverride',{width:320,height:480,deviceScaleFactor:2,mobile:true});
  assert.equal(await js('document.documentElement.scrollWidth'),320);
  const playBottom = await js("document.getElementById('play').getBoundingClientRect().bottom");
  assert.ok(playBottom<=460, 'Bas du bouton : '+playBottom);
  await js(`var r=document.getElementById('receiver');r.value='custom';r.onchange();
  document.getElementById('custom').value=${JSON.stringify(url+'/busy')};
  document.getElementById('play').click();`);
  await waitFor(async()=>/complet/.test(await status()));
  await waitFor(()=>closed===1);
  await js(`r.options[0].value=${JSON.stringify(url)};
  r.selectedIndex=0;r.onchange();
  document.getElementById('play').click();`);
  await waitFor(async()=>await status()==='En direct.');
  await waitFor(async()=>await js("document.getElementById('cascade').getContext('2d').getImageData(0,0,1,1).data[3]===255"));
  assert.equal(opened[1].replace('/SND','/W/F'),opened[2]);
  await js(`var p=document.getElementById('preset');p.value='9570,am';p.onchange();`);
  await waitFor(()=>commands.includes('SET mod=am low_cut=-4900 high_cut=4900 freq=9570.00'));
  assert.equal(await js("document.getElementById('signal').textContent"),'-62 dBm');
  await js(`p.value='14200,usb';p.onchange();`);
  for(let i=0;i<30&&!commands.some(x=>x.endsWith('freq=14200.00'));i++)await delay(30);
  assert.ok(commands.includes('SET mod=usb low_cut=300 high_cut=2700 freq=14200.00'));
  assert.equal(commands.filter(x=>x.startsWith('SET auth')).length,3);
  assert.equal(await js("document.getElementById('dial').textContent"),'14200.00 kHz');
  assert.equal(await js("document.getElementById('play').click();document.getElementById('status').textContent"),'Écoute arrêtée.');
  await waitFor(()=>closed===3&&sockets.size===0);
  await js("document.getElementById('findSpots').click()");
  await waitFor(async()=>await js("document.querySelectorAll('#stationList li').length===1"));
  assert.equal(await js("document.querySelector('#stationList a[href*=google]').href"),
    'https://www.google.com/maps/search/?api=1&query=46.2%2C6.1');
  await js("document.querySelector('#stationList button').click()");
  assert.equal(await js("document.getElementById('dial').textContent"),'7108.50 kHz');
  console.log('OK : 320 points, Kiwi complet puis changement de récepteur, S-mètre, 6070 → 9570 kHz, USB, cascade appairée, STOP, accord d’un résultat et Google Maps.');
 }finally{
  if(debug)debug.close();if(browser)browser.kill();
  for(const s of sockets)s.destroy();server.close();
  if(profile){await delay(250);try{rmSync(profile,{recursive:true,force:true});}catch{}}
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
