const fs=require('node:fs'),path=require('node:path');
const {lib}=require('./runtime.cjs');const {createCanvas,loadImage}=lib('@napi-rs/canvas');
const ROOT=path.resolve(__dirname,'..');
async function contact(id,frames){
 const dir=path.join(ROOT,'animations',id);const meta=JSON.parse(fs.readFileSync(path.join(dir,'metadata.json')));const cw=320,ch=Math.round(cw*meta.height/meta.width);
 const c=createCanvas(cw*frames.length,ch+29),x=c.getContext('2d');
 for(let j=0;j<frames.length;j++){
   for(let y=0;y<ch;y+=16)for(let xx=0;xx<cw;xx+=16){x.fillStyle=((xx+y)/16)%2?'#28364b':'#1d293c';x.fillRect(j*cw+xx,y+29,16,16)}
   const idx=Math.min(meta.frameCount-1,Math.round(frames[j]*meta.fps));const im=await loadImage(path.join(dir,'frames',String(idx).padStart(4,'0')+'.png'));x.drawImage(im,j*cw,29,cw,ch);
   x.fillStyle='#111b32';x.fillRect(j*cw,0,cw,29);x.font='15px sans-serif';x.fillStyle='#d4dce6';x.fillText(id+'  '+(idx/meta.fps).toFixed(2)+'s',j*cw+8,20);
 }
 fs.mkdirSync(path.join(ROOT,'qa'),{recursive:true});fs.writeFileSync(path.join(ROOT,'qa',id+'.png'),c.toBuffer('image/png'));
}
async function main(){
 for(const [id,frames]of [
 ['blackout_city',[0,1.6,2.5,3.5,4.9]],['repair_crew',[0.8,1.8,2.65,3.3,4.9]],
 ['angry_resident_gamer',[0,.4,.8,1.3,1.95]],['angry_resident_man',[0,.4,.8,1.3,1.95]],['angry_resident_woman',[0,.4,.8,1.3,1.95]],
 ['dispatcher_coffee',[0,.7,1.4,2,2.75]],['dispatcher_shrug',[0,.6,1.2,1.8,2.35]],['dispatcher_button',[0,.5,1,1.5,1.95]],['dispatcher_monitor',[0,.6,1.2,1.8,2.35]],
 ['scheduled_outage',[0,.2,.5,1.15,1.95]],['emergency_outage_transition',[0,.15,.5,1.2,2.35]],['emergency_outage_loop',[0,.6,1.2,1.8,2.35]]])if(fs.existsSync(path.join(ROOT,'animations',id,'metadata.json')))await contact(id,frames);
}
main().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
