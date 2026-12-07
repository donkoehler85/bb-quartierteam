var KONTAKT_EMAIL = "info@quartierteam.de";
(function(){
  var $=function(id){return document.getElementById(id)};
  var q=function(s,c){return Array.prototype.slice.call((c||document).querySelectorAll(s))};
  var bg=document.querySelector(".burger"),nav=$("nav");
  if(bg){bg.addEventListener("click",function(){var o=nav.classList.toggle("open");bg.setAttribute("aria-expanded",o)});q("a",nav).forEach(function(a){a.addEventListener("click",function(){nav.classList.remove("open");bg.setAttribute("aria-expanded","false")})})}
  var ROLE={hv:"Hausverwaltung",weg:"WEG-Eigentümer",mfh:"Vermieter & Investor",qm:"Quartiermeister werden"};
  function setRole(k){var sel=$("f-rolle");if(sel)for(var i=0;i<sel.options.length;i++)if(sel.options[i].text===ROLE[k])sel.selectedIndex=i}
  var tabs=q('[role=tab]'),panels=q('[role=tabpanel]');
  function show(k){tabs.forEach(function(t){t.setAttribute("aria-selected",t.dataset.tab===k)});panels.forEach(function(p){p.hidden=p.id!=="p-"+k});try{history.replaceState(null,"","#"+k)}catch(e){}observe()}
  tabs.forEach(function(t,i){t.addEventListener("click",function(){show(t.dataset.tab)});t.addEventListener("keydown",function(e){var n=e.key==="ArrowRight"?1:e.key==="ArrowLeft"?-1:0;if(n){var x=tabs[(i+n+tabs.length)%tabs.length];x.focus();show(x.dataset.tab)}})});
  var h=location.hash.slice(1);
  if(ROLE[h]){if(tabs.length)show(h);setRole(h)}
  function count(el){var to=parseFloat(el.dataset.count),dec=parseInt(el.dataset.dec||0),t0=null;if(window.matchMedia("(prefers-reduced-motion: reduce)").matches)return;
    function f(ts){if(!t0)t0=ts;var p=Math.min((ts-t0)/1200,1),v=to*(1-Math.pow(1-p,3));el.textContent=v.toFixed(dec).replace(".",",");if(p<1)requestAnimationFrame(f)}requestAnimationFrame(f)}
  var io=null;
  function observe(){if(!("IntersectionObserver" in window)){q(".rv,#calc,#eff").forEach(function(e){e.classList.add("in-view")});return}
    if(!io)io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add("in-view");q("[data-count]",e.target).forEach(count);io.unobserve(e.target)}})},{threshold:.12});
    q(".rv,#calc,#eff").forEach(function(e){if(!e.classList.contains("in-view"))io.observe(e)})}
  observe();
  var form=$("form");if(!form)return;
  form.addEventListener("submit",function(e){e.preventDefault();
    var L=["Anfrage an QuartierTeam","","Ich bin: "+$("f-rolle").value];
    var add=function(k,id){var v=$(id).value.trim();if(v)L.push(k+": "+v)};add("Name","f-name");add("Kontakt","f-kontakt");add("Objekt","f-objekt");
    var m=$("f-msg").value.trim();if(m){L.push("");L.push(m)}var text=L.join("\n");
    $("out-text").value=text;$("mail-addr").textContent=KONTAKT_EMAIL;
    $("mailto").setAttribute("href","mailto:"+KONTAKT_EMAIL+"?subject="+encodeURIComponent("Anfrage QuartierTeam")+"&body="+encodeURIComponent(text));
    $("copy-msg").textContent="";$("out").hidden=false;$("out").scrollIntoView({behavior:"smooth",block:"center"})});
  $("copy").addEventListener("click",function(){var ta=$("out-text");function fb(){ta.focus();ta.select();$("copy-msg").textContent="Text markiert. Bitte mit Strg+C kopieren."}
    try{navigator.clipboard.writeText(ta.value).then(function(){$("copy-msg").textContent="Text kopiert."},fb)}catch(x){fb()}});
})();
