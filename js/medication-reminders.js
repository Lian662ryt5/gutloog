/* ---- Medication reminders ----
   Independent of js/reminders.js's push-based system (VAPID + service
   worker, fires even with the app closed) - this is a plain page-local
   Notification, driven by a minute tick loop that only runs while Gut Log
   is open in this tab/window. Also independent of js/medications.js's
   in-memory state: queries medications/medication_doses/medication_reminder_log
   directly each check, so it stays correct regardless of what's currently
   rendered (and even if that file's card isn't on screen). */
document.addEventListener('DOMContentLoaded', ()=>{
  const TICK_MS = 60000;
  const DOSE_WINDOW_MS = 60*60000; // a dose within 60 min either side of its slot counts as that slot's dose
  let tickStarted = false;

  function todayLocalDate(){
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }

  function parseHHMM(hhmm){
    const [h,m] = String(hhmm).split(':').map(Number);
    return {h: h||0, m: m||0};
  }

  // Chrome on Android throws on `new Notification()` and only allows
  // notifications shown through a service worker registration.
  async function notify(title, options){
    const reg = ('serviceWorker' in navigator) ? await navigator.serviceWorker.getRegistration() : null;
    if(reg && reg.active) return reg.showNotification(title, options);
    new Notification(title, options);
  }

  async function checkDueReminders(){
    if(!('Notification' in window) || Notification.permission !== 'granted') return;
    try{
      await ensureAuth();
      const { data: { user } } = await sb.auth.getUser();
      if(!user) return;
      const { data: meds, error: medsErr } = await sb.from('medications').select('*')
        .eq('user_id', user.id).eq('active', true);
      if(medsErr) throw medsErr;

      const now = new Date();
      const fireDate = todayLocalDate();

      for(const med of meds){
        for(const fireTime of (med.schedule || [])){
          const { h, m } = parseHHMM(fireTime);
          const scheduled = new Date(now); scheduled.setHours(h, m, 0, 0);
          const dueMs = now - scheduled;
          if(dueMs < 0 || dueMs > DOSE_WINDOW_MS) continue;
          if(med.created_at && new Date(med.created_at) > scheduled) continue; // added after this slot, so it was never due

          const { data: logRow, error: logErr } = await sb.from('medication_reminder_log')
            .select('user_id').eq('user_id', user.id).eq('medication_id', med.id)
            .eq('fire_date', fireDate).eq('fire_time', fireTime).maybeSingle();
          if(logErr) throw logErr;
          if(logRow) continue; // already notified for this exact scheduled slot

          const { data: recentDose, error: doseErr } = await sb.from('medication_doses')
            .select('taken_at').eq('user_id', user.id).eq('medication_id', med.id)
            .eq('skipped', false).gte('taken_at', new Date(scheduled.getTime() - DOSE_WINDOW_MS).toISOString())
            .order('taken_at', {ascending:false}).limit(1).maybeSingle();
          if(doseErr) throw doseErr;
          if(recentDose) continue;

          // Claim the slot before notifying: the unique key makes a second
          // open tab's insert fail, so only one of them shows it.
          const { error: claimErr } = await sb.from('medication_reminder_log').insert({
            user_id: user.id, medication_id: med.id, fire_date: fireDate, fire_time: fireTime,
          });
          if(claimErr){
            if(claimErr.code === '23505') continue;
            throw claimErr;
          }
          await notify('Gut Log — medication due', {
            body: `${med.name}${med.dose ? ` (${med.dose})` : ''} was due at ${fireTime}.`,
            tag: `medication-${med.id}-${fireDate}-${fireTime}`,
            icon: 'icon-192.png',
          });
        }
      }
    }catch(e){ console.error('medication reminder check failed', e); }
  }

  function startTickLoopIfNeeded(){
    if(tickStarted) return;
    if(!('Notification' in window) || Notification.permission !== 'granted') return;
    tickStarted = true;
    checkDueReminders();
    setInterval(checkDueReminders, TICK_MS);
  }

  function renderMedicationReminderStatus(){
    const slot = document.getElementById('medicationReminderStatusSlot');
    const btn = document.getElementById('enableMedicationNotificationsBtn');
    if(!slot || !btn) return;
    if(!('Notification' in window)){
      slot.innerHTML = '<div class="foot-note" style="margin:0;padding:0;text-align:left;">Notifications aren\'t supported in this browser.</div>';
      btn.style.display = 'none';
      return;
    }
    const perm = Notification.permission;
    if(perm === 'denied'){
      slot.innerHTML = '<div class="checkout-banner cancel">Medication notifications are blocked — enable them in your browser\'s site settings.</div>';
      btn.style.display = 'none';
    } else if(perm === 'granted'){
      slot.innerHTML = '<div class="foot-note" style="margin:0;padding:0;text-align:left;">✓ Medication notifications enabled. Only fires while Gut Log is open in this browser.</div>';
      btn.style.display = 'none';
    } else {
      slot.innerHTML = '';
      btn.style.display = '';
    }
  }

  document.getElementById('enableMedicationNotificationsBtn')?.addEventListener('click', async ()=>{
    const btn = document.getElementById('enableMedicationNotificationsBtn');
    btn.disabled = true;
    try{
      await Notification.requestPermission();
      renderMedicationReminderStatus();
      startTickLoopIfNeeded();
    }catch(e){ console.error('enable medication notifications failed', e); }
    btn.disabled = false;
  });

  renderMedicationReminderStatus();
  startTickLoopIfNeeded();
});
