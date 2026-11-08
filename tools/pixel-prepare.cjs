const fs=require('node:fs'),path=require('node:path');
const {lib}=require('./runtime.cjs');const sharp=lib('sharp');
const ROOT=path.resolve(__dirname,'..','pixel-assets'),SRC=path.join(ROOT,'_source');
async function crop(file,name,r){
 const {data,info}=await sharp(path.join(SRC,file+'.png')).extract({left:r[0],top:r[1],width:r[2],height:r[3]}).ensureAlpha().raw().toBuffer({resolveWithObject:true});
 let x0=info.width,y0=info.height,x1=0,y1=0;
 for(let y=0;y<info.height;y++)for(let x=0;x<info.width;x++)if(data[(y*info.width+x)*4+3]>180){x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y)}
 if(x0>x1)throw Error(name+': empty crop');x0=Math.max(0,x0-2);y0=Math.max(0,y0-2);x1=Math.min(info.width-1,x1+2);y1=Math.min(info.height-1,y1+2);
 await sharp(data,{raw:info}).extract({left:x0,top:y0,width:x1-x0+1,height:y1-y0+1}).png().toFile(path.join(SRC,name+'.png'));
 return {name,source:file,rect:[r[0]+x0,r[1]+y0,x1-x0+1,y1-y0+1]};
}
async function main(){const parts=[];
 if(fs.existsSync(path.join(SRC,'dispatcher_rig.png'))){
  for(const [name,rect]of [['head',[0,0,510,510]],['torso',[525,0,440,510]],['desk',[970,0,566,510]],['coffee_arm',[0,530,505,494]],['shrug_arm',[520,530,460,494]],['surprised_head',[1000,520,536,504]]])parts.push(await crop('dispatcher_rig','dispatcher_'+name,rect));
  if(!fs.existsSync(path.join(SRC,'dispatcher_calm_master.png')))await sharp(path.join(SRC,'dispatcher_rig.png')).extract({left:0,top:0,width:512,height:512}).png().toFile(path.join(SRC,'dispatcher_calm_master.png'));
 }
 if(fs.existsSync(path.join(SRC,'electricians_rig.png'))){
  for(const [i,name]of ['tall_body','short_body','tall_head','short_head','wire_arm','tool_arm','stop_arm','thumb_arm'].entries())parts.push(await crop('electricians_rig','crew_'+name,[(i%4)*384,i<4?0:560,384,i<4?560:464]));
 }
 if(fs.existsSync(path.join(SRC,'typing_arms.png'))){for(const [i,name]of ['left','right'].entries())parts.push(await crop('typing_arms','typing_arm_'+name,[i*768,0,768,1024]));}
 fs.writeFileSync(path.join(SRC,'parts.json'),JSON.stringify(parts,null,2));console.log('Prepared',parts.length,'pixel-art source parts');
}
main().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
