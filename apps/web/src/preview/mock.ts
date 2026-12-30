import type { ProxyServers, AdminUser, AuthSettings, DeviceSession, Invite, Work } from "@murmur/shared";
import type { Player } from "../player/engine";
import { formatError, recordError } from "../errors";
import type { Preview } from "./options";

const albums = [
  ["月の宿 · 雨夜耳语", "月灯り", "星野 澪", "雨声", "#242553", "#ef9a91", "雨"],
  ["海辺の手紙", "潮騒通信", "青井 凪", "海浪", "#07596c", "#8adbd0", "海"],
  ["木漏れ日の午後", "小森音房", "森川 結", "掏耳", "#224136", "#e2cd87", "森"],
  ["雪の町 · 冬日炉边", "白夜文庫", "冬木 雪", "炉火", "#414e81", "#b0cfef", "雪"],
  ["花眠り · 春の夢", "花見坂", "桜庭 ひな", "轻语", "#7b365a", "#ffbea2", "花"],
];
const uid = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12,"0");
const named = (name: string, n: number) => ({name, id: uid(n)});
const updatedAt = Date.now();
const works = albums.map(([title,circle,voice,tag],i) => {
  const id = uid(i);
  const tracks = ["灯りを消して · 熄灯","耳もとで · 耳畔","おやすみ · 晚安"].map((title,j) => ({
    id:uid(100+i*10+j), workId:id, title, discNo:1, sortNo:j+1, state:"available" as const,
    mime:"audio/wav", durationMs:180000, sizeBytes:1440044,
    subtitles:[{id:uid(200+i*10+j),format:"lrc" as const,lang:"ja",offsetMs:0}],
  }));
  return {
    id,title,externalCode:"RJ0"+(1234567+i),sourceId:uid([50,52,53,54][i%4]),tracks,
    summary:"夜が静かに深まる頃。戴上耳机，在左右耳交替的轻声细语里，慢慢放松。",
    circles:[named(circle,10+i)],vas:[named(voice,20+i)],tags:[named(tag,30+i),named("双耳录音",40),named("助眠",41)],
    releaseDate:"2026-09-1"+i,rating:"全年龄",confidence:0.98,state:"available",revision:1,
    favorite:i%2===0,resume:i<2 ? {workId:id,trackId:tracks[0].id,version:1,updatedAt} : null,
  } satisfies Work;
});

