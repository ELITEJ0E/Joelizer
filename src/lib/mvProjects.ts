import {useStore} from '../store/useStore';
import {useMVStore,invalidateMVAssetHydration} from '../store/useMVStore';
import {useLyricsVideoStore} from '../store/useLyricsVideoStore';
import {useOverlayEffectsStore} from '../store/useOverlayEffectsStore';
import {globalHistory} from './globalHistory';
import {replaceMVWorkspaceStorage,saveLyricsToStorage} from './storage';

const mainKeys=['name','aspectRatio','layers','visualizerSettings','backgroundSettings','lyricsSettings','logoSettings','albumArt','audioUrl','audioDuration','audioFile','exportResolutionOverride','exportRangeStart','exportRangeEnd'] as const;
const mvKeys=['videoAssets','timelineClips','overlayItems','magneticTimeline','style','pacing','beatSync','captionLineCount','editSeed','songAnalysis','wordTimings','autoTransitions','defaultTransition','transitionDuration','soundtrackSpeed','soundtrackMuted','soundtrackVolume','showSoundtrackWaveform','visTrackVisible','lyrTrackVisible','mediaSourceFilter','stockFolder'] as const;
const designKeys=['selectedTemplateId','selectedBackgroundPresetId','visibleLineCount','showArtwork','showVisualizer','showVinylRing','showLyrics','showMeta','bilingualEnabled','fadeInDuration','fadeOutDuration','fadeEasing','elementPositions','animationStyle','kineticPalette','kineticColor','kineticGlow','kineticIntensity','customBackground','typographyOverride','artworkOverride','animationOverride','showSafeArea'] as const;
function pick<T extends object,K extends keyof T>(state:T,keys:readonly K[]):Pick<T,K>{
  return Object.fromEntries(keys.map(k=>[k,state[k]])) as Pick<T,K>;
}
function capture(defaults=false){
  const main=defaults?useStore.getInitialState():useStore.getState();
  const mv=defaults?useMVStore.getInitialState():useMVStore.getState();
  const design=defaults?useLyricsVideoStore.getInitialState():useLyricsVideoStore.getState();
  return structuredClone({
    main:pick(main,mainKeys),mv:pick(mv,mvKeys),design:pick(design,designKeys),
    overlay:defaults?useOverlayEffectsStore.getInitialState().mv:useOverlayEffectsStore.getState().mv,
    lyricsOverlay:defaults?useOverlayEffectsStore.getInitialState().lyrics:useOverlayEffectsStore.getState().lyrics,
    track:defaults?null:main.tracks[main.currentTrackIndex]||null
  });
}
type Workspace=ReturnType<typeof capture>;
export interface MVProjectSummary {
  id:string; name:string; updatedAt:number; createdAt:number; clips:number; duration:number; media:number; song:string;
}
interface SavedMVProject {version:1; summary:MVProjectSummary; workspace:Workspace; blobs:Record<string,Blob>}
const DB='JoelizerMVProjects', PREFIX='mv-project-blob:';
const ACTIVE_KEY='joelizer-active-project';
export const MV_PROJECTS_CHANGED='mv-projects-changed';
export const MV_PROJECTS_REVISION='joelizer-projects-revision';
let currentProjectId:string|null=null;
function rememberedProjectId(){
  try{return sessionStorage.getItem(ACTIVE_KEY)??localStorage.getItem(ACTIVE_KEY);}catch{return null;}
}
function rememberProject(id:string|null){
  currentProjectId=id;
  try{sessionStorage.setItem(ACTIVE_KEY,id||'');localStorage.setItem(ACTIVE_KEY,id||'');}catch{}
}
function notifyProjects(){
  if(typeof window==='undefined')return;
  window.dispatchEvent(new Event(MV_PROJECTS_CHANGED));
  try{localStorage.setItem(MV_PROJECTS_REVISION,crypto.randomUUID());}catch{}
}
export function subscribeMVProjects(callback:()=>void){
  const onStorage=(e:StorageEvent)=>{if(e.key===MV_PROJECTS_REVISION)callback();};
  window.addEventListener(MV_PROJECTS_CHANGED,callback);
  window.addEventListener('storage',onStorage);
  return ()=>{window.removeEventListener(MV_PROJECTS_CHANGED,callback);window.removeEventListener('storage',onStorage);};
}
let busy=false;
let restoredUrls:string[]=[];
export const activeMVProjectId=()=>currentProjectId;
if(typeof window!=='undefined')window.addEventListener('mv-workspace-cleared',()=>{rememberProject(null);notifyProjects();});
async function dbOpen():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(DB,2);
    request.onupgradeneeded=()=>{
      const db=request.result;
      if(!db.objectStoreNames.contains('projects'))db.createObjectStore('projects',{keyPath:'summary.id'});
      if(!db.objectStoreNames.contains('summaries'))db.createObjectStore('summaries',{keyPath:'id'});
    };
    request.onsuccess=()=>{request.result.onversionchange=()=>request.result.close();resolve(request.result);};request.onerror=()=>reject(request.error||new Error('Cannot open project storage.'));
    request.onblocked=()=>reject(new Error('Project storage is blocked by another tab.'));
  });
}
async function transaction<T>(stores:string[],mode:IDBTransactionMode,run:(tx:IDBTransaction)=>IDBRequest<T>|void):Promise<T>{
  const db=await dbOpen();
  try{return await new Promise<T>((resolve,reject)=>{
    const tx=db.transaction(stores,mode);let result:T;
    tx.oncomplete=()=>resolve(result);
    tx.onerror=()=>reject(tx.error||new Error('Project storage failed.'));
    tx.onabort=()=>reject(tx.error||new Error('Project storage transaction aborted.'));
    try{const req=run(tx);if(req)req.onsuccess=()=>{result=req.result;};}catch(error){tx.abort();reject(error);}
  });}finally{db.close();}
}
export async function listMVProjects():Promise<MVProjectSummary[]>{
  // List lightweight metadata, and recover only missing index entries.
  // Do not deserialize every uploaded MP4 on every navbar refresh.
  const db=await dbOpen();
  try{return await new Promise<MVProjectSummary[]>((resolve,reject)=>{
    const tx=db.transaction(['projects','summaries'],'readwrite');
    const projects=tx.objectStore('projects'), summaries=tx.objectStore('summaries');
    const keys=projects.getAllKeys(), index=summaries.getAll();
    const items:MVProjectSummary[]=[];
    let ready=0;
    const collect=()=>{
      if(++ready!==2)return;
      const byId=new Map((index.result as MVProjectSummary[]).map(s=>[s.id,s]));
      for(const key of keys.result){
        if(typeof key!=='string')continue;
        const summary=byId.get(key);
        if(summary){items.push(summary);continue;}
        const request=projects.get(key);
        request.onsuccess=()=>{
          const record=request.result as SavedMVProject|undefined;
          if(record?.version===1&&record.summary?.id&&record.summary.name){
            items.push(record.summary);summaries.put(record.summary);
          }
        };
      }
    };
    keys.onsuccess=collect;index.onsuccess=collect;
    tx.oncomplete=()=>{
      if(currentProjectId&&!items.some(item=>item.id===currentProjectId)){
        const missing=currentProjectId;currentProjectId=null;
        try{sessionStorage.setItem(ACTIVE_KEY,'');if(localStorage.getItem(ACTIVE_KEY)===missing)localStorage.removeItem(ACTIVE_KEY);}catch{}
      }
      resolve(items.sort((a,b)=>b.updatedAt-a.updatedAt));
    };
    tx.onerror=()=>reject(tx.error||new Error('Cannot list saved projects.'));
    tx.onabort=()=>reject(tx.error||new Error('Project listing was interrupted.'));
  });}finally{db.close();}
}
async function readProject(id:string){
  const project=await transaction<SavedMVProject|undefined>(['projects'],'readonly',tx=>tx.objectStore('projects').get(id));
  if(!project||project.version!==1)throw new Error('Saved project was not found or is unsupported.');
  return project;
}
async function putProject(project:SavedMVProject){
  await transaction(['projects','summaries'],'readwrite',tx=>{
    tx.objectStore('projects').put(project);tx.objectStore('summaries').put(project.summary);
  });
}
export function suggestedMVProjectName(){
  const s=useStore.getState();return s.tracks[s.currentTrackIndex]?.name||s.name||'Untitled project';
}
export function hasMVWorkspace(){
  const s=useStore.getState(),mv=useMVStore.getState();
  return !!(mv.timelineClips.length||mv.videoAssets.length||s.audioUrl||s.lyricsSettings.lines.length);
}
/** Replace ephemeral URLs by durable references. Every local file is copied
 * into the snapshot, while existing remote URLs remain remote references. */
