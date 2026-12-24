/* ---- Restroom finder ---- */
let restrooms = [];
let selectedClean = null;
let selectedRestFlags = new Set();
const REST_FLAG_LABELS = {private:'Private/lockable', paper:'Always stocked', code:'Code needed', customers:'Customers only', accessible:'Accessible'};

const RESTROOMS_PAGE_SIZE = 20;
let restroomsOffset = 0;
let restroomsHasMore = true;
let restroomsLoadingMore = false;
let restroomsLoadFailed = false;
let restroomsAreaFilter = '';
let restroomsStarFilter = 0;
let filterDebounceTimer = null;

// Separate from the paginated/filtered `restrooms` list above, since these
// need "all of them" (or a wide, capped view) regardless of what the user
// is currently browsing: the "link this entry to a spot" dropdown, the
// nearby-search haversine sort, and the ownership/total-count stats.
let restroomLinkOptions = [];  // {id, name}, alphabetical, capped
let restroomsOwnedCount = 0;   // true count of spots the current user saved
let totalRestroomsCount = 0;   // true community-wide total

const cleanScale = document.getElementById('cleanScale');
cleanScale.setAttribute('role', 'group');
cleanScale.setAttribute('aria-labelledby', 'cleanScaleLabel');
for(let i=1;i<=5;i++){
  const d = document.createElement('button');
  d.type = 'button';
  d.className = 'cdot';
  d.textContent = '★';
  d.dataset.v = i;
  d.setAttribute('aria-label', `${i} star${i>1?'s':''}`);
  d.setAttribute('aria-pressed', 'false');
  d.addEventListener('click', ()=>{
    selectedClean = i;
    [...cleanScale.children].forEach(c=>{
      const v = +c.dataset.v;
      c.classList.toggle('on', v <= i);
      c.setAttribute('aria-pressed', String(v === i));
    });
  });
  cleanScale.appendChild(d);
}

const restFlagsWrap = document.getElementById('restFlags');
Object.entries(REST_FLAG_LABELS).forEach(([key,label])=>{
  const b = document.createElement('button');
  b.className = 'toggle';
  b.textContent = label;
  b.type = 'button';
  b.setAttribute('aria-pressed', 'false');
  b.addEventListener('click', ()=>{
    if(selectedRestFlags.has(key)){ selectedRestFlags.delete(key); b.classList.remove('on'); }
    else { selectedRestFlags.add(key); b.classList.add('on'); }
    b.setAttribute('aria-pressed', String(selectedRestFlags.has(key)));
  });
  restFlagsWrap.appendChild(b);
});

