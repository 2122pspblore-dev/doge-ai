import { useEffect, useMemo, useRef, useState } from 'react';
import DogeV2Tools from './DogeV2Tools.jsx';
import GroupChats from './GroupChats.jsx';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import { ArrowUp, Plus, PanelLeft, Sparkles, Settings2, MessageSquare, Mic, MicOff, Paperclip, Volume2, VolumeX, X, Copy, Check, FileText, Share2, Trash2, Search, Pencil, RefreshCw, Pin, PinOff, Send, Square, Brain, Download } from 'lucide-react';

const HISTORY_KEY='doge-ai-conversations-v2';
const SHARE_URL='https://doge-ai.2122pspblore.workers.dev/';
const MAX_FILE_SIZE=500*1024, MAX_FILES=3;
const ALLOWED_EXTENSIONS=new Set(['txt','md','csv','json','js','jsx','ts','tsx','py','html','css','xml','yaml','yml','log','sql','sh','toml','ini']);
const starters=['Explain something complicated simply','Help me brainstorm ideas','Write or improve something'];
const makeChat=()=>({id:Date.now().toString(36)+Math.random().toString(36).slice(2,7),title:'New chat',messages:[],updatedAt:Date.now(),pinned:false,memory:''});
function readChats(){
 try{
  const v=JSON.parse(localStorage.getItem(HISTORY_KEY)||'null');
  if(Array.isArray(v))return v.map(c=>({...c,memory:typeof c.memory==='string'?c.memory:''}));
  const old=JSON.parse(localStorage.getItem('doge-ai-chats')||'[]');
  if(Array.isArray(old)&&old.length)return old.map(c=>({id:String(c.id),title:c.title||'Previous chat',messages:c.messages||[],updatedAt:c.updatedAt||Date.now(),pinned:false,memory:typeof c.memory==='string'?c.memory:''}));
  const current=JSON.parse(localStorage.getItem('doge-ai-current')||'[]');
  return Array.isArray(current)&&current.length?[{...makeChat(),title:'Previous conversation',messages:current}]:[];
 }catch{return [];}
}
function CodeBlock({children}){
 const [copied,setCopied]=useState(false);const node=Array.isArray(children)?children[0]:children;
 const language=(node?.props?.className||'').match(/language-([\w-]+)/)?.[1]||'code';
 const code=String(node?.props?.children??'');
 async function copy(){try{await navigator.clipboard.writeText(code);setCopied(true);setTimeout(()=>setCopied(false),1400)}catch{}}
 return <div className="code-block"><div className="code-header"><span>{language}</span><button onClick={copy}>{copied?<Check size={13}/>:<Copy size={13}/>} {copied?'Copied':'Copy'}</button></div><pre>{children}</pre></div>;
}
function AssistantContent({content}){return <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={{pre:({children})=><CodeBlock>{children}</CodeBlock>,code:({className,children,...props})=><code className={className||'inline-code'} {...props}>{children}</code>}}>{content}</ReactMarkdown>}

