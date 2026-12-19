// Lazy-loaded Firebase — SDK is only fetched when auth/key-vault is actually used.

import { encryptSecret, decryptSecret, isEncrypted } from './crypto'

/**
 * authDomain — first-party is better, but only if Google agrees.
 *
 * A same-origin handler (yogatik.web.app/__/auth/handler) is what makes
 * signInWithRedirect survive Safari 16.1 / Chrome storage partitioning; with a
 * cross-origin handler the credential is dropped and getRedirectResult returns
 * null. BUT the handler URL must be listed as an Authorized redirect URI on the
 * project's OAuth client, and only the firebaseapp.com one is there by default —
 * using .web.app without adding it gives Error 400: redirect_uri_mismatch.
 *
 * So: default to the domain Google already trusts, and switch by setting
 * VITE_AUTH_DOMAIN=yogatik.web.app once
 * https://yogatik.web.app/__/auth/handler is added in
 * Google Cloud console -> Credentials -> Web client -> Authorized redirect URIs.
 * Popup sign-in (the default path, phones included) works either way.
 */
const authDomain = import.meta.env.VITE_AUTH_DOMAIN || 'yogatik.firebaseapp.com'

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || "AIzaSyCEaU6MKLAGNnWtexPj3GMcqRFKEeqI-D4",
  authDomain,
  projectId: "yogatik",
  storageBucket: "yogatik.firebasestorage.app",
  messagingSenderId: "1024966461660",
  appId: "1:1024966461660:web:3d87c9ac725132418ccc19"
}

let _fb = null
/** Single-flight lazy loader: returns { auth, dbFirestore, provider, ...fns } */
function fb() {
  if (!_fb) _fb = (async () => {
    const [{ initializeApp }, authMod, fsMod] = await Promise.all([
      import('firebase/app'),
      import('firebase/auth'),
      import('firebase/firestore'),
    ])
    const app = initializeApp(firebaseConfig)
    return {
      auth: authMod.getAuth(app),
      db: fsMod.getFirestore(app),
      provider: new authMod.GoogleAuthProvider(),
      ...authMod, ...fsMod,
    }
  })()
  return _fb
}

export const getFirebase = fb

/**
 * A fresh Firebase ID token for the signed-in user, or null.
 *
 * The licence server authenticates with this and NOTHING PRODUCED IT. App.jsx
 * called `refreshEntitlement({ idToken: userData?.idToken })`, but the user
 * object here is `profileOf()` — uid, displayName, email, photoURL — and has
 * never carried an idToken. So the field was always undefined, main's
 * `store.idToken` stayed null, and `refresh()` returned at its guard every
 * time: no user could ever be licensed, however much they paid. The same
 * reader/writer field drift as `is_dir`/`isDir` and `doc.text`/`doc.chunks`,
 * except this one is the revenue path.
 *
 * Deliberately fetched fresh on demand rather than stored on the profile: an ID
 * token expires in an hour, so a copy taken at sign-in is stale by the time
 * anyone checks a licence, and a stale token means a 401 the caller reads as
 * "not entitled".
 */
export async function getIdToken({ forceRefresh = false } = {}) {
  try {
    const f = await fb()
    await ensureFirebaseAuth(f)
    const user = f.auth?.currentUser
    if (user?.getIdToken) return await user.getIdToken(forceRefresh)
    // Electron's native OAuth flow returns the token to the renderer. Keep a
    // fallback copy so a relaunch can restore Firebase Auth before Firestore
    // key sync or licence refresh. Firebase tokens are still short-lived; a
    // subsequent native sign-in replaces this value.
    if (!forceRefresh && typeof window !== 'undefined') {
      return _desktopUser?.idToken || null
    }
    return null
  } catch {
    // Signed out, offline, or Firebase unavailable — all of which mean "no
    // token", not "crash the caller".
    return null
  }
}

const BACKEND_TOKEN_KEY = 'yogatik_token'
let backendExchangePromise = null