function cover(i: number) {
  const [,,, ,sky,dusk,letter] = albums[i];
  const moon = 360 - i*52;
  const stars = Array.from({length:95},(_,j) =>
    `<circle cx="${(j*311)%600}" cy="${(j*j*37)%350}" r="${j%3*0.6+0.5}" opacity=".65"/>`).join("");
  const hills = Array.from({length:6},(_,j) => {
    const y = 290+j*49;
    return `<path d="M0 ${y} Q150 ${y+130*Math.cos(i+j)} 300 ${y} T600 ${y-30} V600H0Z" fill="${sky}" opacity="${.26+j*.12}"/>`;
  }).join("");
  return "data:image/svg+xml,"+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" fill="#fff5dc">
    <defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="${sky}"/><stop offset=".64" stop-color="${dusk}"/><stop offset="1" stop-color="#fff2d6"/></linearGradient></defs>
    <rect width="600" height="600" fill="url(#sky)"/>${stars}
    <circle cx="${moon}" cy="208" r="124" opacity=".12"/><circle cx="${moon}" cy="208" r="97"/>
    ${hills}<rect x="26" y="26" width="548" height="548" fill="none" stroke="#ffffff66"/>
    <text x="52" y="488" font-family="serif" font-size="96">${letter}</text>
    <text x="60" y="536" font-size="17" letter-spacing="6">MURMUR　 /　 0${i+1}</text></svg>`);
}

// Low-volume filtered noise gives the real media element a seekable local stream.
function rain() {
  const bytes = new Uint8Array(1440044);
  const header = new DataView(bytes.buffer);
  const enc = new TextEncoder();
  bytes.set(enc.encode("RIFF    WAVEfmt "), 0);
  bytes.set(enc.encode("data"), 36);
  for (const [offset,value] of [[4,bytes.length-8],[16,16],[24,8000],[28,8000],[40,bytes.length-44]])
    header.setUint32(offset,value,true);
  bytes[20]=bytes[22]=bytes[32]=1;
  bytes[34]=8;
  let sample = 0;
  for (let i=44;i<bytes.length;i++) {
    sample = .94*sample + (Math.random()-.5)*2;
    bytes[i] = Math.round(128+sample);
  }
  return URL.createObjectURL(new Blob([bytes],{type:"audio/wav"}));
}
export function previewMedia(path: string) {
  if (path.includes("/stream")) return rain();
  return cover(Math.max(0,works.findIndex(w => path.includes(w.id) || path.includes(w.externalCode))));
}

const lines = [
  ["窓を少し開けようか","把窗户打开一点吧"],["雨の音、聞こえる？","听见雨声了吗？"],
  ["今日もお疲れさま","今天也辛苦了"],["ゆっくり息を吸って","慢慢地吸气"],
  ["肩の力を抜いてね","让肩膀放松下来"],["ここにいるよ","我就在这里"],
  ["目を閉じて","闭上眼睛吧"],["いい夢を","祝你好梦"],
];
const cues = Array.from({length:36},(_,i) => {
  const [text,translation] = lines[i%lines.length];
  return {text,translation,startMs:i*5000,endMs:(i+1)*5000};
});
const user = {id:uid(500),login:"小夜",role:"admin",csrfToken:"preview"};
const online = "/discover/asmrone/works";
const page = (items:unknown[]) => Response.json({items,nextCursor:null});
const failure = {code:"UNAUTHORIZED",message:"账号或密码错误",requestId:"demo-401"};
const hour = 3600_000;
const json = (init?: RequestInit) => init?.body ? JSON.parse(String(init.body)) : {};

/** Mutable account data shared by the users, settings and register scenes. */
function accountState() {
  const users: AdminUser[] = [
    {id:user.id,login:user.login,role:"admin",disabled:false,createdAt:updatedAt-90*24*hour,activeSessions:3},
    {id:uid(501),login:"阿澄",role:"admin",disabled:false,createdAt:updatedAt-30*24*hour,activeSessions:1},
    {id:uid(502),login:"雨宫",role:"user",disabled:false,createdAt:updatedAt-7*24*hour,activeSessions:2},
    {id:uid(503),login:"旧平板",role:"user",disabled:true,createdAt:updatedAt-60*24*hour,activeSessions:0},
  ].map(u=>({...u,role:u.role as AdminUser["role"],updatedAt}));
  const sessions: DeviceSession[] = [
    {id:uid(510),deviceId:"preview",deviceName:"Murmur 桌面端",ip:"192.168.1.20",createdAt:updatedAt-5*24*hour,lastSeenAt:updatedAt,current:true},
    {id:uid(511),deviceId:"phone",deviceName:"Murmur App",ip:"192.168.1.35",createdAt:updatedAt-2*24*hour,lastSeenAt:updatedAt-12*60_000,current:false},
    {id:uid(512),deviceId:"ipad",deviceName:"Safari · iOS",ip:"10.0.0.8",createdAt:updatedAt-9*24*hour,lastSeenAt:updatedAt-3*hour,current:false},
  ].map(s=>({...s,expiresAt:s.createdAt+30*24*hour}));
  const invite = (n:number,prefix:string,extra:Partial<Invite>): Invite => ({id:uid(n),codePrefix:prefix,role:"user",note:null,maxUses:1,
    usedCount:0,expiresAt:null,revokedAt:null,createdAt:updatedAt-n*hour,active:true,...extra});
  const invites = [
    invite(520,"MRM-7K3Q",{maxUses:5,usedCount:2,note:"给家人",expiresAt:updatedAt+6*24*hour}),
    invite(521,"MRM-H4TD",{role:"admin",usedCount:1,active:false}),
    invite(522,"MRM-P2XW",{revokedAt:updatedAt-hour,active:false,note:"已作废"}),
  ];
  const settings: AuthSettings = {registrationMode:"invite",singleUserMode:false,envSingleUser:false};
  return {users,sessions,invites,settings};
}

function accounts(state: ReturnType<typeof accountState>, path: string, method: string, init?: RequestInit) {
  const id = path.split("/")[3];
  if (path==="/auth/register") return Response.json({user:{...user,login:json(init).login||"新用户",role:"user"},csrfToken:"preview"},{status:201});
  if (path==="/auth/password") return new Response(null,{status:204});
  if (path==="/admin/auth/settings") {
    if (method==="PATCH") Object.assign(state.settings,json(init));
    return Response.json(state.settings);
  }
  if (path==="/admin/users" && method==="POST") {
    const body = json(init), item: AdminUser = {id:crypto.randomUUID(),login:body.login,role:body.role??"user",disabled:false,
      createdAt:Date.now(),updatedAt:Date.now(),activeSessions:0};
    state.users.push(item);
    return Response.json(item,{status:201});
  }
  if (path==="/admin/users") return page(state.users);
  if (path.startsWith("/admin/users/")) {
    const item = state.users.find(u=>u.id===id);
    if (!item) return Response.json({code:"NOT_FOUND",message:"用户不存在"},{status:404});
    if (method==="DELETE") state.users.splice(state.users.indexOf(item),1);
    const {password,...patch} = json(init);
    Object.assign(item,patch,password || patch.disabled ? {activeSessions:0} : {});
    return method==="DELETE" ? new Response(null,{status:204}) : Response.json(item);
  }
  if (path==="/admin/invites" && method==="POST") {
    const body = json(init), code = "MRM-7K3Q-W9PX-H4TD";
    const item: Invite = {id:crypto.randomUUID(),codePrefix:code.slice(0,8),role:body.role??"user",note:body.note??null,
      maxUses:body.maxUses??1,usedCount:0,expiresAt:body.expiresInHours ? Date.now()+body.expiresInHours*hour : null,
      revokedAt:null,createdAt:Date.now(),active:true};
    state.invites.unshift(item);
    return Response.json({...item,code},{status:201});
  }
  if (path==="/admin/invites") return page(state.invites);
  if (path.startsWith("/admin/invites/")) {
    const item = state.invites.find(i=>i.id===id)!;
    if (item.revokedAt===null) Object.assign(item,{revokedAt:Date.now(),active:false});
    else state.invites.splice(state.invites.indexOf(item),1);
    return new Response(null,{status:204});
  }
  if (path==="/me/sessions/revoke-others") {
    const revoked = state.sessions.filter(s=>!s.current).length;
    state.sessions.splice(0,state.sessions.length,...state.sessions.filter(s=>s.current));
    return Response.json({revoked});
  }
  if (path==="/me/sessions") return Response.json({items:state.sessions});
  if (path.startsWith("/me/sessions/")) {
    state.sessions.splice(state.sessions.findIndex(s=>s.id===id),1);
    return new Response(null,{status:204});
  }
}

export function createMock(options: Preview, fallback: typeof fetch): typeof fetch {
  const library = structuredClone(works);
  const sources = ["asmrone","asmrone","openlist","webdav","local"].map((kind,i)=>({
    ...named(["ASMR.one 官方在线源","ASMR.one 备用镜像","OpenList · 夸克 / 115 网盘","家庭 NAS WebDAV","本地无损库"][i],50+i),
    kind,mirrorCount:4,enabled:i!==1,delivery:"proxy",lastSuccessAt:i===1 ? null : updatedAt,
    rootLabel:["","","/ASMR","/NAS/Audio","/media/asmr"][i],workCount:[12,0,48,19,8][i],
    config:{baseUrls:i===0 ? ["200","100","300","400"].map(n=>"https://api.asmr-"+n+".com") : undefined},
  }));
  let scanStart = 0;
  const account = accountState();
  const proxies: ProxyServers={
    items:[
      {id:"office",name:"本机代理",protocol:"http",host:"127.0.0.1",port:7890,enabled:true,isDefault:true,hasAuth:false,updatedAt},
      {id:"home",name:"家庭网关",protocol:"socks5",host:"192.168.1.2",port:1080,enabled:true,isDefault:false,hasAuth:true,updatedAt},
      {id:"backup",name:"备用出口",protocol:"https",host:"proxy.example.com",port:443,enabled:false,isDefault:false,hasAuth:false,updatedAt}
    ],envProxy:false,routing:{asmrone:"default",dlsite:"home",translation:"default",asr:"direct",cloud:"direct",bypassLocal:true}
  }
  const progress = library.flatMap(w => w.resume ? [{...w.resume,positionMs:57000,completed:false,deviceId:"preview"}] : []);
  return async (input,init) => {
    const url = new URL(input instanceof Request ? input.url : String(input),"http://localhost");
    if (!url.pathname.startsWith("/api/v1/")) return fallback(input,init);
    const path = url.pathname.slice(7);
    const key = path.split("/").at(-1);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const q = url.searchParams;
    if(path==="/health"){
      await new Promise(resolve=>setTimeout(resolve,url.hostname.startsWith("192.")?16:url.hostname.endsWith(".ts.net")?58:8))
      return Response.json({ok:true})
    }
    if(path.startsWith("/admin/proxies")){
      const id=path.split("/")[3],{password,clearPassword,...fields}=json(init)
      if(method==="GET")return Response.json(proxies)
      if(id==="routing")return Response.json(Object.assign(proxies.routing,fields))
      if(key==="test")return Response.json({ok:true,status:200,latencyMs:42})
      if(method==="DELETE"){
        const target=proxies.items.find(p=>p.id===id)
        proxies.items=proxies.items.filter(p=>p.id!==id)
        for(const [scope,rule] of Object.entries(proxies.routing))
          if(rule===id || (target?.isDefault && !proxies.envProxy && rule==="default"))
            Object.assign(proxies.routing,{[scope]:"direct"})
        return new Response(null,{status:204})
      }
      if(fields.enabled===false)fields.isDefault=false
      if(fields.isDefault)proxies.items.forEach(p=>p.isDefault=false)
      const item=proxies.items.find(p=>p.id===id)??{id:crypto.randomUUID(),updatedAt,hasAuth:false,...fields}
      Object.assign(item,fields,{hasAuth:!!(fields.username||!clearPassword&&(password||item.hasAuth))})
      if(!id)proxies.items.push(item)
      return Response.json(item)
    }
    if (path==="/auth/status") return Response.json({needsSetup:false,
      registrationMode:options.scene==="register" ? "invite" : "closed",singleUserMode:false});
    if (path==="/auth/me" && (options.scene.startsWith("auth") || options.scene==="register") || path==="/auth/login" && options.error)
      return Response.json(failure,{status:401});
    if (path==="/auth/me") return Response.json(user);
    if (path==="/auth/login") return Response.json({user,csrfToken:"preview"});
    if (path==="/auth/logout") return new Response(null,{status:204});
    const handled = accounts(account,path,method,init);
    if (handled) return handled;
    if (path==="/work-sources") return page(sources.filter(s=>s.enabled).map(({id,name})=>({id,name})));
    if (path==="/works") return page(library.filter(w =>
      (!q.has("sourceId") || q.get("sourceId")===w.sourceId) &&
      (!q.has("favorite") || w.favorite) && w.title.includes(q.get("q") || "") &&
      ["tags","circles","vas"].every(field => {
        const id = q.get(field.slice(0,-1)+"Id");
        return !id || w[field as "tags"|"circles"|"vas"].some(item => item.id===id);
      })));
    if (path.startsWith("/works/")) return Response.json(library.find(w => w.id===key) ?? library[0]);
    for (const field of ["tags","circles","vas"] as const)
      if (path==="/"+field) return page([...new Map(library.flatMap(w=>w[field]).map(t=>[t.id,t])).values()]);
    if (path.startsWith("/me/favorites/")) {
      const work = library.find(w=>w.id===key);
      if (work) work.favorite = method==="PUT";
      return new Response(null,{status:204});
    }
    if (path==="/me/resume") return page(library.flatMap(w=>w.resume?[w.resume]:[]));
    if (path==="/me/progress") {
      const work = library.find(w=>w.id===q.get("workId"));
      return Response.json({items:progress.filter(p=>p.workId===work?.id),resume:work?.resume??null});
    }
    if (path.startsWith("/me/progress/")) {
      const work = library.find(w=>w.tracks.some(t=>t.id===key))!;
      const resume = work.resume = {workId:work.id,trackId:key!,updatedAt:Date.now(),version:(work.resume?.version??0)+1};
      const entry = {...resume,...JSON.parse(String(init?.body)),deviceId:"preview"};
      const old = progress.find(p=>p.trackId===key);
      if (old) Object.assign(old,entry);
      else progress.push(entry);
      return Response.json({progress:entry,resume});
    }
    if (path==="/me/playlists") return page([{...named("雨天入眠",70),revision:1,items:library.map((w,ordinal)=>({
      id:uid(600+ordinal),ordinal,title:w.title,workId:w.id,trackId:w.tracks[0].id,available:true,
    }))}]);
    if (path.startsWith(online)) {
      const items = library.map(w=>({
        ...w,id:Number(w.externalCode.slice(2)),code:w.externalCode,circle:w.circles[0].name,
        tags:w.tags.map(t=>t.name),vas:w.vas.map(v=>v.name),duration:540,hasSubtitle:true,
        coverPath:online+"/"+w.externalCode+"/cover",
        tracks:[{type:"folder",title:"本編 · WAV",hash:null,duration:null,size:null,streamPath:null,subtitlePath:null,
          children:w.tracks.flatMap(t=>["audio","text"].map(type=>({
            type,hash:t.id,title:t.title+(type==="audio"?".wav":".lrc"),children:[],duration:180,size:t.sizeBytes,
            streamPath:type==="audio"?"/discover/asmrone/stream?hash="+t.id:null,
            subtitlePath:type==="text"?"/discover/asmrone/subtitle?hash="+t.id:null,
          }))) }],
      }));
      return Response.json(path===online ? {items,page:1,pageSize:20,total:items.length} : items.find(w=>w.code===key)??items[0]);
    }
    if (key==="cues" || key==="translate" || key==="subtitle") return Response.json({offsetMs:0,cues});
    if (path==="/discover/sources") return Response.json({
      hasConfigured:sources.some(s=>s.kind==="asmrone"),
      items:sources.filter(s=>s.kind==="asmrone" && s.enabled).map(s=>({
        id:s.id,name:s.name,subtitleOnly:false,mirrorCount:s.config.baseUrls?.length ?? 4,
      })),
    });
    if (path==="/sources" && method==="GET") return page(sources);
    if (path==="/sources" && method==="POST") {
      const item={id:crypto.randomUUID(),enabled:true,workCount:0,...JSON.parse(String(init?.body))};
      sources.push(item);
      return Response.json(item);
    }
    if (path.startsWith("/sources/")) {
      const item=sources.find(s=>s.id===path.split("/")[2])!;
      if (method==="PATCH") Object.assign(item,JSON.parse(String(init?.body)));
      if (method==="DELETE") sources.splice(sources.indexOf(item),1);
      if (key==="probe") return Response.json({range:true});
      if (key==="scans") { scanStart=Date.now(); return Response.json({id:item.id}); }
      return Response.json(item);
    }
    if (path.startsWith("/scans/")) {
      if (key==="cancel") scanStart=0;
      const seen=Math.min(30,Math.floor((Date.now()-scanStart)/175));
      return Response.json({state:!scanStart?"cancelled":seen===30?"succeeded":"running",seen,added:0,errors:0});
    }
    if (path==="/scrape-jobs") return page(["running","queued"].map((state,i)=>({
      id:uid(80+i),workId:library[i].id,state,attempts:i,nextRunAt:updatedAt,
    })));
    if (key==="providers" || key==="status") {
      const asr = path.includes("/asr/");
      const provider = {...named(asr?"语音转写":"字幕翻译",asr?91:90),enabled:true,isDefault:true,
        baseUrl:"https://demo.invalid/v1",protocol:"openai",model:asr?"whisper-1":"gpt-4o-mini",
        language:"ja",maxFileBytes:25000000,targetLang:"zh",responseFormat:"verbose_json"};
      return key==="providers" ? page([provider]) : Response.json({configured:true,providers:[provider],
        defaultProviderId:provider.id,defaultTargetLang:"zh"});
    }
    if (method==="GET") return page([]);
    return Response.json({code:"PREVIEW",message:"预览中不执行此操作"},{status:400});
  };
}

export function activate(options: Preview, player: Player) {
  window.fetch = createMock(options,window.fetch.bind(window));
  const scene = options.scene === "work" ? "work/"+works[0].id : options.scene==="proxies"?"admin?tab=proxies":options.scene === "users" ? "admin?tab=users" : options.scene;
  history.replaceState(history.state,"","#"+scene);
  if (options.error || scene==="me" || options.player==="error") {
    recordError(formatError({status:401,data:failure},{source:"登录"}));
    recordError(formatError({code:"UPSTREAM_TIMEOUT",message:"WebDAV 连接超时"},{source:"存储源"}));
  }
  if (options.player==="none" || scene.startsWith("auth") || scene==="register") return;
  const queue = works.flatMap(work=>work.tracks.map(track=>({work,track})));
  if (options.player==="error") {
    player.queue = queue;
    player.state = "error";
    player.errorEntry = recordError(formatError({code:"MEDIA_2",message:"音频连接中断，请重试"},{source:"播放器"}));
    player.errorDetail = player.errorEntry.title;
  } else player.start(queue,0,true,false,false);
}
