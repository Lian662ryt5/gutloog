// Traps Tab/Shift+Tab within a full-screen modal gate (the consent and
// onboarding gates below) so a keyboard user can't tab past the last
// focusable element into the app content still sitting behind the overlay,
// which axe-core's static analysis can't detect on its own (it can't
// simulate a Tab key press) - shared since both gates need the exact same
// behavior.
function trapFocusWithin(container){
  container.addEventListener('keydown', (e)=>{
    if(e.key !== 'Tab') return;
    const focusable = [...container.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter(el => !el.disabled && el.offsetParent !== null);
    if(!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length-1];
    if(e.shiftKey && document.activeElement === first){
      e.preventDefault(); last.focus();
    } else if(!e.shiftKey && document.activeElement === last){
      e.preventDefault(); first.focus();
    }
  });
}

/* ---- Legal consent gate ---- */
const CONSENT_KEY = 'gutlog_consent_v1';
const consentGate = document.getElementById('consentGate');
const consentCheckbox = document.getElementById('consentCheckbox');
const consentContinueBtn = document.getElementById('consentContinueBtn');
if(localStorage.getItem(CONSENT_KEY) === 'true'){
  consentGate.classList.add('hidden');
} else {
  trapFocusWithin(consentGate);
  consentCheckbox.focus();
}
consentCheckbox.addEventListener('change', ()=>{
  consentContinueBtn.disabled = !consentCheckbox.checked;
});
consentContinueBtn.addEventListener('click', ()=>{
  if(!consentCheckbox.checked) return;
  localStorage.setItem(CONSENT_KEY, 'true');
  consentGate.classList.add('hidden');
  if(typeof showOnboardingIfNeeded === 'function') showOnboardingIfNeeded();
});
if('serviceWorker' in navigator){
  window.addEventListener('load', ()=>{
    navigator.serviceWorker.register('sw.js').catch(e=> console.error('service worker registration failed', e));
  });
}

const SUPABASE_URL = 'https://iftxfnhwdyqzllzmjoca.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_Mf-INKOUbWP12FQnW8bQrA_b_zJoZXh';
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

// init() below fires several loaders (loadEntries, loadRestrooms,
// loadProfileTier, loadReminderSettings) without awaiting each other, so on
// a brand-new visitor with no session yet, they'd otherwise all see
// getSession() resolve empty at once and each call signInAnonymously()
// independently - creating multiple distinct anonymous accounts and
// splitting that first load's data across them. Memoizing the in-flight
// promise makes concurrent callers share a single auth resolution.
let ensureAuthPromise = null;
async function ensureAuth(){
  if(ensureAuthPromise) return ensureAuthPromise;
  ensureAuthPromise = (async ()=>{
    const { data: { session }, error: sessionError } = await sb.auth.getSession();
    if(session) return session;
    // An error here means a saved login exists but couldn't be refreshed
    // (typically a bad connection) and is still in storage. Signing in
    // anonymously now would overwrite it with a new, empty account and
    // orphan everything the user has logged - so report "no session" and let
    // the next call retry.
    if(sessionError){ console.error('Could not refresh the saved session', sessionError); return null; }
    const { data, error } = await sb.auth.signInAnonymously();
    if(error){ console.error('Anonymous sign-in failed', error); return null; }
    return data.session;
  })();
  try{
    return await ensureAuthPromise;
  } finally {
    ensureAuthPromise = null;
  }
}

// Without a session, reads come back empty with no error (row-level security
// just hides everything), which would look like "you have no entries". Throws
// a TypeError so isNetworkError() treats it like being offline: loads show as
// failed, and saves go to the offline queue.
async function requireSession(){
  const session = await ensureAuth();
  if(!session) throw new TypeError('No session available');
  return session;
}

// Supabase returns at most 1000 rows per request, silently. Anything that
// needs every matching row has to page. makeQuery must return a fresh,
// consistently ordered query each time.
const FETCH_PAGE_SIZE = 1000;
async function fetchAllRows(makeQuery){
  let all = [];
  for(let from = 0; ; from += FETCH_PAGE_SIZE){
    const { data, error } = await makeQuery().range(from, from + FETCH_PAGE_SIZE - 1);
    if(error) throw error;
    const rows = data || [];
    all = all.concat(rows);
    if(rows.length < FETCH_PAGE_SIZE) return all;
  }
}
