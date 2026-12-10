import {config} from './config.js';
import {practiceRPC} from './practice.js';
import {bank} from './bank.js';

const $=id=>document.getElementById(id);
const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
const teamKey='qf_party_team_scores_v23', chessKey='witi-chess-top-five-v02', store='witi-chess-dev-v01';
function read(key,fallback){try{return JSON.parse(localStorage.getItem(key))??fallback}catch{return fallback}}
function write(key,value){try{localStorage.setItem(key,JSON.stringify(value))}catch{}}
let practice=false;
let session=read(store,{}),state=null,clockOffset=0,viewId='home';
let busy=false, queue=Promise.resolve(), roomGeneration=0, pending=0;
let currentTurn=null, utterance=null, rec=null, voiceGeneration=0, retryTimer, micTimer, speechTimer;
let micAttempts=0, readyPending=false, submitting=false;
const save=()=>{if(!practice)write(store,session)};
const status=t=>$('status').textContent=t;
const serverNow=()=>performance.now()+clockOffset;
const seconds=ms=>Math.max(0,Math.ceil(ms/1000));
const self=d=>d.players.find(p=>p.you);
const active=d=>d.players.find(p=>p.key===d.activeKey);
const mine=(turn)=>state?.phase==='playing'&&state.turn===turn&&active(state)?.you;
const remaining=(p,d=state)=>Math.max(0,p.timeMs-(p.key===d.activeKey&&d.startedMs!=null?Math.max(0,serverNow()-d.startedMs):0));
const starting=d=>d.gameStartsMs!=null&&d.gameStartsMs>serverNow();
function screen(id){
  if(id!=='game'){WitiFX.tick(0,false);document.body.classList.remove('critical-screen');for(const [k,v] of Object.entries({'--led':'#39fa7d','--led-dim':'#061409','--panel-glow':'#39fa7d66'}))document.documentElement.style.setProperty(k,v);}
  viewId=id;
  for(const x of ['home','entry','lobby','game','end'])$(x).classList.toggle('hidden',x!==id);
  $('scores').classList.toggle('hidden',id!=='home');
  if(id==='home')renderScores();
}
function sorted(players){return [...players].sort((a,b)=>b.score-a.score||b.timeMs-a.timeMs||a.name.localeCompare(b.name))}
function drawRows(container,players,activeKey,ranked=false){
  const ordered=ranked?sorted(players):players;
  let rank=0;
  $(container).replaceChildren(...ordered.map((p,i)=>{
    const last=ordered[i-1];
    if(!last||p.score!==last.score||p.timeMs!==last.timeMs)rank=i+1;
    const line=document.createElement('div');
    line.className='player-row'+(p.out?' out':'')+(p.key===activeKey?' active':'')+(p.connected===false?' offline':'');
    const name=document.createElement('span'), points=document.createElement('span');
    name.textContent=(ranked?rank+'. ':'')+(p.host?'♛ ':'')+p.name+(p.you?' (you)':'')+(p.out?' — OUT':'')+(p.connected===false?' — OFFLINE':'');
    points.textContent=seconds(remaining(p))+'s · '+p.score+' ✓';
    points.dataset.player=p.key;
    line.append(name,points);
    return line;
  }));
}
function localRows(target,entries,suffix){
  const rows=entries.slice(0,5).map((entry,i)=>{
    const row=document.createElement('div');
    row.className='player-row';
    const name=document.createElement('span'),points=document.createElement('span');
    name.textContent=(i+1)+'. '+entry.name;
    points.textContent=entry.score+suffix;
    row.append(name,points);
    return row;
  });
  $(target).replaceChildren(...rows);
  if(!rows.length)$(target).textContent='No scores yet';
}
function renderScores(){
  const team=read(teamKey,[]).filter(e=>typeof e.team==='string'&&Number.isFinite(e.score));
  localRows('teamScores',team.sort((a,b)=>b.score-a.score||(a.when??0)-(b.when??0)).map(e=>({name:e.team,score:e.score})),' pts');
  localRows('chessScores',read(chessKey,[]),' correct');
}
function saveChess(d){
  const scores=read(chessKey,[]);
  for(const p of d.players){
    const entry={name:p.name,score:p.score};
    const old=scores.findIndex(s=>s.name.toLowerCase()===entry.name.toLowerCase());
    if(old<0)scores.push(entry);
    else if(scores[old].score<entry.score)scores[old]=entry;
  }
  write(chessKey,scores.sort((a,b)=>b.score-a.score||a.name.localeCompare(b.name)).slice(0,5));
}
async function rpc(kind,action,fields={}){
  const start=performance.now();
  if(practice){const data=practiceRPC(kind,action,fields,bank);if(kind==='witi_chess')clockOffset=data.serverMs-performance.now();return data;}
  const r=await fetch(config.url.replace(/\/$/,'')+'/rest/v1/rpc/'+kind,{
    method:'POST',headers:{apikey:config.key,'Content-Type':'application/json'},
    body:JSON.stringify({action,token:session.token,room_code:session.code||null,...fields}),
    signal:AbortSignal.timeout(9000)
  });
  const data=await r.json();
  if(!r.ok)throw Error(data.message||'Room request failed');
  if(kind==='witi_chess')clockOffset=data.serverMs-(start+performance.now())/2;
  return data;
}
function act(action,extras={}){
  if(action==='sync'&&pending)return Promise.resolve(null);
  const generation=roomGeneration;
  pending++;
  const task=queue.then(async()=>{
    if(generation!==roomGeneration||!session.code)return null;
    if(extras.turn!=null&&!mine(extras.turn))return null;
    if(['start','replay'].includes(action)&&state?.phase==='playing')return null;
    try{
      const data=await rpc('witi_chess',action,extras);
      if(generation!==roomGeneration)return null;
      render(data);status('Connected');
      return data;
    }catch(e){if(generation===roomGeneration)status(e.message);return null}
  });
  queue=task.finally(()=>pending--);
  return task;
}
function micStatus(text,on=false){
  $('micStatus').textContent=text;
  $('micStatus').classList.toggle('on',on);
}
function closeRecognition(){
  WitiFX.stop();
  clearTimeout(micTimer);clearTimeout(retryTimer);
  if(!rec)return;
  const old=rec;rec=null;
  old.onstart=old.onresult=old.onerror=old.onend=null;
  try{old.abort()}catch{}
}
function stopVoice(){
  voiceGeneration++;
  closeRecognition();
  clearTimeout(speechTimer);
  if(utterance){utterance.onend=utterance.onerror=null;utterance=null}
  try{window.speechSynthesis?.cancel()}catch{}
}
async function beginAnswerClock(turn){
  if(!mine(turn)||starting(state)||state.startedMs!=null||readyPending)return;
  readyPending=true;
  const data=await act('ready',{turn});
  if(mine(turn)){
    readyPending=false;
    if(!data&&state.startedMs==null){
      micStatus('Clock could not start. Tap microphone or use multiple choice.');
      $('micRetry').classList.remove('hidden');
    }
  }
}
function fallback(turn,message){
  if(!mine(turn))return;
  closeRecognition();
  micStatus(message);
  $('micRetry').classList.toggle('hidden',!SR);
}
function listen(turn){
  if(!mine(turn)||starting(state)||submitting||rec)return;
  if(!SR){fallback(turn,'Voice unavailable. Use multiple choice.');return}
  micAttempts++;
  const generation=voiceGeneration;
  const valid=()=>mine(turn)&&generation===voiceGeneration&&!submitting;
  try{
    const r=new SR();rec=r;
    r.lang='en-GB';r.continuous=false;r.interimResults=true;r.maxAlternatives=1;
    r.onstart=()=>{
      if(!valid())return;
      clearTimeout(micTimer);
      $('micRetry').classList.add('hidden');
      micStatus('🟢 SPEAK NOW — MICROPHONE ACTIVE',true);
      void beginAnswerClock(turn);
      void WitiFX.mic(true);
    };
    r.onresult=event=>{
      if(!valid()||rec!==r)return;
      const result=event.results[event.results.length-1];
      const text=result[0].transcript;
      $('heard').textContent='Heard: '+text;
      if(result.isFinal)void submit(text,/^(pass|skip|don.?t know|i don.?t know|no idea|dunno|next question|give up)[.!]?$/i.test(text.trim())?'pass':'voice');
    };
    r.onerror=event=>{
      if(!valid())return;
      if(event.error==='no-speech')return;
      fallback(turn,'Microphone: '+event.error+'. Tap Enable Microphone or use multiple choice.');
    };
    r.onend=()=>{
      if(rec!==r||!valid())return;
      closeRecognition();
      if(micAttempts<3){
        micStatus('Listening paused…');
        retryTimer=setTimeout(()=>{if(valid())listen(turn)},350);
      }else fallback(turn,'Tap Enable Microphone to listen again, or use multiple choice.');
    };
    micStatus('Getting microphone ready…');
    micTimer=setTimeout(()=>{if(valid()&&rec===r)fallback(turn,'Microphone did not start. Tap Enable Microphone or use multiple choice.')},4000);
    r.start();
  }catch{fallback(turn,'Microphone unavailable. Tap Enable Microphone or use multiple choice.')}
}
function announce(turn,name,question){
  stopVoice();
  micAttempts=0;
  const generation=voiceGeneration;
  const done=()=>{
    if(generation!==voiceGeneration||!mine(turn))return;
    clearTimeout(speechTimer);
    if(utterance){utterance.onend=utterance.onerror=null;utterance=null}
    retryTimer=setTimeout(()=>{if(generation===voiceGeneration)listen(turn)},160);
  };
  if(!window.speechSynthesis||!window.SpeechSynthesisUtterance){done();return}
  micStatus('🔊 QUIZMASTER SPEAKING');
  try{
    const u=new SpeechSynthesisUtterance(name?name+'. '+question:question);
    utterance=u;u.lang='en-GB';u.rate=.95;
    u.onend=done;u.onerror=done;
    speechTimer=setTimeout(()=>{
      if(utterance!==u)return;
      u.onend=u.onerror=null;window.speechSynthesis.cancel();done();
    },Math.max(5500,(name.length+question.length)*140));
    window.speechSynthesis.speak(u);
  }catch{done()}
}
function render(d){
  state=d;
  if(d.phase==='lobby'){
    if(viewId!=='lobby')stopVoice();
    currentTurn=null;screen('lobby');
    $('roomCode').textContent=practice?'LOCAL PRACTICE':d.code;
    $('copy').classList.toggle('hidden',practice);
    $('hostConnection').textContent=d.players.some(p=>p.host&&p.connected===false)?'Host offline — you can leave this room at any time.':'';
    $('difficultyLabel').textContent='Difficulty: '+d.difficulty.toUpperCase();
    drawRows('lobbyPlayers',d.players,null);
    $('hostSettings').classList.toggle('hidden',!d.host);
    if(document.activeElement!==$('difficulty'))$('difficulty').value=d.difficulty;
    return;
  }
  if(d.phase==='ended'){
    if(viewId!=='end'){stopVoice();if(!practice)saveChess(d)}
    currentTurn=null;screen('end');
    const winner=d.players.find(p=>p.key===d.winnerKey);
    $('endTitle').textContent=winner?'🏆 '+winner.name+' WINS!':'GAME OVER';
    drawRows('finalPlayers',d.players,null,true);
    $('endHost').classList.toggle('hidden',!d.host);
    return;
  }
  if(d.phase!=='playing')return;
  screen('game');
  $('gameDifficulty').textContent=d.difficulty.toUpperCase()+' · ROOM '+d.code;
  drawRows('playerBar',d.players,d.activeKey,true);
  paintTurn();
}
function paintTurn(){
  const d=state;
  if(viewId!=='game'||d?.phase!=='playing')return;
  const waiting=starting(d);
  $('turnBody').classList.toggle('hidden',waiting);
  $('countdown').classList.toggle('hidden',!waiting);
  if(waiting){
    WitiFX.tick(0,false);
    const label='GET READY · '+seconds(d.gameStartsMs-serverNow());
    if($('countdown').textContent!==label)$('countdown').textContent=label;
    $('activeName').textContent='GAME STARTING';
    return;
  }
  const player=active(d),local=self(d),q=bank[d.questionId];
  if(!player)return;
  $('activeName').textContent=player.name.toUpperCase()+' — '+(player.you?'YOUR TURN':'ANSWERING');
  $('ownTime').textContent=local?seconds(remaining(local,d)):'—';
  $('ownScore').textContent=local?.score??0;
  $('ownCount').textContent=local?.asked??0;
  if($('question').textContent!==(q?.q||'Loading question…'))$('question').textContent=q?.q||'Loading question…';
  $('bonus').classList.toggle('hidden',player.asked%6!==0);
  for(const id of ['repeat','pass','choicesToggle'])$(id).disabled=!player.you||!q||submitting;
  if(currentTurn!==d.turn){
    currentTurn=d.turn;readyPending=false;
    stopVoice();
    $('choices').classList.add('hidden');$('heard').textContent='';$('feedback').textContent='';
    $('micRetry').classList.toggle('hidden',!player.you||!SR);
    if(player.you&&q)announce(d.turn,player.name,q.q);
    else micStatus('WAITING FOR '+player.name);
  }
  const secs=seconds(remaining(player,d));
  WitiFX.tick(secs,player.you&&d.startedMs!=null&&secs>0,d.turn);
  const hue=secs>30?'#39fa7d':secs>10?'#ffbc39':'#ff4141';
  for(const [k,v] of Object.entries({'--led':hue,'--led-dim':secs>30?'#061409':secs>10?'#251905':'#270606','--panel-glow':hue+'66'}))document.documentElement.style.setProperty(k,v);
  $('fill').style.background=hue;
  $('gameStatus').textContent=player.connected===false?'Active player offline — leave room if needed.':practice?'LOCAL PRACTICE — no server connection':'';
  const display=String(Math.min(99,secs)).padStart(2,'0');
  if($('ledClock').dataset.number!==display){
    $('ledClock').dataset.number=display;
    $('ledClock').innerHTML=display.split('').map(ledDigit).join('');
  }
  $('clock').setAttribute('aria-label',secs+' seconds remaining');
  $('clock').classList.toggle('danger',secs<=10);
  $('clock').classList.toggle('amber',secs>10&&secs<=30);
  $('fill').style.width=Math.min(100,secs/60*100)+'%';
  const bar=$('playerBar').querySelector('[data-player="'+player.key+'"]');
  if(bar)bar.textContent=secs+'s · '+player.score+' ✓';
}
async function submit(text,method){
  const turn=state?.turn;
  if(!mine(turn)||starting(state)||submitting)return;
  const before=self(state).score, generation=roomGeneration;
  submitting=true;
  stopVoice();
  micStatus('SENDING ANSWER…');
  try{
    // A final transcript can arrive before the ready response. Actions run in order.
    if(state.startedMs==null&&!readyPending)await beginAnswerClock(turn);
    const data=await act(method==='pass'?'pass':'answer',method==='pass'?{turn}:{turn,answer:text,method});
    if(data&&generation===roomGeneration)$('feedback').textContent=method==='pass'?'PASS':self(data)?.score>before?'CORRECT!':'INCORRECT';
    else if(mine(turn))fallback(turn,'Answer did not go through. Try again.');
  }finally{if(generation===roomGeneration)submitting=false}
}
const segments={0:'abcdef',1:'bc',2:'abdeg',3:'abcdg',4:'bcfg',5:'acdfg',6:'acdefg',7:'abc',8:'abcdefg',9:'abcdfg'};
function ledDigit(num){const path={a:'M12 6 H48 L42 12 H18 Z',b:'M51 8 L57 14 V47 L51 53 L45 47 V18 Z',c:'M51 58 L57 64 V97 L51 103 L45 97 V64 Z',d:'M12 99 H48 L42 105 H18 Z',e:'M9 58 L15 64 V97 L9 103 L3 97 V64 Z',f:'M9 8 L15 14 V47 L9 53 L3 47 V14 Z',g:'M12 52 H48 L42 58 H18 Z'};return `<svg class="led-digit" viewBox="0 0 60 112" aria-hidden="true">${Object.entries(path).map(([k,p])=>`<path d="${p}" class="${segments[num]?.includes(k)?'led-on':'led-off'}"/>`).join('')}</svg>`}
$('multi').onclick=()=>screen('entry');
$('back').onclick=()=>screen('home');
$('joinChoice').onclick=()=>$('joinForm').classList.toggle('hidden');
$('original').onclick=()=>location.href='./original.html';
async function enter(action){
  if(busy)return;
  const name=$('name').value.trim();
  if(!name){status('Enter your player name');return}
  const code=$('code').value.trim().toUpperCase();
  if(action==='join'&&!/^[A-F0-9]{6}$/.test(code)){status('Enter the six-character room code');return}
  const generation=roomGeneration;session.name=name;session.token||=crypto.randomUUID();save();
  busy=true;
  try{
    const data=await rpc('witi_room',action,{player_name:name,room_code:action==='join'?code:null});
    if(generation!==roomGeneration)return;session.code=data.code;save();await act('sync');
  }catch(e){status(e.message)}finally{busy=false}
}
$('create').onclick=()=>enter('create');$('join').onclick=()=>enter('join');$('name').value=session.name||'';
$('copy').onclick=async()=>{try{await navigator.clipboard.writeText(session.code);status('Code copied')}catch{status('Room code: '+session.code)}};
function leave(){roomGeneration++;stopVoice();practice=false;session={name:session.name};try{localStorage.removeItem(store)}catch{}save();state=null;currentTurn=null;readyPending=false;submitting=false;status('Left room');screen('home')}
$('leaveGame').onclick=leave;$('leaveLobby').onclick=leave;
$('practice').onclick=async()=>{if(busy)return;leave();practice=true;session={name:session.name||'You',token:crypto.randomUUID(),code:'LOCAL0'};await rpc('witi_room','create',{player_name:session.name});await act('sync');};$('endLeave').onclick=leave;
$('settingsToggle').onclick=()=>$('settingsBody').classList.toggle('hidden');
$('saveSettings').onclick=()=>act('settings',{difficulty_choice:$('difficulty').value});
$('start').onclick=()=>act('start');$('again').onclick=()=>act('replay');$('endSettings').onclick=()=>act('lobby');
$('pass').onclick=()=>submit('','pass');
$('repeat').onclick=()=>{if(mine(state?.turn))announce(state.turn,'',bank[state.questionId].q)};
$('micRetry').onclick=()=>{if(mine(state?.turn)){stopVoice();micAttempts=0;listen(state.turn)}};
$('choicesToggle').onclick=()=>{
  const box=$('choices');
  box.classList.toggle('hidden');
  if(box.classList.contains('hidden'))return;
  const q=bank[state.questionId];
  stopVoice();micStatus('Multiple choice');
  $('micRetry').classList.toggle('hidden',!SR);
  box.replaceChildren(...q.options.map(o=>{
    const b=document.createElement('button');b.textContent=o;b.onclick=()=>submit(o,'choice');return b
  }));
  void beginAnswerClock(state.turn);
};
$('showPlayers').onclick=()=>$('playerBar').classList.toggle('hidden');
setInterval(()=>{if(session.code&&!document.hidden)act('sync')},1200);
setInterval(paintTurn,100);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&session.code)act('sync')});
window.addEventListener('online',()=>{if(session.code)act('sync')});
WitiFX.init();screen('home');if(session.code)act('sync');
