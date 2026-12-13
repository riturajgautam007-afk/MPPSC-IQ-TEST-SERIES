(function(){
'use strict';

/* More menu topic structure.
   Add topic labels to a unit's array when its topic-wise content is ready. */
const UNIT_TOPICS={
  1:[],2:[],3:[],4:[],5:[],6:[],7:[],8:[],9:[],10:[]
};

function init(){
 const bar=document.querySelector('.topsticky .langbar');
 const trigger=document.getElementById('moreOptionsBtn');
 if(!bar||!trigger||document.getElementById('quizMorePanel'))return;

 const panel=document.createElement('section');
 panel.id='quizMorePanel';
 panel.hidden=true;
 panel.setAttribute('aria-label','More options');
 panel.innerHTML=
  Array.from({length:10},(_,i)=>'<button type="button" class="more-unit" data-unit="'+(i+1)+'" aria-expanded="false">UNIT '+String(i+1).padStart(2,'0')+' <span aria-hidden="true">＋</span></button>').join('')+
  '<button type="button" data-view="currentaffairs" data-term="मध्यप्रदेश">MP Current</button>'+
  '<button type="button" data-view="currentaffairs" data-term="राष्ट्रीय">National Current</button>'+
  '<button type="button" data-view="generalstudies">Notes</button>';
 bar.insertAdjacentElement('afterend',panel);

 const style=document.createElement('style');
 style.id='quiz-more-menu-style';
 style.textContent=`
 body.quiz-more-open .topsticky>.unitbar,body.quiz-more-open .topsticky>#stickyMeta,body.quiz-more-open main.wrap,body.quiz-more-open body>.bottom{display:none!important}\n body.quiz-more-open>.bottom{display:none!important}\n #quizMoreSectionOverlay[hidden]{display:none!important}
 #quizMoreSectionOverlay{position:fixed;inset:0;z-index:2147483600;background:#08172d;display:flex;flex-direction:column;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}
 .quiz-more-section-head{height:48px;min-height:48px;display:flex;align-items:center;justify-content:space-between;padding:0 12px;background:#0b203d;color:#f3d889;border-bottom:1px solid #cda94f;font-size:14px}
 .quiz-more-section-head button{width:36px;height:34px;border:1px solid #cda94f;border-radius:9px;background:#203e5e;color:#fff;font-size:17px;font-weight:800}
 #quizMoreSectionFrame{display:block;flex:1;width:100%;height:calc(100% - 48px);border:0;background:#0b1220}
 #quizMorePanel[hidden]{display:none!important}
 #quizMorePanel{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;margin:8px 8px 10px;padding:9px;background:#0b203d;border:1px solid #cda94f;border-radius:13px;box-shadow:0 8px 24px #06152b35;position:relative;z-index:100}
 #quizMorePanel button{min-width:0;min-height:39px;border:1px solid #b99443;border-radius:9px;background:linear-gradient(135deg,#1d4773,#102b4b);color:#fff2c6;font-family:inherit;font-size:12px;font-weight:800;line-height:1.2;padding:6px 3px;white-space:normal;touch-action:manipulation}
 #quizMorePanel button:active{transform:scale(.98)}
 #quizMorePanel .more-unit[aria-expanded="true"]{background:linear-gradient(135deg,#d5ad4e,#a77a25);color:#10233d;border-color:#f1d17c}
 #quizMorePanel .more-topic-panel{grid-column:1/-1;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;padding:9px;background:#102b49;border:1px solid #526984;border-radius:10px}
 #quizMorePanel .more-topic-heading{grid-column:1/-1;color:#f3d889;font-size:12px;font-weight:800;padding:2px 3px}
 #quizMorePanel .more-topic-empty{grid-column:1/-1;color:#d8e3f2;font-size:12px;line-height:1.5;padding:5px 3px}
 #quizMorePanel .more-topic{background:#203e5e;border-color:#8296ad;color:#fff;font-weight:700}
 @media(max-width:480px){#quizMorePanel{gap:5px;padding:7px;margin:6px}#quizMorePanel button{min-height:35px;font-size:10px}#quizMorePanel .more-topic-panel{gap:5px;padding:7px}}
 `;
 document.head.appendChild(style);

 function close(){
  panel.hidden=true;
  document.body.classList.remove('quiz-more-open');
  trigger.setAttribute('aria-expanded','false');
 }
 function openSection(view,term){
  close();
  let overlay=document.getElementById('quizMoreSectionOverlay');
  if(!overlay){
   overlay=document.createElement('section');
   overlay.id='quizMoreSectionOverlay';
   overlay.innerHTML='<div class="quiz-more-section-head"><strong id="quizMoreSectionTitle">MPPSC IQ</strong><button type="button" id="quizMoreSectionClose" aria-label="Close">✕</button></div><iframe id="quizMoreSectionFrame" title="MPPSC IQ content" loading="eager"></iframe>';
   document.body.appendChild(overlay);
   const closeBtn=overlay.querySelector('#quizMoreSectionClose');
   closeBtn.addEventListener('click',()=>{overlay.hidden=true;overlay.querySelector('iframe').src='about:blank';});
  }
  const title=view==='generalstudies'?'NOTES':(term==='राष्ट्रीय'?'NATIONAL CURRENT':'MP CURRENT');
  overlay.querySelector('#quizMoreSectionTitle').textContent=title;
  const params=new URLSearchParams({open:view});
  if(term)params.set('term',term);
  overlay.querySelector('iframe').src='/?'+params.toString();
  overlay.hidden=false;
 }
 function openTopics(unit,button){
  const old=panel.querySelector('.more-topic-panel');
  const wasOpen=button.getAttribute('aria-expanded')==='true';
  panel.querySelectorAll('.more-unit').forEach(x=>{x.setAttribute('aria-expanded','false');const s=x.querySelector('span');if(s)s.textContent='＋';});
  if(old)old.remove();
  if(wasOpen)return;
  const topics=UNIT_TOPICS[unit]||[];
  const sub=document.createElement('div');
  sub.className='more-topic-panel';
  sub.innerHTML='<div class="more-topic-heading">UNIT '+String(unit).padStart(2,'0')+' · TOPIC-WISE</div>';
  if(topics.length){
   topics.forEach(topic=>{
    const topicButton=document.createElement('button');
    topicButton.type='button';topicButton.className='more-topic';topicButton.textContent=topic.label||topic;
    if(topic.url)topicButton.dataset.url=topic.url;
    sub.appendChild(topicButton);
   });
  }else{
   const note=document.createElement('div');
   note.className='more-topic-empty';
   note.textContent='इस यूनिट के टॉपिक-वाइज बटन यहाँ जोड़े जाएंगे। अभी कोई टॉपिक निर्धारित नहीं है।';
   sub.appendChild(note);
  }
  button.insertAdjacentElement('afterend',sub);
  button.setAttribute('aria-expanded','true');
  const mark=button.querySelector('span');if(mark)mark.textContent='−';
 }

 window.toggleQuizMoreMenu=function(){
  panel.hidden=!panel.hidden;
  document.body.classList.toggle('quiz-more-open',!panel.hidden);
  trigger.setAttribute('aria-expanded',String(!panel.hidden));
 };

 trigger.setAttribute('aria-expanded','false');
 panel.addEventListener('click',function(e){
  const b=e.target.closest('button');if(!b)return;
  e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();

  if(b.dataset.unit){
   openTopics(Number(b.dataset.unit),b);
   return;
  }
  if(b.dataset.url){
   window.location.assign(b.dataset.url);
   return;
  }
  if(b.dataset.view){
   openSection(b.dataset.view,b.dataset.term||'');
  }
 });
 document.addEventListener('click',function(e){if(!panel.hidden&&!panel.contains(e.target)&&e.target!==trigger)close();});
 document.addEventListener('keydown',function(e){if(e.key==='Escape')close();});
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();