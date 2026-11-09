import './style.css';
import './update.css';
import './v22.css';
import { renderShell } from './ui/shell';
import { LibraryPanels } from './ui/library';
import { installFocusTrap } from './accessibility';
import { GameEngine } from './game/engine';
import { matrix } from './game/pieces';
import { BALANCE, EVENT_BALANCE, UI_BALANCE } from './game/config';
import type { EngineEvent } from './game/types';
import { EventDirector, type EventKind } from './systems/events';
import { CharacterInteractions } from './systems/characters';
import { AudioManager, type SoundCue } from './systems/audio';
import { loadSettings, saveSettings, loadProgress, saveProgress, recordAttempt } from './systems/storage';
import { AttemptSession } from './systems/session';
import { DialoguePool, RESTORATION_LINE } from './systems/dialogue';
import { DispatcherReactions } from './systems/dispatcher';
import { Typewriter, readingDuration } from './systems/text';
import { MediaPlayer, loadManifest } from './systems/media';
import { InputController, type InputAction as Action } from './input';
import { BoardScene, createBoard } from './view';
import { RankingClient, type OnlineSession } from './ranking/client';
import { RankingPanel } from './ui/ranking';
import { FeedbackPanel } from './ui/feedback';
import { FeedbackPushControl } from './ui/feedback-push';
import { ReplayRecorder, RULES_VERSION } from './ranking/replay';

const $ = <T extends HTMLElement = HTMLElement>(selector:string) => document.querySelector<T>(selector)!;
$('#app').innerHTML = renderShell();
const engine = new GameEngine(2026);
const director = new EventDirector(2026);
const characters = new CharacterInteractions(2026);
const audio = new AudioManager();
const dialogue = new DialoguePool();
const writer = new Typewriter();
const session = new AttemptSession();
const settings = loadSettings();
const progress = loadProgress();
const rankingClient = new RankingClient();
settings.best = Math.max(settings.best, ...progress.attempts.map(a => a.score), ...progress.bestAttempts.map(a=>a.score));
audio.setVolume(settings.volume); audio.setVoices(settings.voices);

