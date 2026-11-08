const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {lib}=require('./runtime.cjs');const sharp=lib('sharp'),{chromium}=lib('playwright');
const ROOT=path.resolve(__dirname,'..'),OUT=path.join(ROOT,'pixel-assets');
const mime={'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.webp':'image/webp','.png':'image/png','.mp4':'video/mp4','.webm':'video/webm','.svg':'image/svg+xml'};
async function main(){
 const files=['public/art/dispatcher.webp','public/art/crew.webp','public/media/dispatcher_coffee/0000.webp','public/media/repair_crew/0000.webp','assets/parts/dispatcher_head.png','assets/parts/crew_tall.png','assets/parts/crew_short.png','animations/blackout_city/frames/0070.png'];
 const sizes=[];for(const file of files){const m=await sharp(path.join(ROOT,file)).metadata();sizes.push({file,width:m.width,height:m.height,alpha:m.hasAlpha});}
 const server=http.createServer((req,res)=>{const rel=decodeURIComponent((req.url||'/').split('?')[0]);const file=path.resolve(ROOT,'dist','.'+(rel==='/'?'/index.html':rel));if(!file.startsWith(path.join(ROOT,'dist')+path.sep)){res.writeHead(403);res.end();return}fs.readFile(file,(err,data)=>{res.writeHead(err?404:200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream'});res.end(err?'Missing':data)});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const edge='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';const browser=await chromium.launch({headless:true,executablePath:fs.existsSync(edge)?edge:undefined});
 const page=await browser.newPage({viewport:{width:1366,height:768}});await page.goto('http://127.0.0.1:'+server.address().port);await page.locator('#play').click();
 const layout=await page.evaluate(()=>Object.fromEntries(['#next-piece','.dispatcher-portrait','#board-canvas','.board-frame','.info-panel'].map(selector=>{const el=document.querySelector(selector),r=el.getBoundingClientRect(),s=getComputedStyle(el);return [selector,{width:r.width,height:r.height,padding:s.padding}]})));
 await page.locator('[data-action="hard"]').click();await page.screenshot({path:path.join(OUT,'_qa/current-game.png')});
 const native=await page.locator('#board-canvas canvas').evaluate(canvas=>canvas.toDataURL('image/png').split(',')[1]);
 await sharp(Buffer.from(native,'base64')).extract({left:56,top:36,width:240,height:576}).png().toFile(path.join(OUT,'_qa/real-board.png'));
 await page.locator('#next-piece').screenshot({path:path.join(OUT,'_qa/real-next.png')});
 await browser.close();await new Promise(resolve=>server.close(resolve));
 const next={width:Math.ceil(layout['#next-piece'].width/2)*2,height:Math.ceil(layout['#next-piece'].height/2)*2};
 const result={reference:'Current Miniigra project, confirmed by user',sourceImages:sizes,measuredAt:{width:1366,height:768},runtimeLayout:layout,board:{columns:10,rows:24,tile:24,plot:{width:240,height:576}},choices:{dispatcherAnimation:{width:320,height:240,reason:'Exact existing production frame size'},dispatcherPortrait:{width:128,height:128,reason:'Quarter-size of original 512x512 atlas cell'},electrician:{width:128,height:192,reason:'Tall worker is 146.7px high in the current 640x360 scene; 16px top/bottom safety margins and 16px aligned frame, width includes both gesture arms'},nextGlitch:{...next,reason:'Runtime NEXT rectangle rounded up to an even pixel grid'},gallery:{width:248,height:144,preview:{x:4,y:4,width:240,height:135},reason:'Preview is exact quarter of the existing 960x540 scene; 4px frame and 1px lower alignment padding'}}};
 fs.writeFileSync(path.join(OUT,'source-audit.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({runtimeLayout:layout,choices:result.choices}));
}
main().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
