/* ---- Daily wellness check-in + Trends wellness chart ----
   One row per user per local calendar day in daily_checkins (unique
   user_id+checkin_date, upserted on save): wellness/stress (0-10) plus
   optional sleep hours, weight, and temperature. Self-contained, own
   table, no dependency on entries.js's `entries` array.

   The Trends chart below shares this file (same table, same query shape)
   and syncs to the existing 14/30/90-day buttons by attaching its own
   click listener to those same buttons - js/trends.js is never touched,
   its own listener on those buttons keeps working exactly as before. */
document.addEventListener('DOMContentLoaded', ()=>{
  function localIsoDate(d){
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }
  function todayLocalDate(){ return localIsoDate(new Date()); }

  /* ---- Check-in card (Home tab) ---- */
  function bindSliderDisplay(sliderId, outId){
    const slider = document.getElementById(sliderId);
    const out = document.getElementById(outId);
    if(!slider || !out) return;
    slider.addEventListener('input', ()=>{ out.textContent = slider.value; });
  }
  bindSliderDisplay('wellnessSlider', 'wellnessSliderVal');
  bindSliderDisplay('stressSlider', 'stressSliderVal');

  const CHECKIN_FIELDS = ['wellnessSlider','stressSlider','sleepHoursInput','weightKgInput','tempCInput'];
  const touchedFields = new Set();  // edited since the last load/save, so never overwritten by one
  let checkinLoadedFor = null;      // the date whose saved row (or lack of one) the form reflects
  CHECKIN_FIELDS.forEach(id=> document.getElementById(id)?.addEventListener('input', ()=> touchedFields.add(id)));

  function setField(id, value){
    if(touchedFields.has(id)) return;
    const el = document.getElementById(id);
    if(!el) return;
    el.value = value;
    const out = document.getElementById(id + 'Val');
    if(out) out.textContent = el.value;
  }

  function applyCheckinToForm(row){
    setField('wellnessSlider', row ? row.wellness : 5);
    setField('stressSlider', row ? row.stress : 5);
    setField('sleepHoursInput', row?.sleep_hours ?? '');
    setField('weightKgInput', row?.weight_kg ?? '');
    setField('tempCInput', row?.temp_c ?? '');
    const btn = document.getElementById('saveCheckinBtn');
    if(btn) btn.textContent = row ? 'Update check-in' : 'Save check-in';
  }

  async function loadTodayCheckin(){
    const today = todayLocalDate();
    await ensureAuth();
    const { data: { user } } = await sb.auth.getUser();
    if(!user) throw new Error('not signed in');
    const { data, error } = await sb.from('daily_checkins').select('*')
      .eq('user_id', user.id).eq('checkin_date', today).maybeSingle();
    if(error) throw error;
    applyCheckinToForm(data);
    checkinLoadedFor = today;
  }

  document.getElementById('saveCheckinBtn')?.addEventListener('click', async ()=>{
    const btn = document.getElementById('saveCheckinBtn');
    const statusEl = document.getElementById('checkinStatus');
    const numericInputs = ['sleepHoursInput','weightKgInput','tempCInput'].map(id=>document.getElementById(id));
    if(!numericInputs.every(i=>i.reportValidity())) return;
    btn.disabled = true;
    const originalLabel = btn.textContent;
    btn.textContent = 'Saving…';
    statusEl.className = 'report-status';
    statusEl.textContent = '';
    try{
      // Saving replaces the whole day, so make sure the form shows what's
      // already saved for today first - otherwise a failed or slow load let
      // this blank out sleep/weight/temperature entered earlier.
      const today = todayLocalDate();
      if(checkinLoadedFor !== today) await loadTodayCheckin();
      const numberOrNull = id => { const v = document.getElementById(id).value; return v === '' ? null : +v; };
      const row = {
        checkin_date: today,
        wellness: +document.getElementById('wellnessSlider').value,
        stress: +document.getElementById('stressSlider').value,
        sleep_hours: numberOrNull('sleepHoursInput'),
        weight_kg: numberOrNull('weightKgInput'),
        temp_c: numberOrNull('tempCInput'),
        updated_at: new Date().toISOString(),
      };
      const { data: { user } } = await sb.auth.getUser();
      if(!user) throw new Error('not signed in');
      const { error } = await sb.from('daily_checkins')
        .upsert({ user_id: user.id, ...row }, { onConflict: 'user_id,checkin_date' });
      if(error) throw error;
      statusEl.className = 'report-status ok';
      statusEl.textContent = 'Check-in saved.';
      touchedFields.clear();
      btn.textContent = 'Update check-in';
      loadAndRenderWellnessTrend(); // today's save can affect the chart if it's within the visible range
    }catch(e){
      console.error('save check-in failed', e);
      statusEl.className = 'report-status err';
      statusEl.textContent = 'Could not save — check your connection.';
      btn.textContent = originalLabel;
    }
    btn.disabled = false;
  });

  const refreshCheckin = ()=> loadTodayCheckin().catch(e=> console.error('load today check-in failed', e));
  refreshCheckin();
  document.addEventListener('gutlog:newday', ()=>{
    document.getElementById('checkinStatus').textContent = '';
    applyCheckinToForm(null); // yesterday's numbers aren't today's
    refreshCheckin();
    loadAndRenderWellnessTrend();
  });

  /* ---- Wellness chart (Trends tab) ---- */
  let wellnessTrendRange = 14;
  let latestRequestId = 0; // drops a slow response for a range the user has since switched away from

  // Throws on failure so callers can tell "couldn't load" from "nothing logged".
  async function fetchCheckins(fromDate, toDate){
    await ensureAuth();
    const { data: { user } } = await sb.auth.getUser();
    if(!user) throw new Error('not signed in');
    const { data, error } = await sb.from('daily_checkins').select('*')
      .eq('user_id', user.id)
      .gte('checkin_date', fromDate).lte('checkin_date', toDate)
      .order('checkin_date', {ascending:true});
    if(error) throw error;
    return data || [];
  }

  function buildDayRange(days){
    const arr = [];
    for(let i=days-1;i>=0;i--){
      const d = new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate()-i);
      arr.push(d);
    }
    return arr;
  }

  // Builds one polyline-points string per contiguous run of logged days,
  // rather than one line across the whole range - a straight segment
  // between two check-ins that are days apart would otherwise imply data
  // for the days silently skipped in between.
  function segmentsFor(rows, days, key){
    const byDate = {};
    rows.forEach(r=>{ byDate[r.checkin_date] = r; });
    const dayDates = buildDayRange(days);
    const stepX = dayDates.length > 1 ? 100/(dayDates.length-1) : 0;
    const yFor = v => 100 - (v/10)*100;
    const segments = [];
    let current = [];
    dayDates.forEach((d,i)=>{
      const row = byDate[localIsoDate(d)];
      const v = row ? row[key] : null;
      if(v !== null && v !== undefined){
        current.push(`${(i*stepX).toFixed(2)},${yFor(v).toFixed(2)}`);
      } else if(current.length){
        segments.push(current);
        current = [];
      }
    });
    if(current.length) segments.push(current);
    return segments;
  }

  function summarize(rows){
    const avg = (key) => {
      const vals = rows.map(r=>r[key]).filter(v=>v!==null && v!==undefined);
      return vals.length ? (vals.reduce((s,v)=>s+v,0)/vals.length) : null;
    };
    return { count: rows.length, avgWellness: avg('wellness'), avgStress: avg('stress'), avgSleep: avg('sleep_hours') };
  }

  function renderWellnessSummary(rows){
    const el = document.getElementById('wellnessSummaryRow');
    if(!el) return;
    if(!rows.length){ el.innerHTML = ''; return; }
    const { avgWellness, avgStress, avgSleep } = summarize(rows);
    el.innerHTML = `
      <div class="ws-tile"><div class="ws-n">${avgWellness!==null ? avgWellness.toFixed(1) : '—'}</div><div class="ws-label">Avg wellness</div></div>
      <div class="ws-tile"><div class="ws-n">${avgStress!==null ? avgStress.toFixed(1) : '—'}</div><div class="ws-label">Avg stress</div></div>
      <div class="ws-tile"><div class="ws-n">${avgSleep!==null ? avgSleep.toFixed(1)+'h' : '—'}</div><div class="ws-label">Avg sleep</div></div>
      <div class="ws-tile"><div class="ws-n">${rows.length}</div><div class="ws-label">Check-ins</div></div>
    `;
  }

  function renderWellnessChart(rows, days){
    const el = document.getElementById('wellnessChart');
    if(!el) return;
    if(!rows.length){
      el.innerHTML = '<div class="empty">Log a daily check-in to start seeing your wellness trend here.</div>';
      renderWellnessSummary([]);
      return;
    }
    const wellnessSegments = segmentsFor(rows, days, 'wellness');
    const stressSegments = segmentsFor(rows, days, 'stress');
    // A lone day has no line to draw, so it becomes a round-capped dot.
    const line = (seg, color, dash) => seg.length === 1
      ? `<polyline points="${seg[0]} ${seg[0]}" fill="none" stroke="${color}" stroke-width="7" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`
      : `<polyline points="${seg.join(' ')}" fill="none" stroke="${color}" stroke-width="2" ${dash ? 'stroke-dasharray="4 3"' : ''} vector-effect="non-scaling-stroke"/>`;
    const wellnessPaths = wellnessSegments.map(seg=>line(seg, 'var(--teal)', false)).join('');
    const stressPaths = stressSegments.map(seg=>line(seg, 'var(--ochre)', true)).join('');
    const range = buildDayRange(days);
    const shortDate = d => d.toLocaleDateString(undefined,{month:'numeric',day:'numeric'});
    el.innerHTML = `
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" class="wellness-chart-svg" role="img" aria-label="Wellness (solid) and stress (dashed), last ${days} days">
        <line x1="0" y1="50" x2="100" y2="50" class="wellness-chart-gridline" vector-effect="non-scaling-stroke"/>
        ${wellnessPaths}
        ${stressPaths}
      </svg>
      <div class="wellness-chart-axis"><span>${shortDate(range[0])}</span><span>Scale 0–10</span><span>${shortDate(range[range.length-1])}</span></div>
      <div class="wellness-chart-legend">
        <span class="tl-item"><span class="tl-swatch" style="background:var(--teal);" aria-hidden="true"></span>Wellness</span>
        <span class="tl-item"><span class="wellness-dash-swatch" aria-hidden="true"></span>Stress</span>
      </div>
    `;
    renderWellnessSummary(rows);
  }

  async function loadAndRenderWellnessTrend(){
    const el = document.getElementById('wellnessChart');
    if(el) el.innerHTML = '<div class="empty">Loading…</div>';
    const days = wellnessTrendRange;
    const requestId = ++latestRequestId;
    try{
      const rows = await fetchCheckins(localIsoDate(buildDayRange(days)[0]), todayLocalDate());
      if(requestId === latestRequestId) renderWellnessChart(rows, days);
    }catch(e){
      console.error('load wellness trend failed', e);
      if(requestId !== latestRequestId) return;
      if(el) el.innerHTML = '<div class="empty">Could not load your check-ins — check your connection.</div>';
      renderWellnessSummary([]);
    }
  }

  document.querySelectorAll('.trend-tabs button').forEach(btn=>{
    btn.addEventListener('click', ()=>{
      wellnessTrendRange = +btn.dataset.range;
      loadAndRenderWellnessTrend();
    });
  });

  loadAndRenderWellnessTrend();

  /* ---- Doctor PDF report hook (js/report.js calls these) ---- */
  window.WellnessReport = {
    getRows(fromIso, toIso){ return fetchCheckins(String(fromIso).slice(0,10), String(toIso).slice(0,10)); },
    summarize,
    toLines(rows){
      return rows.map(r=>({
        date: new Date(r.checkin_date+'T00:00:00').toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'}),
        wellness: String(r.wellness),
        stress: String(r.stress),
        sleep: (r.sleep_hours!==null && r.sleep_hours!==undefined) ? `${r.sleep_hours}h` : '—',
        weight: (r.weight_kg!==null && r.weight_kg!==undefined) ? `${r.weight_kg} kg` : '—',
        temp: (r.temp_c!==null && r.temp_c!==undefined) ? `${r.temp_c}°C` : '—',
      }));
    }
  };
});
