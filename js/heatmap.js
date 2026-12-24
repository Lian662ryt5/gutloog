/* ---- Trends: monthly severity heatmap ----
   Self-contained - queries its own bounded per-month range (never the
   paginated `entries` array or trends.js's 180-day window), and touches no
   other file. Wrapped in an IIFE so nothing here leaks into the global
   scope this app's other files share.

   Scoring (kept intentionally simple): for each stool entry on a day,
     score = pain (0-3, already how this app scores pain)
            + 1 if Bristol type is 1, 2, 6 or 7 (the two abnormal ends of
              the scale - 3/4/5 are the "normal" middle and add nothing)
            + 2 if tagged blood (the single worst flag)
            + 1 each for urgent / mucus / incomplete
   A day's severity is the MAX score across that day's entries (one bad
   entry makes it a bad day, same "any flagged entry" logic this app
   already uses elsewhere for flagging a day/week). A day with zero stool
   entries is "empty", not "mild" - no data isn't the same as a calm day.
   Buckets: empty (no entries) / mild (score 0-1) / moderate (2-4) / severe (5+). */
(function(){
  const TAG_LABELS = {blood:'Blood', mucus:'Mucus', urgent:'Urgency', incomplete:'Incomplete'};
  const PAIN_LABELS = ['None','Mild','Mod','Severe'];
  const ABNORMAL_BRISTOL_TYPES = [1,2,6,7];

  const today = new Date();
  let viewYear = today.getFullYear();
  let viewMonth = today.getMonth(); // 0-11
  let monthEntries = [];
  let latestRequestId = 0; // drops a slow response for a month already navigated away from

  function dayStoolSeverity(dayEntries){
    if(!dayEntries.length) return null;
    let max = 0;
    dayEntries.forEach(e=>{
      let score = e.pain || 0;
      if(ABNORMAL_BRISTOL_TYPES.includes(e.type)) score += 1;
      if(e.tags.includes('blood')) score += 2;
      if(e.tags.includes('urgent')) score += 1;
      if(e.tags.includes('mucus')) score += 1;
      if(e.tags.includes('incomplete')) score += 1;
      if(score > max) max = score;
    });
    return max;
  }

  function severityBucket(score){
    if(score === null) return 'empty';
    if(score <= 1) return 'mild';
    if(score <= 4) return 'moderate';
    return 'severe';
  }

  function groupByLocalDay(entries){
    const map = {};
    entries.forEach(e=>{
      const d = new Date(e.ts); d.setHours(0,0,0,0);
      const key = d.getTime();
      (map[key] = map[key] || []).push(e);
    });
    return map;
  }

  // Bounded to exactly the visible month, re-run on every nav - never the
  // 180-day trends window or the paginated entries array, which may not
  // cover (or may far exceed) whatever month is on screen.
  async function fetchMonthEntries(year, month){
    const session = await ensureAuth();
    if(!session) throw new Error('not signed in');
    const start = new Date(year, month, 1); start.setHours(0,0,0,0);
    const end = new Date(year, month+1, 1); end.setHours(0,0,0,0);
    const { data, error } = await sb.from('entries').select('*')
      .eq('user_id', session.user.id)
      .eq('kind','stool')
      .gte('ts', start.toISOString())
      .lt('ts', end.toISOString())
      .order('ts', {ascending:true});
    if(error) throw error;
    return (data||[]).map(rowToEntry);
  }

  function renderDetailFor(ts){
    const detail = document.getElementById('heatmapDetail');
    if(!detail) return;
    const dayEntries = groupByLocalDay(monthEntries)[ts] || [];
    const dateLabel = new Date(ts).toLocaleDateString(undefined, {weekday:'long', month:'long', day:'numeric'});
    if(!dayEntries.length){
      detail.innerHTML = `<b>${escapeHtml(dateLabel)}</b><br>No entries logged.`;
    } else {
      const types = dayEntries.map(e=>`Type ${e.type}`).join(', ');
      const pains = dayEntries
        .filter(e=> e.pain!==null && e.pain!==undefined)
        .map(e=> PAIN_LABELS[e.pain]);
      const tagSet = new Set();
      dayEntries.forEach(e=> e.tags.forEach(t=> tagSet.add(TAG_LABELS[t]||t)));
      detail.innerHTML = `
        <b>${escapeHtml(dateLabel)}</b><br>
        ${dayEntries.length} ${dayEntries.length===1?'entry':'entries'} · ${escapeHtml(types)}
        ${pains.length ? `<br>Pain: ${escapeHtml(pains.join(', '))}` : ''}
        ${tagSet.size ? `<br>Tags: ${escapeHtml([...tagSet].join(', '))}` : ''}
      `;
    }
    detail.hidden = false;
  }

  function renderMonthLabel(){
    const label = document.getElementById('heatmapMonthLabel');
    if(label) label.textContent = new Date(viewYear, viewMonth, 1).toLocaleDateString(undefined, {month:'long', year:'numeric'});
  }

  function renderGrid(){
    const grid = document.getElementById('heatmapGrid');
    const detail = document.getElementById('heatmapDetail');
    if(!grid) return;

    if(detail){ detail.hidden = true; detail.innerHTML = ''; }

    const daysInMonth = new Date(viewYear, viewMonth+1, 0).getDate();
    const firstWeekday = new Date(viewYear, viewMonth, 1).getDay(); // 0=Sun..6=Sat
    const leading = (firstWeekday + 6) % 7; // Monday-first offset
    const byDay = groupByLocalDay(monthEntries);

    let html = '';
    for(let i=0;i<leading;i++){
      html += '<div class="hm-cell hm-filler" aria-hidden="true"></div>';
    }
    for(let d=1; d<=daysInMonth; d++){
      const dayDate = new Date(viewYear, viewMonth, d); dayDate.setHours(0,0,0,0);
      const key = dayDate.getTime();
      const dayEntries = byDay[key] || [];
      const bucket = severityBucket(dayStoolSeverity(dayEntries));
      const dateLabel = dayDate.toLocaleDateString(undefined, {weekday:'long', month:'long', day:'numeric'});
      const summary = dayEntries.length
        ? `${dateLabel}: ${bucket}, ${dayEntries.length} ${dayEntries.length===1?'entry':'entries'}`
        : `${dateLabel}: no entries logged`;
      html += `<button type="button" class="hm-cell hm-${bucket}" data-ts="${key}" aria-label="${escapeHtml(summary)}">${d}</button>`;
    }
    grid.innerHTML = html;
    grid.querySelectorAll('.hm-cell:not(.hm-filler)').forEach(btn=>{
      btn.addEventListener('click', ()=>{
        grid.querySelectorAll('.hm-cell.hm-selected').forEach(b=>b.classList.remove('hm-selected'));
        btn.classList.add('hm-selected');
        renderDetailFor(+btn.dataset.ts);
      });
    });
  }

  async function loadMonth(){
    const grid = document.getElementById('heatmapGrid');
    const requestId = ++latestRequestId;
    renderMonthLabel();
    if(grid) grid.innerHTML = '<div class="empty">Loading…</div>';
    try{
      const rows = await fetchMonthEntries(viewYear, viewMonth);
      if(requestId !== latestRequestId) return;
      monthEntries = rows;
      renderGrid();
    }catch(e){
      // Never draw a failed load as a month of "no entries" days.
      console.error('load heatmap month failed', e);
      if(requestId === latestRequestId && grid) grid.innerHTML = '<div class="empty">Could not load this month — check your connection.</div>';
    }
  }

  function changeMonth(delta){
    viewMonth += delta;
    if(viewMonth < 0){ viewMonth = 11; viewYear--; }
    else if(viewMonth > 11){ viewMonth = 0; viewYear++; }
    loadMonth();
  }

  document.getElementById('heatmapPrevBtn')?.addEventListener('click', ()=> changeMonth(-1));
  document.getElementById('heatmapNextBtn')?.addEventListener('click', ()=> changeMonth(1));
  document.getElementById('heatmapTodayBtn')?.addEventListener('click', ()=>{
    const now = new Date();
    viewYear = now.getFullYear();
    viewMonth = now.getMonth();
    loadMonth();
  });

  loadMonth();
  // Saving or deleting an entry reloads the trends data; follow it, so the
  // calendar doesn't keep showing the month as it was when the app opened.
  document.addEventListener('gutlog:trends-loaded', loadMonth);
})();