export default function App(){
 const [chats,setChats]=useState(()=>{const saved=readChats();return saved.length?saved:[makeChat()]});
 const [activeId,setActiveId]=useState(()=>readChats()[0]?.id||null);
 const [text,setText]=useState(''),[sidebar,setSidebar]=useState(true),[advanced,setAdvanced]=useState(false);
 const [busy,setBusy]=useState(false),[thinkingLabel,setThinkingLabel]=useState('Doge AI is thinking…'),[error,setError]=useState('');
 const [files,setFiles]=useState([]),[speakingId,setSpeakingId]=useState(null),[listening,setListening]=useState(false);
 const [search,setSearch]=useState(''),[settingsOpen,setSettingsOpen]=useState(false),[personality,setPersonality]=useState(()=>localStorage.getItem('doge-ai-personality')||'Friendly');
 const [shareCopied,setShareCopied]=useState(false),[editingIndex,setEditingIndex]=useState(null),[draftEdit,setDraftEdit]=useState('');
 const [streamingId,setStreamingId]=useState(null),[activeProvider,setActiveProvider]=useState(''),[activeModel,setActiveModel]=useState('');
 const [helpOpen,setHelpOpen]=useState(false);
 const [memoryOpen,setMemoryOpen]=useState(false),[draftMemory,setDraftMemory]=useState('');
 const [chatModel,setChatModel]=useState(()=>localStorage.getItem('doge-ai-model')||'auto');
 const [forceLegacy,setForceLegacy]=useState(()=>localStorage.getItem('doge-ai-force-legacy')==='1');
 const isDesktopApp=!!window.__TAURI__?.core?.invoke;
 const [desktopVersion,setDesktopVersion]=useState(null);
 const isOutdatedDesktop=isDesktopApp&&desktopVersion!==null&&(()=>{const current=desktopVersion.split('.').map(n=>Number.parseInt(n,10)||0);const minimum=[1,0,1];for(let i=0;i<minimum.length;i++){if((current[i]||0)!==minimum[i])return (current[i]||0)<minimum[i];}return false;})();
 useEffect(()=>{if(!isDesktopApp)return;window.__TAURI__.core.invoke('get_app_version').then(v=>setDesktopVersion(String(v))).catch(()=>setDesktopVersion('0.0.0'))},[isDesktopApp]);
 const [deviceProfile,setDeviceProfile]=useState(()=>{try{return JSON.parse(localStorage.getItem('doge-ai-profile-v1')||'null')}catch{return null}});
 useEffect(()=>{const savedTheme=localStorage.getItem('doge-ai-theme')||'dark';document.documentElement.dataset.theme=savedTheme;const syncProfile=()=>{try{setDeviceProfile(JSON.parse(localStorage.getItem('doge-ai-profile-v1')||'null'))}catch{setDeviceProfile(null)}};const runAction=e=>{const action=e.detail?.action;if(action==='open_code_runner')window.dispatchEvent(new Event('doge-ai:open-code-runner'));if(action==='open_groups')window.dispatchEvent(new Event('doge-ai:open-groups'));const theme=action==='set_theme_dark'?'dark':action==='set_theme_light'?'light':action==='set_theme_system'?'system':null;if(theme){localStorage.setItem('doge-ai-theme',theme);document.documentElement.dataset.theme=theme;}};window.addEventListener('doge-ai-profile-updated',syncProfile);window.addEventListener('doge-ai:action',runAction);return()=>{window.removeEventListener('doge-ai-profile-updated',syncProfile);window.removeEventListener('doge-ai:action',runAction)}},[]);
 const fileInput=useRef(null),scrollRef=useRef(null),recognitionRef=useRef(null),abortRef=useRef(null),textareaRef=useRef(null);
 const activeChat=chats.find(c=>c.id===activeId)||chats[0],messages=activeChat?.messages||[];
 useEffect(()=>{try{localStorage.setItem(HISTORY_KEY,JSON.stringify(chats));}catch{setError('Chat history storage is full. Delete older chats to free space.')}},[chats]);
 useEffect(()=>{if(!activeId&&chats[0])setActiveId(chats[0].id)},[activeId,chats]);
 useEffect(()=>{scrollRef.current?.scrollTo({top:scrollRef.current.scrollHeight,behavior:'smooth'})},[messages,busy]);
 useEffect(()=>()=>{window.speechSynthesis?.cancel();recognitionRef.current?.stop?.();abortRef.current?.abort?.()},[]);
 useEffect(()=>{
  const onKey=(e)=>{
   if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();document.querySelector('.chat-search')?.focus()}
   if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='n'){e.preventDefault();createChat()}
   if(e.key==='Escape'){setSettingsOpen(false);setMemoryOpen(false);setHelpOpen(false);setEditingIndex(null);if(busy)abortRef.current?.abort()}
  };
  window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey);
 },[busy,chats]);
 const visibleChats=useMemo(()=>[...chats].filter(c=>c.title.toLowerCase().includes(search.toLowerCase())).sort((a,b)=>Number(b.pinned)-Number(a.pinned)||b.updatedAt-a.updatedAt),[chats,search]);
 function updateChat(id,fn){setChats(cs=>cs.map(c=>c.id===id?fn(c):c))}
 function createChat(){const c=makeChat();setChats(cs=>[c,...cs]);setActiveId(c.id);setText('');setFiles([]);setError('');setEditingIndex(null);setMemoryOpen(false);setActiveProvider('');setActiveModel('');setSidebar(true)}
 function openChat(id){setActiveId(id);setText('');setFiles([]);setError('');setEditingIndex(null);setMemoryOpen(false);setActiveProvider('');setActiveModel('');if(window.innerWidth<700)setSidebar(false)}
 function deleteChat(id){if(!window.confirm('Delete this conversation? This cannot be undone.'))return;const next=chats.filter(c=>c.id!==id);if(!next.length){const fresh=makeChat();setChats([fresh]);setActiveId(fresh.id)}else{setChats(next);if(activeId===id)setActiveId(next[0].id)}}
 function togglePin(id){updateChat(id,c=>({...c,pinned:!c.pinned}))}
 async function addFiles(list){const incoming=Array.from(list||[]),next=[];for(const f of incoming){if(f.type.startsWith('image/')){if(!['image/png','image/jpeg','image/webp'].includes(f.type)){setError(f.name+': use PNG, JPG, or WebP images.');continue}if(f.size>1024*1024){setError(f.name+': image must be under 1 MB.');continue}try{const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(f)});next.push({name:f.name,content:data,type:'image'})}catch{setError('Could not read '+f.name+'.')}continue}const ext=f.name.split('.').pop().toLowerCase();if(!ALLOWED_EXTENSIONS.has(ext)){setError(f.name+': unsupported file type.');continue}if(f.size>MAX_FILE_SIZE){setError(f.name+': file exceeds 500 KB.');continue}try{next.push({name:f.name,content:await f.text(),type:'text'})}catch{setError('Could not read '+f.name+'.')}}setFiles(cur=>[...cur,...next].slice(0,MAX_FILES));if(fileInput.current)fileInput.current.value=''}
 function startVoiceInput(){const SR=window.SpeechRecognition||window.webkitSpeechRecognition;if(!SR){setError('Voice typing is not supported here. Try Chrome or Edge.');return}if(listening){recognitionRef.current?.stop();setListening(false);return}const r=new SR();r.lang=navigator.language||'en-US';r.continuous=true;r.interimResults=true;r.onresult=e=>{let t='';for(let i=e.resultIndex;i<e.results.length;i++)if(e.results[i].isFinal)t+=e.results[i][0].transcript+' ';if(t)setText(v=>(v?v+' ':'')+t.trim())};r.onerror=e=>{setListening(false);if(e.error!=='no-speech'&&e.error!=='aborted')setError('Microphone issue: '+e.error)};r.onend=()=>setListening(false);recognitionRef.current=r;try{r.start();setListening(true);setError('')}catch{setError('Could not start voice typing.')}}
 async function share(){try{await navigator.clipboard.writeText(SHARE_URL);setShareCopied(true);setTimeout(()=>setShareCopied(false),1600)}catch{setError('Copy this link: '+SHARE_URL)}}
 function speak(content,id){if(!window.speechSynthesis)return;if(speakingId===id){window.speechSynthesis.cancel();setSpeakingId(null);return}window.speechSynthesis.cancel();const u=new SpeechSynthesisUtterance(content);u.onend=()=>setSpeakingId(null);u.onerror=()=>setSpeakingId(null);setSpeakingId(id);window.speechSynthesis.speak(u)}
 async function streamReply(history,chatId,memoryOverride=null){
  let lastError;
  for(let attempt=0;attempt<3;attempt++){
   const controller=new AbortController();abortRef.current=controller;
   try{
    const res=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({messages:history,advanced,personality,profile:deviceProfile,model:localStorage.getItem('doge-ai-model')||'auto',memory:memoryOverride??(chats.find(c=>c.id===chatId)?.memory||''),stream:true}),signal:controller.signal});
    if(!res.ok){const p=await res.json().catch(()=>({}));const er=new Error(p.error||'Request failed');er.status=res.status;throw er}
    if(!res.body)throw new Error('Streaming is unavailable.');
    const reader=res.body.getReader(),decoder=new TextDecoder();let buffer='',answer='',received=false;
    setStreamingId(chatId+':'+history.length);
    const append=chunk=>{if(!chunk)return;answer+=chunk;received=true;updateChat(chatId,c=>({...c,messages:[...c.messages.slice(0,-1),{role:'assistant',content:answer,streaming:true}],updatedAt:Date.now()}))};
    while(true){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});const lines=buffer.split('\n');buffer=lines.pop()||'';for(const line of lines){const s=line.trim();if(!s||s.startsWith(':'))continue;const raw=s.startsWith('data:')?s.slice(5).trim():s; if(raw==='[DONE]')continue;try{const j=JSON.parse(raw);if(j.error)throw new Error(j.error);if(j.meta?.provider){setActiveProvider(j.meta.provider);if(j.meta.model)setActiveModel(j.meta.model);if(j.meta.switched)setThinkingLabel('Backup model active — keeping your conversation context…')}append(j.response??j.reply??j.choices?.[0]?.delta?.content??'')}catch(e){if(e instanceof SyntaxError)append(raw);else throw e}}}
    if(!received)throw new Error('The AI returned an empty answer.');
    updateChat(chatId,c=>({...c,messages:c.messages.map((m,i)=>i===c.messages.length-1?{...m,streaming:false}:m)}));return;
   }catch(e){lastError=e;if(e.name==='AbortError')throw e;if(e.status&&e.status<500&&e.status!==429)break;if(attempt<2){setThinkingLabel('Connection interrupted — retrying ('+(attempt+2)+'/3)…');await new Promise(r=>setTimeout(r,350*(attempt+1)))}}
  }
  throw lastError||new Error('Doge AI could not generate an answer.');
 }
 async function send(value=text,overrideMessages=null){
  const clean=value.trim();if((!clean&&!files.length)||busy||!activeChat)return;
  const attached=[...files],prompt=clean+attached.filter(f=>f.type!=='image').map(f=>'\n\n--- Attached file: '+f.name+' ---\n'+f.content+'\n--- End of '+f.name+' ---').join('');
  let memoryForRequest=activeChat.memory||'',memoryWarning='';const rememberMatch=clean.match(/^(?:please\s+)?remember(?:\s+that)?[: ,]+([\s\S]+)/i);if(rememberMatch){const note=rememberMatch[1].trim();if(/password|passcode|api key|secret key|private key|credit card|bank account|social security/i.test(note)){memoryWarning='Passwords, API keys, and financial secrets are not saved to conversation memory.';}else if(note){memoryForRequest=[memoryForRequest,note].filter(Boolean).join('\n').slice(-3000);updateChat(activeChat.id,c=>({...c,memory:memoryForRequest}));}}
  const user={role:'user',content:prompt,displayContent:clean,attachments:attached.map(f=>f.name),images:attached.filter(f=>f.type==='image').map(f=>f.content)};
  const history=overrideMessages||[...messages,user],chatId=activeChat.id;
  const isFirstMessage = messages.length === 0 && !overrideMessages;
  const fallbackTitle = clean.slice(0,42) || attached[0]?.name || 'New chat';
  updateChat(chatId,c=>({...c,title:c.messages.length?c.title:fallbackTitle,messages:[...history,{role:'assistant',content:'',streaming:true}],updatedAt:Date.now()}));
  // Generate the title from the first user message in parallel with the assistant reply.
  if (isFirstMessage && clean) {
   fetch('/api/title',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt:clean})})
    .then(response=>response.ok?response.json():null)
    .then(data=>{if(data?.title)updateChat(chatId,c=>{
     const firstUser=c.messages.find(m=>m.role==='user');
     const firstText=firstUser?.displayContent||firstUser?.content||'';
     return firstText===clean?{...c,title:data.title,updatedAt:Date.now()}:c;
    })})
    .catch(()=>{});
  }
  setText('');setFiles([]);setError('');setBusy(true);setActiveProvider('');setActiveModel('');setError(memoryWarning);setThinkingLabel('Doge AI is thinking…');
  try{await streamReply(history,chatId,memoryForRequest)}catch(e){if(e.name!=='AbortError')setError((e.message||'Could not reach Doge AI.')+' You can retry the answer.');updateChat(chatId,c=>({...c,messages:c.messages.filter(m=>!(m.role==='assistant'&&m.streaming&&!m.content)).map(m=>m.streaming?{...m,streaming:false}:m)}))}
  finally{setBusy(false);setStreamingId(null);setThinkingLabel('Doge AI is thinking…')}
 }
 function regenerate(index){if(busy)return;const history=messages.slice(0,index);if(!history.length)return;const lastUser=[...history].reverse().find(m=>m.role==='user');if(!lastUser)return;updateChat(activeId,c=>({...c,messages:history}));send(lastUser.displayContent||lastUser.content,history)}
 function beginEdit(index){const m=messages[index];setEditingIndex(index);setDraftEdit(m.displayContent||m.content||'')}
 function saveEdit(index){const clean=draftEdit.trim();if(!clean)return;const history=messages.slice(0,index);history.push({role:'user',content:clean,displayContent:clean});setEditingIndex(null);updateChat(activeId,c=>({...c,messages:history}));send(clean,history)}
 return <div className="app">
  {isDesktopApp&&!forceLegacy&&isOutdatedDesktop&&<div role="dialog" aria-modal="true" style={{position:"fixed",inset:0,zIndex:100000,background:"#0b0c12",color:"#f5f5f7",display:"grid",placeItems:"center",padding:24}}>
   <div style={{width:"min(560px,100%)",background:"#171923",border:"1px solid #343747",borderRadius:20,padding:28,boxShadow:"0 24px 80px #0009"}}>
    <div style={{fontSize:12,letterSpacing:2,color:"#a5a8ba",fontWeight:700,marginBottom:14}}>DOGE AI · DESKTOP UPDATE</div>
    <h1 style={{fontSize:28,lineHeight:1.2,margin:"0 0 12px"}}>This version of DOGE AI is out of support now</h1>
    <p style={{color:"#b8bac8",lineHeight:1.6}}>Install the latest DOGE AI Windows installer from the official website to get current features and fixes. Your saved chats remain stored on this device.</p>
    <button onClick={()=>window.open(SHARE_URL,"_blank","noopener,noreferrer")} style={{width:"100%",padding:13,border:0,borderRadius:10,background:"#7564e8",color:"white",fontWeight:700,cursor:"pointer",marginTop:12}}>Get the new installer</button>
    <button onClick={()=>{localStorage.setItem('doge-ai-force-legacy','1');setForceLegacy(true)}} style={{width:"100%",padding:12,border:"1px solid #4a4d5d",borderRadius:10,background:"transparent",color:"#d2d3dc",cursor:"pointer",marginTop:10}}>Force Override · use unsupported version</button>
    <p style={{fontSize:12,color:"#85899b",marginTop:14}}>Force Override bypasses this notice for this device. Unsupported versions may not receive fixes.</p>
   </div>
  </div>}

  {sidebar&&<><div className="mobile-scrim" onClick={()=>setSidebar(false)}></div><aside className="sidebar"><div className="brand"><div className="logo">d</div><div className="brand-text"><span>Doge AI</span><small>Advik Kumar</small></div><button className="mobile-close" onClick={()=>setSidebar(false)}><X size={16}/></button></div><button className="new-chat" onClick={createChat}><Plus size={16}/> New chat <kbd>Ctrl N</kbd></button><div className="search-wrap"><Search size={14}/><input className="chat-search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search chats…"/><kbd>Ctrl K</kbd></div><div className="side-label history-label">YOUR CHATS</div><div className="history-list">{visibleChats.map(c=><div className={'history-row '+(c.id===activeId?'active':'')} key={c.id}><button className="history-open" onClick={()=>openChat(c.id)}><MessageSquare size={14}/><span>{c.title}</span></button><button className="history-pin" onClick={()=>togglePin(c.id)} title={c.pinned?'Unpin chat':'Pin chat'}>{c.pinned?<Pin size={13}/>:<PinOff size={13}/>}</button><button className="history-delete" onClick={()=>deleteChat(c.id)} title="Delete chat"><Trash2 size={13}/></button></div>)}</div><div className="side-bottom"><button className="side-item" onClick={()=>window.open('https://github.com/2122pspblore-dev/doge-ai/actions/runs/43335095121','_blank','noopener,noreferrer')} title="Open the successful Windows installer build to download its artifact"><Download size={16}/> Download Windows installer</button><button className="side-item" onClick={()=>setAdvanced(v=>!v)}><Sparkles size={16}/> Advanced mode <span className="toggle">{advanced?'ON':'OFF'}</span></button><button className="side-item" onClick={()=>setSettingsOpen(true)}><Settings2 size={16}/> Settings</button><button className="side-item" onClick={()=>setHelpOpen(true)}><FileText size={16}/> How to use DOGE AI</button><button className="side-item" onClick={share}><Share2 size={16}/> {shareCopied?'Link copied':'Share Doge AI'}</button><div className="profile"><div className="avatar">{(deviceProfile?.username||'D').slice(0,1).toUpperCase()}</div><div><b>{deviceProfile?.username||'Choose a user'}</b><small>{deviceProfile?'Saved on this device':'Create a profile in Groups'}</small></div></div></div></aside></>}
  <main className="main"><header><button className="icon-btn" onClick={()=>setSidebar(v=>!v)} title="Toggle sidebar"><PanelLeft size={18}/></button><div className="model">Doge <span>AI</span>{activeProvider&&<small className="provider-indicator">{activeProvider==="cloudflare"?"Workers AI":activeProvider==="gemini"?"Gemini":activeProvider==="groq"?"Groq":"OpenRouter"}{activeProvider!=="cloudflare"?" · backup":""}{activeModel?" · "+(activeModel==="thinking"?"Thinking":"Fast"):""}</small>}</div><button className="share-top" onClick={share}>{shareCopied?<Check size={14}/>:<Share2 size={14}/>} <span>{shareCopied?'Copied':'Share'}</span></button><button className="memory-top" onClick={()=>{setDraftMemory(activeChat?.memory||'');setMemoryOpen(true)}} title="Conversation memory"><Brain size={14}/><span>Memory</span>{activeChat?.memory&&<i/>}</button><GroupChats/><button className="mode" onClick={()=>setAdvanced(v=>!v)}>{advanced?'Advanced':'Standard'} <span className="dot"/></button></header>
   <section ref={scrollRef} className={'conversation '+(messages.length?'has-messages':'')}>{!messages.length?<div className="welcome"><div className="big-logo">d</div><h1>What can I help with?</h1><p>Ask anything. Keep it simple.</p><div className="starter-grid">{starters.map(s=><button key={s} onClick={()=>send(s)}>{s}<span>↗</span></button>)}</div></div>:<div className="messages">{messages.map((m,i)=><div className={'message '+m.role} key={i}>{m.role==='assistant'&&<div className="mini-logo">d</div>}<div className="message-body">{m.role==='assistant'?<><div className="message-actions"><button className="tool" onClick={()=>speak(m.content,i)}>{speakingId===i?<VolumeX size={14}/>:<Volume2 size={14}/>}<span>{speakingId===i?'Stop':'Read aloud'}</span></button><button className="tool" onClick={()=>navigator.clipboard?.writeText(m.content)}><Copy size={14}/><span>Copy</span></button>{i===messages.length-1&&!busy&&<button className="tool" onClick={()=>regenerate(i)}><RefreshCw size={14}/><span>Regenerate</span></button>}</div><div className="bubble"><AssistantContent content={m.content||''}/>{m.image&&<><img className="generated-image" src={m.image} alt="Image generated by Doge AI"/><a className="image-download" href={m.image} download={m.image.startsWith("data:image/svg+xml")?"doge-ai-image.svg":"doge-ai-image.jpg"}>Download image</a></>}{m.streaming&&<span className="stream-cursor">▋</span>}</div></>:<>{editingIndex===i?<div className="edit-box"><textarea value={draftEdit} onChange={e=>setDraftEdit(e.target.value)}/><div><button onClick={()=>setEditingIndex(null)}>Cancel</button><button onClick={()=>saveEdit(i)}><Send size={13}/> Save & submit</button></div></div>:<><div className="bubble"><div>{m.displayContent||m.content}{m.images?.map((src,j)=><img key={j} className="attached-image" src={src} alt="User uploaded"/> )}</div>{m.attachments?.length>0&&<div className="message-attachments">{m.attachments.map(n=><span className="file-chip" key={n}><FileText size={13}/>{n}</span>)}</div>}</div><div className="message-actions"><button className="tool" onClick={()=>beginEdit(i)}><Pencil size={13}/><span>Edit</span></button></div></>}</>}</div></div>)}</div>}{busy&&<div className="thinking-indicator"><div className="mini-logo">d</div><div className="thinking-content"><span>{thinkingLabel}</span><div className="thinking-dots"><i/><i/><i/></div></div><button className="tool" onClick={()=>abortRef.current?.abort()} title="Stop generating"><Square size={13}/></button></div>}</section>
   <DogeV2Tools activeChat={activeChat} messages={messages} chats={chats} setChats={setChats} setActiveId={setActiveId} setText={setText} setError={setError} updateChat={updateChat} deviceProfile={deviceProfile}/>
   
   <div className="composer-wrap"><div className="composer">{files.length>0&&<div className="pending-files">{files.map((f,i)=><div className="pending-file" key={f.name+i}><FileText size={14}/><span>{f.name}</span><button onClick={()=>setFiles(v=>v.filter((_,j)=>j!==i))}><X size={13}/></button></div>)}</div>}<textarea ref={textareaRef} value={text} onChange={e=>setText(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();send()}}} placeholder={busy?'Doge AI is responding…':'Message Doge AI…'} rows={1}/><div className="composer-tools"><div><input ref={fileInput} className="file-input" type="file" multiple accept="image/png,image/jpeg,image/webp,.txt,.md,.csv,.json,.js,.jsx,.ts,.tsx,.py,.html,.css,.xml,.yaml,.yml,.log,.sql,.sh,.toml,.ini" onChange={e=>addFiles(e.target.files)}/><button className="tool" title="Attach file" onClick={()=>fileInput.current?.click()}><Paperclip size={17}/></button><button className={'tool voice-input '+(listening?'listening':'')} title="Voice typing" onClick={startVoiceInput}>{listening?<MicOff size={17}/>:<Mic size={17}/>}</button></div><button className="send" onClick={()=>send()} disabled={(!text.trim()&&!files.length)||busy}><ArrowUp size={18}/></button></div></div>{error&&<div className="error">{error}</div>}<div className="disclaimer">Doge AI can make mistakes. Check important information. · Enter to send · Shift+Enter for new line · © 2026 2122pspblore-dev · © 2026 2122pspblore-dev</div></div>
  </main>
  {settingsOpen&&<div className="modal-backdrop" onClick={()=>setSettingsOpen(false)}><div className="settings-modal" onClick={e=>e.stopPropagation()}><div className="modal-head"><h2>Settings</h2><button onClick={()=>setSettingsOpen(false)}><X size={17}/></button></div><label>Response style<select value={personality} onChange={e=>{setPersonality(e.target.value);localStorage.setItem('doge-ai-personality',e.target.value)}}><option>Friendly</option><option>Concise</option><option>Detailed</option><option>Professional</option></select></label><p>Choose how Doge AI writes its answers. This is saved on this device.</p><label>Chat model<select value={chatModel} onChange={e=>{setChatModel(e.target.value);localStorage.setItem('doge-ai-model',e.target.value)}}><option value="auto">Automatic (recommended)</option><option value="fast">Cloudflare · Fast (GLM)</option><option value="thinking">Cloudflare · Thinking (GPT-OSS)</option><option value="gemini">Google Gemini</option><option value="groq">Groq</option><option value="openrouter">OpenRouter</option></select></label><p>Automatic picks Fast or Thinking. Manual provider choices send chats directly to that provider; backups are disabled for that request. Gemini, Groq, and OpenRouter require configured Worker secrets. OpenRouter also requires OPENROUTER_ALLOW_FALLBACK=true.</p><button className="modal-done" onClick={()=>setSettingsOpen(false)}>Done</button></div></div>}

  {memoryOpen&&<div className="modal-backdrop" onClick={()=>setMemoryOpen(false)}><div className="settings-modal memory-modal" onClick={e=>e.stopPropagation()}><div className="modal-head"><h2><Brain size={17}/> Conversation memory</h2><button onClick={()=>setMemoryOpen(false)}><X size={17}/></button></div><p>This memory belongs only to <b>{activeChat?.title||'this conversation'}</b>. Add facts about you, your preferences, goals, or project details that DOGE AI should remember in this chat. Avoid passwords or private information.</p><textarea rows={7} maxLength={3000} value={draftMemory} onChange={e=>setDraftMemory(e.target.value)} placeholder="Example: I'm building a React app called DOGE AI. I prefer concise explanations and step-by-step coding help…"/><small>{draftMemory.length}/3000 characters · Saved on this device</small><div className="memory-actions"><button className="modal-done secondary" onClick={()=>setDraftMemory('')}>Clear</button><button className="modal-done" onClick={()=>{if(activeChat)updateChat(activeChat.id,c=>({...c,memory:draftMemory.trim()}));setMemoryOpen(false)}}>Save memory</button></div></div></div>}
  {helpOpen&&<div className="modal-backdrop" onClick={()=>setHelpOpen(false)}><div className="settings-modal help-modal" onClick={e=>e.stopPropagation()}><div className="modal-head"><h2>How to use DOGE AI</h2><button onClick={()=>setHelpOpen(false)}><X size={17}/></button></div>
   <section><h3>1. Chat normally</h3><p>Type a question and press Enter. Use Shift+Enter for a new line. Attach supported images or text/code files with the paperclip. Your chat history is saved on this device; use the sidebar to search, pin, or delete chats.</p></section>
   <section><h3>2. Hybrid AI and automatic backups</h3><p>DOGE AI can use Cloudflare Workers AI, Gemini, Groq, and (when enabled) OpenRouter. If a provider is unavailable or returns a broken answer, DOGE AI can try a configured backup. The backup receives the conversation plus a short recent-context recap and instructions to keep the same DOGE AI identity and response style. A small label beside the DOGE AI title shows which provider answered. Backup availability depends on API keys and provider limits; it does not mean unlimited usage.</p></section>
   <section><h3>3. Conversation memory and model routing</h3><p>Use the Memory button to save facts and preferences for this conversation only, or start a message with “Remember that…” to add a note. Each chat keeps its own memory on this device. Settings also lets you choose Automatic, Fast, or Thinking. Automatic sends simple questions to Fast and coding or complex tasks to Thinking.</p></section>
   <section><h3>4. Use Code Runner and Code Agent</h3><p>Open Code Runner from the tools row. Choose JavaScript, Python, or HTML preview, edit the code, then press Run. The Code Agent can plan changes, explain code, debug it, or implement edits in the current file. You can also upload up to 8 small project files as context and generate a downloadable unified-diff patch for project-wide changes. Choose its AI model separately. Review patches before applying them.</p></section>
   <section><h3>5. More tools</h3><p>Use image tools to generate or edit pictures, web search for current information, and Cowork to plan a task. Groups lets up to 20 DOGE AI users chat together and invite the shared DOGE AI into the room.</p></section>
   <p className="help-foot">Tip: Never put API keys or passwords into chat messages. Provider keys belong in Cloudflare Worker Secrets.</p>
   <button className="modal-done" onClick={()=>setHelpOpen(false)}>Got it</button></div></div>}
 </div>
}