type State = 'menu'|'playing'|'paused'|'cutscene'|'over';
let state:State = 'menu', previousState:State = 'playing';
let activeModal:string|null = 'menu', settingsReturn = 'menu', libraryReturn = 'menu';
let gameMode:'play'|'demo' = 'play', lastAttemptId:string|null = null;
let rankingReturn='menu', startPending=false, startVersion=0;
let feedbackReturn='menu';
let rankedSession:OnlineSession|null=null, replay:ReplayRecorder|null=null;
let bubbleRemaining = 0, toastRemaining = 0, clearRemaining = 0, promiseMinutes = 15;
let cityBoost = 0, uiClock = 0, crewLeaveRemaining = 0, crewReplyRemaining = 0, nextReaction = 0;
let sceneElapsed = 0, sceneDone = true, sceneCount = 0, sceneHasMedia = false, sceneVideoEnded = false;
let sceneQuoteStarted = false, sceneQuoteRemaining = 0, sceneQuote = '';
let sceneLoadPending=false, sceneVisualElapsed=0;
let mediaGeneration = 0;
const cleanups:Array<()=>void> = [];
function listen(target:EventTarget,name:string,handler:EventListener){target.addEventListener(name,handler);cleanups.push(()=>target.removeEventListener(name,handler));}
function mediaLayer(id:string,parent:HTMLElement,z=1){const e=document.createElement('div');e.id=id;e.className='media-layer';e.style.zIndex=String(z);parent.append(e);return e;}
const media = new MediaPlayer($('#cutscene-media'));
const crewMedia = new MediaPlayer($('#crew-media'));
const residentMedia = new MediaPlayer(mediaLayer('resident-media',$('#district-scene'),2));
const dispatcherMedia = new MediaPlayer(mediaLayer('dispatcher-media',$('.dispatcher-portrait')));
const outageMedia = new MediaPlayer(mediaLayer('outage-media',$('#district-scene')));
const mediaPlayers = [media,crewMedia,residentMedia,dispatcherMedia,outageMedia];
const dispatcherReactions = new DispatcherReactions(dispatcherMedia,visible=>{
  $('.dispatcher-portrait').classList.toggle('has-media',visible);
  if(visible&&state!=='playing')dispatcherMedia.pause();
});
let mediaAssetCount=0;
for(const player of mediaPlayers) player.onCue = cue => audio.play(cue.sound as SoundCue);
const library = new LibraryPanels($('#modal-layer'), { onClose:closeLibrary,audio,getSettings:()=>settings,progress,onProgress:()=>saveProgress(progress) });
const ranking = new RankingPanel($('#modal-layer'),{client:rankingClient,onClose:closeRanking,onLocalRecords:()=>{closeRanking();openLibrary('records');}});
const feedback = new FeedbackPanel($('#modal-layer'),{onClose:closeFeedback,getNickname:()=>rankingClient.player?.nickname??'',onOpenHistory:()=>openFeedback(true)});
const feedbackPush = new FeedbackPushControl(feedback.element,()=>feedback.getReceipts());
listen(window,'feedback-open-history',()=>openFeedback(true));
const disposeFocusTrap = installFocusTrap();
const mediaReady=loadManifest().then(manifest=>{mediaAssetCount=manifest.assets.length;for(const p of mediaPlayers)p.setManifest(manifest);void library.initialize(manifest);});
let voiceFiles:Record<string,string>={};
void fetch('/media/voices.json').then(r=>r.json()).then(data=>{
  if(data?.voices&&typeof data.voices==='object')voiceFiles=Object.fromEntries(Object.entries(data.voices).filter((entry):entry is [string,string]=>typeof entry[1]==='string'));
}).catch(()=>{});
function voice(text:string){if(voiceFiles[text])void audio.playVoice(voiceFiles[text]);}
engine.start('demo'); engine.drainEvents();
const input = new InputController(action,()=>state==='playing'&&activeModal===null,()=>activeModal==='pause-modal'||activeModal===null&&(state==='playing'||state==='cutscene'));
input.setControlMode(settings.controlMode);
const game = createBoard(engine,director,tick);
function boardScene(){return game.scene.getScene('schedule') as BoardScene;}
function formatTime(ms:number){const seconds=Math.floor(ms/1000);return `${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`;}
function text(selector:string,value:string){const el=$(selector);if(el.textContent!==value)el.textContent=value;}
function modal(name:string|null){
  activeModal=name; $('#modal-layer').hidden=name===null;
  for(const e of document.querySelectorAll<HTMLElement>('#modal-layer > section'))e.hidden=e.id!==name;
  if(name) requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>(`#${name} button`)?.focus({preventScroll:true}));
}
function persist(){saveSettings(settings);}
function recordCurrent(outcome:'gameover'|'restart'|'menu'){
  const attempt=session.finish(engine.score,engine.lines,engine.maxCombo,outcome);
  if(attempt&&recordAttempt(progress,attempt)){lastAttemptId=attempt.id;saveProgress(progress);}
  if(engine.score>settings.best){settings.best=engine.score;persist();}
  const online=rankedSession,recording=replay;rankedSession=null;replay=null;
  if(!attempt)return;
  text('#ranking-result-status',gameMode==='demo'?'Демонстраційна спроба збережена локально.':'Результат збережено на цьому пристрої.');
  if(outcome!=='gameover'||!engine.gameOver||!online||!recording)return;
  if(!recording.valid){text('#ranking-result-status','Результат збережено локально. Ця партія перевищила межу онлайн-перевірки.');return;}
  text('#ranking-result-status','Сервер перевіряє партію…');
  const attemptId=attempt.id;
  void rankingClient.submitResult({sessionId:online.sessionId,score:attempt.score,lines:attempt.lines,maxCombo:attempt.maxCombo,durationMs:recording.durationMs,tape:recording.snapshot()},(done,total)=>{if(lastAttemptId===attemptId&&state==='over')text('#ranking-result-status',`Сервер перевіряє партію… ${Math.round(done/total*100)}%`);}).then(response=>{
    if(lastAttemptId===attemptId){const differs=response.result.score!==attempt.score;const message=differs?`Сервер прийняв перевірені ${response.result.score} очок; на пристрої нараховано ${attempt.score}. У рейтингу показується перевірений результат.`:`Сервер прийняв результат.${response.rank?` Ваше місце: ${response.rank}.`:''}`;text('#ranking-result-status',message);ranking.setSubmissionStatus(message,differs);}
  }).catch((error:unknown)=>{
    if(lastAttemptId===attemptId){const message=error instanceof Error?error.message:'Не вдалося отримати підтвердження сервера.';text('#ranking-result-status',`Збережено локально. ${message}`);ranking.setSubmissionStatus(message,true);}
  });
}
function stopMedia(){mediaGeneration++;dispatcherReactions.stop();for(const p of mediaPlayers)if(p!==dispatcherMedia)p.stop();for(const e of document.querySelectorAll('.has-media'))e.classList.remove('has-media');}
function playDispatcher(id='dispatcher_coffee'){
  if(!$('.dispatcher-portrait').getClientRects().length||settings.reducedEffects||state!=='playing')return;
  dispatcherReactions.react(id);
}
function showDispatcher(line:string,animation='dispatcher_shrug'){
  writer.show($('#dispatcher-line'),`«${line}»`,{speed:settings.textSpeed,spaceReveals:false}); voice(line); playDispatcher(animation);
}
function start(mode:'play'|'demo'=gameMode,online:OnlineSession|null=null){
  startVersion++;startPending=false;
  recordCurrent('restart'); gameMode=mode; void audio.unlock(); audio.stopAll(); library.stop(); stopMedia(); writer.reset();
  sceneDone=true;sceneHasMedia=false;sceneVideoEnded=false;sceneElapsed=0;sceneQuoteStarted=false;sceneLoadPending=false;sceneVisualElapsed=0;
  $('#cutscene').hidden=true;$('#cutscene').classList.remove('suspended');$('#cutscene-city').classList.remove('media-ended');
  $('#crew-scene').hidden=true;$('#crew-reply').hidden=true;$('#resident-bubble').hidden=true;$('#resident').classList.remove('visible');
  $('#toast').hidden=true;$('#board-message').hidden=true;
  bubbleRemaining=toastRemaining=clearRemaining=cityBoost=crewLeaveRemaining=crewReplyRemaining=nextReaction=0;
  promiseMinutes=15; uiClock=0;
  const seed=online?.seed??Date.now();engine.start(mode,seed);engine.drainEvents();director.reset(seed);characters.reset(seed);session.begin(mode);input.reset();
  rankedSession=online;replay=online?new ReplayRecorder():null;
  text('#ranking-result-status','');text('#ranking-run-status',online?'ОНЛАЙН · ПАРТІЯ НА ПЕРЕВІРКУ':mode==='demo'?'ДЕМОНСТРАЦІЯ':'ЛОКАЛЬНА ЗМІНА');
  state='playing';previousState='playing';document.body.className=settings.reducedEffects?'reduced':'';modal(null);
  showDispatcher('Користуйтеся швидше','dispatcher_coffee');updateUI();
}
async function requestStart(mode:'play'|'demo'=gameMode){
  if(startPending)return;
  if(mode==='demo'&&import.meta.env.DEV){start(mode);return;}
  if(!rankingClient.player){
    if(import.meta.env.DEV){start('play');return;}
    openRanking(true);toast('Щоб почати рейтингову партію, оберіть нік і підключіться до сервера.',6500);return;
  }
  const version=++startVersion;startPending=true;
  if(state==='playing'||state==='cutscene')pause(true);
  let online:OnlineSession|null=null,notice='';
  try{
    const config=await rankingClient.getConfig();
    if(config.rulesVersion!==RULES_VERSION)throw new Error('Оновіть сторінку, щоб зіграти в глобальний рейтинг.');
    let token:string|undefined;
    if(config.turnstileRequired){openRanking();token=await ranking.getTurnstileToken(config);}
    const candidate=await rankingClient.startSession(token);
    if(candidate.rulesVersion!==RULES_VERSION)throw new Error('Версія правил змінилася. Оновіть сторінку.');
    online=candidate;
  }catch(error:unknown){notice=error instanceof Error?error.message:'Мережа недоступна. Партію не розпочато.';}
  if(version!==startVersion)return;
  if(!online){
    startPending=false;
    if(activeModal==='ranking-modal')closeRanking();else ranking.hide();
    toast(`Партію не розпочато: результат не потрапить до рейтингу. ${notice||'Сервер не видав ігрову сесію.'}`,7000);return;
  }
  ranking.hide();start('play',online);
}
function pause(auto=false){
  if(activeModal&&activeModal!=='pause-modal')return;
  if(state==='playing'||state==='cutscene'){
    previousState=state;state='paused';input.reset();audio.stopAll();for(const p of mediaPlayers)p.pause();
    document.body.classList.add('frozen');if(previousState==='cutscene')$('#cutscene').classList.add('suspended');
    modal('pause-modal');$('#pause-title').innerHTML=auto?'Диспетчер<br><em>відійшов.</em>':'Поки є час,<br><em>завари чай.</em>';
  }else if(state==='paused'&&!auto&&activeModal==='pause-modal'){
    startVersion++;startPending=false;
    state=previousState;input.reset();for(const p of mediaPlayers)p.resume();if(state==='playing')playDispatcher();document.body.classList.remove('frozen');$('#cutscene').classList.remove('suspended');modal(null);
  }
}
function openSettings(){if(state==='playing'||state==='cutscene')pause();settingsReturn=activeModal??'pause-modal';modal('settings-modal');syncSettings();}
function closeSettings(){persist();modal(settingsReturn);}
function openLibrary(kind:'gallery'|'records'){
  if(state==='playing'||state==='cutscene')pause();libraryReturn=activeModal??'pause-modal';
  audio.stopAll();if(kind==='gallery')library.showGallery();else library.showRecords();modal(kind==='gallery'?'gallery-modal':'records-modal');
}
function closeLibrary(){library.stop();audio.stopAll();modal(libraryReturn);}
function openRanking(profileOnly=false){
  if(state==='playing'||state==='cutscene')pause();rankingReturn=activeModal??'pause-modal';
  library.stop();audio.stopAll();ranking.show({profileOnly});modal('ranking-modal');
}
function closeRanking(){ranking.hide();modal(rankingReturn);}
function openFeedback(showReplies=false){
  if(state==='playing'||state==='cutscene')pause();if(activeModal!=='feedback-modal')feedbackReturn=activeModal??'pause-modal';
  library.stop();audio.stopAll();if(showReplies)feedback.showHistory();else feedback.show();modal('feedback-modal');
}
function closeFeedback(){feedback.hide();modal(feedbackReturn);}
function libraryVisible(){return activeModal==='gallery-modal'||activeModal==='records-modal';}
function syncSettings(){
  $<HTMLInputElement>('#volume').value=String(settings.volume);text('#volume-value',`${Math.round(settings.volume*100)}%`);
  $<HTMLInputElement>('#voices').checked=settings.voices;$<HTMLInputElement>('#reduced').checked=settings.reducedEffects;
  $<HTMLInputElement>('#text-speed').value=String(settings.textSpeed);text('#text-speed-value',`${settings.textSpeed} симв/с`);
  $<HTMLSelectElement>('#control-mode').value=settings.controlMode;
  text('#input-mode-label',settings.controlMode==='gestures'?'ДОТИК ↻ · ТЯГНИ ↔ ↓':'ТВІЙ ХІД, ДИСПЕТЧЕРЕ.');
  document.body.dataset.controlMode=settings.controlMode;
  $('#sound-toggle').classList.toggle('muted',settings.volume===0);document.body.classList.toggle('reduced',settings.reducedEffects);
}
function action(a:Action){
  if(a==='pause'){pause();return;}if(a==='restart'){if(state!=='menu'&&activeModal===null)void requestStart();return;}
  if(state!=='playing'||activeModal!==null)return;
  replay?.action(a);
  let changed=false;
  if(a==='left')changed=engine.move(-1);if(a==='right')changed=engine.move(1);if(a==='rotate')changed=engine.rotate();if(a==='soft')changed=engine.softDrop();
  if(a==='hard'){engine.hardDrop();changed=true;}
  if(changed)audio.play(a==='hard'?'drop':a==='rotate'?'rotate':'move');processEngine();updateUI();
}
function toast(message:string,duration=3200){text('#toast',message);$('#toast').hidden=false;toastRemaining=duration;}
function say(resident=true,blackout=false){
  if(!resident){showDispatcher(dialogue.nextDispatcher());return '';}
  if(!$('#resident-bubble').hidden)return $('#resident-bubble').dataset.fullText??$('#resident-bubble').textContent??'';
  const line=dialogue.nextResident(blackout);$('#resident-bubble').hidden=false;$('#resident').classList.add('visible');
  bubbleRemaining=0;writer.show($('#resident-bubble'),line,{speed:settings.textSpeed,spaceReveals:false,onComplete:()=>{bubbleRemaining=Math.max(UI_BALANCE.textReadHoldMs,Array.from(line).length/UI_BALANCE.textReadCharsPerSecond*1000);}});voice(line);
  const apartment=Math.floor(Math.random()*3);$('#district-scene').dataset.apartment=String(apartment);
  if($('#district-scene').getClientRects().length&&!settings.reducedEffects){
    const generation=mediaGeneration;
    void residentMedia.play(['angry_resident_gamer','angry_resident_man','angry_resident_woman'][apartment]!,()=>{$('#district-scene').classList.remove('has-media');$('#resident').classList.remove('visible');}).then(ok=>{
      if(generation===mediaGeneration){$('#district-scene').classList.toggle('has-media',ok);if(state!=='playing')residentMedia.pause();}
    });
  }
  return line;
}
function processEngine(){
  for(const event of engine.drainEvents()){
    if(event.type==='lock'){
      if(event.cleared>0){
        boardScene()?.clearRows(event.rows,event.cleared);audio.play(event.cleared===4?'blackout':event.cleared===1?'clear':'spark');cityBoost=2400;clearRemaining=1200;
        const bonus=event.comboBonus+event.significantBonus;
        text('#board-message',event.cleared===4?'БЛЕКАУТ!':`${event.cleared} ${event.cleared===1?'РЯД':'РЯДИ'} · +${event.lineScore+bonus}${event.combo>1?` · СЕРІЯ ${event.combo}`:''}`);$('#board-message').hidden=false;
        if(event.cleared===4)beginCutscene();else showDispatcher(RESTORATION_LINE,'dispatcher_button');
      }
      if(engine.score>settings.best){settings.best=engine.score;persist();}
    }
    if(event.type==='nextChanged'){
      director.resolveForecast();nextReaction=2000;$('.next-card').classList.add('forecast-changed');
      toast(`Графік змінився: очікували ${event.expected}, отримали ${event.actual}.`,3500);audio.play('warning');showDispatcher('Графік був актуальний, коли ми його малювали','dispatcher_button');
    }
    if(event.type==='gameover')gameOver(event.reason);
  }
  handleDirectorEvents();
}
function gameOver(reason='spawn'){
  if(state==='over')return;recordCurrent('gameover');state='over';input.reset();audio.stopAll();stopMedia();
  $('#crew-scene').hidden=true;$('#cutscene').hidden=true;sceneDone=true;
  text('#over-reason',reason==='overflow'?'Бригада додала ряд — верхня година переповнилася. Покращення виконано.':'Місця для нових відключень вже нема.');
  text('#final-score',engine.score.toLocaleString('uk-UA'));text('#final-lines',String(engine.lines));text('#final-combo',String(engine.maxCombo));text('#final-duration',formatTime(session.durationMs));modal('over-modal');updateUI();
}
function beginCutscene(){
  if(!sceneDone)return;sceneDone=false;sceneCount++;sceneElapsed=0;sceneHasMedia=false;sceneVideoEnded=false;sceneQuoteStarted=false;sceneQuoteRemaining=0;sceneVisualElapsed=0;sceneLoadPending=!settings.reducedEffects;
  state='cutscene';input.reset();audio.stopAll();for(const p of mediaPlayers)p.pause();
  $('#toast').hidden=true;toastRemaining=0;$('#cutscene').hidden=false;$('#cutscene').classList.remove('suspended');$('#cutscene-city').classList.remove('media-ended');$('#skip').hidden=true;
  $('#cutscene-city').dataset.phase='city';writer.clear($('#cutscene-quote'));$('#cutscene-quote').tabIndex=-1;sceneQuote=dialogue.nextResident(true);
  const generation=mediaGeneration,sceneVersion=sceneCount;
  if(!settings.reducedEffects)void mediaReady.then(()=>{
    if(sceneDone||!sceneLoadPending||generation!==mediaGeneration||sceneVersion!==sceneCount)return false;
    return media.play('blackout_city',()=>{if(sceneDone||sceneVersion!==sceneCount)return;sceneVideoEnded=true;$('#cutscene-city').classList.add('media-ended');});
  }).then(ok=>{
    if(generation!==mediaGeneration||sceneDone||sceneVersion!==sceneCount)return;
    if(!sceneLoadPending)return;
    sceneLoadPending=false;sceneVisualElapsed=0;sceneHasMedia=ok;if(ok)sceneVideoEnded=false;$('#cutscene-city').classList.toggle('has-media',ok);if(state==='paused')media.pause();
  });
  updateUI();
}
function finishCutscene(){
  if(sceneDone)return;sceneDone=true;sceneLoadPending=false;audio.stopAll();media.stop();writer.clear($('#cutscene-quote'));
  $('#cutscene-city').classList.remove('has-media','media-ended');$('#cutscene').hidden=true;
  if(state==='cutscene')state='playing';else if(state==='paused'&&previousState==='cutscene')previousState='playing';
  if(state==='playing'){for(const p of mediaPlayers)if(p!==media)p.resume();playDispatcher();}cityBoost=1800;$('#board-message').hidden=true;input.reset();updateUI();
}
function updateScene(dt:number){
  sceneElapsed+=dt;$('#skip').hidden=sceneElapsed<BALANCE.cutsceneSkipAfterMs;
  if(sceneLoadPending){
    text('#cutscene-caption','Район ще світиться…');
    if(sceneElapsed<UI_BALANCE.sceneMediaWaitMs)return;
    sceneLoadPending=false;media.stop();sceneVisualElapsed=0;
  }
  sceneVisualElapsed+=dt;
  const duration=settings.reducedEffects?BALANCE.reducedCutsceneMs:sceneHasMedia?Math.min(30000,Math.max(1000,media.durationMs||BALANCE.cutsceneMs)):BALANCE.cutsceneMs;
  const visualTime=sceneHasMedia?(sceneVideoEnded?duration:media.playbackTimeMs):sceneVisualElapsed;
  const n=visualTime/duration;$('#skip').hidden=sceneElapsed<BALANCE.cutsceneSkipAfterMs;
  const phase=n<.22?'city':n<.324?'approach':n<.39?'impact':n<.49?'dark':n<.59?'silence':n<.84?'shout':'generator';
  const city=$('#cutscene-city');if(city.dataset.phase!==phase){city.dataset.phase=phase;if(!sceneHasMedia&&phase==='impact')audio.play('explosion');if(!sceneHasMedia&&phase==='generator')audio.play('generator');}
  if(n>=.59&&!sceneQuoteStarted){sceneQuoteStarted=true;writer.show($('#cutscene-quote'),sceneQuote,{speed:settings.textSpeed,onComplete:()=>{sceneQuoteRemaining=Math.max(UI_BALANCE.textReadHoldMs,sceneQuote.length/UI_BALANCE.textReadCharsPerSecond*1000);}});voice(sceneQuote);}
  text('#cutscene-caption',({city:'Район ще світиться…',approach:'Трансформатор мав інші плани.',impact:'Оце так комбо.',dark:'Блекаут зараховано.',silence:'…',shout:'Сусіди передають привіт.',generator:'Заводимо генератор. Працюємо далі.'} as Record<string,string>)[phase]);
  if(sceneQuoteStarted&&!writer.isTyping($('#cutscene-quote')))sceneQuoteRemaining=Math.max(0,sceneQuoteRemaining-dt);
  const finishedVisual=sceneHasMedia?sceneVideoEnded||sceneVisualElapsed>duration+UI_BALANCE.sceneMediaStallMs:sceneVisualElapsed>=duration;
  if(finishedVisual&&sceneQuoteStarted&&!writer.isTyping($('#cutscene-quote'))&&sceneQuoteRemaining<=0)finishCutscene();
}
function playOutage(kind:'scheduled'|'emergency'){
  if(!$('#district-scene').getClientRects().length||settings.reducedEffects)return;const generation=mediaGeneration;
  void outageMedia.play(kind==='scheduled'?'scheduled_outage':'emergency_outage',()=>{
    if(kind==='emergency'&&director.current?.kind==='emergency'&&director.current.phase==='active'&&state!=='over')void outageMedia.play('emergency_outage_loop').then(()=>{if(state!=='playing')outageMedia.pause();});
  }).then(()=>{if(generation===mediaGeneration&&state!=='playing')outageMedia.pause();});
}
function showCrew(){
  crewLeaveRemaining=0;$('#crew-scene').hidden=false;$('#crew-reply').hidden=true;crewReplyRemaining=0;writer.clear($('#crew-reply'));
  $('#crew-scene').dataset.phase='arrive';text('#crew-caption','Бригада вже їде. Тримайтесь.');
}
function handleDirectorEvents(){
  for(const event of director.drainEvents()){
    if(state==='over'||state==='menu')continue;
    if(event.type==='warning'){audio.play('warning');say(false);if(event.kind==='crew')showCrew();}
    if(event.type==='begin'){
      if(event.kind==='forecast'){
        engine.armNextSwap();showDispatcher('Наступна фігура погоджена. Поки що.','dispatcher_button');continue;
      }
      if(event.kind!=='crew')say();promiseMinutes+=15;
      if(event.kind==='crew'){
        if($('#crew-scene').hidden)showCrew();$('#crew-scene').dataset.phase='repair';text('#crew-caption','За документами вже полагодили.');
        const generation=mediaGeneration;
        if(!settings.reducedEffects)void crewMedia.play('repair_crew',()=>$('#crew-scene').classList.remove('has-media')).then(ok=>{if(generation===mediaGeneration){$('#crew-scene').classList.toggle('has-media',ok);if(state!=='playing')crewMedia.pause();}});
      }else{
        if(event.kind==='scheduled'){
          const result=engine.beginColumnOutage(director.current?.columns??[]);
          toast(result.protected?'Захисне реле: перешкоди не додано.':`Групи знеструмлено: ${result.added} тимчасових перешкод унизу.`,3400);
        }else toast('Екстрене відключення! Швидкість ×2.',2800);
        playOutage(event.kind);playDispatcher('dispatcher_monitor');
      }
      audio.play(event.kind==='emergency'?'alarm':'outage');
    }
    if(event.type==='garbage'){engine.queueGarbage();$('#crew-scene').dataset.phase='done';text('#crew-caption','Виконано покращення · +1 ряд');toast('Виконано покращення. Сміттєвий ряд — після поточної фігури.');}
    if(event.type==='dismissed'){
      $('#crew-scene').dataset.phase='leave';text('#crew-caption','Виклик скасовано. Образились і поїхали.');audio.play('restore');toast('Бригаду прогнано. Раз за зміну — можна.');
    }
    if(event.type==='end'){
      if(event.kind==='scheduled'){engine.endColumnOutage();outageMedia.stop();showDispatcher(RESTORATION_LINE,'dispatcher_coffee');audio.play('restore');}
      if(event.kind==='emergency'){outageMedia.stop();showDispatcher('Екстрене завершено. Плавно повертаємо напругу.','dispatcher_coffee');audio.play('restore');}
      if(event.kind==='forecast')engine.cancelNextSwap();
      if(event.kind==='crew'){
        crewMedia.stop();$('#crew-scene').classList.remove('has-media');$('#crew-scene').dataset.phase='leave';
        crewLeaveRemaining=$('#crew-reply').hidden?700:Math.max(700,readingDuration($('#crew-reply').dataset.fullText??'',settings.textSpeed));
      }
    }
  }
}
function interactDispatcher(){
  if(state!=='playing')return;const reaction=characters.dispatcher(director.current?.kind??null);
  if(!reaction){writer.reveal($('#dispatcher-line'));return;}
  showDispatcher(reaction.text,reaction.animation);$('#dispatcher-interact').classList.remove('reacting');void $('#dispatcher-interact').offsetWidth;$('#dispatcher-interact').classList.add('reacting');
  if(reaction.secret){toast('Знайдено секретний графік. Жодних гарантій.');}
}
function interactCrew(){
  if(state!=='playing'||director.current?.kind!=='crew')return;const reaction=characters.crew();
  if(!reaction){writer.reveal($('#crew-reply'));return;}
  $('#crew-reply').hidden=false;crewReplyRemaining=0;writer.show($('#crew-reply'),reaction.text,{speed:settings.textSpeed,spaceReveals:false,onComplete:()=>{crewReplyRemaining=UI_BALANCE.textReadHoldMs;}});voice(reaction.text);
}
function tick(dt:number){
  if(document.hidden)return;
  if(libraryVisible()){library.update(dt);return;}
  if(state==='paused'||state==='menu'||state==='over')return;
  writer.update(dt);
  if(state==='cutscene'){updateScene(dt);return;}
  characters.update(dt);input.update(dt);if(state!=='playing')return;
  session.update(dt);if(dt>0)replay?.tick(dt);
  director.update(dt,!engine.hasPendingGarbage);handleDirectorEvents();engine.update(dt,director.speedMultiplier);processEngine();
  if(!$('#resident-bubble').hidden&&!writer.isTyping($('#resident-bubble'))){bubbleRemaining-=dt;if(bubbleRemaining<=0){$('#resident-bubble').hidden=true;writer.clear($('#resident-bubble'));$('#resident').classList.remove('visible');residentMedia.stop();$('#district-scene').classList.remove('has-media');}}
  if(!$('#crew-reply').hidden&&!writer.isTyping($('#crew-reply'))){crewReplyRemaining-=dt;if(crewReplyRemaining<=0){$('#crew-reply').hidden=true;writer.clear($('#crew-reply'));}}
  if(crewLeaveRemaining>0){crewLeaveRemaining-=dt;if(crewLeaveRemaining<=0){$('#crew-scene').hidden=true;$('#crew-reply').hidden=true;writer.clear($('#crew-reply'));}}
  if(toastRemaining>0){toastRemaining-=dt;if(toastRemaining<=0)$('#toast').hidden=true;}
  if(clearRemaining>0){clearRemaining-=dt;if(clearRemaining<=0)$('#board-message').hidden=true;}
  if(nextReaction>0){nextReaction-=dt;if(nextReaction<=0)$('.next-card').classList.remove('forecast-changed');}
  cityBoost=Math.max(0,cityBoost-dt);uiClock+=dt;if(uiClock>=80){uiClock=0;updateUI();}
}
let lastNext='';
function updateUI(){
  text('#score',engine.score.toLocaleString('uk-UA'));text('#best',settings.best.toLocaleString('uk-UA'));text('#lines',String(engine.lines));text('#level',String(engine.level));
  text('#combo',String(engine.combo));text('#combo-multiplier',`×${engine.comboMultiplier.toFixed(2)}`);text('#game-duration',formatTime(session.durationMs));
  $('.combo-strip').classList.toggle('combo-active',engine.combo>1);$('#level-progress').style.width=`${engine.lines%10*10}%`;text('#promise',`~${promiseMinutes} хв`);document.documentElement.style.setProperty('--promise-text',`'~${promiseMinutes} хв'`);
  const type=engine.nextPreview??'T';if(type!==lastNext){lastNext=type;const shape=matrix(type).filter(row=>row.some(Boolean));$('#next-piece').innerHTML=shape.map(row=>`<div>${row.map(v=>`<span class="${v?'filled':''}">${v?'ϟ':''}</span>`).join('')}</div>`).join('');}
  const event=director.current, emergency=event?.kind==='emergency'&&event.phase==='active',scheduled=event?.kind==='scheduled'&&event.phase==='active';
  document.body.classList.toggle('emergency',emergency);document.body.classList.toggle('outage',scheduled||emergency);document.body.classList.toggle('good-combo',cityBoost>0);
  const height=engine.board.findIndex(row=>row.some(Boolean));document.documentElement.style.setProperty('--city-darkness',String(height<0?.08:Math.max(.08,(24-height)/24*.7)));
  text('#power-label',emergency?'АВАРІЙНЕ ЖИВЛЕННЯ':scheduled?'ГРУПИ ЗНЕСТРУМЛЕНІ':'МЕРЕЖА СТАБІЛЬНА');text('#board-state',emergency?'● ЕКСТРЕНО':scheduled?'● ГРУПИ ВИМКНЕНО':'● Є СВІТЛО');
  $('.board-topline').classList.toggle('crossed',emergency);$('#event-card').dataset.kind=event?.kind??'normal';
  const seconds=event?Math.ceil(event.remainingMs/1000):0;
  if(event){
    if(event.kind==='scheduled'){
      const c=event.columns[0]??0;text('#event-title',event.phase==='warning'?`Група ${Math.floor(c/2)+1}.${c%2+1} — через ${seconds} с`:'Групи знеструмлені');
      text('#event-detail',event.phase==='warning'?`${seconds} с · з’являться тимчасові перешкоди внизу`:`${engine.outageCellCount} перешкод · зникнуть через ${seconds} с`);
    }else if(event.kind==='emergency'){text('#event-title','Екстрене відключення');text('#event-detail',`Швидкість ×${director.speedMultiplier.toFixed(1)} · ще ${seconds} с`);}
    else if(event.kind==='forecast'){text('#event-title','ДАЛІ ЗА ГРАФІКОМ');text('#event-detail','Наступне підключення погоджено. Якщо графік не зміниться.');}
    else{text('#event-title',event.phase==='warning'?'Горе-бригада наближається':'Бригада «покращує» мережу');text('#event-detail',director.canDismissCrew?`Можна прогнати · ${director.crewDismissalsLeft} раз за зміну`:`Щиток у роботі · ще ${seconds} с`);}
    $('#event-progress').style.width=`${event.remainingMs/(event.remainingMs+event.elapsedMs)*100}%`;
  }else if(director.speedReturnRemainingMs>0){text('#event-title','Повернення до графіка');text('#event-detail',`Плавне сповільнення · ×${director.speedMultiplier.toFixed(2)}`);$('#event-progress').style.width=`${director.speedReturnRemainingMs/EVENT_BALANCE.emergency.returnMs*100}%`;}
  else{text('#event-title','Планова невизначеність');text('#event-detail',director.gameTimeMs<EVENT_BALANCE.graceMs?`Спокійний початок · ще ${Math.ceil((EVENT_BALANCE.graceMs-director.gameTimeMs)/1000)} с без сюрпризів`:'Мережа працює. Наступний сюрприз — за графіком.');$('#event-progress').style.width='0%';}
  $<HTMLButtonElement>('#crew-dismiss').disabled=!director.canDismissCrew;text('#crew-budget',String(director.crewDismissalsLeft));
}
$('#play').onclick=()=>{void requestStart('play');};if(import.meta.env.DEV)$('#demo').onclick=()=>{void requestStart('demo');};$('#resume').onclick=()=>pause();$('#pause-restart').onclick=()=>{void requestStart();};$('#again').onclick=()=>{void requestStart();};
$('#to-menu').onclick=()=>{startVersion++;startPending=false;recordCurrent('menu');state='menu';library.stop();stopMedia();audio.stopAll();writer.reset();director.reset();engine.start('demo');engine.drainEvents();$('#cutscene').hidden=true;$('#crew-scene').hidden=true;document.body.classList.remove('frozen');modal('menu');updateUI();};
for(const id of ['settings-open','menu-settings','pause-settings'])$('#'+id).onclick=openSettings;
for(const id of ['menu-gallery','header-gallery','pause-gallery'])$('#'+id).onclick=()=>openLibrary('gallery');
for(const id of ['menu-records','header-records','pause-records','over-records'])$('#'+id).onclick=()=>openLibrary('records');
for(const id of ['menu-ranking','header-ranking','pause-ranking','over-ranking'])$('#'+id).onclick=()=>openRanking();
for(const id of ['menu-feedback','header-feedback','pause-feedback','over-feedback'])$('#'+id).onclick=()=>openFeedback(Boolean($('#'+id).dataset.feedbackUnread));
$('#settings-close').onclick=closeSettings;$('#skip').onclick=finishCutscene;$('#dispatcher-interact').onclick=interactDispatcher;$('#crew-interact').onclick=interactCrew;
$('#crew-dismiss').onclick=()=>{if(state==='playing'&&director.canDismissCrew){replay?.action('dismissCrew');if(director.dismissCrew()){handleDirectorEvents();updateUI();}}};
$('#sound-toggle').onclick=()=>{void audio.unlock();settings.volume=settings.volume>0?0:.45;audio.setVolume(settings.volume);syncSettings();persist();};
$('#volume').oninput=()=>{settings.volume=Number($<HTMLInputElement>('#volume').value);void audio.unlock();audio.setVolume(settings.volume);syncSettings();persist();};
$('#voices').onchange=()=>{settings.voices=$<HTMLInputElement>('#voices').checked;audio.setVoices(settings.voices);persist();};
$('#control-mode').onchange=()=>{settings.controlMode=$<HTMLSelectElement>('#control-mode').value==='gestures'?'gestures':'buttons';input.setControlMode(settings.controlMode);syncSettings();persist();};
$('#text-speed').oninput=()=>{settings.textSpeed=Number($<HTMLInputElement>('#text-speed').value);syncSettings();persist();};
$('#reduced').onchange=()=>{
  settings.reducedEffects=$<HTMLInputElement>('#reduced').checked;
  if(settings.reducedEffects){dispatcherReactions.stop();for(const p of mediaPlayers)p.stop();sceneHasMedia=false;sceneVideoEnded=false;sceneLoadPending=false;$('#cutscene-city').classList.remove('has-media','media-ended');for(const e of document.querySelectorAll('.has-media'))e.classList.remove('has-media');}
  else if(state==='playing')playDispatcher();syncSettings();persist();
};
listen(document,'keydown',((event:KeyboardEvent)=>{
  if(event.code==='Escape'&&activeModal==='settings-modal'){event.preventDefault();event.stopImmediatePropagation();closeSettings();}
  else if(event.code==='Escape'&&libraryVisible()){event.preventDefault();event.stopImmediatePropagation();closeLibrary();}
  else if(event.code==='Escape'&&activeModal==='ranking-modal'){event.preventDefault();event.stopImmediatePropagation();closeRanking();}
  else if(event.code==='Escape'&&activeModal==='feedback-modal'){event.preventDefault();event.stopImmediatePropagation();closeFeedback();}
}) as EventListener);
function hidden(){input.reset();if(libraryVisible())library.pause();else pause(true);}
listen(document,'visibilitychange',()=>{if(document.hidden)hidden();else if(libraryVisible())library.resume();});
listen(window,'blur',hidden);listen(window,'focus',()=>{if(libraryVisible())library.resume();});listen(window,'orientationchange',()=>input.reset());
listen(window,'pagehide',((event:PageTransitionEvent)=>{
  if(state==='playing'||state==='cutscene')pause(true);
  if(!event.persisted)recordCurrent('menu');
  input.reset();audio.stopAll();for(const p of mediaPlayers)p.pause();library.pause();
}) as EventListener);
function debug(command:string){
  rankedSession=null;replay=null;
  if(command==='missing'){void media.play('missing-file').then(ok=>toast(ok?'Медіа відтворюється':'Файл відсутній → програмна заміна працює.'));return;}
  if(command==='quote'){say();return;}if(command==='over'){gameOver();return;}
  if(state==='menu'||state==='over')start('play');
  if(command==='tetris'||/^clear[123]$/.test(command)){const count=command==='tetris'?4:Number(command.slice(-1));engine.prepareClear(count as 1|2|3|4);engine.drainEvents();toast(`${count} ${count===1?'ряд':'ряди'} підготовлено. Натисни «Скинути».`);}
  else if(command==='combo'){for(let i=0;i<3;i++){engine.prepareClear(1);engine.hardDrop();processEngine();}toast('Серія з трьох очищень. Наступний успіх продовжить її.');}
  else if(command==='blackout')beginCutscene();
  else{director.force(command as EventKind);handleDirectorEvents();}
  updateUI();
}
if(import.meta.env.DEV){
  for(const b of document.querySelectorAll<HTMLElement>('[data-debug]'))b.onclick=()=>debug(b.dataset.debug!);
  Object.assign(window,{__BLACKOUT__:{engine,director,start,debug,get state(){return state;},get sceneCount(){return sceneCount;},tick,pause,settings,progress,openLibrary,closeLibrary,get sessionTimeMs(){return session.durationMs;},get lastAttemptId(){return lastAttemptId;},get mediaFailureReason(){return media.failureReason;},get mediaAssetCount(){return mediaAssetCount;},get dispatcherReaction(){return dispatcherReactions.activeReaction;},get dispatcherQueuedReaction(){return dispatcherReactions.queuedReaction;}}});
}
if(import.meta.hot)import.meta.hot.dispose(()=>{startVersion++;recordCurrent('menu');for(const cleanup of cleanups)cleanup();disposeFocusTrap();input.destroy();writer.dispose();library.dispose();ranking.dispose();feedbackPush.dispose();feedback.dispose();dispatcherReactions.stop();audio.dispose();for(const p of mediaPlayers)p.dispose();game.destroy(true);});
syncSettings();updateUI();
if(new URLSearchParams(location.search).get('feedback')==='replies')openFeedback(true);
else if(rankingClient.shouldPrompt)openRanking(true);
