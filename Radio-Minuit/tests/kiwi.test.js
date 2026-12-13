const {test}=require('node:test');
const assert=require('node:assert/strict');
const {frequency,receiver,tune,pcm,Mixer,Session}=require('../web/kiwi');
test('fréquences, virgule décimale, bornes et réglage SSB',()=>{
  assert.equal(frequency(' 6,070 MHz '),6070);
  assert.equal(frequency('999 kHz'),999);
  assert.equal(frequency('-5'),null);
  assert.equal(frequency('30001'),null);
  assert.equal(tune(7100,'lsb'),'SET mod=lsb low_cut=-2700 high_cut=-300 freq=7100.00');
  assert.equal(tune(999,'__proto__'),null);
});
test('hôtes Kiwi seulement : pas de credentials, URL injectée ou port invalide',()=>{
  assert.equal(receiver('public.example:8074'),'ws://public.example:8074');
  assert.equal(receiver('https://public.example/kiwi/'),'wss://public.example/kiwi');
  for(const s of ['file:///tmp','ws://a@b/','ws://a:99999','http://evil.test/?x=1','http://test/../foo','javascript:alert(1)'])assert.equal(receiver(s),null);
});
test('décodage PCM, niveaux et audio compressé rejeté',()=>{
  const b=new Uint8Array([83,78,68,0,0,0,0,0,2,28,0x40,0,0xC0,0]);
  assert.deepEqual(Array.from(pcm(b).samples),[.5,-.5]);
  assert.equal(pcm(b).rssi,-73);
  b[3]=128;b[10]=0;b[11]=0x40;
  assert.equal(pcm(b).samples[0],.5);
  b[3]=16;assert.equal(pcm(b),null);
});
test('mélangeur : mise en tampon, rééchantillonnage et reset',()=>{
  const m=new Mixer(),out=new Float32Array(1024);
  m.render(out,12000,48000);assert.equal(out[0],0);
  m.write(new Float32Array(4096).fill(.5));
  m.render(out,12000,48000);assert.equal(out[1000],.5);
  m.reset();m.render(out,12000,48000);assert.equal(out[1000],0);
});
test('handshake Kiwi puis changement de fréquence sans reconnexion',()=>{
  const commands=[];let rate,failed;
  const s=new Session({readyState:1,send:x=>commands.push(x)},{
    outputRate:()=>44100,rate:n=>rate=n,freq:()=>6070,mode:()=>'am',audio:()=>{},fail:x=>failed=x
  });
  s.open();assert.equal(commands[0],'SET auth t=kiwi p=');
  s.read('MSG audio_rate=12000 sample_rate=12000');
  assert.equal(rate,12000);
  assert.ok(commands.includes('SET AR OK in=12000 out=44100'));
  assert.ok(commands.includes('SET compression=0'));
  assert.ok(commands.some(x=>x.endsWith('freq=6070.00')));
  s.adjust(9570,'am');assert.ok(commands.at(-1).endsWith('freq=9570.00'));
  s.read('MSG too_busy=4');assert.match(failed,/complet/);
});