async function encodeWorkspace(workspace:Workspace){
  const blobs:Record<string,Blob>={};const ids=new Map<string,string>();
  const hints=new Map<string,Blob>();
  if(workspace.main.audioFile&&workspace.main.audioUrl?.startsWith('blob:'))hints.set(workspace.main.audioUrl,workspace.main.audioFile);
  for(const asset of workspace.mv.videoAssets)if(asset.file&&asset.url.startsWith('blob:'))hints.set(asset.url,asset.file);
  // Read the actual soundtrack URL, not a potentially stale shared audioFile
  // left behind by switching to another uploaded track.
  async function encode(value:unknown):Promise<unknown>{
    if(typeof value==='string'&&value.startsWith('blob:')){
      let id=ids.get(value);
      if(!id){
        id=String(ids.size);ids.set(value,id);
        const hint=hints.get(value);
        if(hint)blobs[id]=hint;
        else{try{const res=await fetch(value);if(!res.ok)throw new Error('Unavailable');blobs[id]=await res.blob();}catch{throw new Error('A local media file is unavailable (its temporary URL may have expired). Re-import it to save this draft, or choose Open without saving.');}}
      }
      return PREFIX+id;
    }
    if(value instanceof Blob||value===null||typeof value!=='object')return value;
    if(Array.isArray(value)){const out=[];for(const x of value)out.push(await encode(x));return out;}
    const out:Record<string,unknown>={};for(const [key,x] of Object.entries(value))out[key]=await encode(x);return out;
  }
  const encoded=await encode(workspace) as Workspace;
  if(encoded.main.audioUrl?.startsWith(PREFIX))encoded.main.audioFile=blobs[encoded.main.audioUrl.slice(PREFIX.length)];
  else encoded.main.audioFile=null;
  for(const asset of encoded.mv.videoAssets){
    if(asset.url.startsWith(PREFIX)){
      const blob=blobs[asset.url.slice(PREFIX.length)];
      asset.file=blob instanceof File?blob:new File([blob],asset.name,{type:blob.type});
    }else asset.file=undefined;
  }
  return {workspace:encoded,blobs};
}
function decodeWorkspace(project:SavedMVProject){
  const urls=new Map<string,string>();
  function decode(value:unknown):unknown{
    if(typeof value==='string'&&value.startsWith(PREFIX)){
      const id=value.slice(PREFIX.length),blob=project.blobs[id];if(!blob)throw new Error('Saved media is missing.');
      if(!urls.has(id))urls.set(id,URL.createObjectURL(blob));
      return urls.get(id);
    }
    if(value instanceof Blob||value===null||typeof value!=='object')return value;
    if(Array.isArray(value))return value.map(decode);
    return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,decode(v)]));
  }
  try{return {workspace:decode(project.workspace) as Workspace,urls:[...urls.values()]};}
  catch(e){urls.forEach(url=>URL.revokeObjectURL(url));throw e;}
}
async function save(name:string,id:string|null=currentProjectId){
  name=name.trim().slice(0,100);if(!name)throw new Error('Enter a project name.');
  const raw=capture();
  if(raw.design.customBackground.type!=='video')raw.design.customBackground.videoUrl=undefined;
  if(raw.mv.videoAssets.some(a=>a.status==='pending'||a.status==='analyzing'))throw new Error('Wait for media imports to finish before saving.');
  const prev=id?await readProject(id):null;
  const encoded=await encodeWorkspace(raw);
  const summary:MVProjectSummary={id:id||crypto.randomUUID(),name,createdAt:prev?.summary.createdAt??Date.now(),updatedAt:Date.now(),
    clips:raw.mv.timelineClips.length,media:raw.mv.videoAssets.length,song:raw.track?.name||'No soundtrack',
    duration:Math.max(raw.main.audioDuration/(raw.mv.soundtrackSpeed||1),...raw.mv.timelineClips.map(c=>c.endTime),0)};
  await putProject({version:1,summary,...encoded});rememberProject(summary.id);notifyProjects();
  if(typeof window!=='undefined')window.dispatchEvent(new Event('mv-project-saved'));
  return summary;
}
async function checkpoint(){
  if(currentProjectId){const p=await readProject(currentProjectId);await save(p.summary.name);}
  else if(hasMVWorkspace())await save(suggestedMVProjectName(),null);
}
async function apply(workspace:Workspace,urls:string[],id:string){
  const main=workspace.main,mv=workspace.mv;
  const localAudio=main.audioFile&&main.audioUrl?.startsWith('blob:')?main.audioFile:null;
  const track=main.audioUrl?{...(workspace.track||{id:crypto.randomUUID(),name:'Saved track',artist:'Uploaded Audio'}),url:main.audioUrl,duration:main.audioDuration,isUserUploaded:!!localAudio,albumArt:main.albumArt||undefined}:null;
  // Commit working media first, then replace live stores. Failure preserves
  // the current workspace and all named snapshots.
  invalidateMVAssetHydration();
  await replaceMVWorkspaceStorage(mv.videoAssets.map(a=>({id:a.id,blob:a.file,url:a.file?'':a.url,name:a.name,type:a.type,duration:a.duration,
    thumbnail:a.thumbnail.startsWith('blob:')?'':a.thumbnail,isStock:a.isStock,sourceType:a.sourceType})),
    localAudio&&track?{blob:localAudio,name:track.name,artist:track.artist,duration:main.audioDuration}:null);
  useStore.getState().setIsPlaying(false);
  useMVStore.setState({...mv,overlayItems:mv.overlayItems||[],magneticTimeline:mv.magneticTimeline??false,selectedOverlayId:null,selectedClipId:null,copiedTimelineClip:null,timelineHistory:[mv.timelineClips],historyIndex:0});
  useLyricsVideoStore.setState({...workspace.design,videoMode:useStore.getState().activeTab==='mv-studio'?'music-video':'lyrics-video',selectedElement:null,isAutoGenerating:false});
  useOverlayEffectsStore.setState({mv:workspace.overlay,lyrics:workspace.lyricsOverlay??useOverlayEffectsStore.getInitialState().lyrics});
  useStore.setState({...main,audioFile:localAudio,tracks:track?[track]:[],currentTrackIndex:0,currentTime:0,isPlaying:false,
    waveformPeaks:[],selectedStudioLineId:null});
  saveLyricsToStorage(main.lyricsSettings.lines);
  globalHistory.resetAfterProjectDeletion();
  // Legacy per-session background hydration must not overwrite a named snapshot.
  try{sessionStorage.removeItem('joelizer-lyrics-bg-image-active');}catch{}
  rememberProject(id);
  window.dispatchEvent(new Event('mv-workspace-switched'));
  notifyProjects();
  // Keep old object URLs alive until the renderer has switched its sources.
  const old=restoredUrls;restoredUrls=urls;setTimeout(()=>old.forEach(url=>URL.revokeObjectURL(url)),1000);
}
async function exclusive<T>(fn:()=>Promise<T>):Promise<T>{
  if(busy)throw new Error('Another project operation is in progress.');
  busy=true;try{return await fn();}finally{busy=false;}
}
export const saveMVProject=(name:string,asNew=false)=>exclusive(()=>save(name,asNew?null:currentProjectId));
export const openMVProject=(id:string,saveCurrent=true)=>exclusive(async()=>{
  if(id===currentProjectId)return;
  const project=await readProject(id),decoded=decodeWorkspace(project);
  try{if(saveCurrent)await checkpoint();await apply(decoded.workspace,decoded.urls,id);}
  catch(e){decoded.urls.forEach(url=>URL.revokeObjectURL(url));throw e;}
});
export const newMVProject=(name:string,saveCurrent=true)=>exclusive(async()=>{
  const title=name.trim().slice(0,100);if(!title)throw new Error('Enter a project name.');
  if(saveCurrent)await checkpoint();
  const blank=capture(true);
  blank.main.name=title;blank.main.lyricsSettings.lines=[];blank.main.audioFile=null;blank.main.audioUrl=null;blank.main.audioDuration=0;blank.main.albumArt=null;blank.main.exportRangeStart=0;blank.main.exportRangeEnd=null;
  blank.mv.videoAssets=[];blank.mv.timelineClips=[];blank.mv.wordTimings=[];blank.mv.songAnalysis=null;
  // Save the empty project before switching, so a quota failure cannot erase the working draft.
  const summary:MVProjectSummary={id:crypto.randomUUID(),name:title.slice(0,100),createdAt:Date.now(),updatedAt:Date.now(),clips:0,media:0,duration:0,song:'No soundtrack'};
  const encoded=await encodeWorkspace(blank);
  await putProject({version:1,summary,...encoded});
  notifyProjects();
  await apply(blank,[],summary.id);return summary;
});
export const deleteMVProject=(id:string)=>exclusive(async()=>{
  await transaction(['projects','summaries'],'readwrite',tx=>{tx.objectStore('projects').delete(id);tx.objectStore('summaries').delete(id);});
  if(currentProjectId===id){currentProjectId=null;try{sessionStorage.setItem(ACTIVE_KEY,'');}catch{}}
  try{if(localStorage.getItem(ACTIVE_KEY)===id)localStorage.removeItem(ACTIVE_KEY);}catch{}
  notifyProjects();
});
export const renameMVProject=(id:string,name:string)=>exclusive(async()=>{
  const title=name.trim().slice(0,100);if(!title)throw new Error('Enter a project name.');
  const p=await readProject(id);p.summary={...p.summary,name:title,updatedAt:Date.now()};await putProject(p);notifyProjects();
});

/** Restore a named snapshot before the editor mounts. Never checkpoint an
 * unhydrated draft on startup, because that would overwrite the saved media. */
let startup:Promise<boolean>|undefined;
export function restoreActiveMVProject():Promise<boolean>{
  if(startup)return startup;
  startup=exclusive(async()=>{
    const id=rememberedProjectId();
    if(!id)return false;
    const record=await transaction<SavedMVProject|undefined>(['projects'],'readonly',tx=>tx.objectStore('projects').get(id));
    if(!record){rememberProject(null);return false;}
    if(record.version!==1)throw new Error('Saved project format is unsupported.');
    const decoded=decodeWorkspace(record);
    try{await apply(decoded.workspace,decoded.urls,id);return true;}
    catch(error){decoded.urls.forEach(url=>URL.revokeObjectURL(url));throw error;}
  }).catch(error=>{startup=undefined;throw error;});
  return startup;
}
