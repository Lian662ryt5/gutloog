/* ---- Premium insights (Trends tab) ----
   Five summaries worked out on the device from data the user already logs:
   no new tables and nothing extra stored. Free users see what's in it and a
   link to the plans; every feature that was free before this stays free.

   The tier check here is display-only. That's fine: the data is the user's
   own and they can already read all of it. `profiles.tier` itself can only be
   written by the Stripe webhook.

   The wording stays at "what was logged alongside what" on purpose - this is
   a small, self-reported sample and must not read as a diagnosis or as
   advice to drop a food or a medicine. */
(function(){
  const MIN_ENTRIES_PER_PERIOD = 5;
  const MIN_FOOD_LOGS = 5;
  const MIN_DAYS_PER_GROUP = 3;
  const MIN_TIME_ENTRIES = 10;
  const FLARE_WINDOW_MS = 48*3600*1000;
  let latestRequestId = 0;

  const mean = nums => nums.length ? nums.reduce((s,n)=>s+n,0)/nums.length : null;
  const present = (rows, key) => rows.map(r=>r[key]).filter(v=> v !== null && v !== undefined);
  function dayStart(daysAgo){
    const d = new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate()-daysAgo);
    return d;
  }
  const isoDay = ts => localIsoDate(new Date(ts));

  /* 1. Last 30 days against the 30 before. */
  function comparePeriods(stool, checkins){
    const summarise = (fromAgo, toAgo)=>{
      const from = localIsoDate(dayStart(fromAgo)), to = localIsoDate(dayStart(toAgo));
      const inRange = day => day >= from && day <= to;
      const e = stool.filter(x=> inRange(isoDay(x.ts)));
      const c = checkins.filter(x=> inRange(x.checkin_date));
      return {
        count: e.length,
        flagged: e.length ? 100*e.filter(reportIsFlagged).length/e.length : null,
        pain: mean(present(e, 'pain')),
        wellness: mean(present(c, 'wellness')),
        sleep: mean(present(c, 'sleep_hours')),
      };
    };
    const now = summarise(29, 0), before = summarise(59, 30);
    if(now.count < MIN_ENTRIES_PER_PERIOD || before.count < MIN_ENTRIES_PER_PERIOD) return null;
    // [label, key, format, smallest change worth calling a change, higher is better]
    return [
      ['Flagged entries', 'flagged', v=>`${Math.round(v)}%`, 5, false],
      ['Average pain (0–3)', 'pain', v=>v.toFixed(1), 0.2, false],
      ['Average wellness', 'wellness', v=>`${v.toFixed(1)}/10`, 0.3, true],
      ['Average sleep', 'sleep', v=>`${v.toFixed(1)}h`, 0.3, true],
    ].filter(([,key])=> now[key] !== null && before[key] !== null).map(([label, key, fmt, step, higherIsBetter])=>{
      const diff = now[key] - before[key];
      const trend = Math.abs(diff) < step ? 'same' : ((diff > 0) === higherIsBetter ? 'better' : 'worse');
      return { label, now: fmt(now[key]), before: fmt(before[key]), trend };
    });
  }

  /* 2. How often each food was followed by a flagged entry, against the
        user's own rate across all foods - a raw count just ranks whatever is
        eaten most. Logs under 48h old are left out: their window isn't over. */
  function foodPatterns(stool, food){
    const flares = stool.filter(reportIsFlagged).map(e=> new Date(e.ts).getTime());
    const logs = food.filter(f=> (f.foodName||'').trim() && Date.now() - new Date(f.ts).getTime() >= FLARE_WINDOW_MS)
      .map(f=>{
        const t = new Date(f.ts).getTime();
        return { name: f.foodName.trim(), followed: flares.some(x=> x >= t && x <= t + FLARE_WINDOW_MS) };
      });
    const byFood = new Map();
    logs.forEach(l=>{
      const key = l.name.toLowerCase();
      const g = byFood.get(key) || { name: l.name, total: 0, followed: 0 };
      g.total++; if(l.followed) g.followed++;
      byFood.set(key, g);
    });
    const overall = logs.length ? 100*logs.filter(l=>l.followed).length/logs.length : 0;
    const foods = [...byFood.values()].filter(g=> g.total >= MIN_FOOD_LOGS).map(g=>{
      const pct = 100*g.followed/g.total;
      return { ...g, pct, level: pct >= overall + 15 ? 'more' : (pct <= overall - 15 ? 'less' : 'same') };
    }).sort((a,b)=> b.pct - a.pct || b.total - a.total);
    return foods.length >= 2 ? { overall, foods } : null; // one food can't differ from "all foods"
  }

  /* 3. Sleep and stress on days with a flagged entry against days without. */
  function sleepAndStress(stool, checkins){
    const flaggedByDay = new Map();
    stool.forEach(e=>{
      const day = isoDay(e.ts);
      flaggedByDay.set(day, flaggedByDay.get(day) || reportIsFlagged(e));
    });
    const bad = checkins.filter(c=> flaggedByDay.get(c.checkin_date) === true);
    const calm = checkins.filter(c=> flaggedByDay.get(c.checkin_date) === false);
    const rows = [['Sleep','sleep_hours',v=>`${v.toFixed(1)}h`], ['Stress','stress',v=>`${v.toFixed(1)}/10`]]
      .filter(([,key])=> present(bad, key).length >= MIN_DAYS_PER_GROUP && present(calm, key).length >= MIN_DAYS_PER_GROUP)
      .map(([label, key, fmt])=>({ label, flagged: fmt(mean(present(bad, key))), calm: fmt(mean(present(calm, key))) }));
    return rows.length ? rows : null;
  }

  /* 4. When in the day entries happen. */
  function timeOfDay(stool){
    if(stool.length < MIN_TIME_ENTRIES) return null;
    const parts = [['Night','12–6am',0,6], ['Morning','6am–12pm',6,12], ['Afternoon','12–6pm',12,18], ['Evening','6pm–12am',18,24]];
    return parts.map(([label, hours, from, to])=>{
      const e = stool.filter(x=>{ const h = new Date(x.ts).getHours(); return h >= from && h < to; });
      return { label, hours, count: e.length, flagged: e.filter(reportIsFlagged).length, pct: 100*e.length/stool.length };
    });
  }

  /* 5. Tracked doses logged against doses due, over up to 30 full days.
        Today is left out because it isn't over; extra doses don't make up
        for a missed day. */
  function adherence(meds, doses){
    return meds.map(m=>{
      const perDay = m.times_per_day || 1;
      const addedDay = m.created_at ? isoDay(m.created_at) : '';
      let days = 0, taken = 0;
      for(let ago = 30; ago >= 1; ago--){
        const day = localIsoDate(dayStart(ago));
        if(day <= addedDay) continue; // the day it was added was only a part-day
        days++;
        taken += Math.min(perDay, doses.filter(d=> d.medication_id === m.id && isoDay(d.taken_at) === day).length);
      }
      const due = days*perDay;
      return { name: m.name, days, taken, due, pct: due ? Math.round(100*taken/due) : null };
    });
  }

  async function fetchTrackerData(){
    const session = await requireSession();
    const uid = session.user.id;
    const [checkins, medsRes, doses] = await Promise.all([
      window.WellnessReport.getRows(localIsoDate(dayStart(89)), todayIsoDate()),
      sb.from('medications').select('*').eq('user_id', uid).eq('active', true).order('created_at', {ascending:true}),
      fetchAllRows(()=> sb.from('medication_doses').select('*').eq('user_id', uid).eq('skipped', false)
        .gte('taken_at', dayStart(30).toISOString()).order('taken_at', {ascending:false}).order('id')),
    ]);
    if(medsRes.error) throw medsRes.error;
    return { checkins, meds: medsRes.data || [], doses };
  }

  /* ---- Rendering ---- */
  const section = (title, body) => `<section class="pi-section"><h3>${title}</h3>${body}</section>`;
  const note = text => `<div class="pi-note">${text}</div>`;
  const TREND_LABEL = { better:'▲ Better', worse:'▼ Worse', same:'● Same' };
  const LEVEL_LABEL = { more:'More than usual', less:'Less than usual', same:'About usual' };

  function renderInsightsHtml({ checkins, meds, doses }){
    const since = dayStart(89).getTime();
    const recent = trendsStoolEntries.filter(e=> new Date(e.ts).getTime() >= since);

    const periods = comparePeriods(trendsStoolEntries, checkins);
    const foods = foodPatterns(trendsStoolEntries, trendsFoodEntries);
    const habits = sleepAndStress(recent, checkins);
    const times = timeOfDay(recent);
    const taken = adherence(meds, doses);

    return [
      section('Last 30 days vs the 30 before', periods
        ? periods.map(r=>`<div class="pi-row"><span class="pi-label">${r.label}</span><span class="pi-val">${r.before} → <b>${r.now}</b></span><span class="pi-tag ${r.trend}">${TREND_LABEL[r.trend]}</span></div>`).join('')
        : note(`Needs at least ${MIN_ENTRIES_PER_PERIOD} entries in each of the last two 30-day periods.`)),
      section('Food patterns', foods
        ? note(`How often a flagged entry followed within 48 hours. Across all your foods it's ${Math.round(foods.overall)}%.`)
          + foods.foods.slice(0,8).map(f=>`<div class="pi-row"><span class="pi-label">${escapeHtml(f.name)}</span><span class="pi-val"><b>${f.followed} of ${f.total}</b></span><span class="pi-tag ${f.level}">${LEVEL_LABEL[f.level]}</span></div>`).join('')
        : note(`Needs at least two foods logged ${MIN_FOOD_LOGS} or more times each.`)),
      section('Sleep and stress', habits
        ? `<div class="pi-row pi-head"><span class="pi-label"></span><span class="pi-val">Flagged days</span><span class="pi-val">Other days</span></div>`
          + habits.map(r=>`<div class="pi-row"><span class="pi-label">${r.label}</span><span class="pi-val"><b>${r.flagged}</b></span><span class="pi-val"><b>${r.calm}</b></span></div>`).join('')
        : note(`Needs ${MIN_DAYS_PER_GROUP} flagged and ${MIN_DAYS_PER_GROUP} other days with both an entry and a daily check-in.`)),
      section('Time of day', times
        ? times.map(t=>`<div class="pi-time"><div class="pi-row"><span class="pi-label">${t.label} <small>${t.hours}</small></span><span class="pi-val"><b>${t.count}</b>${t.flagged ? ` · ${t.flagged} flagged` : ''}</span></div><div class="pi-bar" aria-hidden="true"><span style="width:${t.pct.toFixed(1)}%"></span></div></div>`).join('')
        : note(`Needs at least ${MIN_TIME_ENTRIES} entries in the last 90 days.`)),
      section('Medication doses logged', !taken.length
        ? note('Add your medications in the Log tab to see this.')
        : taken.map(m=> m.days < 3
          ? `<div class="pi-row"><span class="pi-label">${escapeHtml(m.name)}</span><span class="pi-val">Needs 3 full days</span></div>`
          : `<div class="pi-time"><div class="pi-row"><span class="pi-label">${escapeHtml(m.name)} <small>${m.days} days</small></span><span class="pi-val"><b>${m.taken} of ${m.due}</b> · ${m.pct}%</span></div><div class="pi-bar" aria-hidden="true"><span style="width:${m.pct}%"></span></div></div>`).join('')),
      note('These are patterns in what you logged, not proof of a cause. Talk to your IBD team before changing your diet or medication.'),
    ].join('');
  }

  function renderLocked(el){
    el.innerHTML = `
      <p class="pi-intro">See what your log adds up to:</p>
      <ul class="premium-perks">${PREMIUM_INSIGHT_PERKS.map(p=>`<li>${p}</li>`).join('')}</ul>
      <button type="button" class="save-btn" id="seePremiumBtn">See Premium plans</button>`;
    document.getElementById('seePremiumBtn').addEventListener('click', goToPremium);
  }

  function renderFailed(el, text, retry){
    el.innerHTML = `<div class="empty">${text}<br><button type="button" class="text-link-btn" id="retryPremiumBtn">Try again</button></div>`;
    document.getElementById('retryPremiumBtn').addEventListener('click', retry);
  }

  async function renderPremiumInsights(){
    const el = document.getElementById('premiumInsights');
    if(!el || document.getElementById('page-trends').hidden) return; // only worked out when it's on screen
    const requestId = ++latestRequestId;
    // Never show a paying member the sales pitch because their plan couldn't be checked.
    if(!profileLoaded){
      if(profileLoadFailed) renderFailed(el, 'Could not check your plan — check your connection.', loadProfileTier);
      else el.innerHTML = '<div class="empty">Loading…</div>';
      return;
    }
    if(currentTier === 'free'){ renderLocked(el); return; }
    if(!el.querySelector('.pi-section')) el.innerHTML = '<div class="empty">Loading…</div>';
    try{
      if(trendsLoadFailed) throw new Error('entries not loaded');
      const data = await fetchTrackerData();
      if(requestId === latestRequestId) el.innerHTML = renderInsightsHtml(data);
    }catch(e){
      console.error('load premium insights failed', e);
      if(requestId === latestRequestId) renderFailed(el, 'Could not load your insights — check your connection.', trendsLoadFailed ? loadTrendsData : renderPremiumInsights);
    }
  }

  ['gutlog:trends-loaded', 'gutlog:profile-loaded', 'gutlog:tab', 'gutlog:newday']
    .forEach(name=> document.addEventListener(name, renderPremiumInsights));
})();
