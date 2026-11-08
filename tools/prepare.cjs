const fs = require('node:fs');
const path = require('node:path');
const {lib} = require('./runtime.cjs');
const sharp = lib('sharp');
const ROOT = path.resolve(__dirname,'..');
async function extract(file, name, rect) {
  const src = path.join(ROOT,'assets/source',file+'.png');
  const {data,info} = await sharp(src).extract({left:rect[0],top:rect[1],width:rect[2],height:rect[3]}).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  let x0=info.width,y0=info.height,x1=0,y1=0;
  for(let y=0;y<info.height;y++)for(let x=0;x<info.width;x++)if(data[(y*info.width+x)*4+3]>180){x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);}
  x0=Math.max(0,x0-3);y0=Math.max(0,y0-3);x1=Math.min(info.width-1,x1+3);y1=Math.min(info.height-1,y1+3);
  const out=path.join(ROOT,'assets/parts',name+'.png');
  await sharp(data,{raw:info}).extract({left:x0,top:y0,width:x1-x0+1,height:y1-y0+1}).png().toFile(out);
  return {name,width:x1-x0+1,height:y1-y0+1,source:file,sourceRect:[rect[0]+x0,rect[1]+y0,x1-x0+1,y1-y0+1]};
}
async function main(){
  fs.mkdirSync(path.join(ROOT,'assets/parts'),{recursive:true});
  const report=[];
  for(const person of ['gamer','man','woman']){
    const m=await sharp(path.join(ROOT,'assets/source',person+'.png')).metadata();
    const q=Math.floor(m.width/2);
    for(const [i,key] of ['head','torso','arm_left','arm_right'].entries())report.push(await extract(person,person+'_'+key,[(i%2)*q,Math.floor(i/2)*q,q,q]));
  }
  const dispatcher=[['head',[0,0,505,510]],['torso',[515,0,460,510]],['desk',[980,0,556,510]],['coffee_arm',[0,540,500,484]],['shrug_arm',[515,540,475,484]],['surprise_head',[1000,540,536,484]]];
  for(const [key,rect]of dispatcher)report.push(await extract('dispatcher','dispatcher_'+key,rect));
  const crew=[['tall',[145,0,280,570]],['short',[630,0,280,570]],['ladder',[1085,0,435,570]],['wire_arm',[30,600,445,410]],['tool_arm',[540,590,440,420]],['thumb_arm',[1050,600,460,410]]];
  for(const [key,rect]of crew)report.push(await extract('crew','crew_'+key,rect));
  const props=[['van',[0,0,580,510]],['cabinet',[610,0,390,510]],['door',[1100,0,400,510]],['generator',[10,560,510,464]],['rocket',[540,560,550,464]],['lamp',[1100,530,400,494]]];
  for(const [key,rect]of props)report.push(await extract('props',key,rect));
  const press=await sharp(path.join(ROOT,'assets/source/press_arm.png')).metadata();
  report.push(await extract('press_arm','dispatcher_press_arm',[0,0,press.width,press.height]));
  const missile=await sharp(path.join(ROOT,'assets/source/cruise_missile.png')).metadata();
  report.push(await extract('cruise_missile','cruise_missile',[0,0,missile.width,missile.height]));
  fs.writeFileSync(path.join(ROOT,'assets/parts.json'),JSON.stringify(report,null,2));
  console.log('Prepared',report.length,'transparent animation parts');
}
main().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