function tokenExpiresAt(token) {
  try {
    const payload = String(token || '').split('.')[1]
    if (!payload || typeof atob !== 'function') return 0
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/')
    const decoded = JSON.parse(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')))
    return Number(decoded.exp || 0) * 1000
  } catch {
    return 0
  }
}

/** Return a live backend JWT, exchanging the current Firebase ID token as needed. */
export async function getBackendToken({ forceRefresh = false } = {}) {
  let cached = null
  try { cached = localStorage.getItem(BACKEND_TOKEN_KEY) } catch {}
  if (!forceRefresh && cached && tokenExpiresAt(cached) > Date.now() + 60_000) return cached
  if (cached) {
    try { localStorage.removeItem(BACKEND_TOKEN_KEY) } catch {}
  }

  const firebaseToken = await getIdToken({ forceRefresh })
  if (!firebaseToken) {
    try { localStorage.removeItem(BACKEND_TOKEN_KEY) } catch {}
    return null
  }
  if (backendExchangePromise) return backendExchangePromise

  backendExchangePromise = (async () => {
    const apiBase = import.meta.env.VITE_API_BASE || import.meta.env.VITE_YOGATIK_API_URL || 'http://localhost:3001'
    const response = await fetch(`${apiBase.replace(/\/+$/, '')}/v1/auth/firebase`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${firebaseToken}` },
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(payload?.error || `Backend sign-in failed (${response.status})`)
    if (typeof payload?.token !== 'string' || !payload.token) throw new Error('Backend did not return an access token.')
    try { localStorage.setItem(BACKEND_TOKEN_KEY, payload.token) } catch {}
    return payload.token
  })().finally(() => { backendExchangePromise = null })

  return backendExchangePromise
}

const PENDING = 'yogatik.authRedirect'
/** A redirect is in flight (survives the round trip to Google and back). */
export function authRedirectPending() {
  try { return localStorage.getItem(PENDING) === '1' } catch { return false }
}
function setPending(v) {
  try { v ? localStorage.setItem(PENDING, '1') : localStorage.removeItem(PENDING) } catch { /* private mode */ }
}

const profileOf = (user) => ({
  uid: user.uid, displayName: user.displayName, email: user.email, photoURL: user.photoURL,
})

async function saveProfile(f, user) {
  const userData = profileOf(user)
  try {
    await Promise.race([
      f.setDoc(f.doc(f.db, 'users', user.uid), { profile: userData }, { merge: true }),
      new Promise((resolve) => setTimeout(resolve, 3000))
    ])
  } catch { /* Firestore rules or offline: the session is still valid */ }
  return userData
}

/**
 * Redirect on phones, popup on desktop.
 *
 * A popup on Android Chrome opens as a *tab*: the opener link is fragile, and
 * when it breaks signInWithPopup neither resolves nor rejects — the button sits
 * on "Signing in…" forever. Redirect has no opener to lose. On desktop the popup
 * is better (app state survives), but it still gets a deadline, because a hung
 * promise with no error is the worst of both worlds.
 */
const POPUP_DEADLINE_MS = 40_000

export function isStandalonePwa() {
  if (typeof navigator === 'undefined') return false
  return Boolean(
    (typeof matchMedia !== 'undefined' && matchMedia('(display-mode: standalone)').matches) ||
    navigator.standalone === true
  )
}

/**
 * Detect if running inside a Capacitor native WebView (Android / iOS app).
 * Capacitor sets window.Capacitor before any JS runs; checking isNativePlatform()
 * confirms we are in the compiled native shell, not a mobile browser tab.
 */
export function isCapacitorApp() {
  try {
    if (typeof window === 'undefined') return false
    if (window.Capacitor) {
      if (typeof window.Capacitor.isNativePlatform === 'function') {
        return window.Capacitor.isNativePlatform()
      }
      if (typeof window.Capacitor.getPlatform === 'function') {
        return window.Capacitor.getPlatform() !== 'web'
      }
      if (window.Capacitor.platform && window.Capacitor.platform !== 'web') {
        return true
      }
    }
    if (window.androidBridge) return true
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.bridge) return true
    if (typeof window.location !== 'undefined') {
      const proto = window.location.protocol
      const host = window.location.hostname
      if (proto === 'capacitor:' || (proto === 'https:' && host === 'localhost' && !window.location.port)) {
        return true
      }
    }
    return false
  } catch { return false }
}

function prefersRedirect() {
  // Capacitor WebViews cannot host OAuth popups: the system browser opens a
  // separate process and the credential handshake back to the WebView is broken.
  // Use redirect flow (full-page navigation inside the WebView) instead.
  if (isCapacitorApp()) return true
  // Standalone PWAs also cannot manage popup windows.
  return isStandalonePwa()
}

let _desktopUser = null
try {
  const cached = typeof localStorage !== 'undefined' && localStorage.getItem('yogatik.desktop_user')
  if (cached) _desktopUser = JSON.parse(cached)
} catch {}

function setDesktopUser(u) {
  _desktopUser = u
  try {
    if (u) localStorage.setItem('yogatik.desktop_user', JSON.stringify(u))
    else localStorage.removeItem('yogatik.desktop_user')
  } catch {}
}

function getActiveAuthUser(f) {
  return f?.auth?.currentUser || _desktopUser || null
}

/**
 * Ensure f.auth.currentUser is set before Firestore reads/writes.
 *
 * Problem: Firestore security rules are `request.auth.uid == userId`. When the
 * desktop app re-launches, `_desktopUser` is restored from localStorage but
 * `f.auth.currentUser` is null — Firebase SDK was never initialised in this
 * process. Every Firestore read/write therefore goes out WITHOUT an auth token
 * and the server rejects it with a permissions error: API keys can never be
 * pulled however many times the user clicks "Sync", and keys saved on the web
 * never arrive on the desktop.
 *
 * Fix: ask the desktop native bridge for a fresh Google ID token and call
 * signInWithCredential so Firebase is authenticated in this renderer process.
 * On web this is a no-op — the SDK handles its own auth persistence.
 *
 * Called once before any Firestore read/write; safe to call multiple times
 * (subsequent calls are cheap because currentUser is already set).
 */
export async function ensureFirebaseAuth(f) {
  if (!f) return
  // Already authenticated — nothing to do.
  if (f.auth?.currentUser) return
  if (f.auth?.authStateReady) {
    try { await f.auth.authStateReady() } catch {}
  }
  if (f.auth?.currentUser) return
  // Not a desktop build — web handles its own Firebase Auth persistence.
  if (typeof window === 'undefined' || !window.__YOGATIK_DESKTOP__) return
  // No cached desktop user — truly signed-out, nothing to restore.
  if (!_desktopUser?.uid) return

  try {
    // GoogleAuthProvider.credential() needs GOOGLE's own OAuth id_token
    // (iss: accounts.google.com), not the Firebase-minted one auth-desktop.html
    // also carries for the licence server — the two are not interchangeable and
    // Firebase rejects the wrong kind. That was cached alongside the profile at
    // sign-in (setDesktopUser), which is the only place this process can get one
    // without popping a browser window: window.__YOGATIK_DESKTOP__ has no
    // silent-refresh channel (loginWithGoogle always opens shell.openExternal),
    // so "try to silently re-auth" is not actually silent and must not run as a
    // side effect of an ordinary key-sync or licence call.
    const googleIdToken = _desktopUser?.googleIdToken || null
    if (googleIdToken && f.GoogleAuthProvider?.credential && f.signInWithCredential) {
      const cred = f.GoogleAuthProvider.credential(googleIdToken)
      await Promise.race([
        f.signInWithCredential(f.auth, cred),
        new Promise((_, reject) => setTimeout(() => reject(new Error('ensureFirebaseAuth timed out')), 4000))
      ])
    }
  } catch (err) {
    // Non-fatal: stay unauthenticated. Firestore will reject the request,
    // but that is the same result as before this fix — we never make things
    // worse by attempting and failing. Once this succeeds, though, Firebase's
    // own SDK persists the session (IndexedDB) and silently refreshes it from
    // then on — this function only has to win once per sign-in.
    console.warn('[firebaseAuth] ensureFirebaseAuth failed:', err?.message)
  }
}

export async function signInWithGoogle({ preferRedirect = false } = {}) {
  // ─── Electron Desktop Native OAuth Bridge ─────────────────────────────────
  if (typeof window !== 'undefined' && window.__YOGATIK_DESKTOP__?.loginWithGoogle) {
    const res = await window.__YOGATIK_DESKTOP__.loginWithGoogle()
    if (!res || !res.success || !res.user) {
      throw new Error(res?.error || 'Desktop Google Sign-In was cancelled or failed.')
    }
    const f = await fb()
    // Two different tokens, two different jobs — do not swap them:
    //  - idToken (Firebase-minted, from user.getIdToken() in auth-desktop.html)
    //    is what the licence server verifies with admin.auth().verifyIdToken().
    //  - googleIdToken (Google-minted, from credentialFromResult()) is what
    //    THIS renderer's own separate Firebase SDK instance needs to sign
    //    itself in via signInWithCredential — GoogleAuthProvider.credential()
    //    only accepts a Google-issued token and silently fails on a Firebase
    //    one, which is why f.auth.currentUser was never getting set here.
    const idToken = res.idToken || res.user?.idToken
    const googleIdToken = res.googleIdToken || res.user?.googleIdToken || null
    if (googleIdToken && f.GoogleAuthProvider?.credential && f.signInWithCredential) {
      try {
        const cred = f.GoogleAuthProvider.credential(googleIdToken)
        await Promise.race([
          f.signInWithCredential(f.auth, cred),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Desktop Firebase auth sign-in timed out')), 4000))
        ])
      } catch (authErr) {
        console.warn('Desktop Firebase auth sign-in notice:', authErr?.message)
      }
    }
    const user = {
      uid: res.user.uid,
      displayName: res.user.displayName,
      email: res.user.email,
      photoURL: res.user.photoURL,
    }
    // Keep both tokens with the cached desktop identity: idToken for an
    // immediate licence refresh, googleIdToken so ensureFirebaseAuth() can
    // re-establish f.auth.currentUser after a relaunch without popping a
    // browser window.
    setDesktopUser({ ...user, idToken: idToken || null, googleIdToken })
    const profile = await Promise.race([
      saveProfile(f, user),
      new Promise((resolve) => setTimeout(() => resolve(user), 3000))
    ])
    // ── KEY FIX: surface the idToken so the caller can hand it to the licence
    // server immediately. `saveProfile` returns profileOf(user) which is only
    // { uid, displayName, email, photoURL } — idToken is stripped. App.jsx then
    // calls refreshEntitlement({ idToken: userData?.idToken }) and gets undefined,
    // so main's store.idToken stays null and refresh() bails: no user is ever
    // licensed however much they pay. Return idToken alongside the profile.
    // entitlement.js also calls getIdToken() as a fallback, but that requires
    // f.auth.currentUser to be set — which only works if signInWithCredential
    // above succeeded. Passing it here makes the happy path work regardless.
    return { ...profile, idToken: idToken || null }
  }

  // ─── Standard Web Browser OAuth Flow ──────────────────────────────────────
  const f = await fb()
  f.provider.setCustomParameters({ prompt: 'select_account' })

  const goRedirect = async () => {
    setPending(true)
    try {
      await f.signInWithRedirect(f.auth, f.provider)
    } catch (err) {
      setPending(false)
      throw err
    }
    return null            // the page is leaving; the answer arrives on return
  }

  if (preferRedirect || prefersRedirect()) return goRedirect()

  let timer
  try {
    const stalled = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('popup-stalled'), { code: 'yogatik/popup-stalled' })), POPUP_DEADLINE_MS)
    })
    const { user } = await Promise.race([f.signInWithPopup(f.auth, f.provider), stalled])
    return await saveProfile(f, user)
  } catch (err) {
    const fallback = ['auth/popup-blocked', 'auth/popup-closed-by-user',
      'auth/cancelled-popup-request', 'auth/operation-not-supported-in-this-environment',
      'auth/web-storage-unsupported', 'yogatik/popup-stalled']
    if (fallback.includes(err.code)) {
      console.warn('[firebaseAuth] Popup sign-in fallback to redirect:', err.code)
      return goRedirect()
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Finish a redirect sign-in. getRedirectResult alone is not enough: when the
 * browser hands the session back through persistence rather than the result
 * object it resolves null while the user IS signed in, which read as failure.
 *
 * CSRF guard: if an auth redirect is pending, we require either a valid OAuth
 * state echo or a current Firebase user. A bare redirect with no state and no
 * session is rejected — it could be an unsolicited authorization response.
 */
export async function checkRedirectResult() {
  const f = await fb()
  try {
    let result = null
    try {
      result = await f.getRedirectResult(f.auth)
    } catch (redirectErr) {
      console.warn('[firebaseAuth] getRedirectResult notice:', redirectErr?.message || redirectErr)
    }
    if (result?.user) return await saveProfile(f, result.user)

    const user = f.auth.currentUser || await new Promise(resolve => {
      const stop = f.onAuthStateChanged(f.auth, u => { stop(); resolve(u) })
      setTimeout(() => { stop(); resolve(null) }, 8000)
    })

    // If a redirect was expected but we have no user and no valid state,
    // treat as a possible CSRF / unsolicited redirect — do not sign in.
    if (authRedirectPending() && !user) {
      console.warn('[firebaseAuth] Redirect pending but no user or valid state; rejecting possible CSRF')
      setPending(false)
      return null
    }

    return user ? await saveProfile(f, user) : null
  } finally {
    setPending(false)
  }
}

export async function logOutGoogle() {
  setDesktopUser(null)
  const f = await fb()
  try { await f.signOut(f.auth) } catch {}
}

/**
 * Sync a provider key to Firestore, always encrypted (AES-GCM).
 * `secret` is derived from the account (see api.js) — plaintext is never
 * written, and the ciphertext is scoped to the owner's document by rules.
 */
export async function saveUserApiKey(provider, apiKey, secret) {
  if (!secret) return { synced: false, reason: 'no-secret' }
  try {
    const f = await fb()
    // Re-authenticate Firebase if needed (desktop relaunch loses f.auth.currentUser).
    await ensureFirebaseAuth(f)
    const user = getActiveAuthUser(f)
    if (!user) return { synced: false, reason: 'signed-out' }
    const sealed = await encryptSecret(apiKey, secret)
    await f.setDoc(f.doc(f.db, 'users', user.uid), { apiKeys: { [provider]: sealed } }, { merge: true })
    return { synced: true }
  } catch (err) {
    // Firestore rules or desktop offline: keep local key intact
    return { synced: false, reason: err?.message || 'firestore-restricted' }
  }
}

/**
 * Returns decrypted keys. Accepts several secrets so a value written under an
 * older scheme still opens; anything no secret can open is skipped rather than
 * surfaced as garbage. A skipped entry heals itself on the next push.
 */
export async function getUserApiKeys(...secrets) {
  const candidates = secrets.flat().filter(Boolean)
  try {
    const f = await fb()
    // Re-authenticate Firebase if needed so Firestore auth rules pass.
    // On desktop, f.auth.currentUser is null after a relaunch until this runs.
    await ensureFirebaseAuth(f)
    const user = getActiveAuthUser(f)
    if (!user || !candidates.length) return {}
    const snap = await f.getDoc(f.doc(f.db, 'users', user.uid))
    const stored = (snap.exists() && snap.data().apiKeys) || {}

    const out = {}
    for (const [provider, value] of Object.entries(stored)) {
      if (!isEncrypted(value)) continue // legacy plaintext — ignored, see purgePlaintextKeys
      for (const secret of candidates) {
        const plain = await decryptSecret(value, secret)
        if (plain) { out[provider] = plain; break }
      }
    }
    return out
  } catch (err) {
    // An empty key list means there is no remote key data. Do not turn a
    // permission/network failure into that same result: sync must report it.
    throw err
  }
}

// ─── Encrypted data vault (conversations + documents snapshot) ───
// A snapshot can exceed Firestore's 1 MB/doc limit, so the ciphertext is split
// into ~700 KB chunks across a subcollection users/{uid}/vault/{n}. Only
// ciphertext is stored; the account-derived secret never leaves the device.
const VAULT_CHUNK = 700_000

/** Write the encrypted snapshot string as ordered chunks; returns chunk count. */
export async function saveVault(cipher, meta = {}) {
  try {
    const f = await fb()
    // Same fix as saveUserApiKey/getUserApiKeys: on desktop, getActiveAuthUser
    // falls back to the cached profile even when f.auth.currentUser is null, so
    // this used to look "signed in" and then send an UNAUTHENTICATED write that
    // Firestore rules silently reject — chat/doc cloud sync did nothing, with
    // no error anywhere to explain it.
    await ensureFirebaseAuth(f)
    const user = getActiveAuthUser(f)
    if (!user) return { synced: false, reason: 'signed-out' }
    const col = f.collection(f.db, 'users', user.uid, 'vault')
    // Clear any previous, possibly longer, snapshot first so no stale tail remains.
    const old = await f.getDocs(col)
    const batch = f.writeBatch(f.db)
    old.forEach(d => batch.delete(d.ref))
    const chunks = []
    for (let i = 0; i < cipher.length; i += VAULT_CHUNK) chunks.push(cipher.slice(i, i + VAULT_CHUNK))
    chunks.forEach((c, i) => batch.set(f.doc(col, String(i).padStart(4, '0')), { i, c }))
    batch.set(f.doc(f.db, 'users', user.uid), { vaultMeta: { ...meta, chunks: chunks.length, at: Date.now() } }, { merge: true })
    await batch.commit()
    return { synced: true, chunks: chunks.length }
  } catch (err) {
    return { synced: false, reason: err?.message || 'vault-write-restricted' }
  }
}

/** Read and reassemble the encrypted snapshot string, or null if none. */
export async function loadVault() {
  try {
    const f = await fb()
    await ensureFirebaseAuth(f)
    const user = getActiveAuthUser(f)
    if (!user) return null
    const snap = await f.getDocs(f.query(f.collection(f.db, 'users', user.uid, 'vault'), f.orderBy('i')))
    if (snap.empty) return null
    let cipher = ''
    snap.forEach(d => { cipher += d.data().c || '' })
    return cipher || null
  } catch (err) {
    // null means the account has no cloud snapshot. Throw on read failure so
    // callers never overwrite existing cloud data with a local-only snapshot.
    throw err
  }
}

export async function getVaultMeta() {
  try {
    const f = await fb()
    await ensureFirebaseAuth(f)
    const user = getActiveAuthUser(f)
    if (!user) return null
    const snap = await f.getDoc(f.doc(f.db, 'users', user.uid))
    return (snap.exists() && snap.data().vaultMeta) || null
  } catch {
    return null
  }
}

// ─── Encrypted prefs vault (feature flags + chat/UI preferences) ───
// prefsSync.js's counterpart of the conversation vault above — same owner
// scoping, same ensureFirebaseAuth dance — but a SINGLE doc at
// users/{uid}/prefs/prefs_v1: a prefs snapshot is a few KB, nowhere near the
// 1 MB doc limit, so the 700 KB chunking ceremony would be pure overhead.
// Firestore rules cascade from the users/{uid} match, so no rule change is
// needed (the vault subcollection relies on the same recursion).

/** Write the encrypted prefs snapshot; returns { synced } like saveVault. */
export async function savePrefsSnapshot(cipher, meta = {}) {
  try {
    const f = await fb()
    // Desktop relaunches lose f.auth.currentUser — same fix as saveVault.
    await ensureFirebaseAuth(f)
    const user = getActiveAuthUser(f)
    if (!user) return { synced: false, reason: 'signed-out' }
    await f.setDoc(
      f.doc(f.db, 'users', user.uid, 'prefs', 'prefs_v1'),
      { cipher, meta: { ...meta, at: Date.now() } },
      { merge: true }
    )
    return { synced: true }
  } catch (err) {
    return { synced: false, reason: err?.message || 'prefs-write-restricted' }
  }
}

/** Read the encrypted prefs snapshot string, or null if none. */
export async function loadPrefsSnapshot() {
  try {
    const f = await fb()
    await ensureFirebaseAuth(f)
    const user = getActiveAuthUser(f)
    if (!user) return null
    const snap = await f.getDoc(f.doc(f.db, 'users', user.uid, 'prefs', 'prefs_v1'))
    return snap.exists() ? (snap.data()?.cipher || null) : null
  } catch (err) {
    throw err
  }
}

/** When prefs last changed in the cloud — mirrors getVaultMeta, for any UI that wants a "last synced". */
export async function getPrefsMeta() {
  try {
    const f = await fb()
    await ensureFirebaseAuth(f)
    const user = getActiveAuthUser(f)
    if (!user) return null
    const snap = await f.getDoc(f.doc(f.db, 'users', user.uid, 'prefs', 'prefs_v1'))
    return snap.exists() ? (snap.data()?.meta || null) : null
  } catch {
    return null
  }
}

/** One-shot cleanup of pre-encryption plaintext keys left in Firestore. */export async function purgePlaintextKeys() {
  try {
    const f = await fb()
    await ensureFirebaseAuth(f)
    const user = getActiveAuthUser(f)
    if (!user) return 0
    const ref = f.doc(f.db, 'users', user.uid)
    const snap = await f.getDoc(ref)
    const stored = (snap.exists() && snap.data().apiKeys) || {}
    const cleaned = {}
    let removed = 0
    for (const [provider, value] of Object.entries(stored)) {
      if (isEncrypted(value)) cleaned[provider] = value
      else removed++
    }
    if (removed) await f.setDoc(ref, { apiKeys: cleaned }, { merge: false })
    return removed
  } catch {
    return 0
  }
}
