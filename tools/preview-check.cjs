const fs=require('node:fs'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {lib}=require('./runtime.cjs');
const {chromium}=lib('playwright');
const ROOT=path.resolve(__dirname,'..');
async function main(){
 const candidates=['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',chromium.executablePath()];
 const executablePath=candidates.find(p=>fs.existsSync(p));
 const browser=await chromium.launch({executablePath,headless:true,args:['--allow-file-access-from-files']});
 const page=await browser.newPage({viewport:{width:1440,height:1000}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(pathToFileURL(path.join(ROOT,'animations-preview.html')).href);
 await page.waitForFunction(()=>document.querySelector('#status').textContent==='');
 const results=[];
 for(const a of JSON.parse(fs.readFileSync(path.join(ROOT,'animations/manifest.json'))).animations){
  await page.evaluate(async id=>{await select(id);playing=false;frame=Math.floor(current.frameCount*.55);draw();},a.id);
  results.push(await page.evaluate(()=>({id:current.id,loaded:frames.length,frameCount:current.frameCount,width:canvas.width,height:canvas.height,status:document.querySelector('#status').textContent})));
 }
 await page.evaluate(async()=>{await select('blackout_city');playing=false;frame=72;draw()});
 await page.screenshot({path:path.join(ROOT,'qa/gallery-desktop.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});
 await page.screenshot({path:path.join(ROOT,'qa/gallery-mobile.png'),fullPage:true});
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);
 await browser.close();
 const report={clips:results,errors,mobileHorizontalOverflow:overflow};fs.writeFileSync(path.join(ROOT,'qa/gallery-validation.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify(report));if(errors.length||overflow||results.some(a=>a.loaded!==a.frameCount||a.status))process.exitCode=1;
}
main().then(()=>process.exit(process.exitCode||0)).catch(e=>{console.error(e);process.exit(1)});
