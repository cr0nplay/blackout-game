const fs=require('node:fs'),path=require('node:path');
const {lib}=require('./runtime.cjs');const {createCanvas,loadImage}=lib('@napi-rs/canvas');const sharp=lib('sharp');
const ROOT=path.resolve(__dirname,'..'),OUT=path.join(ROOT,'pixel-assets'),SRC=path.join(OUT,'_source');
const HEX=['#0b1019','#101926','#1a2634','#253141','#394959','#58617a','#748092','#a4afbe','#d5dfec','#edf0f5','#201c2b','#3b2937','#65404a','#9c684e','#b57961','#df936b','#f5ae7a','#ffc48d','#67bff0','#173c43','#2d5b61','#417b7d','#6aa0a0','#40212d','#9e3d4a','#e9575d','#e39436','#f77b18','#b58a2e','#fbd332','#ffe481','#9eb987'];
const RGB=HEX.map(h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16))),CACHE=new Map();
const manifest={version:1,title:'Графік блекауту · Pixel Assets',palette:'palette.json',pixelGrid:2,frameOrder:'left-to-right, top-to-bottom',assets:[]};
const P={},MOODS={},PNG_WRITES=[];
function cv(w,h){const c=createCanvas(w,h),x=c.getContext('2d');x.imageSmoothingEnabled=false;return[c,x]}
function px(x,a,b,w,h,color){x.fillStyle=typeof color==='number'?HEX[color]:color;x.fillRect(Math.round(a),Math.round(b),Math.round(w),Math.round(h))}
function segment(x,x0,y0,x1,y1,color,width=1){x0=Math.round(x0);y0=Math.round(y0);x1=Math.round(x1);y1=Math.round(y1);let dx=Math.abs(x1-x0),sx=x0<x1?1:-1,dy=-Math.abs(y1-y0),sy=y0<y1?1:-1,err=dx+dy;for(;;){px(x,x0,y0,width,width,color);if(x0===x1&&y0===y1)break;const e=2*err;if(e>=dy){err+=dy;x0+=sx}if(e<=dx){err+=dx;y0+=sy}}}
function polyline(x,points,color,width=1){for(let i=1;i<points.length;i++)segment(x,...points[i-1],...points[i],color,width)}
function nearest(r,g,b){const key=r<<16|g<<8|b;if(CACHE.has(key))return CACHE.get(key);let idx=0,dist=Infinity;for(let i=0;i<RGB.length;i++){const p=RGB[i],d=.30*(r-p[0])**2+.59*(g-p[1])**2+.11*(b-p[2])**2;if(d<dist){dist=d;idx=i}}CACHE.set(key,idx);return idx}
function quant(c,soft=false){const x=c.getContext('2d'),d=x.getImageData(0,0,c.width,c.height);for(let n=0;n<d.data.length;n+=4){let alpha=soft?Math.round(d.data[n+3]/64)*64:d.data[n+3]>=128?255:0;alpha=Math.min(255,alpha);if(!alpha){d.data[n]=d.data[n+1]=d.data[n+2]=d.data[n+3]=0;continue}const p=RGB[nearest(d.data[n],d.data[n+1],d.data[n+2])];d.data[n]=p[0];d.data[n+1]=p[1];d.data[n+2]=p[2];d.data[n+3]=alpha}x.putImageData(d,0,0);return c}
function clone(c){const[n,x]=cv(c.width,c.height);x.drawImage(c,0,0);return n}
function part(x,key,a,b,w,h,flip=false){const i=P[key];if(!i)throw Error('Missing source '+key);h=h??w*i.height/i.width;a=Math.round(a);b=Math.round(b);w=Math.round(w);h=Math.round(h);if(flip){x.save();x.translate(a+w,b);x.scale(-1,1);x.drawImage(i,0,0,w,h);x.restore()}else x.drawImage(i,a,b,w,h)}
async function trimmed(file){const i=await loadImage(path.join(SRC,file+'.png'));const[c,x]=cv(i.width,i.height);x.drawImage(i,0,0);const d=x.getImageData(0,0,c.width,c.height).data;let x0=c.width,y0=c.height,x1=0,y1=0;for(let y=0;y<c.height;y++)for(let xx=0;xx<c.width;xx++)if(d[(y*c.width+xx)*4+3]>180){x0=Math.min(x0,xx);y0=Math.min(y0,y);x1=Math.max(x1,xx);y1=Math.max(y1,y)}const[o,ox]=cv(x1-x0+1,y1-y0+1);ox.drawImage(i,x0,y0,o.width,o.height,0,0,o.width,o.height);return o}
function upscale(c){const[o,x]=cv(c.width*2,c.height*2);x.drawImage(c,0,0,o.width,o.height);return o}
function facePixel(x,y){return(x>=26&&x<=54&&y>=20&&y<=38)||(x>=39&&x<=54&&y>=38&&y<=49)}
function lockFace(base,candidate){const c=clone(base),x=c.getContext('2d'),a=x.getImageData(0,0,64,64),b=candidate.getContext('2d').getImageData(0,0,64,64);for(let yy=0;yy<64;yy++)for(let xx=0;xx<64;xx++){const k=(yy*64+xx)*4;if(!facePixel(xx,yy)||!a.data[k+3]||!b.data[k+3])continue;const color=nearest(a.data[k],a.data[k+1],a.data[k+2]);if([10,11,12].includes(color))continue;for(let j=0;j<3;j++)a.data[k+j]=b.data[k+j]}x.putImageData(a,0,0);return c}
function portrait(i){const[c,x]=cv(64,64);x.drawImage(i,4,6,56,50);return quant(c)}
function cleanDesk(i){const[c,x]=cv(140,92);x.drawImage(i,0,0,140,92);quant(c);const d=x.getImageData(0,0,140,92);for(let yy=63;yy<92;yy++)for(let xx=0;xx<140;xx++){const k=(yy*140+xx)*4;if(!d.data[k+3])continue;const idx=nearest(d.data[k],d.data[k+1],d.data[k+2]);if([11,12,13,14,15,23,24,25,26,27].includes(idx)){const p=RGB[yy>85?11:xx<12||xx>130?14:13];d.data[k]=p[0];d.data[k+1]=p[1];d.data[k+2]=p[2]}}x.putImageData(d,0,0);px(x,90,8,39,23,18);return c}
function lockedWorkerHead(base,changed){const[c,x]=cv(base.width,base.height);x.drawImage(changed,0,0,c.width,c.height);const d=x.getImageData(0,0,c.width,c.height),a=base.getContext('2d').getImageData(0,0,c.width,c.height);for(let yy=0;yy<c.height;yy++)for(let xx=0;xx<c.width;xx++){const k=(yy*c.width+xx)*4;if(yy<c.height*.31||yy>c.height*.9||a.data[k+3]<128)for(let j=0;j<4;j++)d.data[k+j]=a.data[k+j]}x.putImageData(d,0,0);return c}
function blink(level){const c=clone(MOODS.calm),x=c.getContext('2d');if(level===0)return c;for(const [a,b,w]of [[29,29,12],[43,27,9]]){px(x,a,b,w,6,16);segment(x,a,b+3,a+w-1,b+2,0,1);if(level===1){px(x,a+1,b+3,w-2,1,9);px(x,a+w-4,b+2,2,2,0)}}return quant(c)}
function save(category,id,title,logicalFrames,fps,loop,extra={}){
 const dir=path.join(OUT,category);fs.mkdirSync(dir,{recursive:true});
 const frames=logicalFrames.map(c=>upscale(quant(c,extra.softAlpha===true))),w=frames[0].width,h=frames[0].height;
 if(frames.some(c=>c.width!==w||c.height!==h))throw Error(id+': unequal frames');
 const cols=extra.columns??Math.min(frames.length,h>400?3:4),rows=Math.ceil(frames.length/cols),[sheet,x]=cv(w*cols,h*rows),atlas={frames:{},meta:{image:id+'.png',format:'RGBA8888',size:{w:w*cols,h:h*rows},scale:'1'}};
 frames.forEach((c,i)=>{const xx=i%cols*w,yy=Math.floor(i/cols)*h;x.drawImage(c,xx,yy);atlas.frames[id+'_'+String(i).padStart(3,'0')]={frame:{x:xx,y:yy,w,h},rotated:false,trimmed:false,spriteSourceSize:{x:0,y:0,w,h},sourceSize:{w,h}}});
 if(extra.softAlpha){const raw=x.getImageData(0,0,sheet.width,sheet.height);for(let k=0;k<raw.data.length;k+=4){if(!raw.data[k+3]){raw.data[k]=raw.data[k+1]=raw.data[k+2]=0;continue}const rgb=RGB[nearest(raw.data[k],raw.data[k+1],raw.data[k+2])];raw.data[k]=rgb[0];raw.data[k+1]=rgb[1];raw.data[k+2]=rgb[2]}PNG_WRITES.push(sharp(Buffer.from(raw.data),{raw:{width:sheet.width,height:sheet.height,channels:4}}).png().toFile(path.join(dir,id+'.png')));}else fs.writeFileSync(path.join(dir,id+'.png'),sheet.toBuffer('image/png'));
 fs.writeFileSync(path.join(dir,id+'.atlas.json'),JSON.stringify(atlas,null,2));
 const entry={id,title,category,png:category+'/'+id+'.png',atlas:category+'/'+id+'.atlas.json',sheet:{width:sheet.width,height:sheet.height},frame:{width:w,height:h},frameCount:frames.length,columns:cols,rows,order:'left-to-right, top-to-bottom',frameIndices:frames.map((_,i)=>i),fps,durationMs:fps?Math.round(frames.length/fps*1000):0,loop,alpha:true,pixelGrid:2,paletteColors:32,...extra};delete entry.columnsOverride;
 fs.writeFileSync(path.join(dir,id+'.json'),JSON.stringify(entry,null,2));manifest.assets.push(entry);return entry;
}
function dispFrame(mode,i,n){const[c,x]=cv(160,120),last=n-1;const action=i===0||i===last?0:1;
 let mood='calm',raise=0,headShift=0;
 if(mode==='hand_move')raise=[0,1,2,2,1,0][i];
 if(mode==='player_click'){mood=['calm','surprised','irritated','multi_click','irritated','calm'][i];raise=[0,1,2,3,1,0][i];headShift=[0,0,-1,1,0,0][i]}
 if(mode==='angry_gesture'){mood=['calm','displeased','irritated','irritated','displeased','calm'][i];raise=[0,2,4,4,2,0][i]}
 if(mode==='emergency'){mood=['calm','surprised','panic','panic','panic','surprised','calm','calm'][i];raise=[0,1,3,4,3,2,0,0][i]}
 part(x,'dispatcher_torso',44,54-Math.min(1,raise),34,44);
 const head=mode==='blink'?blink([0,1,2,0][i]):MOODS[mood];x.drawImage(head,34+headShift,18,52,52);
 part(x,'dispatcher_desk',10,30,140,88);
 if(mode==='keyboard'){
  const press=[0,1,0,1,1,0][i];part(x,'typing_arm_left',41,56+press,49,24);part(x,'typing_arm_right',71,56+(action?1-press:0),49,24);
  const mug=P.dispatcher_coffee_arm;x.drawImage(mug,mug.width*.74,mug.height*.42,mug.width*.26,mug.height*.50,85,64,12,16);
 }else{
  part(x,'dispatcher_coffee_arm',41,60-(mode==='hand_move'?raise:0),40,29);
  part(x,'dispatcher_shrug_arm',73,59-raise,35,25);
 }
 if(mode==='emergency'&&i>=2&&i<=4){px(x,100,38,39,22,1);px(x,102,39,34,1,i%2?24:25);px(x,101,58,36,1,24)}
 return c;
}
function workerFrame(who,mode,i,n){const[c,x]=cv(64,96),isTall=who==='tall',last=n-1;
 const bounce=mode==='click'?[0,1,2,1,0,0][i]:0;const walk=mode==='leave'||mode==='return_to_work';
 const steps=mode==='leave'?[0,1,2,1,0,-1,-2,0]:[0,1,2,1,0,0,0,0],step=walk?steps[i]:0;
 const bodyW=isTall?27:31,bodyH=isTall?54:43,headW=isTall?18:24,headH=isTall?23:25;
 const by=88-bodyH-bounce-(walk&&Math.abs(step)===2?1:0),hy=by-headH+3;
 const upset=mode==='displeased'||(mode==='click'&&i>0&&i<last)||(mode==='refusal'&&i>0&&i<last);
 const headKey='crew_'+who+(upset?'_displeased':'_head');
 x.save();if(mode==='leave'){x.translate(64,0);x.scale(-1,1)}
 const body=P['crew_'+who+'_body'],bx=32-bodyW/2,split=.51;
 x.drawImage(body,0,0,body.width,body.height*split,Math.round(bx),by,bodyW,Math.round(bodyH*split));
 const upperH=Math.round(bodyH*split),legH=bodyH-upperH;
 for(let k=0;k<2;k++)x.drawImage(body,k*body.width/2,body.height*split,body.width/2,body.height*(1-split),Math.round(bx+k*bodyW/2+(k?step:-step)*.5),by+upperH-(k?Math.max(0,step):Math.max(0,-step))*.5,Math.ceil(bodyW/2),legH);
 const shoulder=by+7,raise=mode==='refusal'?[0,1,3,3,1,0][i]:0;
 const far=mode==='refusal'?'crew_stop_arm':'crew_wire_arm';
 part(x,far,3,shoulder-8-raise+Math.round(step*.4),21,21,true);
 const near=mode==='refusal'?'crew_stop_arm':mode==='click'&&i>0&&i<last?'crew_thumb_arm':'crew_tool_arm';
 const toolMove=mode==='return_to_work'?[0,0,0,0,-2,1,-1,0][i]:0;
 part(x,near,39,shoulder-8-raise+toolMove,21,21);
 part(x,headKey,32-headW/2,hy,headW,headH);
 x.restore();return c;
}
async function characters(){
 for(const name of ['dispatcher_torso','dispatcher_desk','dispatcher_coffee_arm','dispatcher_shrug_arm','typing_arm_left','typing_arm_right','crew_tall_body','crew_short_body','crew_tall_head','crew_short_head','crew_wire_arm','crew_tool_arm','crew_stop_arm','crew_thumb_arm','crew_tall_displeased','crew_short_displeased'])P[name]=await trimmed(name);
 P.dispatcher_desk=cleanDesk(P.dispatcher_desk);
 for(const who of ['tall','short'])P['crew_'+who+'_displeased']=lockedWorkerHead(P['crew_'+who+'_head'],P['crew_'+who+'_displeased']);
 MOODS.calm=portrait(await trimmed('dispatcher_head'));
 MOODS.surprised=lockFace(MOODS.calm,portrait(await trimmed('dispatcher_surprised_head')));
 for(const key of ['irritated','fatigue','displeased','panic','sarcastic','multi_click'])MOODS[key]=lockFace(MOODS.calm,portrait(await trimmed('dispatcher_'+key)));
 const moods=[['calm','Спокойствие'],['irritated','Раздражение'],['surprised','Удивление'],['fatigue','Усталость'],['displeased','Недовольство'],['panic','Паника'],['sarcastic','Саркастическая улыбка'],['multi_click','Реакция на частые нажатия']];
 for(const[k,title]of moods)save('Dispatcher','dispatcher_'+k,title,[MOODS[k]],0,false,{identityLocked:true,pivot:{x:64,y:116}});
 save('Dispatcher','dispatcher_emotions','Все восемь эмоций',moods.map(([k])=>MOODS[k]),0,false,{states:moods.map(([id,title],i)=>({id,title,frame:i})),identityLocked:true,columns:4});
 for(const[id,title,n,fps]of [['blink','Моргание',4,8],['hand_move','Движение руки',6,8],['keyboard','Клавиатура',6,10],['player_click','Реакция на нажатие',6,10],['angry_gesture','Раздражённый жест',6,8],['emergency','Экстренная ситуация',8,10]])save('Dispatcher','dispatcher_'+id,title,Array.from({length:n},(_,i)=>dispFrame(id,i,n)),fps,true,{pivot:{x:160,y:236},...(id==='blink'?{suggestedIntervalMs:3500}:{})});
 for(const[who,name]of [['tall','Высокий электрик'],['short','Невысокий электрик']])for(const[id,title,n,fps,loop]of [['click','Нажатие',6,10,false],['displeased','Недовольство',1,0,false],['refusal','Отказ',6,8,false],['leave','Уход: цикл шагов',8,10,true],['return_to_work','Возвращение к работе',8,10,false]])save('Electricians',who+'_'+id,name+' · '+title,Array.from({length:n},(_,i)=>workerFrame(who,id,i,n)),fps,loop,{character:who,pivot:{x:64,y:176},...(id==='leave'?{rootMotion:{direction:'left',suggestedPixelsPerCycle:16,applyInGame:true}}:{}),...(id==='return_to_work'?{rootMotion:{direction:'right',firstFrames:4,applyInGame:true}}:{})});
}
// Effect and UI generation are below. All coordinates use the same 2px grid.
function rand(seed){let n=seed>>>0;return()=>{n^=n<<13;n^=n>>>17;n^=n<<5;return(n>>>0)/4294967296}}
function spark(x,cx,cy,r,phase=0,color=29){for(let k=0;k<8;k++){const a=k*Math.PI/4,dx=Math.round(Math.cos(a)*r),dy=Math.round(Math.sin(a)*r);segment(x,cx+Math.round(dx*.45),cy+Math.round(dy*.45),cx+dx,cy+dy,color,1)}px(x,cx-1,cy-1,2,2,phase%2?9:30)}
function lightning(x,points,strong=false){if(strong)polyline(x,points,28,3);polyline(x,points,29,strong?2:1);if(strong)polyline(x,points,9,1)}
function effectFrame(id,i,n,w,h){const[c,x]=cv(w,h),p=i/(n-1),live=i>0&&i<n-1;
 if(id==='small_spark'&&live)spark(x,w/2,h/2,[0,2,6,8,3,0][i],i);
 if(id==='strong_discharge'&&live){const d=i%2?1:-1;lightning(x,[[7,5],[20+d,15],[14,24],[33,29],[26,41]],true);lightning(x,[[19,18],[32,13],[42,17]],false);lightning(x,[[20,28],[7,30],[3,36]],false);if(i===3||i===4)spark(x,25,26,9,i)}
 if(id==='short_flash'&&live){const r=i===1?5:9,cx=w/2,cy=h/2;spark(x,cx,cy,r,i);if(i===1)px(x,cx-2,cy-2,5,5,9)}
 if(id==='chain_reaction'&&live){for(let row=0;row<3;row++){const pts=[];for(let xx=2;xx<w-2;xx+=10)pts.push([xx,6+row*12+Math.round(Math.sin(xx*.5+i*1.7+row)*3)]);lightning(x,pts,i===3&&row===1);if(row<2)lightning(x,[[22+row*33,6+row*12],[28+row*33,12+row*12],[20+row*33,18+row*12]],false)}for(let k=0;k<5;k++)spark(x,13+k*22,6+(k%3)*12,2+i%3,i+k)}
 if(id==='emergency_red'){const bright=[0,1,2,1,0,0][i],color=bright===2?25:24;x.globalAlpha=bright===2?.50:.25;const d=bright?10:6;for(const[xx,yy,dx,dy]of [[0,0,1,1],[w-1,0,-1,1],[0,h-1,1,-1],[w-1,h-1,-1,-1]]){px(x,xx+(dx<0?-d:0),yy,d,1,color);px(x,xx,yy+(dy<0?-d:0),1,d,color)}px(x,0,Math.floor(h*.5)-4,1,8,color);px(x,w-1,Math.floor(h*.5)-4,1,8,color);x.globalAlpha=1}
 if(id==='line_off'){const scan=Math.round(h*p);x.globalAlpha=.5;px(x,0,0,w,scan,0);x.globalAlpha=1;if(i>0&&i<n-1){px(x,0,scan-1,w,1,25);for(let xx=1;xx<w;xx+=4)px(x,xx,scan-3,1,2,29)}}
 if(id==='power_restore'){const scan=Math.round(h*p);if(i<n-1){x.globalAlpha=.5;px(x,0,scan,w,h-scan,0);x.globalAlpha=1;if(i>0){px(x,0,scan,w,1,31);for(let xx=0;xx<w;xx+=3)px(x,xx,scan-2,1,1,30)}}}
 return c;
}
function rowFrame(rows,i,n){const[c,x]=cv(120,rows*12);if(i===0||i===n-1)return c;
 for(let row=0;row<rows;row++){const y=row*12+6,phase=i+row;const pts=[];for(let xx=1;xx<120;xx+=8)pts.push([xx,y+((Math.floor(xx/8)+phase)%3-1)*(rows===3?3:2)]);lightning(x,pts,rows>1&&i%3===0);for(let k=0;k<5+rows;k++){const sx=(11+k*17+i*3)%116+2;const sy=y+((k+i)%2?3:-3);if(sy>=1&&sy<rows*12-1)spark(x,sx,sy,1+(i+k)%2,phase)}}
 if(rows===3&&i>=2&&i<=5)for(let k=0;k<3;k++)lightning(x,[[19+k*35,4],[25+k*35,16],[18+k*35,30]],false);
 return c;
}
function nextFrame(i,n,w,h){const[c,x]=cv(w,h);if(i===0||i===n-1)return c;const random=rand(7081+i*1301),count=i===3?11:6;
 for(let k=0;k<count;k++){const yy=2+Math.floor(random()*(h-4)),xx=Math.floor(random()*(w-8)),len=2+Math.floor(random()*8);px(x,xx,yy,len,1,k%4===0?25:k%2?29:6)}
 if(i===2||i===4){segment(x,2,2,12,2,29);segment(x,w-12,h-3,w-3,h-3,25)}return c;
}
function frameUI(selected=false,phase=0){const[c,x]=cv(124,72),color=selected?29:5;segment(x,3,0,120,0,color);segment(x,3,71,120,71,color);segment(x,0,3,0,68,color);segment(x,123,3,123,68,color);for(const[xx,yy]of [[1,1],[121,1],[1,69],[121,69]])px(x,xx,yy,2,2,color);
 segment(x,4,1,119,1,selected?30:3);segment(x,1,4,1,67,selected?28:3);segment(x,3,70,120,70,3);segment(x,122,4,122,68,3);
 if(selected){const size=[5,7,9,7,5,5][phase%6];for(const[xx,yy,dx,dy]of [[2,2,1,1],[121,2,-1,1],[2,69,1,-1],[121,69,-1,-1]]){segment(x,xx,yy,xx+dx*size,yy,phase===2?9:29);segment(x,xx,yy,xx,yy+dy*size,phase===2?9:29)}}return c;
}
function lockIcon(){const[c,x]=cv(12,12);px(x,3,5,7,6,3);px(x,4,6,5,4,6);segment(x,4,5,4,2,8);segment(x,4,2,8,2,8);segment(x,8,2,8,5,8);px(x,6,7,1,2,0);return c}
function effects(audit){
 const defs=[['small_spark','Небольшая искра',48,48,6,12,false],['strong_discharge','Сильный разряд',96,96,8,12,false],['short_flash','Короткая вспышка',48,48,4,16,false],['chain_reaction','Цепная реакция',240,72,8,12,false],['emergency_red','Красное аварийное мерцание',240,576,6,8,true],['line_off','Отключение линии',24,576,8,12,false],['power_restore','Восстановление питания',24,576,8,12,false]];
 for(const[id,title,w,h,n,fps,loop]of defs)save('ElectricalEffects',id,title,Array.from({length:n},(_,i)=>effectFrame(id,i,n,w/2,h/2)),fps,loop,{softAlpha:['emergency_red','line_off','power_restore'].includes(id),pivot:{x:0,y:0},...(id==='emergency_red'?{overlay:'board-edges-only',recommendedOpacity:.6}:{}),...(id==='line_off'?{endState:'line-dark'}:{}),...(id==='power_restore'?{endState:'transparent-restored'}:{})});
 for(const rows of [1,2,3]){const n=rows===1?6:8;save('RowClearEffects','row_clear_'+rows,rows+' '+(rows===1?'ряд':'ряда'),Array.from({length:n},(_,i)=>rowFrame(rows,i,n)),rows===3?12:16,false,{clearedRows:rows,tileSize:24,pivot:{x:0,y:0},applyAtFirstClearedRow:true});}
 const{width,height}=audit.choices.nextGlitch;save('NextGlitch','next_glitch','Помеха NEXT',Array.from({length:8},(_,i)=>nextFrame(i,8,width/2,height/2)),16,false,{targetSelector:'#next-piece',measuredSource:audit.runtimeLayout['#next-piece'],suggestedImageShiftPx:[0,0,2,-2,1,-1,0,0],recommendedOpacity:.7});
 save('GalleryUI','preview_frame','Рамка превью',[frameUI()],0,false,{nineSlice:{left:8,right:8,top:8,bottom:8},previewRect:{x:4,y:4,width:240,height:135}});
 save('GalleryUI','selected_frame','Выбранная сцена',[frameUI(true)],0,false,{previewRect:{x:4,y:4,width:240,height:135}});
 save('GalleryUI','scene_locked','Закрытая сцена',[lockIcon()],0,false,{optional:true});
 save('GalleryUI','select_animation','Выбор сцены',Array.from({length:6},(_,i)=>frameUI(true,i)),12,false,{previewRect:{x:4,y:4,width:240,height:135}});
}
async function previews(){const previews=[['gameplay','Текущая игра','pixel-assets/_qa/current-game.png'],['blackout','Большой блекаут','animations/blackout_city/frames/0070.png'],['repair_crew','Горе-бригада','animations/repair_crew/frames/0050.png'],['scheduled_outage','Плановое отключение','animations/scheduled_outage/frames/0039.png'],['emergency_outage','Экстренное отключение','animations/emergency_outage_transition/frames/0030.png']];
 const dir=path.join(OUT,'GalleryUI','Previews');fs.mkdirSync(dir,{recursive:true});
 for(const[id,title,source]of previews){const i=await loadImage(path.join(ROOT,source)),[c,x]=cv(240,135);px(x,0,0,240,135,1);x.drawImage(i,0,0,240,135);fs.writeFileSync(path.join(dir,id+'.png'),c.toBuffer('image/png'));manifest.assets.push({id:'preview_'+id,title,category:'GalleryUI',kind:'existing-game-frame',png:'GalleryUI/Previews/'+id+'.png',sheet:{width:240,height:135},frame:{width:240,height:135},frameCount:1,columns:1,rows:1,order:'single image',frameIndices:[0],fps:0,durationMs:0,loop:false,alpha:false,pixelGrid:1,paletteColors:null,source,authenticGameFrame:true});}
}
async function main(){
 const audit=JSON.parse(fs.readFileSync(path.join(OUT,'source-audit.json')));
 fs.writeFileSync(path.join(OUT,'palette.json'),JSON.stringify({colors:HEX,source:'Existing game UI colors plus reduced original character material colors',maximumColors:32,characterAlpha:[0,255],effectAlpha:[0,64,128,192,255]},null,2));
 await characters();effects(audit);await previews();await Promise.all(PNG_WRITES);
 fs.writeFileSync(path.join(OUT,'manifest.json'),JSON.stringify(manifest,null,2));
 const[c,x]=cv(16*8,16*4);HEX.forEach((color,i)=>px(x,i%8*16,Math.floor(i/8)*16,16,16,color));fs.writeFileSync(path.join(OUT,'palette.png'),c.toBuffer('image/png'));
 const table=['# Каталог PNG','', 'Порядок кадров в каждом листе: слева направо, затем следующая строка. Нумерация с нуля. Пустые ячейки в конце последней строки не являются кадрами.','', '| Файл | Лист | Кадр | Кадров | Колонки × строки | FPS | Повтор |','|---|---|---|---:|---|---:|---|'];for(const a of manifest.assets)table.push(`| ${a.png} | ${a.sheet.width}×${a.sheet.height} | ${a.frame.width}×${a.frame.height} | ${a.frameCount} | ${a.columns}×${a.rows} | ${a.fps||'статично'} | ${a.loop?'да':'нет'} |`);fs.writeFileSync(path.join(OUT,'CATALOG.md'),table.join('\n')+'\n');
 console.log(JSON.stringify({assets:manifest.assets.length,sheets:manifest.assets.filter(a=>a.frameCount>1).length,frames:manifest.assets.reduce((s,a)=>s+a.frameCount,0),palette:HEX.length,categories:[...new Set(manifest.assets.map(a=>a.category))]}));
}
main().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
