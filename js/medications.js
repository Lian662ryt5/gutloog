/* ---- Medication tracker ----
   A structured medication list (name/dose/times_per_day + a per-dose
   schedule) with a "Take" button that logs a dose and a "last taken X ago"
   line - distinct from the plain free-text "Log medication" note card
   already on the Log tab above this one, which is a quick journal entry
   and stays untouched. Self-contained: own tables (medications,
   medication_doses), no dependency on entries.js.

   A medication's `active` flag soft-hides it from this list on removal
   instead of deleting the row, so medication_doses history (and anything
   that later reports on it) survives. */
document.addEventListener('DOMContentLoaded', ()=>{
  let medications = [];
  let lastDoseByMedId = {};
  let undoableDose = {}; // medication id -> id of the dose just logged here, so a mis-tap can be taken back

  function lastTakenText(iso){
    if(!iso) return 'not taken yet';
    const ms = Date.now() - new Date(iso).getTime();
    if(ms < 0) return 'last taken just now';
    const mins = Math.round(ms/60000);
    if(mins < 1) return 'last taken just now';
    if(mins < 60) return `last taken ${mins} min${mins===1?'':'s'} ago`;
    const hrs = Math.round(mins/60);
    if(hrs < 24) return `last taken ${hrs} hr${hrs===1?'':'s'} ago`;
    const days = Math.round(hrs/24);
    return `last taken ${days} day${days===1?'':'s'} ago`;
  }

  function defaultScheduleForTimesPerDay(n){
    const presets = {
      1: ['09:00'],
      2: ['09:00','21:00'],
      3: ['08:00','14:00','20:00'],
      4: ['08:00','12:00','16:00','20:00'],
    };
    if(presets[n]) return presets[n];
    const startMin = 7*60, endMin = 23*60;
    const step = (endMin-startMin)/n;
    return Array.from({length:n}, (_,i)=>{
      const t = Math.round(startMin + step*i);
      return `${String(Math.floor(t/60)).padStart(2,'0')}:${String(t%60).padStart(2,'0')}`;
    });
  }

  async function loadMedications(){
    const list = document.getElementById('medicationTrackerList');
    if(list) list.innerHTML = '<div class="empty">Loading…</div>';
    try{
      await ensureAuth();
      const { data: { user } } = await sb.auth.getUser();
      if(!user) return;
      const { data, error } = await sb.from('medications').select('*')
        .eq('user_id', user.id).eq('active', true).order('created_at', {ascending:true});
      if(error) throw error;
      medications = data || [];

      const lastDoses = await Promise.all(medications.map(m=>
        sb.from('medication_doses').select('taken_at')
          .eq('user_id', user.id).eq('medication_id', m.id).eq('skipped', false)
          .order('taken_at', {ascending:false}).limit(1).maybeSingle()
      ));
      lastDoseByMedId = {};
      lastDoses.forEach((res,i)=>{
        if(res.error) throw res.error;
        if(res.data) lastDoseByMedId[medications[i].id] = res.data.taken_at;
      });
    }catch(e){
      // Never show "none added" or "not taken yet" for a failed load - that
      // could prompt someone to take a dose twice.
      console.error('load medications failed', e);
      medications = [];
      if(list) list.innerHTML = '<div class="empty">Could not load your medications — check your connection.</div>';
      return;
    }
    renderMedications();
  }

  function renderMedications(){
    const list = document.getElementById('medicationTrackerList');
    if(!list) return;
    if(!medications.length){
      list.innerHTML = '<div class="empty">No medications added yet.</div>';
      return;
    }
    list.innerHTML = medications.map(m=>{
      const scheduleInputs = (m.schedule || []).map((t,i)=>
        `<input type="time" class="med-schedule-time" data-schedulemed="${m.id}" data-idx="${i}" value="${escapeHtml(t)}" aria-label="${escapeHtml(m.name)} reminder time ${i+1}">`
      ).join('');
      return `
        <div class="med-row" data-medid="${m.id}">
          <div class="med-info">
            <div class="med-name">${escapeHtml(m.name)}${m.dose ? ` <span class="med-dose">· ${escapeHtml(m.dose)}</span>` : ''}</div>
            <div class="med-sub">${m.times_per_day}x/day · <span data-lasttaken="${m.id}">${escapeHtml(lastTakenText(lastDoseByMedId[m.id]))}</span>${undoableDose[m.id] ? ` · <button type="button" class="text-link-btn" data-undodose="${m.id}" aria-label="Undo the ${escapeHtml(m.name)} dose just logged">Undo</button>` : ''}</div>
          </div>
          <div class="med-actions">
            <button type="button" class="save-btn med-take-btn" data-take="${m.id}" style="margin-top:0;">Take</button>
            <button type="button" class="del-btn" data-medremove="${m.id}" aria-label="Remove ${escapeHtml(m.name)}">×</button>
          </div>
          <div class="med-schedule-row">${scheduleInputs}</div>
        </div>`;
    }).join('');

    list.querySelectorAll('[data-take]').forEach(btn=>{
      btn.addEventListener('click', ()=> logDose(+btn.dataset.take, btn));
    });
    list.querySelectorAll('[data-undodose]').forEach(btn=>{
      btn.addEventListener('click', ()=> undoDose(+btn.dataset.undodose, btn));
    });
    list.querySelectorAll('[data-medremove]').forEach(btn=>{
      btn.addEventListener('click', ()=> removeMedication(+btn.dataset.medremove));
    });
    list.querySelectorAll('[data-schedulemed]').forEach(inp=>{
      inp.addEventListener('change', ()=> saveSchedule(+inp.dataset.schedulemed));
    });
  }

  async function saveSchedule(medicationId){
    const times = [...document.querySelectorAll(`[data-schedulemed="${medicationId}"]`)].map(i=>i.value);
    if(times.some(t=>!t)) return; // mid-edit or cleared: keep the last saved time
    const med = medications.find(m=>m.id===medicationId);
    try{
      await ensureAuth();
      const { data: { user } } = await sb.auth.getUser();
      if(!user) throw new Error('not signed in');
      const { error } = await sb.from('medications').update({ schedule: times }).eq('id', medicationId).eq('user_id', user.id);
      if(error) throw error;
      if(med) med.schedule = times;
    }catch(e){
      console.error('save medication schedule failed', e);
      renderMedications();
      alert('Could not save that reminder time — check your connection.');
    }
  }

  async function logDose(medicationId, btn){
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = 'Logging…';
    try{
      await ensureAuth();
      const { data: { user } } = await sb.auth.getUser();
      if(!user) throw new Error('not signed in');
      const nowIso = new Date().toISOString();
      const { data, error } = await sb.from('medication_doses').insert({ user_id: user.id, medication_id: medicationId, taken_at: nowIso, skipped: false }).select().single();
      if(error) throw error;
      lastDoseByMedId[medicationId] = nowIso;
      undoableDose[medicationId] = data.id;
      renderMedications();
      showToast('Dose logged.');
    }catch(e){
      console.error('log dose failed', e);
      alert('Could not log dose — check your connection.');
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  async function undoDose(medicationId, btn){
    btn.disabled = true;
    try{
      await ensureAuth();
      const { data: { user } } = await sb.auth.getUser();
      if(!user) throw new Error('not signed in');
      const { error } = await sb.from('medication_doses').delete().eq('id', undoableDose[medicationId]).eq('user_id', user.id);
      if(error) throw error;
      delete undoableDose[medicationId];
      showToast('Dose removed.');
      await loadMedications(); // the previous dose becomes "last taken" again
    }catch(e){
      console.error('undo dose failed', e);
      alert('Could not undo that dose — check your connection.');
      btn.disabled = false;
    }
  }

  async function removeMedication(medicationId){
    const med = medications.find(m=>m.id===medicationId);
    if(!confirm(`Remove ${med ? med.name : 'this medication'}? Past doses stay in your history.`)) return;
    try{
      await ensureAuth();
      const { data: { user } } = await sb.auth.getUser();
      if(!user) throw new Error('not signed in');
      const { error } = await sb.from('medications').update({ active:false }).eq('id', medicationId).eq('user_id', user.id);
      if(error) throw error;
      medications = medications.filter(m=>m.id !== medicationId);
      renderMedications();
    }catch(e){
      console.error('remove medication failed', e);
      alert('Could not remove medication — check your connection.');
    }
  }

  document.getElementById('addMedicationBtn')?.addEventListener('click', async ()=>{
    const nameInput = document.getElementById('medNameInput');
    const doseInput = document.getElementById('medDoseInput');
    const timesSelect = document.getElementById('medTimesPerDaySelect');
    const name = nameInput.value.trim();
    if(!name) return;
    const btn = document.getElementById('addMedicationBtn');
    btn.disabled = true;
    try{
      await ensureAuth();
      const { data: { user } } = await sb.auth.getUser();
      if(!user) throw new Error('not signed in');
      const timesPerDay = +timesSelect.value || 1;
      const { data, error } = await sb.from('medications').insert({
        user_id: user.id, name, dose: doseInput.value.trim() || null,
        times_per_day: timesPerDay, active: true, schedule: defaultScheduleForTimesPerDay(timesPerDay)
      }).select().single();
      if(error) throw error;
      medications.push(data);
      nameInput.value = ''; doseInput.value = '';
      renderMedications();
      showToast(`${name} added.`);
    }catch(e){
      console.error('add medication failed', e);
      alert('Could not add medication — check your connection.');
    }
    btn.disabled = false;
  });

  // Keeps "last taken X ago" fresh. Only the text is touched, so a time
  // input someone is editing or a "Logging…" button isn't rebuilt under them.
  setInterval(()=>{
    document.querySelectorAll('[data-lasttaken]').forEach(el=>{
      el.textContent = lastTakenText(lastDoseByMedId[el.dataset.lasttaken]);
    });
  }, 60000);

  loadMedications();
});
