/* ---- Profile page ---- */
// Changes only when a new photo is uploaded. Using Date.now() on every render
// re-downloaded the picture each time anything on the page updated.
let avatarVersion = Date.now();
const RING_RADIUS = 52;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

// Shared by currentStreak() below and longestStreak() in achievements.js -
// both take a plain array of stool-entry ts strings (already kind-filtered
// server-side by whoever fetched them), not full entry objects.
function localDaySet(tsList){
  const days = new Set();
  tsList.forEach(ts=>{
    const d = new Date(ts); d.setHours(0,0,0,0);
    days.add(d.getTime());
  });
  return days;
}

// Steps a local-midnight epoch by whole calendar days via setDate(), not by
// adding/subtracting a fixed 86400000ms - a local day isn't always exactly
// 24h. On a DST "spring forward" day it's 23h (82800000ms) and on "fall
// back" it's 25h (90000000ms), so two genuinely-consecutive calendar days
// spanning that transition differ by neither fixed amount. The same
// server-side date-math bug was already found and fixed once this session
// (the send-reminders edge function's localDateStartInstantUTC) - this
// closes the identical gap here, which was undercounting/breaking a user's
// streak on the two DST-transition days every year.
function addLocalDays(epochMs, delta){
  const d = new Date(epochMs);
  d.setDate(d.getDate() + delta);
  return d.getTime();
}

function currentStreak(tsList){
  const days = localDaySet(tsList);
  const today = new Date(); today.setHours(0,0,0,0);
  let cursor = today.getTime();
  if(!days.has(cursor)){
    cursor = addLocalDays(cursor, -1);
    if(!days.has(cursor)) return 0;
  }
  let count = 0;
  while(days.has(cursor)){ count++; cursor = addLocalDays(cursor, -1); }
  return count;
}

function resizeImageToSquareBlob(file, size){
  return new Promise((resolve, reject)=>{
    const img = new Image();
    const reader = new FileReader();
    reader.onload = ev=>{
      img.onload = ()=>{
        const cropSize = Math.min(img.width, img.height);
        const sx = (img.width - cropSize) / 2;
        const sy = (img.height - cropSize) / 2;
        const canvas = document.createElement('canvas');
        canvas.width = size; canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, sx, sy, cropSize, cropSize, 0, 0, size, size);
        canvas.toBlob(blob=>{ blob ? resolve(blob) : reject(new Error('toBlob failed')); }, 'image/jpeg', 0.85);
      };
      img.onerror = () => reject(new Error('image load failed'));
      img.src = ev.target.result;
    };
    reader.onerror = () => reject(new Error('file read failed'));
    reader.readAsDataURL(file);
  });
}

