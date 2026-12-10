// Local-only simulated opponent. Never sends requests or writes leaderboard records.
let d, nextBot=0, bankIds=[];
export function practiceRPC(kind,action,fields,bank){
 const now=Date.now();
 const player=(key,name,you)=>({key,name,you,host:you,connected:true,timeMs:60000,score:0,asked:0,out:false});
 if(kind==='witi_room'){d={code:'LOCAL0',host:true,phase:'lobby',difficulty:'mixed',turn:0,players:[player('local',fields.player_name,true),player('bot','Practice Bot',false)]};return structuredClone(d)}
 const pick=()=>{d.questionId=bankIds[Math.floor(Math.random()*bankIds.length)]??0};
 const begin=(key)=>{d.activeKey=key;d.turn++;d.startedMs=null;d.players.find(p=>p.key===key).asked++;pick();nextBot=now+2500};
 const finish=(correct)=>{const p=d.players.find(p=>p.key===d.activeKey);p.timeMs=Math.max(0,p.timeMs-(now-(d.startedMs??now)));if(correct&&p.timeMs>0){p.score++;p.timeMs+=p.asked%6===0?20000:10000}if(p.timeMs<=0){p.out=true;d.phase='ended';d.winnerKey=d.players.find(x=>!x.out).key;return}begin(p.you?'bot':'local')};
 if(action==='settings')d.difficulty=fields.difficulty_choice;
 if(action==='lobby')d.phase='lobby';
 if(action==='start'||action==='replay'){bankIds=Object.keys(bank).filter(k=>d.difficulty==='mixed'||bank[k].difficulty===d.difficulty).map(Number);if(!bankIds.length)bankIds=Object.keys(bank).map(Number);d.players=d.players.map(p=>player(p.key,p.name,p.you));d.phase='playing';d.gameStartsMs=now+5000;begin('local')}
 if(d.phase==='playing'&&now>=d.gameStartsMs){if(d.startedMs!=null&&now-d.startedMs>=d.players.find(p=>p.key===d.activeKey).timeMs)finish(false);else if(d.activeKey==='bot'){if(d.startedMs==null)d.startedMs=now;if(now>=nextBot)finish(false)}else if(fields.turn===d.turn){if(action==='ready')d.startedMs??=now;if(action==='answer'||action==='pass'){const q=bank[d.questionId];const norm=x=>String(x??'').trim().toLowerCase();finish(action==='answer'&&[q.answer,...(q.aliases||[])].some(x=>norm(x)===norm(fields.answer)))}}}
 d.serverMs=now;return structuredClone(d);
}
