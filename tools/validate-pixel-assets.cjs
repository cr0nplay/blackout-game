const fs=require('node:fs'),path=require('node:path');
const {lib}=require('./runtime.cjs');const sharp=lib('sharp'),{createCanvas,loadImage}=lib('@napi-rs/canvas');
const ROOT=path.resolve(__dirname,'..','pixel-assets'),pack=JSON.parse(fs.readFileSync(path.join(ROOT,'manifest.json'))),palette=JSON.parse(fs.readFileSync(path.join(ROOT,'palette.json')));
const allowed=new Set(palette.colors.map(h=>parseInt(h.slice(1),16))),failures=[],checks=[];
function frame(data,sw,a,i){const{width:w,height:h}=a.frame,b=Buffer.alloc(w*h*4),xx=i%a.columns*w,yy=Math.floor(i/a.columns)*h;for(let y=0;y<h;y++)data.copy(b,y*w*4,((yy+y)*sw+xx)*4,((yy+y)*sw+xx+w)*4);return b}
async function main(){
 for(const a of pack.assets){const file=path.join(ROOT,a.png),{data,info}=await sharp(file).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const row={id:a.id,dimensions:info.width===a.sheet.width&&info.height===a.sheet.height,colors:0,alphaValues:[],pixelGrid:true,framePadding:true};
  if(!row.dimensions||a.sheet.width!==a.frame.width*a.columns||a.sheet.height!==a.frame.height*a.rows)failures.push(a.id+': dimensions');
  const colors=new Set(),alphas=new Set();for(let n=0;n<data.length;n+=4){const alpha=data[n+3];alphas.add(alpha);if(alpha){const rgb=data[n]<<16|data[n+1]<<8|data[n+2];colors.add(rgb);if(a.pixelGrid===2&&!allowed.has(rgb)){failures.push(a.id+': non-palette color');break}}}
  row.colors=colors.size;row.alphaValues=[...alphas].sort((x,y)=>x-y);
  if(a.pixelGrid===2){for(let y=0;y<info.height;y+=2)for(let x=0;x<info.width;x+=2){const k=(y*info.width+x)*4;for(const offset of [4,info.width*4,info.width*4+4])for(let j=0;j<4;j++)if(data[k+j]!==data[k+offset+j])row.pixelGrid=false}if(!row.pixelGrid)failures.push(a.id+': 2px grid');}
  const actor=['Dispatcher','Electricians'].includes(a.category),frameData=[];let maxCoverage=0;
  for(let i=0;i<a.frameCount;i++){const b=frame(data,info.width,a,i);frameData.push(b);let opaque=0;for(let y=0;y<a.frame.height;y++)for(let x=0;x<a.frame.width;x++){const alpha=b[(y*a.frame.width+x)*4+3];if(alpha===255)opaque++;if(actor&&(x<2||y<2||x>=a.frame.width-2||y>=a.frame.height-2)&&alpha)row.framePadding=false;}maxCoverage=Math.max(maxCoverage,opaque/(a.frame.width*a.frame.height));}
  row.maxOpaqueCoverage=+maxCoverage.toFixed(4);
  if(actor&&!row.framePadding)failures.push(a.id+': character touches frame edge');
  if(actor&&row.alphaValues.some(v=>v!==0&&v!==255))failures.push(a.id+': non-binary actor alpha');
  if(a.alpha&&!alphas.has(0))failures.push(a.id+': missing transparent background');
  if(a.loop){row.loopEndsIdentical=frameData[0].equals(frameData.at(-1));if(!row.loopEndsIdentical)failures.push(a.id+': loop seam');}
  if(a.category==='RowClearEffects'&&maxCoverage>.55)failures.push(a.id+': obscures too much of field');
  if(a.category==='NextGlitch'&&maxCoverage>.12)failures.push(a.id+': glitch too dense');
  if(a.atlas){const atlas=JSON.parse(fs.readFileSync(path.join(ROOT,a.atlas)));if(Object.keys(atlas.frames).length!==a.frameCount)failures.push(a.id+': atlas count');}
  if(Math.max(info.width,info.height)>2048)failures.push(a.id+': texture exceeds 2048');
  checks.push(row);
 }
 const names=['calm','irritated','surprised','fatigue','displeased','panic','sarcastic','multi_click'];const images=[];
 for(const key of names)images.push(await sharp(path.join(ROOT,'Dispatcher','dispatcher_'+key+'.png')).ensureAlpha().raw().toBuffer());
 const identity=[];for(let i=1;i<images.length;i++){let outside=0,inside=0;for(let y=0;y<128;y++)for(let x=0;x<128;x++){const xx=Math.floor(x/2),yy=Math.floor(y/2),face=(xx>=26&&xx<=54&&yy>=20&&yy<=38)||(xx>=39&&xx<=54&&yy>=38&&yy<=49),k=(y*128+x)*4;const diff=[0,1,2,3].some(j=>images[0][k+j]!==images[i][k+j]);if(diff){if(face)inside++;else outside++;}}identity.push({state:names[i],changedExpressionPixels:inside,changedOutsideFace:outside});if(outside||!inside)failures.push(names[i]+': identity or duplicate expression');}
 const report={assets:pack.assets.length,newResources:pack.assets.filter(a=>!a.kind).length,realGamePreviews:pack.assets.filter(a=>a.kind).length,spriteSheets:pack.assets.filter(a=>a.frameCount>1).length,totalFrames:pack.assets.reduce((n,a)=>n+a.frameCount,0),paletteMaximum:32,dispatcherIdentity:identity,checks,failures:[...new Set(failures)]};
 fs.writeFileSync(path.join(ROOT,'_qa/validation.json'),JSON.stringify(report,null,2));
 // Overview labels are outside the sprites and are only part of this QA image.
 const cards=pack.assets.filter(a=>!a.kind),W=1000,H=Math.ceil(cards.length/5)*170,c=createCanvas(W,H),x=c.getContext('2d');x.imageSmoothingEnabled=false;x.fillStyle='#0b1019';x.fillRect(0,0,W,H);
 for(let k=0;k<cards.length;k++){const a=cards[k],img=await loadImage(path.join(ROOT,a.png)),cx=k%5*200,cy=Math.floor(k/5)*170,idx=a.frameCount>1?Math.floor(a.frameCount/2):0;for(let yy=0;yy<134;yy+=8)for(let xx=0;xx<192;xx+=8){x.fillStyle=(xx/8+yy/8)%2?'#1a2634':'#101926';x.fillRect(cx+4+xx,cy+4+yy,8,8)}const scale=Math.min(184/a.frame.width,128/a.frame.height),w=Math.floor(a.frame.width*scale),h=Math.floor(a.frame.height*scale);x.drawImage(img,idx%a.columns*a.frame.width,Math.floor(idx/a.columns)*a.frame.height,a.frame.width,a.frame.height,cx+100-w/2,cy+70-h/2,w,h);x.font='11px monospace';x.fillStyle='#d5dfec';x.fillText(a.id,cx+7,cy+151);x.fillStyle='#748092';x.fillText(a.frame.width+'x'+a.frame.height+' / '+a.frameCount+'f',cx+7,cy+165);}
 fs.writeFileSync(path.join(ROOT,'_qa/overview.png'),c.toBuffer('image/png'));
 console.log(JSON.stringify({assets:report.assets,newResources:report.newResources,realGamePreviews:report.realGamePreviews,spriteSheets:report.spriteSheets,totalFrames:report.totalFrames,dispatcherIdentity:identity,failures:report.failures},null,2));if(failures.length)process.exitCode=1;
}
main().then(()=>process.exit(process.exitCode||0)).catch(e=>{console.error(e);process.exit(1)});
