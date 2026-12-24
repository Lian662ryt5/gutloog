/* ---- Tabs ---- */
function switchTab(name){
  document.querySelectorAll('.tabbtn').forEach(b=>{
    const isSel = b.dataset.tab===name;
    b.classList.toggle('active', isSel);
    b.setAttribute('aria-selected', String(isSel));
  });
  document.querySelectorAll('.tabpage').forEach(p=>{
    const isSel = p.id==='page-'+name;
    p.classList.toggle('active', isSel);
    p.hidden = !isSel;
  });
  window.scrollTo(0, 0); // otherwise a tab opens part-way down, wherever the last one was scrolled to
  if(name === 'trends' && localStorage.getItem(VISITED_TRENDS_KEY) !== 'true'){
    localStorage.setItem(VISITED_TRENDS_KEY, 'true');
    renderAchievements();
  }
  if(name === 'achievements'){
    renderAchievements();
  }
  if(name === 'profile'){
    renderProfile();
  }
  document.dispatchEvent(new Event('gutlog:tab'));
  if(name === 'admin' && typeof loadAdminQueue === 'function'){
    loadAdminQueue();
  }
}
document.querySelectorAll('.tabbtn').forEach(btn=>{
  btn.addEventListener('click', ()=>switchTab(btn.dataset.tab));
});
function goToPremium(){
  switchTab('home');
  document.getElementById('pricingCard').scrollIntoView({ block:'start' });
}
// A choice-card's data-focus (e.g. "Log food" -> #foodSection) scrolls to and
// focuses a specific card within the target tab, rather than just landing at
// the top of it - otherwise "Log food" and "Log a visit" are indistinguishable
// once you're on the Log tab, even though the button promised a specific spot.
function goToChoiceCardTarget(card){
  switchTab(card.dataset.goto);
  const focusId = card.dataset.focus;
  if(!focusId) return;
  const target = document.getElementById(focusId);
  if(!target) return;
  target.scrollIntoView({ behavior:'smooth', block:'start' });
  const focusable = target.querySelector('button, input, select, textarea, [tabindex]');
  if(focusable) focusable.focus({ preventScroll:true });
}
document.querySelectorAll('.choice-card').forEach(card=>{
  card.addEventListener('click', ()=>goToChoiceCardTarget(card));
  card.addEventListener('keydown', e=>{
    if(e.key==='Enter' || e.key===' '){ e.preventDefault(); goToChoiceCardTarget(card); }
  });
});

