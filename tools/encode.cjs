const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const ROOT=path.resolve(__dirname,'..');
const manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'animations/manifest.json')));
for(const a of manifest.animations){
 if(process.argv.length>2&&!process.argv.slice(2).includes(a.id))continue;
 const dir=path.join(ROOT,'animations',a.id);
 const r=spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-y','-framerate',String(a.fps),'-i',path.join(dir,'frames/%04d.png'),'-filter_complex','[0:v]split[a][b];[a]palettegen=reserve_transparent=1:stats_mode=full[p];[b][p]paletteuse=dither=sierra2_4a:alpha_threshold=128','-loop',a.loop?'0':'-1','-final_delay',String(100/a.fps),path.join(dir,a.id+'.gif')],{windowsHide:true,encoding:'utf8'});
 if(r.status!==0)throw Error(a.id+': '+r.stderr);
 console.log('Encoded',a.id+'.gif',Math.round(fs.statSync(path.join(dir,a.id+'.gif')).size/1024)+' KB');
}
