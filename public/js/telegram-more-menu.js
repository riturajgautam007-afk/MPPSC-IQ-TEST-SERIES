(function(){
'use strict';
const UNIT_TOPICS={1:[],2:[],3:[],4:[],5:[],6:[],7:[],8:[],9:[],10:[]};
const API="https://mppsc-iq-api-production.up.railway.app/api";
let authToken="";
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function ensureLogin(){
 const me=await fetch(API+"/me",{credentials:"include",cache:"no-store"});
 if(me.ok){authToken="";return;}
 const tg=window.Telegram&&window.Telegram.WebApp;
 if(!tg||!tg.initData)throw new Error("Telegram Mini App लॉगिन उपलब्ध नहीं है। इसे Telegram के MPPSC IQ बटन से खोलें।");
 const r=await fetch(API+"/auth/telegram",{method:"POST",credentials:"include",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({initData:tg.initData})});
 const d=await r.json().catch(()=>({}));
 if(!r.ok)throw new Error(d.error||"Telegram लॉगिन नहीं हो सका।");
 authToken=String(d.token||"");
 if(!authToken)throw new Error("Telegram लॉगिन टोकन प्राप्त नहीं हुआ।");
}
async function getJSON(path){
 const r=await fetch(API+path,{credentials:"include",cache:"no-store",headers:{Accept:"application/json",...(authToken?{Authorization:"Bearer "+authToken}:{})}});
 const d=await r.json().catch(()=>({}));
 if(!r.ok)throw new Error(d.error||("डेटा लोड नहीं हुआ ("+r.status+")"));
 return d;
}
function init(){
 const bar=document.querySelector('.topsticky .langbar'),trigger=document.getElementById('moreOptionsBtn');
 if(!bar||!trigger||document.getElementById('quizMorePanel'))return;
 const panel=document.createElement('section');panel.id='quizMorePanel';panel.hidden=true;panel.setAttribute('aria-label','More options');
 panel.innerHTML=Array.from({length:10},(_,i)=>'<button type="button" class="more-unit" data-unit="'+(i+1)+'" aria-expanded="false">UNIT '+String(i+1).padStart(2,'0')+' <span aria-hidden="true">＋</span></button>').join('')+
 '<button type="button" data-view="currentaffairs" data-category="MP Current">MP Current</button><button type="button" data-view="currentaffairs" data-category="राष्ट्रीय">National Current</button><button type="button" data-view="generalstudies">Notes</button>';
 bar.insertAdjacentElement('afterend',panel);
 const style=document.createElement('style');style.id='quiz-more-menu-style';
 style.textContent=`
 body.quiz-more-open .topsticky>.unitbar,body.quiz-more-open .topsticky>#stickyMeta,body.quiz-more-open main.wrap,body.quiz-more-open>.bottom{display:none!important}
 #quizMorePanel[hidden]{display:none!important}
 #quizMorePanel{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;margin:8px;padding:9px;background:#0b203d;border:1px solid #cda94f;border-radius:13px;box-shadow:0 8px 24px #06152b35;position:relative;z-index:100;max-height:calc(100vh - 560px);overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;touch-action:pan-y;align-content:start}
 #quizMorePanel button{min-width:0;min-height:39px;border:1px solid #b99443;border-radius:9px;background:linear-gradient(135deg,#1d4773,#102b4b);color:#fff2c6;font-family:inherit;font-size:12px;font-weight:800;line-height:1.2;padding:6px 3px;white-space:normal;touch-action:manipulation}
 #quizMorePanel .more-unit[aria-expanded="true"]{background:linear-gradient(135deg,#d5ad4e,#a77a25);color:#10233d}
 #quizMorePanel .more-topic-panel{grid-column:1/-1;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;padding:9px;background:#102b49;border:1px solid #526984;border-radius:10px}
 #quizMorePanel .more-topic-heading{grid-column:1/-1;color:#f3d889;font-size:12px;font-weight:800}
 #quizMorePanel .more-topic-empty{grid-column:1/-1;color:#d8e3f2;font-size:12px;padding:5px 3px}
 #quizMorePanel .more-topic{background:#203e5e;border-color:#8296ad;color:#fff}
 #quizMoreContent[hidden]{display:none!important}
 #quizMoreContent{position:fixed;inset:0;z-index:2147483600;background:#0b1220;color:#edf2f8;display:flex;flex-direction:column;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom);overflow:hidden}
 .qmc-head{height:50px;min-height:50px;display:flex;align-items:center;gap:9px;padding:0 12px;background:#0b203d;border-bottom:1px solid #cda94f}
 .qmc-back{border:1px solid #cda94f;border-radius:9px;background:#203e5e;color:#fff;padding:7px 11px;font-weight:800}
 .qmc-title{font-size:14px;font-weight:900;color:#f3d889;flex:1}
 .qmc-refresh{border:1px solid #617b9a;border-radius:9px;background:#203e5e;color:#fff;padding:7px 10px;font-weight:800}
 .qmc-body{flex:1;min-height:0;overflow:auto;padding:12px 10px 24px}
 .qmc-search{width:100%;padding:11px 13px;margin:0 0 12px;border:1px solid #526984;border-radius:10px;background:#152840;color:#fff;font:inherit}
 .qmc-cats{display:flex;gap:7px;overflow:auto;padding:2px 0 10px}
 .qmc-cat{flex:0 0 auto;border:1px solid #8b7440;border-radius:30px;background:#172c45;color:#f4d989;padding:7px 12px;font-weight:800}
 .qmc-cat.active{background:#e4bd55;color:#14243a}
 .qmc-item{background:linear-gradient(145deg,#182a40,#121e30);border:1px solid #40536b;border-radius:14px;padding:13px;margin:0 0 10px}
 .qmc-item h3{margin:0 0 8px;color:#f4d989;font-size:16px;line-height:1.5}
 .qmc-item p{margin:7px 0;line-height:1.6}
 .qmc-muted{color:#b8c6d8;font-size:12px}
 .qmc-open{border:1px solid #cda94f;border-radius:9px;background:#203e5e;color:#ffe5a1;padding:8px 12px;font-weight:800}
 .qmc-table{width:100%;border-collapse:collapse;margin-top:10px;font-size:13px}
 .qmc-table th{background:#213a59;color:#ffdc82;text-align:left;padding:9px;border:1px solid #806a3c}
 .qmc-table td{padding:9px;border:1px solid #52627a;vertical-align:top}
 .qmc-doc{width:100%;height:100%;min-height:65vh;border:0;background:#fff}
 .qmc-text{font-size:15px;line-height:1.75;color:#e8edf5}
 .qmc-text h3{margin:13px 0 8px;padding:9px 12px;border:1px solid #b99545;border-radius:10px;background:#17263b;color:#f7d77e}
 .qmc-text p{margin:8px 0;padding:8px 10px;background:#142238;border-radius:8px}
 @media(max-width:480px){#quizMorePanel{gap:5px;padding:7px;margin:6px}#quizMorePanel button{min-height:35px;font-size:10px}.qmc-body{padding:9px 8px 20px}.qmc-item{padding:11px}.qmc-item h3{font-size:15px}}
 `;
 document.head.appendChild(style);
 const content=document.createElement('section');content.id='quizMoreContent';content.hidden=true;content.innerHTML='<div class="qmc-head"><button class="qmc-back" type="button">← वापस</button><strong class="qmc-title">MPPSC IQ</strong><button class="qmc-refresh" type="button">↻</button></div><div class="qmc-body"></div>';
 document.body.appendChild(content);
 const body=content.querySelector('.qmc-body'),title=content.querySelector('.qmc-title');
 let selectedCategory="",resources=[],sureshot=[];
 function showContent(label){title.textContent=label;panel.hidden=true;content.hidden=false;}
 function hideContent(){content.hidden=true;body.innerHTML="";panel.hidden=false;}
 content.querySelector('.qmc-back').addEventListener('click',hideContent);
 content.querySelector('.qmc-refresh').addEventListener('click',()=>loadSection(content.dataset.view,content.dataset.category,true));
 function close(){panel.hidden=true;document.body.classList.remove('quiz-more-open');trigger.setAttribute('aria-expanded','false');}
 async function openTopics(unit,button){
  const old=panel.querySelector('.more-topic-panel'),was=button.getAttribute('aria-expanded')==='true';
  panel.querySelectorAll('.more-unit').forEach(x=>{x.setAttribute('aria-expanded','false');x.querySelector('span').textContent='＋';});
  if(old)old.remove();if(was)return;
  const sub=document.createElement('div');sub.className='more-topic-panel';
  sub.innerHTML='<div class="more-topic-heading">UNIT '+String(unit).padStart(2,'0')+' · TOPIC-WISE</div><div class="more-topic-empty">टॉपिक लोड हो रहे हैं…</div>';
  button.insertAdjacentElement('afterend',sub);button.setAttribute('aria-expanded','true');button.querySelector('span').textContent='−';
  try{
   const data=await getJSON('/more-question-bank/'+unit+'/topics');
   if(!button.isConnected||button.getAttribute('aria-expanded')!=='true')return;
   const topics=Array.isArray(data.topics)?data.topics:[];
   if(!topics.length){sub.innerHTML='<div class="more-topic-heading">UNIT '+String(unit).padStart(2,'0')+' · TOPIC-WISE</div><div class="more-topic-empty">इस यूनिट में अभी कोई टॉपिक उपलब्ध नहीं है।</div>';return;}
   sub.innerHTML='<div class="more-topic-heading">UNIT '+String(unit).padStart(2,'0')+' · TOPIC-WISE</div>';
   topics.forEach(t=>{
    const name=String(t.name||t.topic||'').trim();if(!name)return;
    const b=document.createElement('button');b.type='button';b.className='more-topic';b.textContent=name+' · '+Number(t.count||0)+' प्रश्न';
    b.dataset.url='/more-revision-quiz.html?unit='+unit+'&topic='+encodeURIComponent(name);
    sub.appendChild(b);
   });
  }catch(err){
   try{
    if(!window.__MPPSC_MORE_BACKUP_BANK){
     const local=await fetch('/data/more-question-bank.json',{cache:'force-cache'});
     if(!local.ok)throw Error('स्थानीय प्रश्न बैंक उपलब्ध नहीं है');
     const bank=await local.json();
     if(!Array.isArray(bank))throw Error('स्थानीय प्रश्न बैंक का प्रारूप गलत है');
     window.__MPPSC_MORE_BACKUP_BANK=bank;
    }
    const counts=new Map();
    window.__MPPSC_MORE_BACKUP_BANK.filter(q=>Number(q.unit)===Number(unit)).forEach(q=>{
     const name=String(q.topic||'अन्य').trim()||'अन्य';
     counts.set(name,(counts.get(name)||0)+1);
    });
    const topics=[...counts.entries()].map(([name,count])=>({name,count}));
    sub.innerHTML='<div class="more-topic-heading">UNIT '+String(unit).padStart(2,'0')+' · TOPIC-WISE</div>';
    if(!topics.length){sub.innerHTML+='<div class="more-topic-empty">इस यूनिट में अभी प्रश्न उपलब्ध नहीं हैं।</div>';return;}
    topics.forEach(t=>{
     const b=document.createElement('button');b.type='button';b.className='more-topic';
     b.textContent=t.name+' · '+t.count+' प्रश्न';
     b.dataset.url='/more-revision-quiz.html?unit='+unit+'&topic='+encodeURIComponent(t.name);
     sub.appendChild(b);
    });
   }catch(localErr){
    sub.innerHTML='<div class="more-topic-heading">UNIT '+String(unit).padStart(2,'0')+' · TOPIC-WISE</div><div class="more-topic-empty">'+esc(localErr.message||err.message||'टॉपिक लोड नहीं हो सके')+' <button type="button" class="more-topic" data-retry-unit="'+unit+'">पुनः प्रयास</button></div>';
    const retry=sub.querySelector('[data-retry-unit]');if(retry)retry.onclick=()=>{button.setAttribute('aria-expanded','false');openTopics(unit,button);};
   }
  }
 }
 function sizeMorePanel(){if(panel.hidden)return;const top=panel.getBoundingClientRect().top;const available=Math.max(220,window.innerHeight-top-18);panel.style.maxHeight=available+"px";}\n window.addEventListener("resize",sizeMorePanel,{passive:true});\n window.toggleQuizMoreMenu=function(){panel.hidden=!panel.hidden;document.body.classList.toggle('quiz-more-open',!panel.hidden);trigger.setAttribute('aria-expanded',String(!panel.hidden));if(!panel.hidden){panel.scrollTop=0;requestAnimationFrame(sizeMorePanel);}};
 async function loadSection(view,category,refresh){
  content.dataset.view=view;content.dataset.category=category||"";
  showContent(view==='generalstudies'?'NOTES':category==='राष्ट्रीय'?'NATIONAL CURRENT':'MP CURRENT');
  body.innerHTML='<div class="qmc-item">लोड हो रहा है…</div>';
  try{
   await ensureLogin();
   if(view==='generalstudies'){
    resources=await getJSON('/resources?refresh='+(refresh?Date.now():0));
    renderNotes();
   }else if(category==='MP Current'){
    resources=await getJSON('/resources?refresh='+(refresh?Date.now():0));
    renderMpCurrentNotes();
   }else{
    sureshot=await getJSON('/sureshot');
    renderCurrent(category||'राष्ट्रीय');
   }
  }catch(e){body.innerHTML='<div class="qmc-item"><h3>कंटेंट लोड नहीं हो सका</h3><p>'+esc(e.message)+'</p><button class="qmc-open" type="button" id="qmcRetry">दोबारा प्रयास करें</button></div>';body.querySelector('#qmcRetry').onclick=()=>loadSection(view,category,true);}
 }
 function renderNotes(){
  const cats=[...new Set(resources.map(x=>String(x.category||x.unit||'अन्य').trim()||'अन्य'))].sort((a,b)=>a.localeCompare(b,'hi'));
  if(!selectedCategory||!cats.includes(selectedCategory))selectedCategory=cats[0]||'';
  body.innerHTML='<input class="qmc-search" placeholder="⌕ Notes खोजें"><div class="qmc-cats"></div><div id="qmcList"></div>';
  const search=body.querySelector('.qmc-search'),catbar=body.querySelector('.qmc-cats'),list=body.querySelector('#qmcList');
  function draw(){
   const q=search.value.trim().toLocaleLowerCase('hi'),filtered=resources.filter(x=>(String(x.title||'')+' '+String(x.category||'')+' '+String(x.unit||'')).toLocaleLowerCase('hi').includes(q));
   const visible=filtered.filter(x=>(String(x.category||x.unit||'अन्य').trim()||'अन्य')===selectedCategory);
   catbar.innerHTML=cats.map(c=>'<button class="qmc-cat '+(c===selectedCategory?'active':'')+'" type="button" data-cat="'+esc(c)+'">'+esc(c)+'</button>').join('');
   list.innerHTML=visible.length?visible.map(x=>'<article class="qmc-item"><h3>'+esc(x.title)+'</h3><div class="qmc-muted">'+esc(String(x.resource_type||'PDF').toUpperCase())+' · '+esc(x.category||x.unit||'Notes')+'</div><p><button class="qmc-open" type="button" data-open-note="'+Number(x.id)+'">खोलें</button></p></article>').join(''):'<div class="qmc-item">इस श्रेणी में Notes उपलब्ध नहीं हैं।</div>';
   catbar.querySelectorAll('[data-cat]').forEach(b=>b.onclick=()=>{selectedCategory=b.dataset.cat;draw();});
   list.querySelectorAll('[data-open-note]').forEach(b=>b.onclick=()=>openNote(Number(b.dataset.openNote)));
  }
  search.oninput=draw;draw();
 }
 function renderMpCurrentNotes(){
  const isMpCurrent=x=>{
   const c=String(x.category||x.unit||'').toLocaleLowerCase('hi').replace(/[\\s_-]+/g,' ');
   return c.includes('mp current')||c.includes('मध्यप्रदेश करेंट')||c.includes('मध्य प्रदेश करेंट')||c.includes('मध्यप्रदेश करंट')||c.includes('मध्य प्रदेश करंट');
  };
  const notes=resources.filter(isMpCurrent);
  body.innerHTML='<input class="qmc-search" placeholder="⌕ MP Current Notes खोजें"><div id="qmcList"></div>';
  const search=body.querySelector('.qmc-search'),list=body.querySelector('#qmcList');
  function draw(){
   const q=search.value.trim().toLocaleLowerCase('hi');
   const visible=notes.filter(x=>(String(x.title||'')+' '+String(x.category||'')+' '+String(x.unit||'')).toLocaleLowerCase('hi').includes(q));
   list.innerHTML=visible.length?visible.map(x=>'<article class="qmc-item"><h3>'+esc(x.title||'MP Current Notes')+'</h3><div class="qmc-muted">'+esc(String(x.resource_type||'text').toUpperCase())+' · '+esc(x.category||x.unit||'MP Current')+'</div><p><button class="qmc-open" type="button" data-open-note="'+Number(x.id)+'">नोट्स खोलें</button></p></article>').join(''):'<div class="qmc-item">इस श्रेणी में अभी कोई नोट्स उपलब्ध नहीं हैं।</div>';
   list.querySelectorAll('[data-open-note]').forEach(b=>b.onclick=()=>openNote(Number(b.dataset.openNote)));
  }
  search.oninput=draw;draw();
 }
 function openNote(id){
  const x=resources.find(v=>Number(v.id)===id);if(!x)return;
  const type=String(x.resource_type||'text').toLowerCase();
  title.textContent=x.title||'MP CURRENT NOTES';
  const back='<button class="qmc-open" type="button" id="qmcNoteBack">← वापस</button>';
  if(type==='pdf'){
   body.innerHTML=back+'<iframe class="qmc-doc" title="'+esc(x.title)+'" src="/uploads/'+encodeURIComponent(x.file_path||'')+'"></iframe>';
  }else if(type==='html'){
   body.innerHTML=back+'<div class="qmc-html-note">'+String(x.content||'')+'</div>';
  }else{
   let raw=String(x.content||'').replace(/\r\n?/g,'\n').replace(/\\r\\n|\\n/g,'\n');
   let headers=['क्र.','महत्वपूर्ण तथ्य / विवरण'];
   const hm=raw.match(/^@@MPPSC_TABLE_HEADERS@@(\[[\s\S]*?\])\s*/);
   if(hm){
    try{const encoded=hm[1].replace(/&quot;/gi,'"').replace(/&#34;/g,'"').replace(/&#39;/g,"'");const h=JSON.parse(encoded);if(Array.isArray(h)&&h.length>=2)headers=h;}catch(e){}
    raw=raw.slice(hm[0].length);
   }
   const lines=raw.split(/\n/);let rows=[],html='';
   const flush=()=>{if(!rows.length)return;html+='<div class="qmc-table-wrap"><table class="qmc-table"><thead><tr><th>'+esc(headers[0]||'क्र.')+'</th><th>'+esc(headers[1]||'महत्वपूर्ण तथ्य / विवरण')+'</th></tr></thead><tbody>'+rows.map((v,i)=>'<tr><td>'+(i+1)+'</td><td>'+esc(v).replace(/\*\*(.*?)\*\*/g,'<b style="color:#ffdf83">$1</b>')+'</td></tr>').join('')+'</tbody></table></div>';rows=[];};
   lines.forEach(line=>{
    let t=line.trim();if(!t){flush();return;}
    t=t.replace(/^[-•▪◦*]+\s*/,'');
    const heading=t.match(/^(?:#{1,4}\s*)?(\d+[.)、]\s+)(.{2,100})$/);
    if(heading&&!/[।.!?]$/.test(heading[2])){flush();html+='<h3>'+esc(heading[2].replace(/[：:]$/,''))+'</h3>';return;}
    if(/^#{1,4}\s+/.test(t)){flush();html+='<h3>'+esc(t.replace(/^#{1,4}\s+/,''))+'</h3>';return;}
    const parts=t.split(/\s+-\s+|\s*[•▪◦]\s*|(?<=।)\s+/u).map(v=>v.trim()).filter(Boolean);
    parts.forEach((part,index)=>{part=part.replace(/^[-•▪◦*]+\s*/,'').trim();const section=part.match(/^\d+[.)、]\s+(.{2,100})$/);if(index===0&&section&&!/[।.!?]$/.test(section[1]))return;part=part.replace(/^\d+[.)、-]\s*/,'').trim();if(part)rows.push(part);});
   });
   flush();
   body.innerHTML=back+'<div class="qmc-text">'+(html||'<p>इस नोट में प्रदर्शित करने योग्य सामग्री नहीं मिली।</p>')+'</div>';
  }
  if(!document.getElementById('qmc-note-table-style')){
   const style=document.createElement('style');style.id='qmc-note-table-style';
   style.textContent='.qmc-table-wrap{width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;margin:9px 0 16px;border:1.5px solid #b99545;border-radius:12px;background:#111b2a}.qmc-table{width:100%;min-width:100%;border-collapse:separate;border-spacing:0;table-layout:auto;background:#111b2a;color:#e6eaf0;font-size:14px;line-height:1.65}.qmc-table th{background:linear-gradient(135deg,#213a59,#14263e);color:#ffdc82;text-align:left;padding:10px;border:1px solid #806a3c}.qmc-table td{padding:10px;border:1px solid #52627a;vertical-align:top}.qmc-table tr:nth-child(even) td{background:#18263a}.qmc-table td:first-child,.qmc-table th:first-child{width:54px;min-width:48px;text-align:center;color:#ffd66e;font-weight:800}.qmc-text h3{margin:13px 0 8px;padding:9px 12px;border:1px solid #b99545;border-radius:10px;background:#17263b;color:#f7d77e}.qmc-html-note{width:100%;max-width:100%;overflow-x:auto;color:#e6eaf0;font-size:15px;line-height:1.7}.qmc-html-note table{width:100%!important;max-width:100%!important;border-collapse:collapse!important;margin:10px 0 16px!important;background:#142338!important;color:#edf3fb!important;font-size:14px!important}.qmc-html-note th,.qmc-html-note td{border:1px solid #806a3c!important;padding:9px!important;vertical-align:top!important}.qmc-html-note th{background:#213a59!important;color:#ffdc82!important}.qmc-html-note img{max-width:100%!important;height:auto!important}@media(max-width:480px){.qmc-table{font-size:13px}.qmc-table td,.qmc-table th{padding:8px 7px}.qmc-html-note{font-size:14px}}';
   document.head.appendChild(style);
  }
  const backBtn=body.querySelector('#qmcNoteBack');if(backBtn)backBtn.onclick=()=>renderMpCurrentNotes();
 }
 function renderCurrent(category){
  const rows=sureshot.filter(x=>String(x.category||'मध्यप्रदेश')===category);
  body.innerHTML='<input class="qmc-search" placeholder="⌕ करेंट अफेयर्स खोजें"><div id="qmcList"></div>';
  const search=body.querySelector('.qmc-search'),list=body.querySelector('#qmcList');
  function draw(){
   const q=search.value.trim().toLocaleLowerCase('hi'),filtered=rows.filter(x=>[x.title,x.question,...(x.options_json||[]),x.explanation_title,...(x.explanation_rows_json||[]).flatMap(r=>[r.left,r.right])].join(' ').toLocaleLowerCase('hi').includes(q));
   list.innerHTML=filtered.length?filtered.map((x,i)=>{const opts=x.options_json||[],facts=x.explanation_rows_json||[],letters=['A','B','C','D'];return '<article class="qmc-item"><div class="qmc-muted">MPPSC IQ · '+esc(category)+' · '+(i+1)+'</div>'+(x.title?'<h3>'+esc(x.title)+'</h3>':'')+'<p><b>'+esc(x.question)+'</b></p>'+opts.map((v,j)=>'<p>('+letters[j]+') '+esc(v)+'</p>').join('')+'<div class="qmc-muted">सही उत्तर: ('+letters[Number(x.answer_index)] +') '+esc(opts[Number(x.answer_index)]||'')+'</div>'+(facts.length?'<table class="qmc-table"><thead><tr><th colspan="2">'+esc(x.explanation_title||'महत्वपूर्ण तथ्य')+'</th></tr></thead><tbody>'+facts.map(r=>'<tr><td>'+esc(r.left)+'</td><td>'+esc(r.right)+'</td></tr>').join('')+'</tbody></table>':'')+'</article>';}).join(''):'<div class="qmc-item">इस श्रेणी में अभी प्रकाशित करेंट अफेयर्स उपलब्ध नहीं हैं।</div>';
  }
  search.oninput=draw;draw();
 }
 panel.addEventListener('click',function(e){
  const b=e.target.closest('button');if(!b)return;e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();
  if(b.dataset.unit){openTopics(Number(b.dataset.unit),b);return;}
  if(b.dataset.retryUnit){openTopics(Number(b.dataset.retryUnit),panel.querySelector('.more-unit[data-unit="'+b.dataset.retryUnit+'"]'));return;}
  if(b.dataset.url){location.assign(b.dataset.url);return;}
  if(b.dataset.view){selectedCategory='';loadSection(b.dataset.view,b.dataset.category||'',false);}
 });
 document.addEventListener('click',e=>{if(!panel.hidden&&!panel.contains(e.target)&&e.target!==trigger)close();});
 document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(!content.hidden)hideContent();else close();}});
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();