function haversineKm(lat1, lng1, lat2, lng2){
  const R = 6371;
  const dLat = (lat2-lat1) * Math.PI/180;
  const dLng = (lng2-lng1) * Math.PI/180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

// Safari blocks a tab opened after waiting for the location, with no error -
// the button just looked dead. Offer a link to tap instead.
function openMapsSearch(url){
  if(window.open(url, '_blank')) return;
  document.getElementById('nearbyStatus').insertAdjacentHTML('beforeend',
    ` <a class="maps-fallback" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Open Google Maps</a>`);
}

// Restrooms are a shared, growing table - fetching all of them just to find
// the nearest few would get slower for everyone over time. Bounded to spots
// that actually have coordinates (the only ones relevant here), capped at a
// generous 500 so this stays cheap regardless of total table size.
async function fetchRestroomsWithCoords(){
  try{
    const { data, error } = await sb.from('restrooms').select('id,name,lat,lng').not('lat','is',null).limit(500);
    if(error) throw error;
    return (data||[]).filter(r=>r.lat!=null && r.lng!=null);
  }catch(e){ console.error('fetch nearby-capable restrooms failed', e); return []; }
}

document.getElementById('findNearbyBtn').addEventListener('click', ()=>{
  const btn = document.getElementById('findNearbyBtn');
  const label = document.getElementById('findNearbyLabel');
  const status = document.getElementById('nearbyStatus');
  const nearbyList = document.getElementById('nearbySavedSpots');
  if(!navigator.geolocation){
    status.className = 'err';
    status.textContent = "Your browser doesn't support location — opening a general search instead.";
    openMapsSearch('https://www.google.com/maps/search/public+restroom+near+me');
    return;
  }
  btn.disabled = true;
  status.className = '';
  status.textContent = '';
  label.innerHTML = '<span class="spinner"></span>Finding your location…';
  navigator.geolocation.getCurrentPosition(
    async pos=>{
      const {latitude, longitude} = pos.coords;
      btn.disabled = false;
      label.textContent = 'Open nearby public restrooms in Maps';
      openMapsSearch(`https://www.google.com/maps/search/public+restroom/@${latitude},${longitude},16z`);
      const withCoords = await fetchRestroomsWithCoords();
      if(!withCoords.length){
        nearbyList.innerHTML = '';
        return;
      }
      const sorted = withCoords
        .map(r=>({...r, dist: haversineKm(latitude, longitude, r.lat, r.lng)}))
        .sort((a,b)=>a.dist-b.dist)
        .slice(0,5);
      nearbyList.innerHTML = '<div class="foot-note" style="margin:12px 0 0;padding:0;text-align:left;">Closest saved spots:</div>' +
        sorted.map(r=>{
          const distLabel = r.dist < 1 ? `${Math.round(r.dist*1000)} m` : `${r.dist.toFixed(1)} km`;
          return `<div class="nearby-card"><span class="nname">${escapeHtml(r.name)}</span><span class="ndist">${distLabel}</span></div>`;
        }).join('');
    },
    err=>{
      btn.disabled = false;
      label.textContent = 'Open nearby public restrooms in Maps';
      status.className = 'err';
      status.textContent = err.code === 1
        ? "Location access was denied, so this opens a general nearby search instead. You can allow location in your browser's site settings to get exact results next time."
        : "Couldn't get your exact location — opening a general nearby search instead.";
      openMapsSearch('https://www.google.com/maps/search/public+restroom+near+me');
    },
    { timeout: 8000 }
  );
});

/* ---- Location for saved spot, with consent step ---- */
let attachedCoords = null;
document.getElementById('useLocBtn').addEventListener('click', ()=>{
  const panel = document.getElementById('consentPanel');
  panel.innerHTML = `
    <div class="consent-panel">
      Use your device's current location to fill in this spot's address? Your browser will ask you to approve access, and the coordinates will be saved with this restroom entry — visible to everyone using this app.
      <div class="cbtns">
        <button class="allow" id="consentAllow" type="button">Allow</button>
        <button class="cancel" id="consentCancel" type="button">Cancel</button>
      </div>
    </div>`;
  document.getElementById('consentAllow').addEventListener('click', ()=>{
    panel.innerHTML = '<div class="consent-panel">Getting location…</div>';
    if(!navigator.geolocation){
      panel.innerHTML = '<div class="consent-panel">Location isn\'t available in this browser. You can type the address instead.</div>';
      return;
    }
    navigator.geolocation.getCurrentPosition(
      pos=>{
        attachedCoords = {lat: pos.coords.latitude, lng: pos.coords.longitude};
        panel.innerHTML = '';
        renderLocAttached();
      },
      ()=>{
        panel.innerHTML = '<div class="consent-panel">Couldn\'t get your location. You can type the address instead.</div>';
      }
    );
  });
  document.getElementById('consentCancel').addEventListener('click', ()=>{ panel.innerHTML=''; });
});

function renderLocAttached(){
  const wrap = document.getElementById('locAttached');
  if(!attachedCoords){ wrap.innerHTML=''; return; }
  const url = `https://www.google.com/maps?q=${attachedCoords.lat},${attachedCoords.lng}`;
  wrap.innerHTML = `<div class="loc-attached"><span>📍 Location attached — <a href="${url}" target="_blank">view on map</a></span><button class="del-btn" id="clearLoc" aria-label="Remove attached location">×</button></div>`;
  document.getElementById('clearLoc').addEventListener('click', ()=>{ attachedCoords=null; renderLocAttached(); });
}

/* ---- Photo upload ---- */
let attachedPhoto = null;      // public URL, set after upload on save
let attachedPhotoBlob = null;  // compressed JPEG blob, staged until save
let attachedPhotoPreviewUrl = null;
document.getElementById('photoBtn').addEventListener('click', ()=> document.getElementById('photoInput').click());
document.getElementById('photoInput').addEventListener('change', e=>{
  const file = e.target.files[0];
  if(!file) return;
  const img = new Image();
  const reader = new FileReader();
  reader.onload = ev=>{
    img.onload = ()=>{
      const maxW = 640;
      const scale = Math.min(1, maxW / img.width);
      const canvas = document.createElement('canvas');
      canvas.width = img.width * scale;
      canvas.height = img.height * scale;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(blob=>{
        if(!blob) return;
        attachedPhotoBlob = blob;
        if(attachedPhotoPreviewUrl) URL.revokeObjectURL(attachedPhotoPreviewUrl);
        attachedPhotoPreviewUrl = URL.createObjectURL(blob);
        const preview = document.getElementById('photoPreview');
        preview.src = attachedPhotoPreviewUrl;
        preview.style.display = 'block';
      }, 'image/jpeg', 0.7);
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
});

async function uploadRestroomPhoto(blob){
  const path = `${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`;
  const { error: uploadError } = await sb.storage.from('restroom-photos').upload(path, blob, { contentType: 'image/jpeg' });
  if(uploadError) throw uploadError;
  const { data } = sb.storage.from('restroom-photos').getPublicUrl(path);
  return data.publicUrl;
}

function rowToRestroom(r){
  return {
    id: r.id, name: r.name, loc: r.loc, userId: r.user_id,
    coords: (r.lat!=null && r.lng!=null) ? {lat:r.lat, lng:r.lng} : null,
    photo: r.photo, clean: r.clean, flags: r.flags || [],
    note: r.note, reportCount: r.report_count || 0, hidden: !!r.hidden
  };
}

const REPORT_REASON_LABELS = {
  closed: 'Closed / no longer exists',
  incorrect_info: 'Incorrect information',
  inappropriate: 'Inappropriate content',
  spam: 'Spam',
  other: 'Other'
};

// PostgREST's .or() filter string uses , ( ) as syntax - strip them from
// user-typed search text so a stray character can't break the filter
// expression. Not a security boundary (still parameterized under the
// hood), just keeps the search predictable.
function sanitizeIlikeTerm(s){
  return s.replace(/[,()%]/g, ' ').trim();
}

async function loadRestrooms(){
  await ensureAuth();
  restrooms = [];
  restroomsOffset = 0;
  restroomsHasMore = true;
  await Promise.all([loadMoreRestrooms(), loadRestroomLinkOptions(), loadRestroomCounts()]);
}

async function loadMoreRestrooms(){
  if(restroomsLoadingMore || !restroomsHasMore) return;
  restroomsLoadingMore = true;
  const btn = document.getElementById('loadMoreRestroomsBtn');
  if(btn){ btn.disabled = true; btn.textContent = 'Loading…'; }
  try{
    let query = sb.from('restrooms').select('*')
      .order('clean', {ascending:false, nullsFirst:false})
      .order('id', {ascending:false})
      .range(restroomsOffset, restroomsOffset + RESTROOMS_PAGE_SIZE - 1);
    if(restroomsAreaFilter) query = query.or(`name.ilike.%${restroomsAreaFilter}%,loc.ilike.%${restroomsAreaFilter}%`);
    if(restroomsStarFilter) query = query.gte('clean', restroomsStarFilter);
    const { data, error } = await query;
    if(error) throw error;
    const rows = (data||[]).map(rowToRestroom);
    restrooms = restrooms.concat(rows);
    restroomsOffset += rows.length;
    restroomsHasMore = rows.length === RESTROOMS_PAGE_SIZE;
    restroomsLoadFailed = false;
  }catch(e){
    console.error('load restrooms failed', e);
    if(restroomsOffset) alert('Could not load more spots — check your connection.');
    else restroomsLoadFailed = true;
  } finally {
    restroomsLoadingMore = false;
  }
  renderRestrooms();
}

async function applyRestroomFilters(){
  restroomsAreaFilter = sanitizeIlikeTerm((document.getElementById('filterArea')?.value || '').toLowerCase());
  restroomsStarFilter = +(document.getElementById('filterStars')?.value || 0);
  restrooms = [];
  restroomsOffset = 0;
  restroomsHasMore = true;
  await loadMoreRestrooms();
}

// Alphabetical, id+name only, capped - for the "link this entry to a spot"
// dropdown in the Log tab, which needs a broad selection regardless of
// whatever filter/page the browsable list above is currently showing.
async function loadRestroomLinkOptions(){
  try{
    const { data, error } = await sb.from('restrooms').select('id, name').order('name').limit(500);
    if(error) throw error;
    restroomLinkOptions = data || [];
  }catch(e){ console.error('load restroom link options failed', e); restroomLinkOptions = []; }
  populateRestLinkSelect();
}

async function loadRestroomCounts(){
  await ensureAuth();
  try{
    const { data: { user } } = await sb.auth.getUser();
    const [totalRes, ownedRes] = await Promise.all([
      sb.from('restrooms').select('id', { count:'exact', head:true }),
      user
        ? sb.from('restrooms').select('id', { count:'exact', head:true }).eq('user_id', user.id)
        : Promise.resolve({ count: 0, error: null }),
    ]);
    if(totalRes.error) throw totalRes.error;
    if(ownedRes.error) throw ownedRes.error;
    totalRestroomsCount = totalRes.count || 0;
    restroomsOwnedCount = ownedRes.count || 0;
  }catch(e){ console.error('load restroom counts failed', e); }
  renderAchievements();
  if(typeof renderDashboard === 'function') renderDashboard();
}

document.getElementById('saveRestBtn').addEventListener('click', async ()=>{
  const name = document.getElementById('restName').value.trim();
  if(!name){ alert('Give it a name so you can find it again.'); return; }
  const restBtn = document.getElementById('saveRestBtn');
  restBtn.disabled = true;
  restBtn.textContent = attachedPhotoBlob ? 'Uploading photo…' : 'Saving…';
  try{
    if(attachedPhotoBlob){
      attachedPhoto = await uploadRestroomPhoto(attachedPhotoBlob);
    }
    restBtn.textContent = 'Saving…';
    const row = {
      name,
      loc: document.getElementById('restLoc').value.trim(),
      lat: attachedCoords ? attachedCoords.lat : null,
      lng: attachedCoords ? attachedCoords.lng : null,
      photo: attachedPhoto,
      clean: selectedClean,
      flags: [...selectedRestFlags],
      note: document.getElementById('restNote').value.trim()
    };
    const { data, error } = await sb.from('restrooms').insert(row).select().single();
    if(error) throw error;
    const saved = rowToRestroom(data);
    // If a filter is active and the new spot wouldn't match it, the user
    // would save a spot and then not see it - reset the filter instead so
    // it's always visible right after saving (same pattern as entries).
    const matchesFilter = (!restroomsAreaFilter || (saved.name+' '+(saved.loc||'')).toLowerCase().includes(restroomsAreaFilter))
      && (saved.clean||0) >= restroomsStarFilter;
    if(!matchesFilter){
      restroomsAreaFilter = ''; restroomsStarFilter = 0;
      const filterAreaEl = document.getElementById('filterArea');
      const filterStarsEl = document.getElementById('filterStars');
      if(filterAreaEl) filterAreaEl.value = '';
      if(filterStarsEl) filterStarsEl.value = '0';
    }
    restrooms.unshift(saved);
    loadRestroomLinkOptions();
    loadRestroomCounts();
  }catch(e){
    console.error('SAVE RESTROOM ERROR:', e);
    alert(
      `Could not save restroom.\n\n${e?.message || e?.details || JSON.stringify(e)}`
    );
    restBtn.disabled = false;
    restBtn.textContent = 'Save restroom';
    return;
  }
  document.getElementById('restName').value = '';
  document.getElementById('restLoc').value = '';
  document.getElementById('restNote').value = '';
  selectedClean = null; selectedRestFlags = new Set();
  attachedCoords = null; attachedPhoto = null;
  if(attachedPhotoPreviewUrl){ URL.revokeObjectURL(attachedPhotoPreviewUrl); attachedPhotoPreviewUrl = null; }
  attachedPhotoBlob = null;
  renderLocAttached();
  document.getElementById('photoPreview').style.display = 'none';
  document.getElementById('photoInput').value = '';
  [...cleanScale.children].forEach(c=>{ c.classList.remove('on'); c.setAttribute('aria-pressed', 'false'); });
  restFlagsWrap.querySelectorAll('.toggle').forEach(b=>{ b.classList.remove('on'); b.setAttribute('aria-pressed', 'false'); });
  restBtn.disabled = false;
  restBtn.textContent = 'Save restroom';
  renderRestrooms();
});

function populateRestLinkSelect(){
  const sel = document.getElementById('restLinkSelect');
  if(!sel) return;
  const current = sel.value;
  sel.innerHTML = '<option value="">Not linked to a saved spot</option>' +
    restroomLinkOptions.map(r=>`<option value="${r.id}">${escapeHtml(r.name)}</option>`).join('');
  sel.value = current;
}

function renderRestrooms(){
  renderAchievements();
  renderProfile();
  const list = document.getElementById('restList');
  if(!restrooms.length && restroomsLoadFailed){
    list.innerHTML = '<div class="empty">Could not load saved spots — check your connection.<br><button type="button" class="text-link-btn" id="retryRestroomsBtn">Try again</button></div>';
    document.getElementById('retryRestroomsBtn').addEventListener('click', loadRestrooms);
    return;
  }
  if(!restrooms.length){
    const filtered = restroomsAreaFilter || restroomsStarFilter;
    list.innerHTML = filtered
      ? '<div class="empty">No spots match that filter.<br><button type="button" class="text-link-btn" id="emptyClearFilterBtn">Clear filter</button></div>'
      : '<div class="empty">No spots saved yet.<br><button type="button" class="text-link-btn" id="emptyAddSpotBtn">Save your first spot</button></div>';
    if(filtered){
      document.getElementById('emptyClearFilterBtn').addEventListener('click', ()=>{
        document.getElementById('filterArea').value = '';
        document.getElementById('filterStars').value = '0';
        applyRestroomFilters();
      });
    } else {
      document.getElementById('emptyAddSpotBtn').addEventListener('click', ()=>{
        const nameInput = document.getElementById('restName');
        nameInput.scrollIntoView({ behavior:'smooth', block:'center' });
        nameInput.focus();
      });
    }
    return;
  }
  let html = restrooms.map(r=>{
    const stars = '★'.repeat(r.clean||0) + '☆'.repeat(5-(r.clean||0));
    const isOwnSpot = currentUserId && r.userId === currentUserId;
    // Mirrors the "Owners or admins can delete restrooms" RLS policy
    // exactly (auth.uid() = user_id OR is_admin()) - showing this button to
    // anyone else would let them "delete" a spot they can't actually
    // delete: RLS silently no-ops the request (no error), but the client
    // would still optimistically drop it from the local list, making it
    // look deleted until the next reload brings it back.
    const canDelete = isOwnSpot || currentIsAdmin;
    const tags = r.flags.map(f=>`<span class="tag">${REST_FLAG_LABELS[f]||f}</span>`).join('') +
      (r.hidden ? `<span class="tag pending">🔎 ${isOwnSpot ? 'Pending review — only you can see this' : 'Pending review (hidden from public)'}</span>` : '');
    const photo = r.photo ? `<img class="rphoto" src="${escapeHtml(r.photo)}" alt="Photo of ${escapeHtml(r.name)}" loading="lazy" decoding="async">` : '';
    const mapLink = r.coords ? ` · <a href="https://www.google.com/maps?q=${r.coords.lat},${r.coords.lng}" target="_blank">map</a>` : '';
    return `<div class="rest-card">
      ${photo}
      <div class="rhead">
        <div><div class="rname">${escapeHtml(r.name)}</div><div class="rloc">${escapeHtml(r.loc||'')}${mapLink}</div></div>
        <div>
          <div class="rstars" style="color:var(--ochre);">${stars}</div>
          ${canDelete ? `<button class="del-btn" data-rid="${r.id}" aria-label="Delete spot">×</button>` : ''}
        </div>
      </div>
      ${r.note ? `<div class="rnote">${escapeHtml(r.note)}</div>` : ''}
      <div class="rtags">${tags}</div>
      ${isOwnSpot ? '' : `<div class="rfoot"><button class="report-btn" data-report="${r.id}">Report incorrect info</button></div>
      <div class="rest-report-panel" id="reportPanel-${r.id}"></div>`}
    </div>`;
  }).join('');
  if(restroomsHasMore){
    html += `<button class="loc-btn" type="button" id="loadMoreRestroomsBtn" style="width:100%;margin-top:10px;">Load more</button>`;
  } else if(restrooms.length >= RESTROOMS_PAGE_SIZE){
    html += `<div class="foot-note" style="margin-top:10px;padding:0;">That's everything${(restroomsAreaFilter||restroomsStarFilter) ? ' matching this filter' : ''}.</div>`;
  }
  list.innerHTML = html;
  const loadMoreBtn = document.getElementById('loadMoreRestroomsBtn');
  if(loadMoreBtn) loadMoreBtn.addEventListener('click', loadMoreRestrooms);
  list.querySelectorAll('.del-btn').forEach(b=>{
    b.addEventListener('click', async ()=>{
      if(!confirm('Delete this saved spot? This removes it for everyone and can\'t be undone.')) return;
      const id = +b.dataset.rid;
      b.disabled = true;
      try{
        const { error } = await sb.from('restrooms').delete().eq('id', id);
        if(error) throw error;
      }catch(e){
        console.error('delete failed', e);
        alert('Could not delete — check your connection and try again.');
        b.disabled = false;
        return;
      }
      restrooms = restrooms.filter(r=>r.id !== id);
      renderRestrooms();
      loadRestroomLinkOptions();
      loadRestroomCounts();
    });
  });
  list.querySelectorAll('[data-report]').forEach(b=>{
    b.addEventListener('click', ()=> toggleReportPanel(+b.dataset.report, b));
  });
}

function toggleReportPanel(id, reportBtn){
  const panel = document.getElementById(`reportPanel-${id}`);
  if(!panel) return;
  if(panel.innerHTML){ panel.innerHTML = ''; return; }
  panel.innerHTML = `
    <div class="consent-panel">
      Why are you reporting this spot? Three separate reports send it for review and hide it from the public list until an admin checks it.
      <select id="reportReason-${id}" aria-label="Report reason" style="width:100%;margin-top:8px;border:1.5px solid var(--line);border-radius:8px;padding:8px;font-size:13px;font-family:inherit;">
        ${Object.entries(REPORT_REASON_LABELS).map(([k,l])=>`<option value="${k}">${escapeHtml(l)}</option>`).join('')}
      </select>
      <div class="cbtns">
        <button class="allow" type="button" id="reportSubmit-${id}">Submit report</button>
        <button class="cancel" type="button" id="reportCancel-${id}">Cancel</button>
      </div>
    </div>`;
  document.getElementById(`reportCancel-${id}`).addEventListener('click', ()=>{ panel.innerHTML = ''; });
  document.getElementById(`reportSubmit-${id}`).addEventListener('click', async ()=>{
    const reason = document.getElementById(`reportReason-${id}`).value;
    const submitBtn = document.getElementById(`reportSubmit-${id}`);
    submitBtn.disabled = true;
    submitBtn.textContent = 'Submitting…';
    try{
      await ensureAuth();
      const { error } = await sb.from('restroom_reports').insert({ restroom_id: id, reason });
      if(error){
        if(error.code === '23505'){
          panel.innerHTML = '<div class="consent-panel">You\'ve already reported this spot — thanks, it\'s on file.</div>';
        } else throw error;
      } else {
        panel.innerHTML = '<div class="consent-panel">Reported — thanks for flagging it.</div>';
      }
      reportBtn.disabled = true;
      reportBtn.textContent = 'Reported';
    }catch(e){
      console.error('report failed', e);
      panel.innerHTML = '<div class="consent-panel">Could not submit — check your connection and try again.</div>';
    }
  });
}

document.getElementById('filterArea').addEventListener('input', ()=>{
  clearTimeout(filterDebounceTimer);
  filterDebounceTimer = setTimeout(applyRestroomFilters, 400);
});
document.getElementById('filterStars').addEventListener('change', applyRestroomFilters);