function renderProfile(){
  const page = document.getElementById('page-profile');
  if(!page) return;

  const avatarEl = document.getElementById('profileAvatar');
  if(avatarEl){
    if(currentAvatarUrl){
      avatarEl.innerHTML = `<img src="${escapeHtml(currentAvatarUrl)}?t=${avatarVersion}" alt="" decoding="async">`;
    } else {
      const letter = (currentUsername || 'G').trim().charAt(0).toUpperCase() || 'G';
      avatarEl.innerHTML = `<span>${escapeHtml(letter)}</span>`;
    }
  }

  const nameEl = document.getElementById('profileUsernameDisplay');
  if(nameEl) nameEl.textContent = currentUsername || 'Set a username';

  const accountIdEl = document.getElementById('accountIdValue');
  if(accountIdEl) accountIdEl.textContent = currentUserId || '—';

  const joinEl = document.getElementById('profileJoinDate');
  if(joinEl){
    joinEl.textContent = profileCreatedAt
      ? `Joined ${new Date(profileCreatedAt).toLocaleDateString(undefined,{month:'long', year:'numeric'})}`
      : '';
  }

  const tierBadge = document.getElementById('profileTierBadge');
  if(tierBadge){
    const planName = PLANS.find(p=>p.key===currentTier)?.name;
    tierBadge.textContent = planName || 'Free';
    tierBadge.classList.toggle('free', currentTier === 'free');
  }

  const stats = computeAchievementStats();
  const unlockedCount = ACHIEVEMENTS.filter(a=>a.check(stats)).length;
  const total = ACHIEVEMENTS.length;
  const ringFill = document.getElementById('ringFillCircle');
  const ringText = document.getElementById('ringText');
  const ringHeadline = document.getElementById('progressRingHeadline');
  if(ringFill){
    const frac = total ? unlockedCount/total : 0;
    ringFill.style.strokeDasharray = `${RING_CIRCUMFERENCE}`;
    ringFill.style.strokeDashoffset = `${RING_CIRCUMFERENCE * (1 - frac)}`;
  }
  if(ringText) ringText.textContent = `${unlockedCount}/${total}`;
  if(ringHeadline) ringHeadline.textContent = `${unlockedCount} of ${total} badges earned`;

  const statsGrid = document.getElementById('profileStatsGrid');
  if(statsGrid){
    const items = [
      { n: accountStatsLoaded ? currentStreak(streakTimestamps) : '—', l: 'Day Streak' },
      { n: accountStatsLoaded ? stats.entriesCount : '—', l: 'Total Entries' },
      { n: accountStatsLoaded ? totalFoodCount : '—', l: 'Foods Logged' },
      { n: stats.restroomsOwned, l: 'Restroom Spots' }
    ];
    statsGrid.innerHTML = items.map(i=>`<div class="profile-stat"><div class="ps-n">${i.n}</div><div class="ps-l">${escapeHtml(i.l)}</div></div>`).join('');
  }

  const themeRow = document.getElementById('profileThemeRow');
  if(themeRow){
    const theme = THEMES.find(t=>t.key === activeTheme) || THEMES[0];
    themeRow.innerHTML = `
      <div class="profile-theme-swatch">${theme.swatch.map(c=>`<span style="background:${c}"></span>`).join('')}</div>
      <div class="profile-theme-name">${escapeHtml(theme.name)}</div>
      <button class="loc-btn" type="button" id="changeThemeBtn">Change</button>`;
    const changeBtn = document.getElementById('changeThemeBtn');
    if(changeBtn) changeBtn.addEventListener('click', ()=> switchTab('themes'));
  }
}

