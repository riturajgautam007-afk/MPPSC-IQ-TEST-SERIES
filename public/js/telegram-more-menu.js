(function(){
'use strict';
function init(){
 const bar=document.querySelector('.topsticky .langbar');
 const trigger=document.getElementById('moreOptionsBtn');
 if(!bar||!trigger||document.getElementById('quizMorePanel'))return;
 const panel=document.createElement('section');
 panel.id='quizMorePanel';panel.hidden=true;panel.setAttribute('aria-label','More options');
 panel.innerHTML='<button data-unit="1">UNIT 01</button><button data-unit="2">UNIT 02</button><button data-unit="3">UNIT 03</button><button data-unit="4">UNIT 04</button><button data-unit="5">UNIT 05</button><button data-unit="6">UNIT 06</button><button data-unit="7">UNIT 07</button><button data-unit="8">UNIT 08</button><button data-unit="9">UNIT 09</button><button data-unit="10">UNIT 10</button><button data-view="currentaffairs" data-term="मध्यप्रदेश">MP Current</button><button data-view="currentaffairs" data-term="राष्ट्रीय">National Current</button><button data-view="generalstudies">Notes</button>';
 bar.insertAdjacentElement('afterend',panel);
 const style=document.createElement('style');style.id='quiz-more-menu-style';
 style.textContent='#quizMorePanel[hidden]{display:none!important}#quizMorePanel{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;margin:8px 8px 10px;padding:9px;background:#0b203d;border:1px solid #cda94f;border-radius:13px;box-shadow:0 8px 24px #06152b35;position:relative;z-index:100}#quizMorePanel button{min-width:0;min-height:39px;border:1px solid #b99443;border-radius:9px;background:linear-gradient(135deg,#1d4773,#102b4b);color:#fff2c6;font-family:inherit;font-size:12px;font-weight:800;line-height:1.2;padding:6px 3px;white-space:normal;touch-action:manipulation}#quizMorePanel button:active{transform:scale(.97)}@media(max-width:480px){#quizMorePanel{gap:5px;padding:7px;margin:6px}#quizMorePanel button{min-height:35px;font-size:10px}}';
 document.head.appendChild(style);
 function close(){panel.hidden=true;trigger.setAttribute('aria-expanded','false');}
 window.toggleQuizMoreMenu=function(){panel.hidden=!panel.hidden;trigger.setAttribute('aria-expanded',String(!panel.hidden));};
 trigger.setAttribute('aria-expanded','false');
 panel.addEventListener('click',function(e){
  const b=e.target.closest('button');if(!b)return;
  e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();
  if(b.dataset.unit){
   close();
   const unitButton=document.getElementById('unit'+Number(b.dataset.unit)+'Btn');
   if(unitButton)unitButton.click();
   return;
  }
  if(b.dataset.view){
   const p=new URLSearchParams({open:b.dataset.view});
   if(b.dataset.term)p.set('term',b.dataset.term);
   close();
   window.location.assign('/?'+p.toString());
  }
 });
 document.addEventListener('click',function(e){if(!panel.hidden&&!panel.contains(e.target)&&e.target!==trigger)close();});
 document.addEventListener('keydown',function(e){if(e.key==='Escape')close();});
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();