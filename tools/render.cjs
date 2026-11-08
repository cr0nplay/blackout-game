const fs=require('node:fs');
const path=require('node:path');
const {lib}=require('./runtime.cjs');
const {createCanvas,loadImage}=lib('@napi-rs/canvas');
const ROOT=path.resolve(__dirname,'..');
const FPS=20;
const A={};
const manifest={title:'Графік блекауту',version:1,fps:FPS,styleReference:'../assets/style_reference.png',animations:[]};
const clamp=(v,a=0,b=1)=>Math.max(a,Math.min(b,v));
const lerp=(a,b,p)=>a+(b-a)*p;
const ease=v=>{v=clamp(v);return v*v*(3-2*v)};
const ramp=(t,a,b)=>ease((t-a)/(b-a));
const pulse=(p,a=.12,b=.32,c=.64,d=.9)=>ramp(p,a,b)*(1-ramp(p,c,d));
const TAU=Math.PI*2;
function surface(w,h){const c=createCanvas(w,h);const x=c.getContext('2d');x.lineCap='round';x.lineJoin='round';return [c,x]}
function image(ctx,key,x,y,w,h){const i=A[key];ctx.drawImage(i,x,y,w,h??w*i.height/i.width)}
function rr(ctx,x,y,w,h,r,fill,stroke='#111b32',lw=3){ctx.beginPath();ctx.roundRect(x,y,w,h,r);if(fill){ctx.fillStyle=fill;ctx.fill()}if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=lw;ctx.stroke()}}
function ellipse(ctx,x,y,rx,ry,color){ctx.beginPath();ctx.ellipse(x,y,Math.max(.01,rx),Math.max(.01,ry),0,0,TAU);ctx.fillStyle=color;ctx.fill()}
function line(ctx,pts,color,width=3){ctx.beginPath();ctx.moveTo(...pts[0]);for(const p of pts.slice(1))ctx.lineTo(...p);ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke()}
function glow(ctx,x,y,r,color,alpha=.6){ctx.save();ctx.globalAlpha*=alpha;let g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,color);g.addColorStop(1,'rgba(0,0,0,0)');ctx.fillStyle=g;ctx.fillRect(x-r,y-r,2*r,2*r);ctx.restore()}
function limb(ctx,key,sx,sy,w,angle=0,flip=false,opacity=1){const i=A[key];let h=w*i.height/i.width;const py=key==='man_arm_left'?.40:key==='man_arm_right'?.48:key.startsWith('crew_')?.45:.12;ctx.save();ctx.globalAlpha*=opacity;ctx.translate(sx,sy);ctx.rotate(angle);if(flip)ctx.scale(-1,1);ctx.drawImage(i,-w*.12,-h*py,w,h);ctx.restore()}
function talkHead(ctx,key,x,y,w,jaw=1,tilt=0){
 const i=A[key],h=w*i.height/i.width;ctx.save();ctx.translate(x+w*.5,y+h*.48);ctx.rotate(tilt);ctx.translate(-w*.5,-h*.48);
 const a=key.startsWith('woman')?.56:key.startsWith('man')?.59:.64,b=.87;
 ctx.drawImage(i,0,0,i.width,i.height*a,0,0,w,h*a);
 ctx.drawImage(i,0,i.height*a,i.width,i.height*(b-a),0,h*a,w,h*(b-a)*jaw);
 ctx.drawImage(i,0,i.height*b,i.width,i.height*(1-b),0,h*a+h*(b-a)*jaw,w,h*(1-b));
 ctx.restore();
}
function residentFigure(ctx,kind,t,{x=256,y=128,s=1,gesture=1,visible=1}={}){
 ctx.save();ctx.translate(x,y);ctx.scale(s,s);ctx.globalAlpha*=visible;
 const wave=Math.sin(t*17),wave2=Math.sin(t*12+.4);let hw=kind==='woman'?188:158;
 const hh=hw*A[kind+'_head'].height/A[kind+'_head'].width;
 const torsoY=hh-55,tw=kind==='man'?184:152;
 limb(ctx,kind+'_arm_left',-tw*.41,torsoY+28,154,-.15+gesture*(.22*wave-.3),true);
 limb(ctx,kind+'_arm_right',tw*.41,torsoY+28,kind==='woman'?147:147,.1+gesture*(.19*wave2-.3),false);
 image(ctx,kind+'_torso',-tw/2,torsoY,tw,182);
 talkHead(ctx,kind+'_head',-hw/2+Math.sin(t*14)*gesture*1.3,0,hw,gesture?.25+.75*(.5+.5*Math.sin(t*31)):1,.035*wave*gesture);
 ctx.restore();
}
function windowFrame(ctx,openness,foreground=false){
 if(!foreground){
   rr(ctx,56,62,400,401,6,'#65748b','#101a31',7);
   rr(ctx,74,80,364,352,2,'#111a2d','#0b1221',6);
   ctx.fillStyle='#19263c';ctx.fillRect(80,85,352,340);
 }else{
   ctx.save();
   const panelW=176*(1-openness*.94);
   for(const side of [0,1]){const px=side===0?80:432-panelW;rr(ctx,px,86,panelW,337,2,'#263b53','#101a2b',4);ctx.globalAlpha=.8;line(ctx,[[px+4,113],[px+panelW-5,102]],'#415a70',2);ctx.globalAlpha=1;}
   rr(ctx,51,429,410,27,4,'#8794a2','#0d182b',6);
   ctx.restore();
 }
}
function angryResident(ctx,t,kind){
 const open=ramp(t,.18,.36)*(1-ramp(t,1.86,2));
 windowFrame(ctx,open,false);
 const rise=ramp(t,.3,.57)*(1-ramp(t,1.60,1.85));
 if(rise>0){ctx.save();ctx.beginPath();ctx.rect(20,82,472,347);ctx.clip();residentFigure(ctx,kind,t,{y:128+(1-rise)*300,gesture:pulse(t/2,.2,.3,.78,.87)});ctx.restore()}
 windowFrame(ctx,open,true);
}
function dispatcher(ctx,t,duration,mode){
 const p=t/duration,act=pulse(p),breath=Math.sin(TAU*p)*1.4;
 // Character sits behind the desk; all four loops share this same rig.
 const deskX=43,deskY=122,deskW=554,deskH=364;
 const torsoX=177,torsoY=217+breath-(mode==='shrug'?6*act:0);
 if(mode!=='shrug')limb(ctx,'dispatcher_shrug_arm',289,torsoY+30,135,0,false);
 image(ctx,'dispatcher_torso',torsoX,torsoY,134,173);
 const hx=150,hy=92+breath-(mode==='shrug'?2*act:0);
 ctx.save();ctx.translate(235,174);ctx.rotate(mode==='monitor'?.10*act:mode==='coffee'?-.06*act:0);ctx.translate(-235,-174);
 image(ctx,mode==='monitor'&&act>.35?'dispatcher_surprise_head':'dispatcher_head',hx,hy,182,161);
 if(mode==='shrug'&&act>.1){const mouth=.5+.5*Math.sin(t*24);ellipse(ctx,279,hy+122,5,1+4*mouth,'#3b2530')}
 ctx.restore();
 image(ctx,'dispatcher_desk',deskX,deskY,deskW,deskH);
 // Monitor glass polygon is the same geometry as in the painted desk.
 if(mode==='monitor'){
   ctx.save();ctx.globalAlpha=act;ctx.drawImage(MONITORMASK,deskX,deskY,deskW,deskH);ctx.restore();
 }
 // Foreground arms reach above the desktop, allowing coffee and button contact.
 if(mode==='coffee'){
   limb(ctx,'dispatcher_coffee_arm',184,254,158,-.84*act,false);
 }else{
   // The mug stays on the desk for the other actions, clipped from the coffee arm.
   if(mode==='button'){const mug=A.dispatcher_coffee_arm;ctx.drawImage(mug,mug.width*.72,mug.height*.40,mug.width*.28,mug.height*.57,329,268,42,61);}
   if(mode==='button'){
     const reach=pulse(p,.10,.30,.53,.80);
     if(reach>.7){ellipse(ctx,146,278,24,7,'#b43440');ellipse(ctx,145,274,21,6,'#ef6870')}
     ctx.save();ctx.translate(195,236);ctx.rotate(.30*(1-reach));
     image(ctx,'dispatcher_press_arm',-52,-2+reach*8,60,34);ctx.restore();
   }else limb(ctx,'dispatcher_coffee_arm',181,258,133,.15,false);
 }
 if(mode==='shrug')limb(ctx,'dispatcher_shrug_arm',293,251-12*act,139,-.52*act,false);
 if(mode==='coffee'&&act>.65){ctx.save();ctx.globalAlpha=(act-.65)*1.2;line(ctx,[[280,197],[277,185],[282,173]],'#d9e1df',2);ctx.restore()}
}
function smoke(ctx,x,y,t,{scale=1,alpha=.65,seed=0}={}){
 ctx.save();for(let k=0;k<7;k++){
  let q=((t*.47+k*.143+seed)%1+1)%1;
  const px=x+Math.sin(k*2.6+q*3.2)*16*scale+q*9*scale,py=y-q*102*scale;
  ctx.globalAlpha=alpha*(1-q)*.68;
  ellipse(ctx,px,py,(12+q*17)*scale,(11+q*15)*scale,k%2?'#66717a':'#3c4655');
 }ctx.restore();
}
function sparks(ctx,x,y,t,life=.5,scale=1){
 const p=clamp(t/life);if(p<=0||p>=1)return;
 ctx.save();ctx.globalAlpha=1-p;for(let k=0;k<13;k++){
  const a=k*2.399,dist=p*(35+(k%4)*14)*scale;
  const px=x+Math.cos(a)*dist,py=y+Math.sin(a)*dist+p*p*35*scale;
  line(ctx,[[px,py],[px+Math.cos(a)*8*scale,py+Math.sin(a)*8*scale]],k%2?'#ffbd43':'#ffed91',3*scale);
 }ctx.restore();
}
function arc(ctx,x,y,t,scale=1){
 for(let k=0;k<3;k++){
 const a=t*19+k*2.1;const pts=[];for(let j=0;j<6;j++)pts.push([x+(j*11-23)*scale,y+(Math.sin(j*3+a)*10+k*6)*scale]);
 line(ctx,pts,'#fff1b1',3*scale);line(ctx,pts,'#ffe05c',1.2*scale);
 }
}
function worker(ctx,key,x,ground,h,t,{working=false,nod=0,thumb=false,walking=false,tool=false,turn=false}={}){
 const i=A['crew_'+key],w=h*i.width/i.height,step=walking?Math.sin(t*25):0;
 ctx.save();ctx.translate(x,ground+(walking?-Math.abs(step)*3:0));if(turn)ctx.scale(-1,1);
 const sx=-w*.20,sy=-h*.69;
 const arm=thumb?'crew_thumb_arm':tool?'crew_tool_arm':'crew_wire_arm';
 limb(ctx,arm,sx+5,sy+5,h*.33,.15+(walking?step*.18:0),true,.80);
 // Legs are separately hinged, using the unchanged lower body drawing.
 const split=.61;
 const headCut=.26;
 ctx.drawImage(i,0,i.height*headCut,i.width,i.height*(split-headCut),-w/2,-h+h*headCut,w,h*(split-headCut));
 ctx.save();ctx.translate(0,-h*.74);ctx.rotate(nod*.09);if(thumb&&key==='short')ctx.scale(-1,1);ctx.drawImage(i,0,0,i.width,i.height*headCut,-w/2,-h*headCut,w,h*headCut);ctx.restore();
 for(const side of [0,1]){ctx.save();ctx.translate((side?1:-1)*w*.15,-h*(1-split));ctx.rotate(walking?(side?1:-1)*step*.11:0);ctx.drawImage(i,side*i.width/2,i.height*split,i.width/2,i.height*(1-split),side?-w*.15:-w*.35,0,w/2,h*(1-split));ctx.restore()}
 limb(ctx,arm,sx,sy,h*.35,working?(tool?-.55+Math.sin(t*18)*.75:.1+Math.sin(t*18)*.22):thumb?-.40:walking?step*.24:0,false);
 ctx.restore();
}
function repairCrew(ctx,t){
 const impact=2.55,depart=4.25;
 let vanX=t<.65?lerp(-370,72,ramp(t,0,.65)):t>depart?lerp(72,1090,ramp(t,depart,5)):72;
 const vanY=289+(t<.65||t>depart?Math.sin(t*37)*1.5:0);
 const onRoof=t<.73||t>4.15;
 const ladder=()=>{let lx=vanX+126,ly=vanY+12,rot=Math.PI/2;
   if(!onRoof){const out=ramp(t,.73,1.6),put=ramp(t,1.6,1.95),back=ramp(t,3.7,4.15);lx=lerp(lerp(198,668,out),695,put);ly=lerp(lerp(301,325,out),322,put);rot=(1-put)*Math.PI/2;lx=lerp(lx,198,back);ly=lerp(ly,301,back);rot=lerp(rot,Math.PI/2,back);}
   ctx.save();ctx.translate(lx,ly);ctx.rotate(rot);image(ctx,'crew_ladder',-24,-88,48,176);ctx.restore();
 };
 // The broken cabinet persists after the crew exits.
 image(ctx,'cabinet',742,265,115,176);
 const fallen=ramp(t,impact,impact+.4);
 ctx.save();ctx.translate(750+fallen*34,278+fallen*164);ctx.rotate(fallen*1.40);image(ctx,'door',0,0,98,151);ctx.restore();
 if(t>impact){smoke(ctx,790,295,t-impact,{scale:.8,alpha:.72});sparks(ctx,787,320,t-impact,.5,.9);if(t<impact+.16)arc(ctx,786,320,t,1)}
 let walkTo=ramp(t,.85,1.6),back=ramp(t,3.7,4.15);
 const present=ramp(t,.68,.87)*(1-ramp(t,4.03,4.20));
 const x1=lerp(362,625,walkTo)-back*270,x2=lerp(310,711,walkTo)-back*340;
 if(!onRoof)ladder();
 if(present>0){
   ctx.save();ctx.globalAlpha=present;
   const busy=t>1.8&&t<2.6,pleased=t>2.95&&t<3.62,nod=pleased?Math.sin((t-2.95)*18):0;
   if(busy)line(ctx,[[766,318],[738,326],[715,311],[680+Math.sin(t*18)*9,320]],'#0e1826',4);
   // Ladder is carried horizontally, then set beside the cabinet.
   worker(ctx,'tall',x1,443,220,t,{working:busy,nod,thumb:pleased,walking:t<1.6||t>3.7,turn:t>3.7});
   worker(ctx,'short',x2,443,190,t,{working:busy,nod:-nod,tool:!pleased,thumb:pleased,walking:t<1.6||t>3.7,turn:t>3.7});
   ctx.restore();
 }
 image(ctx,'van',vanX,vanY,326,213);
 // Side sliding door opens while workers enter and leave.
 const doorOpen=ramp(t,.61,.78)*(1-ramp(t,1.10,1.25))+ramp(t,3.66,3.8)*(1-ramp(t,4.13,4.25));
 if(doorOpen>0){rr(ctx,vanX+93,vanY+70,90*doorOpen,103,2,'#17243a','#2d3b50',2)}
 if(onRoof)ladder();
 if(t>.65&&t<depart){ctx.save();ctx.globalAlpha=.3+.2*Math.sin(t*12)**2;glow(ctx,vanX+205,vanY+20,26,'#ffc846',.65);ctx.restore()}
}
function buildWindowMasks(source,type){
 const [canvas,ctx]=surface(960,540);ctx.drawImage(source,0,0,960,540);const img=ctx.getImageData(0,0,960,540);
 const groups=new Map();
 for(let y=0;y<540;y++)for(let x=0;x<960;x++){
  const n=(y*960+x)*4,r=img.data[n],g=img.data[n+1],b=img.data[n+2];
  let selected=r>108&&g>77&&r>g*1.035&&g>b*1.35&&b<165;
  if(type==='city')selected=selected&&y>65&&y<424&&!(x>620&&x<710&&y<110);
  if(!selected)continue;
  let group;
  if(type==='city')group=x<420?'near_left':x>735?'near_right':'far';
  else {const cols=[100,255,411,550,706,866],rows=[73,180,283,389,485];let col=cols.reduce((a,v,i)=>Math.abs(v-x)<Math.abs(cols[a]-x)?i:a,0),row=rows.reduce((a,v,i)=>Math.abs(v-y)<Math.abs(rows[a]-y)?i:a,0);group=`${col}_${row}`;}
  if(!groups.has(group))groups.set(group,new Uint8ClampedArray(960*540*4));
  const data=groups.get(group);data[n]=16+Math.round(b*.03);data[n+1]=27+Math.round(b*.04);data[n+2]=43+Math.round(b*.06);data[n+3]=255;
 }
 const result={};for(const [key,data]of groups){const [c,cx]=surface(960,540);const d=cx.createImageData(960,540);d.data.set(data);cx.putImageData(d,0,0);result[key]=c;}return result;
}
let CITYMASKS,FACADEMASKS,MONITORMASK,DESTROYEDPATCH;
function destroyedPatch(){
 const [c,x]=surface(960,540);image(x,'city_destroyed',0,0,960,540);
 const [m,mx]=surface(960,540);mx.filter='blur(3px)';mx.beginPath();mx.moveTo(478,300);for(const p of [[585,298],[664,325],[678,359],[679,455],[706,487],[692,500],[412,500],[405,480],[467,454],[465,360]])mx.lineTo(...p);mx.closePath();mx.fillStyle='#fff';mx.fill();
 x.globalCompositeOperation='destination-in';x.drawImage(m,0,0);return c;
}
function fireTongue(ctx,x,y,w,h,t,seed=0){
 const f=Math.sin(t*13+seed),g=Math.sin(t*9+seed*2);
 ctx.save();ctx.translate(x,y);ctx.beginPath();ctx.moveTo(-w*.5,0);
 ctx.bezierCurveTo(-w*.7,-h*.25,-w*.2,-h*.34,-w*.34,-h*.63);
 ctx.bezierCurveTo(-w*.04,-h*.52,-w*.2,-h*.35,-w*.05,-h*.40);
 ctx.bezierCurveTo(w*.23,-h*.57,(-.12+f*.12)*w,-h*.86,(.1+g*.07)*w,-h);
 ctx.bezierCurveTo(w*.16,-h*.61,w*.52,-h*.65,w*.39,-h*.34);
 ctx.bezierCurveTo(w*.66,-h*.30,w*.67,-h*.05,w*.4,0);ctx.closePath();ctx.fillStyle='#ed642b';ctx.fill();ctx.lineWidth=1.8;ctx.strokeStyle='#742d24';ctx.stroke();
 ctx.beginPath();ctx.moveTo(-w*.3,0);ctx.quadraticCurveTo(-w*.36,-h*.30,-w*.08,-h*.47);ctx.quadraticCurveTo(-w*.06,-h*.2,w*.08,-h*.22);ctx.quadraticCurveTo(w*.27,-h*.54,w*.19,-h*.67);ctx.quadraticCurveTo(w*.48,-h*.27,w*.23,0);ctx.closePath();ctx.fillStyle='#ffbe3c';ctx.fill();
 ctx.beginPath();ctx.moveTo(-w*.13,0);ctx.quadraticCurveTo(-w*.17,-h*.17,w*.04,-h*.34);ctx.quadraticCurveTo(w*.12,-h*.13,w*.13,0);ctx.closePath();ctx.fillStyle='#ffe99a';ctx.fill();ctx.restore();
}
function burningTransformer(ctx,t){
 glow(ctx,560,421,108,'#e36324',.29+.03*Math.sin(t*13));
 smoke(ctx,560,355,t,{scale:1.75,alpha:.85,seed:.19});
 for(const [x,y,w,h,k]of [[558,383,39,59,1],[614,452,31,58,3],[546,454,49,78,4],[514,480,42,35,6]])fireTongue(ctx,x,y,w,h*(1+.09*Math.sin(t*17+k)),t,k);
}
function orangeExplosion(ctx,t){
 const p=clamp(t/.36);if(p<=0||p>=1)return;
 ctx.save();ctx.globalAlpha=1-p;const r=22+88*p;
 ctx.beginPath();for(let k=0;k<24;k++){const a=k/24*TAU,rr=r*(k%2?.52:1);const px=565+Math.cos(a)*rr,py=360+Math.sin(a)*rr;if(k===0)ctx.moveTo(px,py);else ctx.lineTo(px,py)}ctx.closePath();ctx.fillStyle='#ed7029';ctx.fill();ctx.strokeStyle='#963e26';ctx.lineWidth=3;ctx.stroke();
 ellipse(ctx,565,360,r*.55,r*.55,'#ffd25b');ellipse(ctx,565,360,r*.27,r*.27,'#fff1b7');
 ctx.restore();
 for(let k=0;k<7;k++){const a=k*2.4,v=55+(k%3)*25,px=565+Math.cos(a)*v*p,py=360+Math.sin(a)*v*p+p*p*80;ctx.save();ctx.translate(px,py);ctx.rotate(p*8+k);rr(ctx,-4,-3,9,7,1,'#57606b','#182334',1);ctx.restore()}
}
function monitorMask(){const i=A.dispatcher_desk;const [c,x]=surface(i.width,i.height);x.drawImage(i,0,0);const d=x.getImageData(0,0,i.width,i.height);for(let n=0;n<d.data.length;n+=4){const r=d.data[n],g=d.data[n+1],b=d.data[n+2];if(b>140&&g>120&&g>r*1.25&&b>r*1.35){d.data[n]=20;d.data[n+1]=32;d.data[n+2]=56;d.data[n+3]=255;}else d.data[n+3]=0;}x.putImageData(d,0,0);return c;}
function damagedWindows(ctx,t){
 const panes=[[392,273,8,22],[385,272,6,22],[359,268,7,23],[350,266,7,24],[319,322,9,19],[307,379,9,24]];
 panes.forEach(([x,y,w,h],k)=>{
  const dt=t-(1.76+k*.018);if(dt<0)return;
  ctx.save();ctx.translate(x,y);
  ctx.beginPath();const pts=[[.08,.20],[.35,.30],[.42,.12],[.68,.26],[.91,.12],[.83,.46],[.98,.70],[.66,.60],[.71,.90],[.44,.76],[.18,.94],[.26,.55],[.07,.48]];ctx.moveTo(pts[0][0]*w,pts[0][1]*h);for(const p of pts.slice(1))ctx.lineTo(p[0]*w,p[1]*h);ctx.closePath();ctx.fillStyle='#0c1423';ctx.fill();ctx.strokeStyle='#7893a8';ctx.lineWidth=.65;ctx.stroke();
  line(ctx,[[w*.42,h*.42],[w*.05,h*.05]],'#9db7c5',.6);line(ctx,[[w*.54,h*.57],[w*.92,h*.96]],'#9db7c5',.6);
  ctx.restore();
  const p=dt/.65;if(p<1){ctx.save();ctx.globalAlpha=(1-p)*.7;for(let j=0;j<3;j++){const sx=x+w*.5+(j-1)*22*p,sy=y+h*.5+(j*8+12)*p+37*p*p;ctx.beginPath();ctx.moveTo(sx,sy);ctx.lineTo(sx+2.5,sy+3);ctx.lineTo(sx-1,sy+5);ctx.closePath();ctx.fillStyle='#c5dde4';ctx.fill()}ctx.restore()}
 });
}
function city(ctx,t){
 const zoom=1+.12*ramp(t,0,1.35);ctx.save();ctx.translate(590,405);ctx.scale(zoom,zoom);ctx.translate(-590,-405);
 image(ctx,'city',0,0,960,540);
 if(t>=1.62){ctx.save();ctx.globalAlpha=ramp(t,1.62,1.74);ctx.drawImage(DESTROYEDPATCH,0,0);ctx.restore();}
 for(const [key,at]of [['near_left',1.95],['near_right',2.12],['far',2.30]]){ctx.save();ctx.globalAlpha=ramp(t,at,at+.12);ctx.drawImage(CITYMASKS[key],0,0);ctx.restore()}
 const dark=ramp(t,2.08,2.45);ctx.fillStyle=`rgba(4,10,27,${dark*.51})`;ctx.fillRect(0,0,960,540);
 if(t>=1.10&&t<1.62){const p=clamp((t-1.1)/.52),nx=lerp(690,565,p),ny=lerp(-55,337,p);ctx.save();ctx.translate(nx,ny);ctx.rotate(Math.atan2(392,-125)-Math.PI);const i=A.cruise_missile;image(ctx,'cruise_missile',0,-(118*i.height/i.width)*.53,118);ctx.restore();}
 const hold=t>=2.45&&t<2.95;let et=hold?2.45:t;
 if(t>=1.62){
  const p=(t-1.62)/.2;if(p<1){ctx.fillStyle=`rgba(255,237,143,${(1-p)*.9})`;ctx.fillRect(0,0,960,540);glow(ctx,565,363,132,'#ffe384',1-p)}
  sparks(ctx,565,356,t-1.62,.56,1.6);
  if(t<1.93)arc(ctx,565,355,t,2);
  orangeExplosion(ctx,t-1.62);
  burningTransformer(ctx,et-1.62);
 }
 damagedWindows(ctx,et);
 if(t>=3.03&&t<4.26){
  // Clip to the actual balcony openings: the sloping parapet and posts
  // stay in front of the resident throughout his entrance and gestures.
  ctx.save();ctx.beginPath();
  ctx.moveTo(105,215);ctx.lineTo(117,219);ctx.lineTo(117,254);ctx.lineTo(105,257);ctx.closePath();
  ctx.moveTo(122,220);ctx.lineTo(185,230);ctx.lineTo(185,262);ctx.lineTo(122,254);ctx.closePath();
  ctx.clip();
  residentFigure(ctx,'man',t,{x:138,y:222+(1-ramp(t,3.03,3.22))*80,s:.20,gesture:ramp(t,3.1,3.25)*(1-ramp(t,4.0,4.2))});ctx.restore();
 }
 // Same portable generator throughout; only its vibration, smoke and lamp change.
 const running=t>=4.2;const shake=running?Math.sin(t*71)*1.25:0;
 ctx.save();ctx.globalAlpha=running?1:.48;image(ctx,'generator',785+shake,454+Math.cos(t*83)*(running?.75:0),76,63);ctx.restore();
 if(running){smoke(ctx,839,461,t-4.2,{scale:.44,alpha:.70});glow(ctx,844,433,48,'#ffd779',.16);ellipse(ctx,843,387,5,3,'#e7c76b');glow(ctx,843,387,24,'#f3d488',.33)}
 ctx.restore();
}
function candle(ctx,x,y,t){
 const a=1+Math.sin(t*16)*.06;glow(ctx,x,y-9,21,'#ffd47b',.52);rr(ctx,x-2,y-6,4,13,1,'#eee0a7',null);ellipse(ctx,x,y-12,3*a,6*a,'#ffd96f');ellipse(ctx,x,y-12,1.3,3,'#fff2bb');
}
function facade(ctx,t,mode){
 image(ctx,'facade',0,0,960,540);
 if(mode==='scheduled'){
   const blink=(t>=.18&&t<.30)||(t>=.43&&t<.55);
   for(let row=0;row<5;row++)if(blink||t>=.76+row*.16)ctx.drawImage(FACADEMASKS['1_'+row],0,0);
   if(t>=1.65)candle(ctx,257,380,t);
 }else{
   for(const m of Object.values(FACADEMASKS))ctx.drawImage(m,0,0);
   ctx.fillStyle='#060d20';ctx.globalAlpha=.32;ctx.fillRect(0,0,960,540);ctx.globalAlpha=1;
 }
}
function balconyPeople(ctx,phase,arrival=1){
 const people=[['gamer',255,155],['woman',706,260],['man',255,367]];
 for(const [kind,x,y]of people){
  ctx.save();ctx.beginPath();ctx.rect(x-48,y-5,96,47);ctx.clip();residentFigure(ctx,kind,phase*.08,{x,y:y+(1-arrival)*65,s:.16,gesture:0,visible:arrival});ctx.restore();
  if(arrival>.3){ctx.save();ctx.globalAlpha=arrival;const angle=.3+Math.sin(phase+(kind==='man'?2:0))*.2;ctx.translate(x+31,y+30);ctx.rotate(angle);ctx.fillStyle='rgba(255,237,171,.09)';ctx.beginPath();ctx.moveTo(0,0);ctx.lineTo(96,-18);ctx.lineTo(96,18);ctx.closePath();ctx.fill();rr(ctx,-7,-4,15,8,2,'#30465d','#0f192b',1);ellipse(ctx,8,0,2,4,'#fff0b7');ctx.restore()}
 }
}
function emergencyBase(ctx,phase,arrival=1){
 facade(ctx,0,'dark');
 const intensity=.10+.12*(.5+.5*Math.cos(phase));
 ctx.save();ctx.globalAlpha=intensity;ctx.fillStyle='#d34151';ctx.fillRect(0,0,960,540);ctx.restore();
 for(const x of [22,938]){glow(ctx,x,306,165,'#ef5360',intensity*1.3);ellipse(ctx,x,306,5,6,'#a93b4c')}
 balconyPeople(ctx,phase,arrival);
}
function emergency(ctx,t,duration,loop=false){
 if(loop){emergencyBase(ctx,t/duration*TAU,1);return}
 if(t<.13)image(ctx,'facade',0,0,960,540);
 else emergencyBase(ctx,(t-duration)/duration*TAU,ramp(t,.7,1.15));
 if(t>=.1&&t<.30){const p=(t-.1)/.2;ctx.fillStyle=`rgba(255,242,179,${Math.sin(p*Math.PI)*.97})`;ctx.fillRect(0,0,960,540);if(t<.2)arc(ctx,475,250,t,3)}
}
const clips=[
 ['blackout_city','Великий блекаут',960,540,5,false,false,(x,t)=>city(x,t),[{time:1.10,event:'rocket_enter'},{time:1.62,event:'transformer_hit'},{time:1.62,event:'transformer_fire'},{time:1.76,event:'window_damage'},{time:1.95,event:'blackout_wave'},{time:2.45,event:'dark_hold_start'},{time:2.95,event:'dark_hold_end'},{time:3.03,event:'resident_shout'},{time:4.20,event:'generator_start'}]],
 ['repair_crew','Горе-бригада',960,540,5,false,true,(x,t)=>repairCrew(x,t),[{time:.65,event:'van_stops'},{time:1.8,event:'repair_attempt'},{time:2.55,event:'cabinet_breaks'},{time:2.95,event:'confident_approval'},{time:4.25,event:'van_leaves'}]],
 ...[['gamer','Геймер'],['man','Чоловік у майці'],['woman','Жінка з горнятком']].map(([k,title])=>['angry_resident_'+k,title,512,512,2,false,true,(x,t)=>angryResident(x,t,k),[{time:.18,event:'window_opens'},{time:.5,event:'shout'},{time:1.6,event:'retreat'}]]),
 ...[['coffee','Кава',2.8],['shrug','Відповідь диспетчера',2.4],['button','Велика кнопка',2],['monitor','Монітор згас',2.4]].map(([k,title,d])=>['dispatcher_'+k,title,640,480,d,true,true,(x,t)=>dispatcher(x,t,d,k),[]]),
 ['scheduled_outage','Стабілізаційне відключення',960,540,2,false,false,(x,t)=>facade(x,t,'scheduled'),[{time:.18,event:'blink_1'},{time:.43,event:'blink_2'},{time:.76,event:'top_down_off'},{time:1.65,event:'candle_on'}]],
 ['emergency_outage_transition','Екстрене відключення',960,540,2.4,false,false,(x,t)=>emergency(x,t,2.4,false),[{time:.1,event:'flash'},{time:.13,event:'all_windows_off'},{time:.7,event:'flashlight_residents'}]],
 ['emergency_outage_loop','Аварійне освітлення',960,540,2.4,true,false,(x,t)=>emergency(x,t,2.4,true),[]]
];
async function renderClip(spec){
 const [id,title,w,h,duration,loop,alpha,draw,events]=spec,n=Math.round(duration*FPS),dir=path.join(ROOT,'animations',id);fs.mkdirSync(path.join(dir,'frames'),{recursive:true});
 const [canvas,ctx]=surface(w,h);
 for(let i=0;i<n;i++){
  let t=duration*i/(n-1);ctx.clearRect(0,0,w,h);ctx.globalAlpha=1;draw(ctx,t);
  const frame=canvas.toBuffer('image/png');fs.writeFileSync(path.join(dir,'frames',String(i).padStart(4,'0')+'.png'),frame);
  if(i===Math.floor(n*.55))fs.writeFileSync(path.join(dir,'poster.png'),frame);
 }
 const metadata={id,title,width:w,height:h,fps:FPS,duration,frameCount:n,loop,alpha,frames:`${id}/frames/{frame:04}.png`,gif:`${id}/${id}.gif`,poster:`${id}/poster.png`,events};
 fs.writeFileSync(path.join(dir,'metadata.json'),JSON.stringify(metadata,null,2));manifest.animations.push(metadata);
 console.log('Rendered',id,n+' frames',w+'x'+h,alpha?'RGBA':'opaque');
}
async function main(){
 for(const f of fs.readdirSync(path.join(ROOT,'assets/parts')).filter(x=>x.endsWith('.png')))A[path.basename(f,'.png')]=await loadImage(path.join(ROOT,'assets/parts',f));
 for(const k of ['city','facade','city_destroyed'])A[k]=await loadImage(path.join(ROOT,'assets/source',k+'.png'));
 CITYMASKS=buildWindowMasks(A.city,'city');FACADEMASKS=buildWindowMasks(A.facade,'facade');MONITORMASK=monitorMask();DESTROYEDPATCH=destroyedPatch();
 const selected=process.argv.slice(2);
 for(const clip of clips)if(!selected.length||selected.includes(clip[0]))await renderClip(clip);
 if(!selected.length)fs.writeFileSync(path.join(ROOT,'animations/manifest.json'),JSON.stringify(manifest,null,2));
 const [c,x]=surface(960,540);image(x,'facade',0,0,960,540);fs.writeFileSync(path.join(ROOT,'assets/facade_lit.png'),c.toBuffer('image/png'));
 x.clearRect(0,0,960,540);facade(x,2,'scheduled');fs.writeFileSync(path.join(ROOT,'assets/facade_scheduled_off.png'),c.toBuffer('image/png'));
 x.clearRect(0,0,960,540);facade(x,0,'dark');fs.writeFileSync(path.join(ROOT,'assets/facade_all_off.png'),c.toBuffer('image/png'));
}
main().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
