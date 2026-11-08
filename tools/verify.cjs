const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {lib}=require('./runtime.cjs');const sharp=lib('sharp');
const ROOT=path.resolve(__dirname,'..'),pack=JSON.parse(fs.readFileSync(path.join(ROOT,'animations/manifest.json')));
const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const frame=(a,i)=>path.join(ROOT,'animations',a.id,'frames',String(i).padStart(4,'0')+'.png');
async function main(){
 let total=0;const report={animations:[],failures:[]};
 for(const a of pack.animations){
   const files=fs.readdirSync(path.dirname(frame(a,0))).filter(f=>f.endsWith('.png'));
   if(files.length!==a.frameCount)report.failures.push(a.id+': wrong frame count');
   total+=files.length;
   for(const f of files){const m=await sharp(path.join(path.dirname(frame(a,0)),f)).metadata();if(m.width!==a.width||m.height!==a.height)report.failures.push(a.id+': inconsistent frame dimensions');}
   const firstLast=hash(frame(a,0))===hash(frame(a,a.frameCount-1));
   if(a.loop&&!firstLast)report.failures.push(a.id+': loop seam differs');
   const stats=await sharp(frame(a,Math.floor(a.frameCount*.55))).ensureAlpha().stats();
   const transparent=stats.channels[3].min===0&&stats.channels[3].max>200;
   if(a.alpha&&!transparent)report.failures.push(a.id+': missing alpha');
   if(!a.alpha&&stats.channels[3].min!==255)report.failures.push(a.id+': background not opaque');
   const gifPath=path.join(ROOT,'animations',a.gif);let gif;
   if(fs.existsSync(gifPath)){
    const gm=await sharp(gifPath,{animated:true}).metadata();const ms=gm.delay.reduce((sum,d)=>sum+d,0);if(gm.pages!==a.frameCount)report.failures.push(a.id+': GIF frame count');if(Math.abs(ms-a.duration*1000)>1)report.failures.push(a.id+': GIF duration');if(a.alpha&&!gm.hasAlpha)report.failures.push(a.id+': GIF alpha');
    const bytes=fs.readFileSync(gifPath),extension=bytes.indexOf(Buffer.from('NETSCAPE2.0'));
    if((extension>=0)!==a.loop)report.failures.push(a.id+': GIF repeat flag');
    gif={frames:gm.pages,durationMs:ms,bytes:bytes.length,repeatExtension:extension>=0};
   }else report.failures.push(a.id+': GIF missing');
   report.animations.push({id:a.id,frames:files.length,alpha:transparent,loopEndsIdentical:firstLast,gif});
 }
 const tr=pack.animations.find(x=>x.id==='emergency_outage_transition'),lp=pack.animations.find(x=>x.id==='emergency_outage_loop');
 report.emergencyJoinIdentical=hash(frame(tr,tr.frameCount-1))===hash(frame(lp,0));if(!report.emergencyJoinIdentical)report.failures.push('Emergency transition join');
 const city=pack.animations[0],hold=Array.from({length:10},(_,i)=>hash(frame(city,49+i)));report.blackoutHoldFramesIdentical=new Set(hold).size===1;if(!report.blackoutHoldFramesIdentical)report.failures.push('Blackout hold');
 report.totalFrames=total;report.animationCount=pack.animations.length;
 fs.mkdirSync(path.join(ROOT,'qa'),{recursive:true});fs.writeFileSync(path.join(ROOT,'qa/validation.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify({animationCount:report.animationCount,totalFrames:total,loopSeams:report.animations.filter(x=>pack.animations.find(a=>a.id===x.id).loop).map(x=>({id:x.id,identical:x.loopEndsIdentical})),emergencyJoinIdentical:report.emergencyJoinIdentical,blackoutHoldFramesIdentical:report.blackoutHoldFramesIdentical,failures:report.failures},null,2));
 if(report.failures.length)process.exitCode=1;
}
main().then(()=>process.exit(process.exitCode||0)).catch(e=>{console.error(e);process.exit(1)});
