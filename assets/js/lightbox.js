(function(){
  var links=[].slice.call(document.querySelectorAll('a.lb')); if(!links.length) return;
  var d=document.createElement('dialog'); d.className='lbox';
  d.innerHTML='<button class="lb-x" aria-label="बंद करें">×</button><button class="lb-p" aria-label="पिछला">‹</button><figure><img alt=""><figcaption></figcaption></figure><button class="lb-n" aria-label="अगला">›</button>';
  document.body.appendChild(d);
  var img=d.querySelector('img'), cap=d.querySelector('figcaption'), i=0;
  function show(k){ var g=links[k].closest('ul,div'); var set=links.filter(function(a){return a.closest('ul,div')===g;}); i=k; img.src=links[k].href; img.alt=links[k].dataset.cap||''; cap.textContent=links[k].dataset.cap||''; d._set=set; }
  function step(s){ var set=d._set, p=set.indexOf(links[i]); var n=set[(p+s+set.length)%set.length]; show(links.indexOf(n)); }
  links.forEach(function(a,k){ a.addEventListener('click',function(e){ if(!d.showModal) return; e.preventDefault(); show(k); d.showModal(); }); });
  d.querySelector('.lb-x').onclick=function(){d.close();};
  d.querySelector('.lb-p').onclick=function(){step(-1);};
  d.querySelector('.lb-n').onclick=function(){step(1);};
  d.addEventListener('click',function(e){ if(e.target===d) d.close(); });
  d.addEventListener('keydown',function(e){ if(e.key==='ArrowLeft') step(-1); if(e.key==='ArrowRight') step(1); });
  d.addEventListener('close',function(){ img.removeAttribute('src'); });
})();
