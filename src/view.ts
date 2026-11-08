import Phaser from 'phaser';
import type { GameEngine } from './game/engine';
import type { EventDirector } from './systems/events';
import { BALANCE, CLEAR_EFFECTS } from './game/config';

export class BoardScene extends Phaser.Scene {
  private ink!: Phaser.GameObjects.Graphics;
  private effect:{rows:number[];count:number;elapsed:number}|null=null;
  private serial=0;
  private outageEntrance=0;
  private previousOutageCells=0;
  private previousBoard:GameEngine['board']|null=null;
  private previousActive:GameEngine['active']|undefined;
  constructor(private engine:GameEngine,private director:EventDirector,private tick:(dt:number)=>void){super('schedule');}
  create(){
    this.ink=this.add.graphics();
    const style={fontFamily:'Consolas, monospace',fontSize:'12px',color:'#91a1b6'};
    this.add.text(6,13,'ЧАС/ГР.',{...style,fontSize:'9px'});
    for(let x=0;x<10;x++)this.add.text(68+x*24,17,`${Math.floor(x/2)+1}.${x%2+1}`,style).setOrigin(.5);
    for(let y=0;y<24;y++)this.add.text(48,48+y*24,`${String(y).padStart(2,'0')}–${String(y+1).padStart(2,'0')}`,style).setOrigin(1,.5);
    this.add.text(56,619,'■ НЕМАЄ СВІТЛА',{...style,fontSize:'9px',color:'#9aa6b7'});
    this.add.text(183,619,'ϟ Є НАПРУГА',{...style,fontSize:'9px',color:'#ffda3c'});
  }
  clearRows(rows:number[],count:number){
    this.effect={rows:[...rows],count:Math.max(1,Math.min(4,count)),elapsed:0};this.serial++;
    const frame=document.querySelector<HTMLElement>('.board-frame');
    if(frame){frame.dataset.clear=String(count);frame.dataset.lastClear=String(count);frame.dataset.clearSerial=String(this.serial);}
  }
  pulse(){this.clearRows([23],1);}
  private bolt(x:number,y:number,color:number,alpha=1,crossed=false,ghost=false){
    const g=this.ink,px=56+x*24,py=36+y*24;
    if(ghost){g.lineStyle(1.2,0xffd530,.6);g.strokeRoundedRect(px+2,py+2,20,20,3);g.fillStyle(0xffd530,.06);g.fillRect(px+2,py+2,20,20);return;}
    if(!crossed){g.fillStyle(color,.12*alpha);g.fillRoundedRect(px+1,py+1,22,22,3);}
    g.fillStyle(color,alpha);g.fillPoints([{x:px+13,y:py+3},{x:px+6,y:py+13},{x:px+11,y:py+13},{x:px+10,y:py+21},{x:px+18,y:py+10},{x:px+13,y:py+10}],true);
    if(crossed){g.lineStyle(1.6,0x111b28,1);g.lineBetween(px+5,py+4,px+20,py+21);g.lineStyle(1,color,alpha);g.lineBetween(px+3,py+4,px+19,py+21);}
  }
  private drawClear(dt:number,reduced:boolean,frozen:boolean){
    const effect=this.effect;if(!effect)return;
    if(!frozen)effect.elapsed+=dt;
    const duration=CLEAR_EFFECTS.durationMs[effect.count]??650;
    const progress=Math.min(1,effect.elapsed/duration),fade=1-progress;
    const scale=reduced?CLEAR_EFFECTS.reducedIntensity:1;
    const g=this.ink;
    g.fillStyle(0xffd964,(CLEAR_EFFECTS.flashAlpha[effect.count]??.05)*fade*scale);g.fillRect(56,36,240,576);
    effect.rows.forEach((row,index)=>{
      const delay=effect.count===3?index*.13:0;
      const rowProgress=Math.max(0,Math.min(1,(progress-delay)/(1-delay)));
      if(progress<delay)return;
      const y=48+row*24,spread=(effect.count===1?4:9)*(1-rowProgress);
      g.fillStyle(0xffd964,.35*(1-rowProgress)*scale);g.fillRect(56,y-spread,240,spread*2);
      g.lineStyle(effect.count===1?1:2,0xffe9a2,(1-rowProgress)*scale);
      if(effect.count===1)g.lineBetween(58,y,294,y);
      else for(let x=58;x<290;x+=12){const offset=Math.sin(x*.7+effect.elapsed*.04)*4*(1-rowProgress);g.lineBetween(x,y+offset,x+12,y-offset);}
      if(!reduced){
        const count=CLEAR_EFFECTS.sparks[effect.count]??6;
        g.lineStyle(1,0xffdd62,fade);
        for(let i=0;i<count;i++){
          const x=60+(i*43)%230,dy=Math.sin(i*2.31)*(15+i%5*4)*rowProgress;
          const py=Phaser.Math.Clamp(y+dy,38,610);g.lineBetween(x,py,x+(i%2?3:-3),Phaser.Math.Clamp(py-4,38,610));
        }
      }
    });
    const frame=document.querySelector<HTMLElement>('.board-frame');
    if(frame){
      const shake=!reduced&&effect.count===3&&effect.elapsed<CLEAR_EFFECTS.shakeMs;
      frame.style.transform=shake?`translate(${Math.sin(effect.elapsed*.09)*CLEAR_EFFECTS.shakePixels}px,${Math.cos(effect.elapsed*.08)*CLEAR_EFFECTS.shakePixels*.6}px)`:'';
    }
    if(progress>=1){this.effect=null;if(frame){frame.style.transform='';frame.dataset.clear='0';}}
  }
  update(_time:number,rawDelta:number){
    const dt=Math.min(rawDelta,100);this.tick(dt);if(!this.ink)return;
    const obscured=!document.querySelector<HTMLElement>('#modal-layer')?.hidden||!document.querySelector<HTMLElement>('#cutscene')?.hidden;
    if(obscured&&this.previousBoard===this.engine.board&&this.previousActive===this.engine.active)return;
    this.previousBoard=this.engine.board;this.previousActive=this.engine.active;
    const g=this.ink;g.clear();const event=this.director.current;
    const emergency=event?.kind==='emergency'&&event.phase==='active';
    const reduced=document.body.classList.contains('reduced'),frozen=document.body.classList.contains('frozen');
    g.fillStyle(emergency?0x2c1220:0x0c1521,.97);g.fillRect(56,36,240,576);
    g.lineStyle(1,emergency?0x803447:0x253141,.85);
    for(let x=0;x<=10;x++)g.lineBetween(56+x*24,36,56+x*24,612);
    for(let y=0;y<=24;y++)g.lineBetween(56,36+y*24,296,36+y*24);
    if(this.engine.outageCellCount>this.previousOutageCells)this.outageEntrance=700;
    this.previousOutageCells=this.engine.outageCellCount;
    if(!frozen)this.outageEntrance=Math.max(0,this.outageEntrance-dt);
    for(let y=0;y<24;y++)for(let x=0;x<10;x++)if(this.engine.board[y]?.[x]){
      const value=this.engine.board[y][x],temporary=value===BALANCE.outageCellValue;
      const dim=event?.kind==='scheduled'&&event.phase==='active'&&event.columns.includes(x);
      if(temporary){g.fillStyle(0xe48a3c,.18+this.outageEntrance/700*.12);g.fillRect(56+x*24+1,36+y*24+1,22,22);g.lineStyle(1,0xf4a34d,.75);g.strokeRect(56+x*24+2,36+y*24+2,20,20);}
      this.bolt(x,y,temporary?0xffb65f:value===8?0xb3a7a4:0xd5dfec,temporary?1:dim?.45:.88,true);
    }
    if(event?.kind==='scheduled')for(const x of event.columns){
      g.fillStyle(event.phase==='warning'?0xf2ad43:0x05070b,event.phase==='warning'?.06:.17);g.fillRect(56+x*24,36,24,576);
      g.lineStyle(1,0xefad50,event.phase==='warning'?.28:.65);g.lineBetween(56+x*24,36,56+x*24,612);
      if(this.outageEntrance>0){g.fillStyle(0xf7b650,this.outageEntrance/700*.18*(reduced?.25:1));g.fillRect(56+x*24,36,24,576);}
    }
    for(const c of this.engine.ghostCells())if(c.y>=0)this.bolt(c.x,c.y,0xffd530,1,false,true);
    for(const c of this.engine.activeCells())if(c.y>=0)this.bolt(c.x,c.y,0xffd530);
    this.drawClear(dt,reduced,frozen);
  }
}
export function createBoard(engine:GameEngine,director:EventDirector,tick:(dt:number)=>void){
  return new Phaser.Game({type:Phaser.CANVAS,parent:'board-canvas',width:300,height:638,backgroundColor:'#101926',transparent:true,banner:false,
    scale:{mode:Phaser.Scale.FIT,autoCenter:Phaser.Scale.CENTER_BOTH},scene:new BoardScene(engine,director,tick),audio:{noAudio:true},fps:{target:60,forceSetTimeOut:false}});
}