function bindProfileEvents(){
  const avatarEditBtn = document.getElementById('avatarEditBtn');
  const avatarInput = document.getElementById('avatarInput');
  const usernameEditBtn = document.getElementById('usernameEditBtn');
  const viewBadgesBtn = document.getElementById('viewBadgesBtn');
  if(!avatarEditBtn || !avatarInput || !usernameEditBtn || !viewBadgesBtn) return;

  avatarEditBtn.addEventListener('click', ()=> avatarInput.click());

  avatarInput.addEventListener('change', async ()=>{
    const file = avatarInput.files[0];
    if(!file) return;
    avatarEditBtn.disabled = true;
    avatarEditBtn.textContent = '…';
    try{
      const blob = await resizeImageToSquareBlob(file, 256);
      await ensureAuth();
      const { data: { user } } = await sb.auth.getUser();
      if(!user) throw new Error('not signed in');
      const path = `${user.id}.jpg`;
      const { error: upErr } = await sb.storage.from('avatars').upload(path, blob, { contentType:'image/jpeg', upsert:true });
      if(upErr) throw upErr;
      const { data: urlData } = sb.storage.from('avatars').getPublicUrl(path);
      currentAvatarUrl = urlData.publicUrl;
      avatarVersion = Date.now();
      const { error: dbErr } = await sb.from('profiles').update({ avatar_url: currentAvatarUrl }).eq('id', user.id);
      if(dbErr) throw dbErr;
      renderProfile();
    }catch(err){
      console.error('avatar upload failed', err);
      alert('Could not update your photo — check your connection.');
    }
    avatarEditBtn.disabled = false;
    avatarEditBtn.textContent = '📷';
    avatarInput.value = '';
  });

  usernameEditBtn.addEventListener('click', ()=>{
    const slot = document.getElementById('usernameEditSlot');
    slot.innerHTML = `<div class="card"><div class="username-edit-row">
      <input type="text" id="usernameInput" maxlength="40" placeholder="Enter a username" aria-label="Username" value="${escapeHtml(currentUsername||'')}">
      <button class="username-save-btn" type="button" id="usernameSaveBtn">Save</button>
      <button class="username-cancel-btn" type="button" id="usernameCancelBtn" aria-label="Cancel editing username">✕</button>
    </div></div>`;
    document.getElementById('usernameInput').focus();
    document.getElementById('usernameCancelBtn').addEventListener('click', ()=>{ slot.innerHTML=''; });
    document.getElementById('usernameSaveBtn').addEventListener('click', async ()=>{
      const val = document.getElementById('usernameInput').value.trim().slice(0,40);
      const saveBtn = document.getElementById('usernameSaveBtn');
      saveBtn.disabled = true; saveBtn.textContent = 'Saving…';
      try{
        await ensureAuth();
        const { data: { user } } = await sb.auth.getUser();
        if(!user) throw new Error('not signed in');
        const { error } = await sb.from('profiles').update({ username: val || null }).eq('id', user.id);
        if(error) throw error;
        currentUsername = val || null;
        slot.innerHTML = '';
        renderProfile();
      }catch(err){
        console.error('save username failed', err);
        alert('Could not save — check your connection.');
        saveBtn.disabled = false; saveBtn.textContent = 'Save';
      }
    });
  });

  viewBadgesBtn.addEventListener('click', ()=> switchTab('achievements'));

  const copyAccountIdBtn = document.getElementById('copyAccountIdBtn');
  if(copyAccountIdBtn){
    copyAccountIdBtn.addEventListener('click', async ()=>{
      if(!currentUserId) return;
      try{
        await navigator.clipboard.writeText(currentUserId);
        copyAccountIdBtn.textContent = 'Copied';
      }catch(e){
        copyAccountIdBtn.textContent = 'Could not copy';
      }
      setTimeout(()=>{ copyAccountIdBtn.textContent = 'Copy'; }, 2000);
    });
  }

  renderDeleteAccountSlot();
}

// Two-step confirm (a plain confirm() felt too light for something this
// irreversible) reusing the existing .consent-panel pattern from the
// restroom-report/location flows, just recolored to the app's brick
// (danger) accent instead of teal.
function renderDeleteAccountSlot(){
  const slot = document.getElementById('deleteAccountSlot');
  if(!slot) return;
  slot.innerHTML = `<button class="loc-btn" type="button" id="deleteAccountBtn" style="border-color:var(--brick);background:var(--brick-soft);color:var(--brick);">Delete my account</button>`;
  document.getElementById('deleteAccountBtn').addEventListener('click', ()=>{
    slot.innerHTML = `
      <div class="consent-panel" style="border-color:var(--brick);background:var(--brick-soft);color:var(--brick);">
        This permanently deletes your account and all your logged entries. Restroom spots you've saved stay visible to others but are no longer tied to your account. This can't be undone.
        <div class="cbtns">
          <button class="allow" type="button" id="confirmDeleteAccountBtn" style="background:var(--brick);">Delete my account</button>
          <button class="cancel" type="button" id="cancelDeleteAccountBtn" style="color:var(--brick);">Cancel</button>
        </div>
      </div>`;
    document.getElementById('cancelDeleteAccountBtn').addEventListener('click', renderDeleteAccountSlot);
    document.getElementById('confirmDeleteAccountBtn').addEventListener('click', async ()=>{
      const btn = document.getElementById('confirmDeleteAccountBtn');
      btn.disabled = true; btn.textContent = 'Deleting…';
      try{
        const { data, error } = await sb.functions.invoke('delete-account', { method: 'POST' });
        if(error) throw error;
        if(data && data.error) throw new Error(data.error);
        await sb.auth.signOut();
        localStorage.clear();
        window.location.reload();
      }catch(e){
        console.error('account deletion failed', e);
        alert(e.message || 'Could not delete your account — check your connection and try again, or contact support.');
        btn.disabled = false; btn.textContent = 'Delete my account';
      }
    });
  });
}

