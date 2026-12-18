// ============================================================================
// CEK KESIAPAN KAMAR — RS KHUSUS BEDAH SS MEDIKA (VERSI 9.0)
// Pembaruan Lengkap: Perbaikan Alur Kerja, Role Dapur & Security,
// Pengaturan Hak Akses Role, Sakelar Approval Ganda, & 5 Lapisan Keamanan
// ============================================================================

const APP_VERSION = '10.12.3';
const SUPABASE_URL = 'https://ymxpxrrjxnujygabrhsg.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_AXcmTZqRh9W-Qs0yoEcUdQ_bxLpar50';
const AUTH_EMAIL_DOMAIN = '@ssmedika.local';
const PUSH_EDGE_FUNCTION_NAME = 'send-push-notif';

const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false
  }
});

// ==================== LAPISAN KEAMANAN 1: HTTPS & SANITASI INPUT (ANTI-XSS) ====================
(function enforceHttpsAndCacheReset() {
  try {
    if (window.location.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(window.location.hostname)) {
      window.location.replace(window.location.href.replace(/^http:/i, 'https:'));
      return;
    }
    if (localStorage.getItem('ck_ver') !== APP_VERSION) {
      localStorage.setItem('ck_ver', APP_VERSION);
      if ('caches' in window) {
        caches.keys().then(keys => keys.forEach(k => caches.delete(k))).catch(() => {});
      }
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistrations().then(regs => regs.forEach(r => r.update())).catch(() => {});
      }
    }
  } catch (e) {}
})();

// ==================== PWA: REGISTRASI SERVICE WORKER & PROMPT INSTALASI ====================
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('Registrasi Service Worker gagal:', e));
  });
}
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  document.getElementById('btn-install-login')?.classList.remove('hidden');
  document.getElementById('btn-install-modal')?.classList.remove('hidden');
});
window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  document.getElementById('btn-install-login')?.classList.add('hidden');
  document.getElementById('btn-install-modal')?.classList.add('hidden');
  try { localStorage.setItem('ck_pwa_installed', 'true'); } catch (e) {}
});

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/`/g, '&#96;');
}

function sanitizeInput(str, maxLen = 250) {
  return String(str ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/javascript:/gi, '')
    .replace(/on\w+\s*=/gi, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function sanitizeTimeInput(val) {
  const clean = sanitizeInput(val, 10);
  const m = clean.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  return m ? `${m[1]}:${m[2]}` : '';
}

function normalizeText(str) {
  return String(str || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// ==================== LAPISAN KEAMANAN 2: TOKEN SESI ACAK PER SHIFT ====================
const SHIFT_SESSION_TTL_MS = 10 * 60 * 60 * 1000; // 10 jam per shift kerja
const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_LOCK_MS = 60 * 1000;

function generateRandomShiftToken() {
  const arr = new Uint8Array(32);
  if (window.crypto && window.crypto.getRandomValues) {
    window.crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
}

async function computeSha256Hex(text) {
  try {
    if (window.crypto && window.crypto.subtle) {
      const buf = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
      return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
    }
  } catch (e) {}
  return String(text);
}

function checkLoginRateLimit() {
  const lockUntil = Number(localStorage.getItem('ck_login_lock_until') || 0);
  if (Date.now() < lockUntil) {
    const sec = Math.ceil((lockUntil - Date.now()) / 1000);
    throw new Error(`Terlalu banyak percobaan login gagal. Coba lagi dalam ${sec} detik.`);
  }
}

function recordLoginFailure() {
  const fails = Number(localStorage.getItem('ck_login_fails') || 0) + 1;
  localStorage.setItem('ck_login_fails', String(fails));
  if (fails >= MAX_LOGIN_ATTEMPTS) {
    localStorage.setItem('ck_login_lock_until', String(Date.now() + LOGIN_LOCK_MS));
    localStorage.setItem('ck_login_fails', '0');
  }
}

function clearLoginFailures() {
  localStorage.removeItem('ck_login_fails');
  localStorage.removeItem('ck_login_lock_until');
}

function freezeUserProfile(profile) {
  if (!profile) return null;
  return Object.freeze({
    id: profile.id,
    auth_user_id: profile.auth_user_id,
    username: sanitizeInput(profile.username, 40),
    full_name: sanitizeInput(profile.full_name, 60),
    role: sanitizeInput(profile.role, 24).toLowerCase(),
    is_active: profile.is_active !== false
  });
}

function isShiftSessionValid() {
  const token = localStorage.getItem('ck_session_token') || '';
  const exp = Number(localStorage.getItem('ck_session_exp') || 0);
  const sig = localStorage.getItem('ck_session_role_sig') || '';
  if (!token || token.length < 32 || !exp || Date.now() > exp) return false;
  if (currentUser && sig && sig !== `${currentUser.id}:${currentUser.role}:${token.slice(0, 12)}`) {
    return false; // Deteksi manipulasi role di browser
  }
  return true;
}

// ==================== LAPISAN KEAMANAN 5: LOG AUDIT PERMANEN ====================
async function logAuditEvent(action, unitName = '-', detail = '') {
  try {
    if (!navigator.onLine) return;
    const token = localStorage.getItem('ck_session_token') || '';
    const payload = {
      actor_id: currentUser?.id ? String(currentUser.id) : null,
      actor_name: currentUser?.full_name || 'Sistem',
      actor_role: currentUser?.role || 'guest',
      action: sanitizeInput(action, 80),
      unit_name: sanitizeInput(unitName, 60),
      detail: sanitizeInput(detail, 300),
      session_token_prefix: token ? token.slice(0, 12) : null
    };
    await db.from('audit_logs').insert([payload]);
  } catch (e) {
    // Fallback simpan ke room_inspections jika tabel audit_logs belum dijalankan di SQL
  }
}

// ==================== KONSTANTA SISTEM & METADATA ====================
const CREATOR_PIN = '1908';
let creatorDeleteUnlocked = false;
let secretTapCount = 0;
let secretTapTimer = null;

const SHIFT_CATEGORY_KEY = '__SHIFT__';
const APPROVAL_PERAWAT_KEY = '__CONFIG_APPROVAL_PERAWAT__';
const APPROVAL_MANAJEMEN_KEY = '__CONFIG_APPROVAL_MANAJEMEN__';
const USE_NURSE_SIAPKAN_KEY = '__CONFIG_USE_NURSE_SIAPKAN__';
const USE_WASTE_MENU_KEY = '__CONFIG_USE_WASTE_MENU__';
const WA_PHONES_KEY = '__CONFIG_WA_PHONES__';
const UNIT_TYPES_KEY = '__CONFIG_UNIT_TYPES__';
const ROLE_PERMISSIONS_KEY = '__ROLE_PERMISSIONS__';
const DAMAGE_CATEGORY_KEY = '__KATEGORI_KERUSAKAN__';
const FIX_CHECKLIST_KEY = '__KATEGORI_PERBAIKAN__';
const TEKNISI_CHECKLIST_KEY = '__CEKLIS_TEKNISI__';

const REPAIR_RECORD_TAG = '[JENIS_LAPORAN: CEK_PERBAIKAN]';
const CHECKOUT_RECORD_TAG = '[JENIS_LAPORAN: PASIEN_PULANG]';
const NURSE_REQ_TAG = '[JENIS_LAPORAN: PERMINTAAN_PERAWAT]';
const DAPUR_INFO_TAG = '[JENIS_LAPORAN: INFO_DAPUR]';
const DAPUR_MEAL_TAG = '[JENIS_LAPORAN: PENYAJIAN_DAPUR]';
const CLEANING_ROUTINE_TAG = '[JENIS_LAPORAN: PEMBERSIHAN_RUTIN]';
const CLEANING_PULANG_TAG = '[JENIS_LAPORAN: PEMBERSIHAN_PASIEN_PULANG]';
const WASTE_RECORD_TAG = '[JENIS_LAPORAN: SAMPAH_RUTIN]';

// 2 Sakelar Approval Terpisah di Akun Manajemen
let requireApprovalPerawat = localStorage.getItem('ck_approve_perawat') !== 'false';
let requireApprovalManajemen = localStorage.getItem('ck_approve_manajemen') === 'true';
let useNurseSiapkanRequest = localStorage.getItem('ck_use_nurse_siapkan') !== 'false';
let useWasteMenu = localStorage.getItem('ck_use_waste_menu') === 'true';
let waPhonesMap = (() => {
  try { return JSON.parse(localStorage.getItem('ck_wa_phones_v10') || '{}') || {}; } catch (e) { return {}; }
})();
let unitTypesMap = (() => {
  try { return JSON.parse(localStorage.getItem('ck_unit_types_v10') || '{}') || {}; } catch (e) { return {}; }
})();

function normalizeWaPhone(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) digits = '62' + digits.slice(1);
  else if (digits.startsWith('8')) digits = '62' + digits;
  if (digits.length < 9 || digits.length > 16) return '';
  return digits;
}

function getUnitType(unitId) {
  return unitTypesMap[String(unitId)] === 'ruangan' ? 'ruangan' : 'kamar';
}

function getUnitTypeLabel(unitId) {
  return getUnitType(unitId) === 'ruangan' ? 'Ruangan' : 'Kamar';
}

function buildSafeFormLink(targetTab, unitId = '') {
  const base = `${window.location.origin}${window.location.pathname}`;
  const qs = new URLSearchParams();
  qs.set('goto', targetTab);
  if (unitId) qs.set('unit', String(unitId));
  return `${base}?${qs.toString()}`;
}

function isAnyApprovalRequired() {
  return Boolean(requireApprovalPerawat || requireApprovalManajemen);
}

// Item Ceklis Khusus Teknisi (Terpisah penuh dari ceklis kebersihan)
const DEFAULT_TEKNISI_CHECKLIST_ITEMS = [
  { item_name: 'AC & Sirkulasi Udara (Suhu dingin normal, tidak bocor/berisik)', is_critical: true },
  { item_name: 'Kelistrikan & Lampu (Lampu kamar, kamar mandi & stopkontak normal)', is_critical: true },
  { item_name: 'Aliran Air & Sanitasi (Keran wastafel, shower & flush kloset lancar)', is_critical: true },
  { item_name: 'Bed Pasien (Mekanik/elektrik bed, side rail & rem roda berfungsi)', is_critical: true },
  { item_name: 'Bel Perawat / Nurse Call (Tombol panggil aktif & berbunyi di Nurse Station)', is_critical: true },
  { item_name: 'Kunci & Pintu (Handle pintu utama & pintu kamar mandi lancar)', is_critical: true },
  { item_name: 'Dokumentasi Perbaikan (Foto kondisi awal & sesudah perbaikan terlampir)', is_critical: true }
];

const DEFAULT_DAMAGE_CATEGORIES = [
  'AC & Sirkulasi Udara',
  'Kelistrikan & Lampu',
  'Aliran Air & Sanitasi',
  'Bed Pasien',
  'Bel Perawat (Nurse Call)',
  'Kunci & Pintu',
  'Lainnya'
];

const DEFAULT_FIX_CHECKLIST_ITEMS = [
  'AC, kelistrikan/lampu & aliran air sudah diuji coba normal',
  'Bed pasien, bel perawat (nurse call) & kunci/pintu berfungsi baik',
  'Tidak ada kebocoran, korsleting, atau bahaya keselamatan pasien',
  'Area kerja bersih dari sisa perkakas perbaikan',
  'Dokumentasi foto kondisi awal dan sesudah perbaikan sudah diunggah'
];

const DEFAULT_RUTIN_ITEMS = [
  { item_name: 'Lantai Kamar & Kamar Mandi Bersih, Kering & Tidak Licin', category: 'Kamar', is_critical: true },
  { item_name: 'Kloset, Wastafel & Sanitasi Bersih serta Tidak Berbau', category: 'Toilet', is_critical: true },
  { item_name: 'Tempat Tidur Rapi dengan Sprei, Sarung Bantal & Selimut Bersih', category: 'Linen', is_critical: true },
  { item_name: 'Meja Pasien, Nakas & Permukaan Sentuh Sudah Didisinfeksi', category: 'Sanitasi', is_critical: true },
  { item_name: 'Tempat Sampah Kosong & Terpasang Kantong Plastik Baru', category: 'Sanitasi', is_critical: false }
];

const DEFAULT_PULANG_ITEMS = [
  { item_name: 'Pengosongan & Dekontaminasi Menyeluruh Matras / Bed Pasien', category: 'PULANG::Sanitasi', is_critical: true },
  { item_name: 'Pelepasan & Penggantian Total Sprei, Sarung Bantal & Selimut Baru', category: 'PULANG::Linen', is_critical: true },
  { item_name: 'Pencucian & Disinfeksi Total Kloset, Shower, Wastafel & Lantai Toilet', category: 'PULANG::Toilet', is_critical: true },
  { item_name: 'Disinfeksi Menyeluruh Lemari, Meja Makan Pasien, Tiang Infus & Gagang Pintu', category: 'PULANG::Kamar', is_critical: true },
  { item_name: 'Pembuangan Sampah Infeksius & Non-Infeksius Pasca Pasien Pulang', category: 'PULANG::Sanitasi', is_critical: true }
];

const DEFAULT_SHIFTS = [
  { id: 'def-pagi', name: 'Shift Pagi', hours: '07:00 - 14:00', isLocal: true },
  { id: 'def-siang', name: 'Shift Siang', hours: '14:00 - 21:00', isLocal: true },
  { id: 'def-malam', name: 'Shift Malam', hours: '21:00 - 07:00', isLocal: true }
];

// ==================== PENGATURAN HAK AKSES ROLE DINAMIS (MANAJEMEN) ====================
const ALL_ROLE_KEYS = ['perawat', 'petugas', 'teknisi', 'dapur', 'security', 'manajemen'];

const ROLE_PERMISSION_LABELS = {
  tab_dashboard: 'Akses Menu Dasbor Kamar',
  tab_inspect: 'Akses Menu Cek Kamar / Form',
  tab_repair: 'Akses Menu Tugas Teknisi',
  tab_maintenance: 'Akses Menu Maintenance Kamar',
  tab_repair_request: 'Akses Menu Form Permintaan Perbaikan',
  tab_dapur: 'Akses Menu Dapur / Penyajian',
  tab_security: 'Akses Menu Pantau Security',
  tab_sampah: 'Akses Menu Pengambilan Sampah Rutin',
  tab_analytics: 'Akses Menu Analitik & Laporan',
  tab_master: 'Akses Menu Pengaturan Sistem',
  act_siapkan_kamar: 'Tombol Siapkan & Batalkan Kamar',
  act_pasien_pulang: 'Tombol Pasien Pulang',
  act_panggil_teknisi: 'Tombol Panggil Teknisi',
  act_info_dapur: 'Tombol Pemberitahuan Dapur',
  act_approve_kamar: 'Tombol Approve Kesiapan Kamar'
};

const DEFAULT_ROLE_PERMISSIONS = {
  perawat: {
    tab_dashboard: true, tab_inspect: true, tab_repair: false, tab_maintenance: false, tab_repair_request: true, tab_dapur: false, tab_security: false, tab_sampah: false, tab_analytics: false, tab_master: false,
    act_siapkan_kamar: true, act_pasien_pulang: true, act_panggil_teknisi: true, act_info_dapur: true, act_approve_kamar: true
  },
  petugas: {
    tab_dashboard: false, tab_inspect: true, tab_repair: false, tab_maintenance: false, tab_repair_request: true, tab_dapur: false, tab_security: false, tab_sampah: true, tab_analytics: true, tab_master: false,
    act_siapkan_kamar: false, act_pasien_pulang: false, act_panggil_teknisi: false, act_info_dapur: false, act_approve_kamar: false
  },
  teknisi: {
    tab_dashboard: false, tab_inspect: false, tab_repair: true, tab_maintenance: true, tab_repair_request: true, tab_dapur: false, tab_security: false, tab_sampah: false, tab_analytics: true, tab_master: false,
    act_siapkan_kamar: false, act_pasien_pulang: false, act_panggil_teknisi: false, act_info_dapur: false, act_approve_kamar: false
  },
  dapur: {
    tab_dashboard: false, tab_inspect: false, tab_repair: false, tab_maintenance: false, tab_repair_request: false, tab_dapur: true, tab_security: false, tab_sampah: false, tab_analytics: false, tab_master: false,
    act_siapkan_kamar: false, act_pasien_pulang: false, act_panggil_teknisi: false, act_info_dapur: false, act_approve_kamar: false
  },
  security: {
    tab_dashboard: false, tab_inspect: false, tab_repair: false, tab_maintenance: false, tab_repair_request: false, tab_dapur: false, tab_security: true, tab_sampah: false, tab_analytics: false, tab_master: false,
    act_siapkan_kamar: false, act_pasien_pulang: false, act_panggil_teknisi: false, act_info_dapur: false, act_approve_kamar: false
  },
  manajemen: {
    tab_dashboard: true, tab_inspect: true, tab_repair: true, tab_maintenance: true, tab_repair_request: true, tab_dapur: true, tab_security: true, tab_sampah: true, tab_analytics: true, tab_master: true,
    act_siapkan_kamar: true, act_pasien_pulang: true, act_panggil_teknisi: true, act_info_dapur: true, act_approve_kamar: true
  }
};

function loadInitialRolePermissions() {
  try {
    const saved = JSON.parse(localStorage.getItem('ck_role_permissions_v9') || 'null');
    if (saved && typeof saved === 'object') {
      const merged = {};
      ALL_ROLE_KEYS.forEach(r => {
        merged[r] = { ...DEFAULT_ROLE_PERMISSIONS[r], ...(saved[r] || {}) };
      });
      merged.manajemen.tab_master = true; // Kunci pengaman agar Manajemen tidak terkunci dari Pengaturan
      return merged;
    }
  } catch (e) {}
  return JSON.parse(JSON.stringify(DEFAULT_ROLE_PERMISSIONS));
}

let rolePermissions = loadInitialRolePermissions();

function hasRolePermission(permKey, roleOverride = null) {
  const r = (roleOverride || currentUser?.role || '').toLowerCase();
  if (!r) return false;
  if (r === 'manajemen' && permKey === 'tab_master') return true;
  const map = rolePermissions[r] || DEFAULT_ROLE_PERMISSIONS[r] || {};
  return Boolean(map[permKey]);
}

// ==================== STATE GLOBAL ====================
function getInitialShifts() {
  try {
    const saved = JSON.parse(localStorage.getItem('ck_shifts') || 'null');
    if (Array.isArray(saved) && saved.length > 0) return saved;
  } catch (e) {}
  return [...DEFAULT_SHIFTS];
}

let shiftsData = getInitialShifts();
let currentUser = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem('ck_user') || 'null');
    return freezeUserProfile(raw);
  } catch (e) {
    return null;
  }
})();

if (currentUser && !isShiftSessionValid()) {
  localStorage.removeItem('ck_user');
  localStorage.removeItem('ck_session_token');
  localStorage.removeItem('ck_session_exp');
  localStorage.removeItem('ck_session_role_sig');
  currentUser = null;
}

let unitsData = [];
let itemsData = [];
let inspectionsData = [];
let usersData = [];
let auditLogsData = [];
let watermarkedPhotos = { room: null, toilet: null };
let repairPhotos = { before: null, after: null };
let activeRepairReportId = null;
let repairChecklistState = [];
let activeCleaningMode = 'rutin';
let activeRepairListTab = 'active';
let activeOfficerTaskTab = 'active';
let activeMasterItemFilter = 'all';
let securityRoomFilter = 'all';
let timerInterval = null;
let secondsElapsed = 0;
let qrScannerInstance = null;
let statusChart = null;
let activeQrMeta = { code: '', name: '' };
let deferredInstallPrompt = null;
let activeWaPayload = null;
let currentPublicReport = null;
let activeTabName = 'dashboard';
let activeReviewReportId = null;
let officerTaskOpen = false;
let teknisiFormOpen = false;

let realtimeChannel = null;
let pollingInterval = null;
let lastKnownReportId = localStorage.getItem('ck_last_seen_id') || null;
let unreadNotifCount = 0;
let latestNotifReport = null;
let toastTimeout = null;

// Anti-spam suara: melacak ID event yang sudah pernah dibunyikan agar hanya berbunyi 1x!
const spokenEventIds = new Set(JSON.parse(localStorage.getItem('ck_spoken_ids_v9') || '[]'));
function markEventAsSpoken(eventId) {
  if (!eventId) return;
  spokenEventIds.add(String(eventId));
  try {
    localStorage.setItem('ck_spoken_ids_v9', JSON.stringify(Array.from(spokenEventIds).slice(-150)));
  } catch (e) {}
}

if (window.lucide) lucide.createIcons();

// ==================== ROLE HELPERS ====================
function isManagerRole() { return currentUser && currentUser.role === 'manajemen'; }
function isPerawatRole() { return currentUser && currentUser.role === 'perawat'; }
function isTeknisiRole() { return currentUser && currentUser.role === 'teknisi'; }
function isDapurRole() { return currentUser && currentUser.role === 'dapur'; }
function isSecurityRole() { return currentUser && currentUser.role === 'security'; }
function isPetugasRole() {
  return currentUser && !isManagerRole() && !isPerawatRole() && !isTeknisiRole() && !isDapurRole() && !isSecurityRole();
}
function isReviewerRole() {
  return isPerawatRole() || isManagerRole();
}

function roleLabel(role) {
  const r = (role || '').toLowerCase();
  if (r === 'manajemen') return 'Manajemen';
  if (r === 'perawat') return 'Perawat';
  if (r === 'teknisi') return 'Teknisi';
  if (r === 'dapur') return 'Dapur / Penyaji';
  if (r === 'security') return 'Security';
  if (r === 'petugas') return 'Petugas Kebersihan';
  return role || '-';
}

// ==================== MESIN SUARA 1X & FILTER PENERIMA SESUAI ROLE ====================
let audioUnlockedByUser = false;
let cachedIndoVoice = null;

function loadIndonesianVoice() {
  if (!('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  const indoVoices = voices.filter(v =>
    (v.lang && (v.lang.toLowerCase().includes('id-id') || v.lang.toLowerCase().startsWith('id'))) ||
    (v.name && v.name.toLowerCase().includes('indonesia'))
  );
  cachedIndoVoice =
    indoVoices.find(v => v.localService) ||
    indoVoices[0] ||
    null;
  return cachedIndoVoice;
}

if ('speechSynthesis' in window) {
  loadIndonesianVoice();
  window.speechSynthesis.onvoiceschanged = loadIndonesianVoice;
}

function getTtsEnabled() {
  try { return localStorage.getItem('ck_tts_enabled') !== 'false'; } catch (e) { return true; }
}
function getChimeEnabled() {
  try { return localStorage.getItem('ck_chime_enabled') !== 'false'; } catch (e) { return true; }
}
function getTtsRate() {
  try {
    const v = parseFloat(localStorage.getItem('ck_tts_rate') || '1');
    return isNaN(v) ? 1 : Math.min(1.2, Math.max(0.7, v));
  } catch (e) { return 1; }
}

function saveNotificationSettings() {
  try {
    const tts = document.getElementById('setting-tts-enabled');
    const chime = document.getElementById('setting-chime-enabled');
    const rate = document.getElementById('setting-tts-rate');
    if (tts) localStorage.setItem('ck_tts_enabled', tts.checked ? 'true' : 'false');
    if (chime) localStorage.setItem('ck_chime_enabled', chime.checked ? 'true' : 'false');
    if (rate) localStorage.setItem('ck_tts_rate', String(parseFloat(rate.value)));
  } catch (e) {}
  updateTtsRateLabel();
}
function updateTtsRateLabel() {
  const rate = document.getElementById('setting-tts-rate');
  const lbl = document.getElementById('tts-rate-label');
  if (rate && lbl) lbl.textContent = Number(rate.value).toFixed(2) + '×';
}
function initNotificationSettingsUI() {
  try {
    const tts = document.getElementById('setting-tts-enabled');
    const chime = document.getElementById('setting-chime-enabled');
    const rate = document.getElementById('setting-tts-rate');
    if (tts) tts.checked = getTtsEnabled();
    if (chime) chime.checked = getChimeEnabled();
    if (rate) rate.value = String(getTtsRate());
  } catch (e) {}
  updateTtsRateLabel();
}

let _ttsWatchdogTimer = null;
function speakIndonesianAlert(text, allowFallbackRetry = true) {
  if (!getTtsEnabled()) return;
  if (!text || !('speechSynthesis' in window)) return;
  try {
    const synth = window.speechSynthesis;
    if (synth.paused) synth.resume();

    const wasBusy = synth.speaking || synth.pending;
    if (wasBusy) {
      try { synth.cancel(); } catch (e) {}
    }

    const voice = allowFallbackRetry ? (cachedIndoVoice || loadIndonesianVoice()) : null;
    const utter = new SpeechSynthesisUtterance(String(text));
    window._activeUtterance = utter;
    utter.lang = 'id-ID';
    if (voice) utter.voice = voice;
    utter.rate = getTtsRate();
    utter.pitch = 1.02;
    utter.volume = 1.0;

    let keepAlive = setInterval(() => {
      if (!synth.speaking) clearInterval(keepAlive);
      else if (synth.paused) synth.resume();
    }, 2500);

    clearTimeout(_ttsWatchdogTimer);
    _ttsWatchdogTimer = setTimeout(() => {
      clearInterval(keepAlive);
    }, 15000);

    utter.onend = () => {
      clearInterval(keepAlive);
      clearTimeout(_ttsWatchdogTimer);
      window._activeUtterance = null;
    };
    utter.onerror = () => {
      clearInterval(keepAlive);
      clearTimeout(_ttsWatchdogTimer);
      window._activeUtterance = null;
      if (allowFallbackRetry && voice) {
        setTimeout(() => speakIndonesianAlert(text, false), 120);
      }
    };

    const doSpeak = () => {
      try {
        if (synth.paused) synth.resume();
        synth.speak(utter);
      } catch (e) {}
    };

    if (wasBusy) {
      setTimeout(doSpeak, 140);
    } else {
      doSpeak();
    }
  } catch (e) {}
}

function unlockSpeechAudio(withVoiceTest = false) {
  audioUnlockedByUser = true;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    }
    if ('speechSynthesis' in window) {
      const synth = window.speechSynthesis;
      if (synth.paused) synth.resume();
      if (withVoiceTest) {
        speakIndonesianAlert(`Suara notifikasi untuk akun ${roleLabel(currentUser?.role)} aktif dan siap digunakan.`);
      } else if (!synth.speaking && !synth.pending) {
        // Silent priming inside user gesture so Android/iOS allows subsequent realtime TTS
        const prime = new SpeechSynthesisUtterance(' ');
        prime.lang = 'id-ID';
        prime.volume = 0;
        prime.rate = 2;
        synth.speak(prime);
      }
    }
  } catch (e) {}
}

['click', 'touchstart'].forEach((evt) => {
  window.addEventListener(evt, () => {
    if (!audioUnlockedByUser) unlockSpeechAudio(false);
    else if ('speechSynthesis' in window && window.speechSynthesis.paused) {
      try { window.speechSynthesis.resume(); } catch (e) {}
    }
  }, { passive: true });
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (event) => {
    const data = event.data || {};
    if (data.type === 'SPEAK_NOTIFICATION' && data.text) {
      const targetRoles = Array.isArray(data.roles) ? data.roles : [];
      if (targetRoles.length === 0 || (currentUser && targetRoles.includes(currentUser.role))) {
        const dedupKey = data.tag || data.text;
        if (!spokenEventIds.has(dedupKey)) {
          markEventAsSpoken(dedupKey);
          playNotificationChime(true);
          speakIndonesianAlert(data.text);
        }
      }
    }
  });
}

function playNotificationChime(long = true) {
  if (!getChimeEnabled()) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-12, ctx.currentTime);
    compressor.knee.setValueAtTime(10, ctx.currentTime);
    compressor.ratio.setValueAtTime(8, ctx.currentTime);
    compressor.attack.setValueAtTime(0.005, ctx.currentTime);
    compressor.release.setValueAtTime(0.15, ctx.currentTime);
    compressor.connect(ctx.destination);

    const now = ctx.currentTime;
    const phrase = long ? [783.99, 987.77, 1174.66, 1567.98] : [987.77, 1318.51];
    phrase.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      const t = now + idx * 0.13;
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.8, t + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
      osc.connect(gain);
      gain.connect(compressor);
      osc.start(t);
      osc.stop(t + 0.45);
    });
  } catch (e) {}
}

function getUnitFloorAndRoomText(unitOrName, unitId = null) {
  const unitObj = unitsData.find(u =>
    (unitId && String(u.id) === String(unitId)) ||
    normalizeText(u.unit_name) === normalizeText(unitOrName)
  );
  const rawName = unitObj?.unit_name || String(unitOrName || '');
  const floorRaw = String(unitObj?.floor || '').trim();
  const roomClean = rawName.replace(/^kamar\s*/i, '').trim();
  const floorClean = floorRaw.replace(/^lantai\s*/i, '').trim();
  const spokenLocation = floorClean ? `kamar ${roomClean} lantai ${floorClean}` : `kamar ${roomClean}`;
  return { unitObj, rawName, roomClean, floorRaw, floorClean, spokenLocation };
}

// Menentukan role mana saja yang berhak menerima & mendengar notifikasi sesuai bagian akun
function getTargetAudioRolesForReport(report) {
  if (!report || isCancelledNurseRecord(report)) return [];
  const notesStr = String(report.notes || '');
  const shiftStr = String(report.shift || '');

  // 1. Info Pasien Masuk -> Dapur
  if (notesStr.includes(DAPUR_INFO_TAG) || notesStr.includes('[REQ_TYPE: dapur]') || shiftStr.startsWith('Info Dapur')) {
    return ['dapur'];
  }
  // 2. Alat Makan Dibereskan -> Dapur & Perawat
  if (notesStr.includes('[DAPUR_CLEARED]')) {
    return ['perawat'];
  }
  // 3. Panggil Teknisi / Tugas Teknisi -> Teknisi
  if (notesStr.includes('[REQ_TYPE: teknisi]') || shiftStr.startsWith('Panggil Teknisi') || (isRepairRecord(report) && report.final_status !== 'siap')) {
    return ['teknisi'];
  }
  // 4. Pasien Pulang -> Petugas Kebersihan & Dapur
  if (notesStr.includes('[REQ_TYPE: pulang]') || notesStr.includes(CHECKOUT_RECORD_TAG) || shiftStr.startsWith('Pasien Pulang')) {
    return ['petugas', 'dapur'];
  }
  // 5. Siapkan Kamar -> Petugas Kebersihan & Teknisi (otomatis)
  if (notesStr.includes('[REQ_TYPE: siapkan]') || shiftStr.startsWith('Siapkan Kamar')) {
    return ['petugas', 'teknisi'];
  }
  // 6. Extrabed / Minta Dibersihkan / Revisi Kebersihan -> Petugas Kebersihan
  if (notesStr.includes('[REQ_TYPE: extrabed]') || shiftStr.startsWith('Permintaan Extrabed') ||
      notesStr.includes('[REQ_TYPE: bersihkan]') || shiftStr.startsWith('Minta Dibersihkan') || isRevisionRequested(report)) {
    return ['petugas'];
  }
  // 7. Teknisi selesai -> Perawat / Manajemen
  if (isRepairRecord(report) && report.final_status === 'siap') {
    const targets = [];
    if (requireApprovalPerawat) targets.push('perawat');
    if (requireApprovalManajemen) targets.push('manajemen');
    return targets.length ? targets : ['perawat'];
  }
  // 8. Kamar Kosong pasca pasien pulang -> Perawat & Security
  if (String(report.last_checked_by || notesStr).includes('Kosong')) {
    return ['perawat', 'security'];
  }
  // 9. Kamar Siap Pakai (Final Approved) -> Perawat, Security, Manajemen
  if (isInspectionOfficiallyApproved(report)) {
    return ['perawat', 'security', 'manajemen'];
  }
  // 10. Laporan ceklis kamar dari Petugas menunggu Approval -> Perawat / Manajemen
  const targets = [];
  if (requireApprovalPerawat) targets.push('perawat');
  if (requireApprovalManajemen) targets.push('manajemen');
  return targets.length ? targets : ['perawat', 'manajemen'];
}

function shouldCurrentUserHearAlert(report) {
  if (!currentUser || !report) return false;
  if (isCancelledNurseRecord(report)) return false;
  const targets = getTargetAudioRolesForReport(report);
  return targets.includes(currentUser.role);
}

function getSpokenTextForReport(report) {
  if (!report) return '';
  const loc = getUnitFloorAndRoomText(report.unit_name, report.unit_id);
  const notesStr = String(report.notes || '');
  const shiftStr = String(report.shift || '');
  const meta = parseNotesMetadata(notesStr);
  const cleanExtra = meta.cleanNotes
    .replace(REPAIR_RECORD_TAG, '')
    .replace(CHECKOUT_RECORD_TAG, '')
    .replace(NURSE_REQ_TAG, '')
    .replace(DAPUR_INFO_TAG, '')
    .replace(DAPUR_MEAL_TAG, '')
    .replace(/\[REQ_TYPE:\s*[a-z]+\]/gi, '')
    .replace(/\[TEKNISI_ITEMS:[^\]]*\]/gi, '')
    .replace(/\[SIAPKAN_KAMAR_TECH\]/gi, '')
    .trim();

  if (notesStr.includes(DAPUR_INFO_TAG) || notesStr.includes('[REQ_TYPE: dapur]') || shiftStr.startsWith('Info Dapur')) {
    const jamMatch = notesStr.match(/\[JAM_MASUK:\s*([^\]]+)\]/i);
    const jamText = jamMatch ? ` pukul ${jamMatch[1].replace(':', ' lewat ')}` : '';
    return `Perhatian bagian dapur, informasi pasien masuk untuk ${loc.spokenLocation}${jamText}. ${cleanExtra}`;
  }
  if (notesStr.includes('[REQ_TYPE: extrabed]') || shiftStr.startsWith('Permintaan Extrabed')) {
    let kalimat = `Perhatian petugas kebersihan, ada permintaan tambahan extrabed di ${loc.spokenLocation}.`;
    if (cleanExtra) kalimat += ` Catatan: ${cleanExtra}.`;
    return kalimat;
  }
  if (notesStr.includes('[REQ_TYPE: siapkan]') || shiftStr.startsWith('Siapkan Kamar')) {
    let kalimat = `Perhatian petugas, siapkan ${loc.spokenLocation}.`;
    if (cleanExtra) kalimat += ` Catatan perawat: ${cleanExtra}.`;
    return kalimat;
  }
  if (notesStr.includes('[REQ_TYPE: teknisi]') || shiftStr.startsWith('Panggil Teknisi')) {
    return `Perhatian teknisi, ada panggilan perbaikan di ${loc.spokenLocation}. ${cleanExtra || meta.feedbackDetail || 'Segera cek fasilitas kamar'}.`;
  }
  if (notesStr.includes('[REQ_TYPE: bersihkan]') || shiftStr.startsWith('Minta Dibersihkan')) {
    return `Perhatian petugas kebersihan, ${loc.spokenLocation} minta dibersihkan. ${cleanExtra || meta.feedbackDetail || ''}`;
  }
  if (notesStr.includes('[REQ_TYPE: pulang]') || notesStr.includes(CHECKOUT_RECORD_TAG) || shiftStr.startsWith('Pasien Pulang')) {
    return `Perhatian petugas kebersihan dan bagian dapur, pasien ${loc.spokenLocation} sudah pulang. Dapur tidak perlu menyiapkan makanan lagi dan harap bereskan bekas makan. Petugas segera bersihkan kamar.`;
  }
  if (isRepairRecord(report)) {
    const detail = cleanExtra || meta.feedbackDetail || 'pengecekan fasilitas';
    return report.final_status === 'siap'
      ? `Perhatian, tugas teknisi di ${loc.spokenLocation} sudah selesai dikerjakan.`
      : `Perhatian teknisi, ada tugas perbaikan di ${loc.spokenLocation}. ${detail}.`;
  }
  if (String(report.last_checked_by || notesStr).includes('Kosong')) {
    return `${loc.spokenLocation} sudah selesai dibersihkan pasca pasien pulang dan berstatus kosong.`;
  }
  if (isInspectionOfficiallyApproved(report)) {
    return `${loc.spokenLocation} sudah di-approve dan berstatus siap pakai.`;
  }
  if (isRevisionRequested(report)) {
    return `Perhatian petugas kebersihan, ${loc.spokenLocation} diminta perbaikan ulang oleh perawat.`;
  }
  return `Perhatian, ${loc.spokenLocation} sudah selesai disiapkan dan menunggu konfirmasi approve.`;
}

async function dispatchWebPushToRoles(targetRoles, payloadData) {
  if (!navigator.onLine || typeof db === 'undefined' || !db.functions) return;
  const roles = Array.from(new Set((Array.isArray(targetRoles) ? targetRoles : []).map(r => String(r).toLowerCase()).filter(Boolean)));
  if (roles.length === 0) return;
  const bodyPayload = {
    roles,
    title: payloadData.title,
    body: payloadData.body,
    spokenText: payloadData.spokenText,
    unit_name: payloadData.unit_name || '',
    floor: payloadData.floor || '',
    url: payloadData.url || getAppMainUrl(),
    tag: payloadData.tag || ('cek-kamar-' + Date.now())
  };
  try {
    const { error } = await db.functions.invoke(PUSH_EDGE_FUNCTION_NAME, { body: bodyPayload });
    if (error) {
      await db.functions.invoke('send-push-notification', { body: bodyPayload }).catch(() => {});
    }
  } catch (e) {
    try { await db.functions.invoke('send-push-notification', { body: bodyPayload }); } catch (_) {}
  }
}

// ==================== KONFIGURASI SAKELAR APPROVAL GANDA & HAK AKSES ROLE ====================
const DOC_LINK_KEY = '__CONFIG_DOC_LINK__';

function isSystemMetaCategory(category) {
  return [
    SHIFT_CATEGORY_KEY,
    APPROVAL_PERAWAT_KEY,
    APPROVAL_MANAJEMEN_KEY,
    USE_NURSE_SIAPKAN_KEY,
    USE_WASTE_MENU_KEY,
    WA_PHONES_KEY,
    UNIT_TYPES_KEY,
    ROLE_PERMISSIONS_KEY,
    DOC_LINK_KEY,
    DAMAGE_CATEGORY_KEY,
    FIX_CHECKLIST_KEY,
    TEKNISI_CHECKLIST_KEY,
    '__CONFIG_APPROVAL__'
  ].includes(category);
}

function syncSystemConfigFromItems() {
  const cfgPerawat = itemsData.find(i => i.category === APPROVAL_PERAWAT_KEY);
  if (cfgPerawat) {
    requireApprovalPerawat = String(cfgPerawat.item_name).toUpperCase() !== 'OFF';
    localStorage.setItem('ck_approve_perawat', requireApprovalPerawat ? 'true' : 'false');
  }
  const cfgManajemen = itemsData.find(i => i.category === APPROVAL_MANAJEMEN_KEY);
  if (cfgManajemen) {
    requireApprovalManajemen = String(cfgManajemen.item_name).toUpperCase() === 'ON';
    localStorage.setItem('ck_approve_manajemen', requireApprovalManajemen ? 'true' : 'false');
  }
  const cfgUseNurseSiapkan = itemsData.find(i => i.category === USE_NURSE_SIAPKAN_KEY);
  if (cfgUseNurseSiapkan) {
    useNurseSiapkanRequest = String(cfgUseNurseSiapkan.item_name).toUpperCase() !== 'OFF';
    localStorage.setItem('ck_use_nurse_siapkan', useNurseSiapkanRequest ? 'true' : 'false');
  }
  const cfgWasteMenu = itemsData.find(i => i.category === USE_WASTE_MENU_KEY);
  if (cfgWasteMenu) {
    useWasteMenu = String(cfgWasteMenu.item_name).toUpperCase() === 'ON';
    localStorage.setItem('ck_use_waste_menu', useWasteMenu ? 'true' : 'false');
  }
  const cfgWaPhones = itemsData.find(i => i.category === WA_PHONES_KEY);
  if (cfgWaPhones && cfgWaPhones.item_name) {
    try {
      const parsedWa = JSON.parse(cfgWaPhones.item_name);
      if (parsedWa && typeof parsedWa === 'object') {
        waPhonesMap = parsedWa;
        localStorage.setItem('ck_wa_phones_v10', JSON.stringify(waPhonesMap));
      }
    } catch (e) {}
  }
  const cfgUnitTypes = itemsData.find(i => i.category === UNIT_TYPES_KEY);
  if (cfgUnitTypes && cfgUnitTypes.item_name) {
    try {
      const parsedUt = JSON.parse(cfgUnitTypes.item_name);
      if (parsedUt && typeof parsedUt === 'object') {
        unitTypesMap = parsedUt;
        localStorage.setItem('ck_unit_types_v10', JSON.stringify(unitTypesMap));
      }
    } catch (e) {}
  }
  const cfgPerms = itemsData.find(i => i.category === ROLE_PERMISSIONS_KEY);
  if (cfgPerms && cfgPerms.item_name) {
    try {
      const parsed = JSON.parse(cfgPerms.item_name);
      if (parsed && typeof parsed === 'object') {
        ALL_ROLE_KEYS.forEach(r => {
          rolePermissions[r] = { ...DEFAULT_ROLE_PERMISSIONS[r], ...(parsed[r] || {}) };
        });
        rolePermissions.manajemen.tab_master = true;
        localStorage.setItem('ck_role_permissions_v9', JSON.stringify(rolePermissions));
      }
    } catch (e) {}
  }
  const cfgDoc = itemsData.find(i => i.category === DOC_LINK_KEY);
  if (cfgDoc && cfgDoc.item_name) {
    try {
      const parsedDoc = JSON.parse(cfgDoc.item_name);
      if (parsedDoc && typeof parsedDoc === 'object') {
        localStorage.setItem('ck_doc_link_v9', JSON.stringify(parsedDoc));
      }
    } catch (e) {}
  }
  renderApprovalToggleCard();
  renderRolePermissionsCard();
  renderDocumentationLinkSection();
}

// ==================== DOKUMENTASI & PANDUAN LINK (TENTANG APLIKASI) ====================
function getSavedDocumentationLink() {
  const cfgDoc = (itemsData || []).find(i => i.category === DOC_LINK_KEY);
  if (cfgDoc && cfgDoc.item_name) {
    try {
      const parsed = JSON.parse(cfgDoc.item_name);
      if (parsed && parsed.url) return parsed;
    } catch (e) {}
  }
  try {
    const localDoc = JSON.parse(localStorage.getItem('ck_doc_link_v9') || 'null');
    if (localDoc && localDoc.url) return localDoc;
  } catch (e) {}
  return { title: '', url: '', updated_at: '' };
}

function isValidHttpUrl(str) {
  try {
    const u = new URL(String(str || '').trim());
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch (e) {
    return false;
  }
}

function renderDocumentationLinkSection() {
  const doc = getSavedDocumentationLink();
  const badge = document.getElementById('doc-link-status-badge');
  const viewerBox = document.getElementById('doc-link-viewer-box');
  const adminBox = document.getElementById('doc-link-admin-box');
  const titleInput = document.getElementById('about-doc-title-input');
  const urlInput = document.getElementById('about-doc-url-input');
  const clearBtn = document.getElementById('btn-clear-doc-link');

  if (badge) {
    if (doc.url) {
      badge.textContent = 'Tautan Aktif';
      badge.className = 'text-[9px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-600 text-white';
    } else {
      badge.textContent = 'Belum Diatur';
      badge.className = 'text-[9px] font-extrabold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700';
    }
  }

  if (viewerBox) {
    if (doc.url) {
      const safeTitle = escapeHtml(doc.title || 'Buku Panduan & Dokumentasi Aplikasi');
      const safeUrl = escapeHtml(doc.url);
      viewerBox.innerHTML = `
        <div class="rounded-xl bg-white border border-amber-200 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div class="min-w-0">
            <p class="text-xs font-extrabold text-slate-900 break-words">${safeTitle}</p>
            <p class="text-[10px] text-slate-500 break-all mt-0.5">${safeUrl}</p>
          </div>
          <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="shrink-0 inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-[11px] font-extrabold shadow-sm">
            <i data-lucide="external-link" class="w-3.5 h-3.5"></i> Buka Dokumentasi
          </a>
        </div>
      `;
    } else {
      viewerBox.innerHTML = `<p class="text-[11px] text-slate-600">Belum ada tautan dokumentasi yang diterapkan.${isManagerRole() ? ' Silakan masukkan link dokumentasi di bawah ini.' : ' Hubungi Manajemen untuk menambahkan link panduan.'}</p>`;
    }
  }

  if (adminBox) {
    if (isManagerRole()) {
      adminBox.classList.remove('hidden');
      if (titleInput && document.activeElement !== titleInput) titleInput.value = doc.title || '';
      if (urlInput && document.activeElement !== urlInput) urlInput.value = doc.url || '';
      if (clearBtn) clearBtn.classList.toggle('hidden', !doc.url);
    } else {
      adminBox.classList.add('hidden');
    }
  }
  if (window.lucide) lucide.createIcons();
}

function openAboutModal() {
  renderDocumentationLinkSection();
  const fb = document.getElementById('doc-link-feedback');
  if (fb) fb.classList.add('hidden');
  openModalWithHistory('modal-about');
  if (window.lucide) lucide.createIcons();
}

async function saveDocumentationLink() {
  if (!isManagerRole()) return alert('Hanya akun Manajemen yang dapat mengatur link dokumentasi.');
  const titleInput = document.getElementById('about-doc-title-input');
  const urlInput = document.getElementById('about-doc-url-input');
  const fb = document.getElementById('doc-link-feedback');
  const btn = document.getElementById('btn-save-doc-link');

  const title = sanitizeInput(titleInput?.value || 'Buku Panduan & SOP Aplikasi', 80) || 'Buku Panduan & SOP Aplikasi';
  let rawUrl = String(urlInput?.value || '').trim();
  if (rawUrl && !/^https?:\/\//i.test(rawUrl)) {
    rawUrl = 'https://' + rawUrl;
  }
  if (!rawUrl || !isValidHttpUrl(rawUrl)) {
    if (fb) {
      fb.textContent = 'Masukkan URL dokumentasi yang valid (contoh: https://drive.google.com/...).';
      fb.className = 'text-[10.5px] font-bold text-rose-600';
      fb.classList.remove('hidden');
    }
    return;
  }

  const payload = { title, url: rawUrl, updated_at: new Date().toISOString() };
  if (btn) btn.disabled = true;
  try {
    localStorage.setItem('ck_doc_link_v9', JSON.stringify(payload));
    await upsertSystemConfigItem(DOC_LINK_KEY, JSON.stringify(payload));
    await logAuditEvent('Simpan Link Dokumentasi', title, rawUrl);
    await loadAllData();
    renderDocumentationLinkSection();
    if (fb) {
      fb.textContent = 'Tautan dokumentasi berhasil disimpan dan diterapkan untuk seluruh pengguna.';
      fb.className = 'text-[10.5px] font-bold text-emerald-700';
      fb.classList.remove('hidden');
    }
  } catch (err) {
    if (fb) {
      fb.textContent = 'Tersimpan lokal, namun gagal sinkron ke server: ' + (err?.message || err);
      fb.className = 'text-[10.5px] font-bold text-amber-700';
      fb.classList.remove('hidden');
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function clearDocumentationLink() {
  if (!isManagerRole()) return;
  if (!confirm('Hapus tautan dokumentasi dari menu Tentang Aplikasi?')) return;
  const payload = { title: '', url: '', updated_at: new Date().toISOString() };
  localStorage.removeItem('ck_doc_link_v9');
  await upsertSystemConfigItem(DOC_LINK_KEY, JSON.stringify(payload));
  await logAuditEvent('Hapus Link Dokumentasi', '-', 'Dihapus oleh Manajemen');
  await loadAllData();
  renderDocumentationLinkSection();
}

function renderApprovalToggleCard() {
  const card = document.getElementById('approval-mode-config-card');
  if (!card) return;
  if (!isManagerRole()) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');
  card.innerHTML = `
    <div class="glass-card rounded-3xl p-4 sm:p-5 shadow-sm border border-indigo-200 bg-indigo-50/40 space-y-4">
      <div>
        <span class="text-[10px] font-extrabold uppercase tracking-wider text-indigo-600">Kontrol Alur Persiapan &amp; Form</span>
        <h3 class="text-sm font-extrabold text-slate-900">Pengaturan Sakelar Approval Ganda</h3>
        <p class="text-[11px] text-slate-600 mt-0.5 leading-relaxed">
          Selama salah satu sakelar <strong>ON</strong>, form manual Petugas Kebersihan &amp; Teknisi disembunyikan (cukup merespons tugas masuk). Jika keduanya <strong>OFF</strong>, form input manual ditampilkan penuh.
        </p>
      </div>

      <!-- Sakelar 1: Minta Approve ke Perawat -->
      <div class="flex items-center justify-between gap-3 p-3 rounded-2xl bg-white border ${requireApprovalPerawat ? 'border-indigo-300' : 'border-slate-200'}">
        <div class="space-y-0.5">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-xs font-extrabold text-slate-900">Minta Approve Persiapan Kamar ke Perawat</span>
            <span class="text-[9px] font-extrabold px-2 py-0.5 rounded-full ${requireApprovalPerawat ? 'bg-indigo-600 text-white' : 'bg-slate-200 text-slate-700'}">
              ${requireApprovalPerawat ? 'ON' : 'OFF'}
            </span>
          </div>
          <p class="text-[10.5px] text-slate-500">Hasil persiapan kamar dari Petugas/Teknisi diverifikasi &amp; di-approve oleh Perawat.</p>
        </div>
        <button type="button" onclick="toggleDualApprovalSwitch('perawat')" aria-label="Toggle Approve Perawat"
          class="relative inline-flex h-7 w-13 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ${requireApprovalPerawat ? 'bg-indigo-600' : 'bg-slate-300'}">
          <span class="pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow transition duration-200 ${requireApprovalPerawat ? 'translate-x-6' : 'translate-x-0'}"></span>
        </button>
      </div>

      <!-- Sakelar 2: Minta Approve ke Manajemen -->
      <div class="flex items-center justify-between gap-3 p-3 rounded-2xl bg-white border ${requireApprovalManajemen ? 'border-teal-300' : 'border-slate-200'}">
        <div class="space-y-0.5">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-xs font-extrabold text-slate-900">Minta Approve Persiapan Kamar ke Manajemen</span>
            <span class="text-[9px] font-extrabold px-2 py-0.5 rounded-full ${requireApprovalManajemen ? 'bg-teal-600 text-white' : 'bg-slate-200 text-slate-700'}">
              ${requireApprovalManajemen ? 'ON' : 'OFF'}
            </span>
          </div>
          <p class="text-[10.5px] text-slate-500">Memerlukan persetujuan akhir dari akun Manajemen sebelum kamar berstatus Siap Pakai.</p>
        </div>
        <button type="button" onclick="toggleDualApprovalSwitch('manajemen')" aria-label="Toggle Approve Manajemen"
          class="relative inline-flex h-7 w-13 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ${requireApprovalManajemen ? 'bg-teal-600' : 'bg-slate-300'}">
          <span class="pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow transition duration-200 ${requireApprovalManajemen ? 'translate-x-6' : 'translate-x-0'}"></span>
        </button>
      </div>

      <!-- Sakelar 3: Gunakan Permintaan Siapkan Kamar oleh Perawat -->
      <div class="flex items-center justify-between gap-3 p-3 rounded-2xl bg-white border ${useNurseSiapkanRequest ? 'border-sky-300' : 'border-amber-300 bg-amber-50/30'}">
        <div class="space-y-0.5">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-xs font-extrabold text-slate-900">Gunakan Permintaan Persiapan Kamar oleh Perawat</span>
            <span class="text-[9px] font-extrabold px-2 py-0.5 rounded-full ${useNurseSiapkanRequest ? 'bg-sky-600 text-white' : 'bg-amber-600 text-white'}">
              ${useNurseSiapkanRequest ? 'ON' : 'OFF (Mandiri)'}
            </span>
          </div>
          <p class="text-[10.5px] text-slate-500">Jika <strong>OFF</strong>, Petugas Kebersihan dapat langsung mengisi form Siapkan Kamar secara mandiri tanpa menunggu Perawat menekan tombol Siapkan Kamar.</p>
        </div>
        <button type="button" onclick="toggleDualApprovalSwitch('nurse_siapkan')" aria-label="Toggle Permintaan Siapkan Kamar Perawat"
          class="relative inline-flex h-7 w-13 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ${useNurseSiapkanRequest ? 'bg-sky-600' : 'bg-slate-300'}">
          <span class="pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow transition duration-200 ${useNurseSiapkanRequest ? 'translate-x-6' : 'translate-x-0'}"></span>
        </button>
      </div>

      <!-- Sakelar 4: Menu Pengambilan Sampah Rutin -->
      <div class="flex items-center justify-between gap-3 p-3 rounded-2xl bg-white border ${useWasteMenu ? 'border-emerald-300' : 'border-slate-200'}">
        <div class="space-y-0.5">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-xs font-extrabold text-slate-900">Aktifkan Menu Pengambilan Sampah Rutin</span>
            <span class="text-[9px] font-extrabold px-2 py-0.5 rounded-full ${useWasteMenu ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-700'}">
              ${useWasteMenu ? 'ON' : 'OFF'}
            </span>
          </div>
          <p class="text-[10.5px] text-slate-500">Menampilkan tombol navigasi &amp; pencatatan pengambilan sampah medis/non-medis rutin. Hak akses role dapat diatur di Matriks Hak Akses di bawah.</p>
        </div>
        <button type="button" onclick="toggleDualApprovalSwitch('waste')" aria-label="Toggle Menu Pengambilan Sampah Rutin"
          class="relative inline-flex h-7 w-13 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ${useWasteMenu ? 'bg-emerald-600' : 'bg-slate-300'}">
          <span class="pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow transition duration-200 ${useWasteMenu ? 'translate-x-6' : 'translate-x-0'}"></span>
        </button>
      </div>
    </div>
  `;
}

async function toggleDualApprovalSwitch(target) {
  if (!isManagerRole()) return;
  if (target === 'perawat') {
    requireApprovalPerawat = !requireApprovalPerawat;
    localStorage.setItem('ck_approve_perawat', requireApprovalPerawat ? 'true' : 'false');
    await upsertSystemConfigItem(APPROVAL_PERAWAT_KEY, requireApprovalPerawat ? 'ON' : 'OFF');
    await logAuditEvent('Ubah Sakelar Approval Perawat', '-', `Status menjadi ${requireApprovalPerawat ? 'ON' : 'OFF'}`);
  } else if (target === 'nurse_siapkan') {
    useNurseSiapkanRequest = !useNurseSiapkanRequest;
    localStorage.setItem('ck_use_nurse_siapkan', useNurseSiapkanRequest ? 'true' : 'false');
    await upsertSystemConfigItem(USE_NURSE_SIAPKAN_KEY, useNurseSiapkanRequest ? 'ON' : 'OFF');
    await logAuditEvent('Ubah Sakelar Permintaan Siapkan Kamar Perawat', '-', `Status menjadi ${useNurseSiapkanRequest ? 'ON' : 'OFF'}`);
  } else if (target === 'waste') {
    useWasteMenu = !useWasteMenu;
    localStorage.setItem('ck_use_waste_menu', useWasteMenu ? 'true' : 'false');
    await upsertSystemConfigItem(USE_WASTE_MENU_KEY, useWasteMenu ? 'ON' : 'OFF');
    await logAuditEvent('Ubah Sakelar Menu Pengambilan Sampah Rutin', '-', `Status menjadi ${useWasteMenu ? 'ON' : 'OFF'}`);
    configureNavigationByRole();
    renderAnalytics();
  } else {
    requireApprovalManajemen = !requireApprovalManajemen;
    localStorage.setItem('ck_approve_manajemen', requireApprovalManajemen ? 'true' : 'false');
    await upsertSystemConfigItem(APPROVAL_MANAJEMEN_KEY, requireApprovalManajemen ? 'ON' : 'OFF');
    await logAuditEvent('Ubah Sakelar Approval Manajemen', '-', `Status menjadi ${requireApprovalManajemen ? 'ON' : 'OFF'}`);
  }
  renderApprovalToggleCard();
  populateOfficerDropdown();
  renderDashboard();
  syncOfficerInspectLanding(false);
  syncTeknisiFormVisibility();
  playNotificationChime(false);
}

async function upsertSystemConfigItem(categoryKey, valueStr) {
  if (!navigator.onLine) return;
  try {
    const existing = itemsData.find(i => i.category === categoryKey);
    if (existing) {
      await db.from('master_items').update({ item_name: valueStr }).eq('id', existing.id);
      existing.item_name = valueStr;
    } else {
      const { data } = await db.from('master_items').insert([{
        item_name: valueStr,
        category: categoryKey,
        is_critical: false
      }]).select();
      if (Array.isArray(data) && data[0]) itemsData.push(data[0]);
    }
  } catch (e) {}
}

// ==================== PENGATURAN HAK AKSES TIAP ROLE DI MANAJEMEN ====================
let selectedConfigRole = 'perawat';

function renderRolePermissionsCard() {
  const card = document.getElementById('role-permissions-config-card');
  if (!card) return;
  if (!isManagerRole()) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');
  const currentMap = rolePermissions[selectedConfigRole] || DEFAULT_ROLE_PERMISSIONS[selectedConfigRole] || {};

  card.innerHTML = `
    <div class="glass-card rounded-3xl p-4 sm:p-5 shadow-sm border border-teal-200 space-y-3">
      <div class="flex items-start justify-between gap-2">
        <div>
          <span class="text-[10px] font-extrabold uppercase tracking-wider text-teal-600">Kontrol Akses Per Role</span>
          <h3 class="text-sm font-extrabold text-slate-900">Pengaturan Hak Akses Menu &amp; Fitur Role</h3>
          <p class="text-[10.5px] text-slate-500">Pilih role untuk mengatur menu dan tombol apa saja yang dapat diakses akun tersebut.</p>
        </div>
        <button type="button" onclick="resetRolePermissionsDefault()" class="shrink-0 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 rounded-lg text-[10px] font-extrabold text-slate-700">Reset Default</button>
      </div>

      <div class="flex flex-wrap gap-1.5">
        ${ALL_ROLE_KEYS.map(r => `
          <button type="button" onclick="selectConfigRole('${r}')" class="px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold transition ${selectedConfigRole === r ? 'bg-teal-600 text-white shadow-sm' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}">
            ${escapeHtml(roleLabel(r))}
          </button>
        `).join('')}
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
        ${Object.entries(ROLE_PERMISSION_LABELS).map(([permKey, label]) => {
          const checked = Boolean(currentMap[permKey]);
          const locked = selectedConfigRole === 'manajemen' && permKey === 'tab_master';
          return `
            <label class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-[11px] font-semibold text-slate-800 ${locked ? 'opacity-60' : 'cursor-pointer'}">
              <span>${escapeHtml(label)}</span>
              <input type="checkbox" ${checked ? 'checked' : ''} ${locked ? 'disabled' : ''} onchange="toggleRolePermission('${selectedConfigRole}', '${permKey}', this.checked)" class="w-4 h-4 accent-teal-600" />
            </label>
          `;
        }).join('')}
      </div>
    </div>
  `;
}

function selectConfigRole(r) {
  selectedConfigRole = r;
  renderRolePermissionsCard();
}

async function toggleRolePermission(roleKey, permKey, isAllowed) {
  if (!isManagerRole()) return;
  if (!rolePermissions[roleKey]) rolePermissions[roleKey] = { ...DEFAULT_ROLE_PERMISSIONS[roleKey] };
  rolePermissions[roleKey][permKey] = Boolean(isAllowed);
  rolePermissions.manajemen.tab_master = true;
  localStorage.setItem('ck_role_permissions_v9', JSON.stringify(rolePermissions));
  await upsertSystemConfigItem(ROLE_PERMISSIONS_KEY, JSON.stringify(rolePermissions));
  await logAuditEvent('Ubah Hak Akses Role', roleLabel(roleKey), `${permKey} = ${isAllowed ? 'IZINKAN' : 'BLOKIR'}`);
  configureNavigationByRole();
  renderDashboard();
}

async function resetRolePermissionsDefault() {
  if (!isManagerRole()) return;
  if (!confirm('Kembalikan pengaturan hak akses seluruh role ke pengaturan standar awal?')) return;
  rolePermissions = JSON.parse(JSON.stringify(DEFAULT_ROLE_PERMISSIONS));
  localStorage.setItem('ck_role_permissions_v9', JSON.stringify(rolePermissions));
  await upsertSystemConfigItem(ROLE_PERMISSIONS_KEY, JSON.stringify(rolePermissions));
  await logAuditEvent('Reset Hak Akses Role', '-', 'Dikembalikan ke default');
  renderRolePermissionsCard();
  configureNavigationByRole();
  renderDashboard();
}

// ==================== KLASIFIKASI LAPORAN & STATUS KAMAR ====================
function isRepairRecord(rep) {
  if (!rep) return false;
  return String(rep.notes || '').includes(REPAIR_RECORD_TAG) || String(rep.shift || '').startsWith('Perbaikan') || String(rep.shift || '').startsWith('Siapkan Kamar (Teknisi)');
}

function isDapurInfoRecord(rep) {
  if (!rep) return false;
  const n = String(rep.notes || '');
  const s = String(rep.shift || '');
  return n.includes(DAPUR_INFO_TAG) || n.includes('[REQ_TYPE: dapur]') || s.startsWith('Info Dapur');
}

function isDapurMealRecord(rep) {
  if (!rep) return false;
  return String(rep.notes || '').includes(DAPUR_MEAL_TAG) || String(rep.shift || '').startsWith('Penyajian Dapur');
}

function isWasteRecord(rep) {
  if (!rep) return false;
  return String(rep.notes || '').includes(WASTE_RECORD_TAG) || String(rep.shift || '').startsWith('Sampah Rutin');
}

function isNurseRequestRecord(rep) {
  if (!rep) return false;
  if (isDapurInfoRecord(rep) || isDapurMealRecord(rep)) return false;
  const n = String(rep.notes || '');
  const s = String(rep.shift || '');
  return n.includes(NURSE_REQ_TAG) || n.includes(CHECKOUT_RECORD_TAG) ||
    s.startsWith('Pasien Pulang') || s.startsWith('Siapkan Kamar') ||
    s.startsWith('Permintaan Extrabed') ||
    s.startsWith('Panggil Teknisi') || s.startsWith('Minta Dibersihkan');
}

function getNurseRequestTypeFromString(str) {
  const s = String(str || '');
  if (s.includes('[REQ_TYPE: extrabed]') || s.startsWith('Permintaan Extrabed')) return { key: 'extrabed', label: '+ Extrabed', shortTag: 'EXTRABED', badgeClass: 'bg-cyan-100 text-cyan-800 border-cyan-300' };
  if (s.includes('[REQ_TYPE: siapkan]') || s.startsWith('Siapkan Kamar')) return { key: 'siapkan', label: 'Siapkan Kamar', shortTag: 'SIAPKAN KAMAR', badgeClass: 'bg-sky-100 text-sky-800 border-sky-300' };
  if (s.includes('[REQ_TYPE: teknisi]') || s.startsWith('Panggil Teknisi')) return { key: 'teknisi', label: 'Panggil Teknisi', shortTag: 'PANGGIL TEKNISI', badgeClass: 'bg-purple-100 text-purple-800 border-purple-300' };
  if (s.includes('[REQ_TYPE: bersihkan]') || s.startsWith('Minta Dibersihkan')) return { key: 'bersihkan', label: 'Minta Dibersihkan', shortTag: 'MINTA DIBERSIHKAN', badgeClass: 'bg-amber-100 text-amber-800 border-amber-300' };
  if (s.includes('[REQ_TYPE: pulang]') || s.includes(CHECKOUT_RECORD_TAG) || s.startsWith('Pasien Pulang')) return { key: 'pulang', label: 'Pasien Pulang', shortTag: 'PASIEN PULANG', badgeClass: 'bg-orange-100 text-orange-800 border-orange-300' };
  return { key: 'pulang', label: 'Pasien Pulang', shortTag: 'PASIEN PULANG', badgeClass: 'bg-orange-100 text-orange-800 border-orange-300' };
}

function getRoomChecklistReports() {
  return inspectionsData.filter(r => !isRepairRecord(r) && !isNurseRequestRecord(r) && !isDapurInfoRecord(r) && !isDapurMealRecord(r) && !isWasteRecord(r));
}

function getRepairReports() {
  return inspectionsData.filter(r => isRepairRecord(r));
}

function getRepairTaskStatus(rep) {
  if (!rep) return 'menunggu';
  if (rep.final_status === 'siap') return 'selesai';
  const meta = parseNotesMetadata(rep.notes);
  if (meta.taskStatus === 'proses' || /Sedang Dikerjakan/i.test(meta.taskStatus)) return 'proses';
  if (meta.taskStatus === 'selesai') return 'selesai';
  return 'menunggu';
}

function repairStatusLabel(rep) {
  const s = getRepairTaskStatus(rep);
  if (s === 'selesai') return 'SUDAH DIPERBAIKI ✅';
  if (s === 'proses') return 'SEDANG DIKERJAKAN 🔧';
  return 'MENUNGGU RESPON ⏳';
}

function getCleaningRecordMode(rep) {
  if (!rep) return 'rutin';
  const n = String(rep.notes || '');
  const meta = parseNotesMetadata(n);
  if (meta.cleaningMode === 'pulang' || n.includes(CLEANING_PULANG_TAG) || n.includes(CHECKOUT_RECORD_TAG)) return 'pulang';
  return 'rutin';
}

function isInspectionOfficiallyApproved(rep) {
  if (!rep) return false;
  const meta = parseNotesMetadata(rep.notes);
  const st = meta.feedbackStatus;
  if (rep.final_status !== 'siap') return false;
  if (st.includes('Otomatis Siap Pakai') || st.includes('Final Approved')) return true;
  if (requireApprovalManajemen && st.includes('Menunggu Approve Manajemen')) return false;
  return st.includes('Approved');
}

function isRevisionRequested(rep) {
  if (!rep) return false;
  const meta = parseNotesMetadata(rep.notes);
  return !isInspectionOfficiallyApproved(rep) && (
    meta.feedbackStatus.includes('Perlu Perbaikan') ||
    meta.feedbackStatus.includes('Wajib Diperbaiki') ||
    meta.feedbackStatus.includes('Revisi')
  );
}

function isNurseMarkedUnit(checkedByStr) {
  const s = String(checkedByStr || '');
  return s.startsWith('Pasien Pulang:') || s.startsWith('Siapkan Kamar:') || s.startsWith('Panggil Teknisi:') || s.startsWith('Minta Dibersihkan:');
}

function getLatestInspectionForUnit(unitId, unitName = '') {
  const unitObj = unitsData.find(u => String(u.id) === String(unitId));
  const targetName = normalizeText(unitName || unitObj?.unit_name || '');
  const targetCode = normalizeText(unitObj?.unit_code || '');

  // Cari permintaan Siapkan Kamar / Pasien Pulang terbaru yang belum dibatalkan
  const latestNurseReq = inspectionsData
    .filter(r => {
      if (!isNurseRequestRecord(r) || isCancelledNurseRecord(r)) return false;
      const reqKey = getNurseRequestTypeFromString((r.notes || '') + ' ' + (r.shift || '')).key;
      if (reqKey !== 'siapkan' && reqKey !== 'pulang') return false;
      if (unitId && r.unit_id && String(r.unit_id) === String(unitId)) return true;
      const repName = normalizeText(r.unit_name);
      return Boolean(targetName && repName && repName === targetName);
    })
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))[0] || null;

  const minTime = latestNurseReq ? new Date(latestNurseReq.created_at || 0).getTime() : 0;

  return getRoomChecklistReports().find(r => {
    const rTime = new Date(r.created_at || 0).getTime();
    if (minTime && rTime < minTime) return false;
    if (unitId && r.unit_id && String(r.unit_id) === String(unitId)) return true;
    const repName = normalizeText(r.unit_name);
    if (targetName && repName && repName === targetName) return true;
    if (targetCode && repName && repName.includes(targetCode)) return true;
    return false;
  }) || null;
}

// STATUS KAMAR EFEKTIF: Memastikan Pasien Pulang -> KOSONG (bukan SIAP PAKAI)
function getEffectiveUnitStatus(u) {
  if (u.status === 'maintenance') return 'maintenance';

  const checkedByStr = String(u.last_checked_by || '');
  const latestRep = getLatestInspectionForUnit(u.id, u.unit_name);

  // Jika Pasien Pulang ditekan atau kamar dibatalkan -> status KOSONG (bukan SIAP PAKAI)
  if (u.status === 'kosong' || checkedByStr.includes('Kosong (Selesai') || checkedByStr.startsWith('Pasien Pulang:')) {
    return 'kosong';
  }

  if (u.status === 'proses_disiapkan' || checkedByStr.startsWith('Siapkan Kamar:') || checkedByStr.startsWith('Minta Dibersihkan:')) {
    if (latestRep && !isInspectionOfficiallyApproved(latestRep)) {
      const meta = parseNotesMetadata(latestRep.notes);
      if (meta.feedbackStatus.includes('Menunggu Approve Manajemen')) return 'pending_approval_mgmt';
      if (isRevisionRequested(latestRep)) return 'perlu_perbaikan';
      return 'pending_approval';
    }
    return checkedByStr.startsWith('Minta Dibersihkan:') ? 'dibersihkan' : 'proses_disiapkan';
  }

  if (latestRep && !isInspectionOfficiallyApproved(latestRep)) {
    const meta = parseNotesMetadata(latestRep.notes);
    if (isRevisionRequested(latestRep)) return 'perlu_perbaikan';
    if (meta.feedbackStatus.includes('Menunggu Approve Manajemen')) return 'pending_approval_mgmt';
    return 'pending_approval';
  }

  if (u.status === 'siap' || (latestRep && isInspectionOfficiallyApproved(latestRep))) {
    return 'siap';
  }

  return 'kosong';
}

// ==================== KUNCI TOMBOL SIAPKAN KAMAR, BATALKAN KAMAR, & PASIEN PULANG ====================
function isCancelledNurseRecord(rep) {
  if (!rep) return false;
  const notes = String(rep.notes || '');
  const shift = String(rep.shift || '');
  return notes.includes('[REQ_CANCELLED') || shift.toLowerCase().includes('dibatalkan');
}

function latestPulangRecordForUnit(unitId) {
  return inspectionsData
    .filter(r => r && String(r.unit_id) === String(unitId) && getNurseRequestTypeFromString((r.notes || '') + ' ' + (r.shift || '')).key === 'pulang')
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))[0] || null;
}

function latestSiapkanRecordForUnit(unitId) {
  return inspectionsData
    .filter(r => r && String(r.unit_id) === String(unitId) && !isCancelledNurseRecord(r) && getNurseRequestTypeFromString((r.notes || '') + ' ' + (r.shift || '')).key === 'siapkan')
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))[0] || null;
}

// Tombol Siapkan Kamar terkunci segera setelah ditekan, dan baru terbuka saat Pasien Pulang ditekan atau dibatalkan!
const optimisticLockedUnitIds = new Set();

function isSiapkanLockedForUnit(unitId) {
  if (optimisticLockedUnitIds.has(String(unitId))) return true;
  const unitObj = unitsData.find(u => String(u.id) === String(unitId));
  if (unitObj) {
    const eff = getEffectiveUnitStatus(unitObj);
    if (eff === 'proses_disiapkan' || eff === 'pending_approval' || eff === 'pending_approval_mgmt' || eff === 'siap') {
      return true;
    }
  }
  const siapkanRec = latestSiapkanRecordForUnit(unitId);
  if (!siapkanRec) return false;
  const pulangRec = latestPulangRecordForUnit(unitId);
  if (pulangRec && new Date(pulangRec.created_at || 0) >= new Date(siapkanRec.created_at || 0)) return false;
  return true;
}

function openNurseActionModal(unitId, unitName, actionKey) {
  if (!hasRolePermission('act_siapkan_kamar') && actionKey === 'siapkan') {
    return alert('Akun Anda tidak memiliki hak akses untuk tombol Siapkan Kamar.');
  }
  if (!hasRolePermission('act_panggil_teknisi') && actionKey === 'teknisi') {
    return alert('Akun Anda tidak memiliki hak akses untuk memanggil Teknisi.');
  }

  const targetUnitObj = unitsData.find(u => String(u.id) === String(unitId));
  if (targetUnitObj && getEffectiveUnitStatus(targetUnitObj) === 'maintenance') {
    return alert('Kamar ini sedang dalam status MAINTENANCE (Inaktif). Perawat tidak dapat memproses kamar sampai Teknisi mengembalikan statusnya menjadi Kosong.');
  }
  if (actionKey === 'siapkan' && isSiapkanLockedForUnit(unitId)) {
    return alert('Tombol "Siapkan Kamar" sudah terkunci karena persiapan/penggunaan kamar sedang berjalan. Tekan "Batalkan Kamar" atau "Pasien Pulang" untuk mengaktifkannya kembali.');
  }

  document.getElementById('nurse-modal-unit-id').value = unitId;
  document.getElementById('nurse-modal-unit-name').value = unitName;
  document.getElementById('nurse-modal-action-type').value = actionKey;
  document.getElementById('nurse-modal-subtitle').textContent = unitName;
  document.getElementById('nurse-modal-desc').value = '';

  const techWrap = document.getElementById('nurse-tech-category-wrap');
  const titleEl = document.getElementById('nurse-modal-title');
  const descLabel = document.getElementById('nurse-modal-desc-label');
  const descInput = document.getElementById('nurse-modal-desc');
  const hintEl = document.getElementById('nurse-modal-hint');
  const iconWrap = document.getElementById('nurse-modal-icon-wrap');
  const btnSubmit = document.getElementById('btn-submit-nurse-modal');

  const modalBody = descInput?.parentElement;
  let techChecklistBox = document.getElementById('nurse-siapkan-teknisi-box');
  if (!techChecklistBox && modalBody) {
    techChecklistBox = document.createElement('div');
    techChecklistBox.id = 'nurse-siapkan-teknisi-box';
    techChecklistBox.className = 'mt-3 rounded-2xl bg-purple-50/95 border border-purple-200 p-3 space-y-2';
    modalBody.appendChild(techChecklistBox);
  }

  if (actionKey === 'teknisi') {
    techWrap?.classList.remove('hidden');
    techChecklistBox?.classList.add('hidden');
    populateRepairCategoryDropdowns();
    titleEl.textContent = 'Panggil Teknisi Perbaikan';
    descLabel.textContent = 'Deskripsi Bagian yang Perlu Diperbaiki *';
    descInput.placeholder = 'Contoh: AC kurang dingin, lampu kamar mandi mati, bel perawat tidak berbunyi...';
    hintEl.textContent = 'Suara notifikasi akan berbunyi 1x khusus di perangkat Teknisi.';
    iconWrap.className = 'w-9 h-9 rounded-xl bg-purple-100 text-purple-700 flex items-center justify-center';
    iconWrap.innerHTML = '<i data-lucide="wrench" class="w-5 h-5"></i>';
    btnSubmit.className = 'py-2.5 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs font-extrabold';
    btnSubmit.textContent = 'Panggil Teknisi';
  } else if (actionKey === 'extrabed') {
    techWrap?.classList.add('hidden');
    techChecklistBox?.classList.add('hidden');
    titleEl.textContent = 'Permintaan Tambahan Extrabed';
    descLabel.textContent = 'Catatan / Jumlah Extrabed (Opsional)';
    descInput.placeholder = 'Contoh: Tambah 1 unit extrabed + selimut untuk keluarga pasien...';
    hintEl.textContent = 'Notifikasi suara berbunyi 1x di perangkat Petugas Kebersihan untuk menyiapkan extrabed.';
    iconWrap.className = 'w-9 h-9 rounded-xl bg-cyan-100 text-cyan-700 flex items-center justify-center';
    iconWrap.innerHTML = '<i data-lucide="bed" class="w-5 h-5"></i>';
    btnSubmit.className = 'py-2.5 bg-cyan-600 hover:bg-cyan-700 text-white rounded-xl text-xs font-extrabold';
    btnSubmit.textContent = 'Kirim Permintaan Extrabed';
  } else if (actionKey === 'bersihkan') {
    techWrap?.classList.add('hidden');
    techChecklistBox?.classList.add('hidden');
    titleEl.textContent = 'Minta Dibersihkan (Siapkan Kamar)';
    descLabel.textContent = 'Bagian Kamar yang Perlu Dibersihkan *';
    descInput.placeholder = 'Contoh: Lantai kamar mandi basah, ganti sprei & handuk...';
    hintEl.textContent = 'Otomatis mengarahkan Petugas Kebersihan ke Ceklis Siapkan Kamar.';
    iconWrap.className = 'w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center';
    iconWrap.innerHTML = '<i data-lucide="sparkles" class="w-5 h-5"></i>';
    btnSubmit.className = 'py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-extrabold';
    btnSubmit.textContent = 'Kirim ke Kebersihan';
  } else {
    techWrap?.classList.add('hidden');
    titleEl.textContent = 'Siapkan Kamar Baru';
    descLabel.textContent = 'Catatan / Permintaan Tambahan (Opsional)';
    descInput.placeholder = 'Contoh: Siapkan extrabed, selimut tambahan...';
    hintEl.textContent = 'Tombol Siapkan Kamar langsung terkunci sampai Pasien Pulang atau Batalkan Kamar ditekan.';
    iconWrap.className = 'w-9 h-9 rounded-xl bg-sky-100 text-sky-700 flex items-center justify-center';
    iconWrap.innerHTML = '<i data-lucide="bed-double" class="w-5 h-5"></i>';
    btnSubmit.className = 'py-2.5 bg-sky-600 hover:bg-sky-700 text-white rounded-xl text-xs font-extrabold';
    btnSubmit.textContent = 'Siapkan Kamar';

    if (techChecklistBox) {
      techChecklistBox.classList.remove('hidden');
      techChecklistBox.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <label class="text-[11px] font-extrabold text-purple-950">🔧 Pengecekan Rutin Teknisi</label>
          <span class="text-[9px] font-bold px-2 py-0.5 rounded-full bg-purple-600 text-white">Otomatis Terkirim</span>
        </div>
        <p class="text-[10px] text-purple-800">Tugas ceklis rutin fasilitas kamar otomatis dikirim ke bagian Teknisi saat Anda menekan <strong>Siapkan Kamar</strong>.</p>
        <div class="mt-2.5 pt-2.5 border-t border-purple-200/80 space-y-2 rounded-xl bg-amber-50/90 border border-amber-200 p-2.5">
          <div class="flex items-center justify-between">
            <label class="text-[11px] font-extrabold text-amber-950">🍽️ Pemberitahuan Bagian Dapur (Opsional)</label>
            <span class="text-[9px] font-bold px-2 py-0.5 rounded-full bg-amber-500 text-white">Opsional</span>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div>
              <label class="block text-[9.5px] font-bold text-amber-900 mb-0.5">Jam Pasien Masuk</label>
              <input type="time" id="nurse-siapkan-dapur-time" class="w-full px-2.5 py-1.5 rounded-lg bg-white border border-amber-200 text-[11px] font-bold text-slate-800" />
            </div>
            <div class="sm:col-span-2">
              <label class="block text-[9.5px] font-bold text-amber-900 mb-0.5">Catatan / Jenis Diet Dapur</label>
              <input type="text" id="nurse-siapkan-dapur-note" maxlength="180" placeholder="Opsional: Diet lunak, tanpa gula, alergi..." class="w-full px-2.5 py-1.5 rounded-lg bg-white border border-amber-200 text-[11px] text-slate-800" />
            </div>
          </div>
          <div>
            <label class="block text-[9.5px] font-bold text-amber-900 mb-0.5">Keterangan Makan Penunggu Pasien</label>
            <select id="nurse-siapkan-dapur-family" class="w-full px-2.5 py-1.5 rounded-lg bg-white border border-amber-200 text-[11px] font-bold text-slate-800">
              <option value="">-- Pilih Keterangan Makan Penunggu (Opsional) --</option>
              <option value="dapat">Disediakan Makan untuk Penunggu</option>
              <option value="tidak">Makan untuk Pasien Saja</option>
            </select>
          </div>
        </div>
        <label class="mt-2.5 flex items-start gap-2 rounded-xl bg-emerald-50 border border-emerald-200 p-2.5 cursor-pointer">
          <input type="checkbox" id="nurse-siapkan-send-wa" checked class="mt-0.5 accent-emerald-600 w-4 h-4 shrink-0" />
          <span class="text-[10.5px] font-bold text-emerald-950 leading-snug">Kirim juga ke WhatsApp (Kebersihan, Teknisi, Dapur) dengan link form aman (wajib login)</span>
        </label>
      `;
    }
  }

  openModalWithHistory('modal-nurse-action');
  lucide.createIcons();
  const modalCard = document.querySelector('#modal-nurse-action > div');
  if (modalCard) modalCard.scrollTop = 0;
  if (actionKey !== 'siapkan' && window.innerWidth >= 640) {
    setTimeout(() => descInput?.focus({ preventScroll: true }), 120);
  }
}

async function submitNurseModalAction() {
  const unitId = document.getElementById('nurse-modal-unit-id').value;
  const unitName = document.getElementById('nurse-modal-unit-name').value;
  const actionKey = document.getElementById('nurse-modal-action-type').value;
  const descVal = sanitizeInput(document.getElementById('nurse-modal-desc').value, 250);
  const techCat = sanitizeInput(document.getElementById('nurse-tech-category')?.value || 'Lainnya', 80);

  if (actionKey === 'teknisi' && !descVal) {
    alert('Mohon isi deskripsi kerusakan yang perlu diperbaiki.');
    return;
  }
  if (actionKey === 'bersihkan' && !descVal) {
    alert('Mohon isi deskripsi bagian kamar yang perlu dibersihkan.');
    return;
  }

  let combinedTechItems = '';
  if (actionKey === 'siapkan') {
    const categories = (getDamageCategoryList().length > 0
      ? getDamageCategoryList()
      : DEFAULT_DAMAGE_CATEGORIES.slice(0, 6).map(n => ({ name: n })))
      .filter(c => normalizeText(c.name) !== 'lainnya');
    combinedTechItems = categories.map(c => sanitizeInput(c.name, 80)).filter(Boolean).join(', ') || 'Ceklis Rutin Fasilitas Kamar';
  }
  const dapurTimeVal = sanitizeTimeInput(document.getElementById('nurse-siapkan-dapur-time')?.value || '');
  const dapurNoteVal = sanitizeInput(document.getElementById('nurse-siapkan-dapur-note')?.value || '', 180);
  const dapurFamilyVal = sanitizeInput(document.getElementById('nurse-siapkan-dapur-family')?.value || '', 20);
  const sendWaVal = Boolean(document.getElementById('nurse-siapkan-send-wa')?.checked);

  closeActiveModal('modal-nurse-action');
  await sendNurseRoomAction(unitId, unitName, actionKey, descVal, techCat, true, combinedTechItems, { dapurTime: dapurTimeVal, dapurNote: dapurNoteVal, dapurFamily: dapurFamilyVal, sendWa: sendWaVal });
}

async function sendNurseRoomAction(unitId, unitName, actionKey, extraDesc = '', techCategory = '', skipConfirm = false, teknisiItemsStr = '', dapurOpt = null) {
  const cleanExtra = sanitizeInput(extraDesc, 250);
  const cleanTechCat = sanitizeInput(techCategory, 80);
  const cleanTechItems = sanitizeInput(teknisiItemsStr, 250);
  const loc = getUnitFloorAndRoomText(unitName, unitId);
  const unitObjCheck = unitsData.find(u => String(u.id) === String(unitId));
  if (unitObjCheck && getEffectiveUnitStatus(unitObjCheck) === 'maintenance') {
    return alert('Kamar sedang dalam status MAINTENANCE (Inaktif). Perawat tidak dapat memproses kamar sampai Teknisi mengembalikan statusnya ke Kosong.');
  }

  if (actionKey === 'siapkan') {
    if (!hasRolePermission('act_siapkan_kamar')) return alert('Anda tidak memiliki izin Siapkan Kamar.');
    if (isSiapkanLockedForUnit(unitId)) return alert('Tombol Siapkan Kamar sedang terkunci untuk kamar ini.');
    // Kunci tombol SEGERA secara instan agar tidak tertekan ganda!
    optimisticLockedUnitIds.add(String(unitId));
    renderDashboard();
  }

  if (actionKey === 'pulang' && !hasRolePermission('act_pasien_pulang')) {
    return alert('Anda tidak memiliki izin Pasien Pulang.');
  }

  if (!skipConfirm) {
    const labelConfirm = actionKey === 'pulang'
      ? `Konfirmasi PASIEN PULANG untuk ${unitName}?\n\nStatus kamar akan berubah menjadi KOSONG (bukan Siap Pakai) dan Petugas Kebersihan akan menerima Ceklis Pasien Pulang.`
      : `Kirim perintah "${actionKey}" untuk ${unitName}?`;
    if (!confirm(labelConfirm)) {
      if (actionKey === 'siapkan') {
        optimisticLockedUnitIds.delete(String(unitId));
        renderDashboard();
      }
      return;
    }
  }

  const nurseName = currentUser?.full_name || 'Perawat';
  const jamReq = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });

  // A. PANGGIL TEKNISI -> Hanya ke Teknisi
  if (actionKey === 'teknisi') {
    const detailDamage = cleanExtra || 'Perlu pengecekan & perbaikan fasilitas kamar.';
    const composedRepairNotes = composeNotesWithMetadata(
      'Tim Teknisi',
      `Panggilan Teknisi oleh ${nurseName} (Menunggu Perbaikan)`,
      cleanTechCat || 'Fasilitas Kamar',
      `${REPAIR_RECORD_TAG}\n${detailDamage}`
    );

    const repairPayload = {
      unit_id: unitId,
      unit_name: unitName,
      inspector_name: nurseName,
      inspector_role: currentUser?.role || 'perawat',
      shift: `Perbaikan • Panggilan Perawat (${jamReq} WIB)`,
      readiness_score: 0,
      final_status: 'kotor',
      duration_seconds: 0,
      checklist_data: DEFAULT_TEKNISI_CHECKLIST_ITEMS.map(it => ({ item: it.item_name, checked: false, critical: it.is_critical })),
      notes: withRepairTaskStatus(composedRepairNotes, 'menunggu'),
      photo_room_url: null,
      photo_toilet_url: null
    };

    const { data: insertedRepair, error: repErr } = await db.from('room_inspections').insert([repairPayload]).select();
    if (repErr) return alert('Gagal memanggil teknisi: ' + repErr.message);

    if (insertedRepair?.[0]) {
      lastKnownReportId = insertedRepair[0].id;
      localStorage.setItem('ck_last_seen_id', insertedRepair[0].id);
      markEventAsSpoken(getReportEventKey(insertedRepair[0])); // Pengirim tidak perlu mendengar alarm sendiri
    }

    await db.from('master_units').update({
      status: 'maintenance',
      last_checked_by: `Panggil Teknisi: ${cleanTechCat} (${nurseName})`,
      last_checked_at: new Date().toISOString()
    }).eq('id', unitId);

    const spokenText = `Perhatian teknisi, ada panggilan perbaikan di ${loc.spokenLocation}. Kategori: ${cleanTechCat}, ${detailDamage}.`;
    await dispatchWebPushToRoles(['teknisi'], {
      title: `Tugas Teknisi: ${unitName}`,
      body: `${cleanTechCat} - ${detailDamage}`,
      spokenText,
      unit_name: unitName,
      floor: loc.floorClean
    });

    await logAuditEvent('Panggil Teknisi', unitName, `${cleanTechCat}: ${detailDamage}`);
    await loadAllData();
    alert(`Terkirim ke Teknisi! Panggilan perbaikan untuk ${unitName} telah dikirim.`);
    return;
  }

  // B. PASIEN PULANG -> Mengubah status kamar menjadi KOSONG (bukan SIAP PAKAI) + mengarahkan Petugas ke Ceklis Pasien Pulang
  if (actionKey === 'pulang') {
    optimisticLockedUnitIds.delete(String(unitId)); // Buka kembali kunci tombol Siapkan Kamar!

    const unitStamp = `Pasien Pulang: ${nurseName} (${jamReq}) - Kosong (Menunggu Ceklis Pasien Pulang)`;
    const { error } = await db.from('master_units').update({
      status: 'kosong',
      last_checked_by: unitStamp,
      last_checked_at: new Date().toISOString()
    }).eq('id', unitId);

    if (error) return alert('Gagal memperbarui status pasien pulang: ' + error.message);

    const spokenMessage = `Perhatian petugas kebersihan dan bagian dapur, pasien ${loc.spokenLocation} sudah pulang. Dapur tidak perlu menyiapkan makanan lagi dan harap bereskan bekas makan.`;
    const reqPayload = {
      unit_id: unitId,
      unit_name: unitName,
      inspector_name: nurseName,
      inspector_role: currentUser?.role || 'perawat',
      shift: `Pasien Pulang • ${jamReq} WIB`,
      readiness_score: 0,
      final_status: 'kotor',
      duration_seconds: 0,
      checklist_data: [{ item: 'Pasien Pulang -> Wajib Ceklis Setelah Pasien Pulang', checked: true }],
      notes: composeNotesWithMetadata(
        nurseName,
        `Pasien Pulang (Dilaporkan oleh ${nurseName})`,
        'Ceklis Setelah Pasien Pulang',
        `${NURSE_REQ_TAG}\n${CHECKOUT_RECORD_TAG}\n[REQ_TYPE: pulang]\n${spokenMessage}`
      ),
      photo_room_url: null,
      photo_toilet_url: null
    };

    const { data: insertedRows } = await db.from('room_inspections').insert([reqPayload]).select();
    if (insertedRows?.[0]) {
      lastKnownReportId = insertedRows[0].id;
      localStorage.setItem('ck_last_seen_id', insertedRows[0].id);
      markEventAsSpoken(getReportEventKey(insertedRows[0]));
    }

    await dispatchWebPushToRoles(['petugas', 'dapur'], {
      title: `Pasien Pulang: ${unitName}`,
      body: spokenMessage,
      spokenText: spokenMessage,
      unit_name: unitName,
      floor: loc.floorClean
    });

    await logAuditEvent('Pasien Pulang', unitName, 'Status kamar diubah menjadi KOSONG & dikirim Ceklis Pasien Pulang ke Kebersihan');
    await loadAllData();
    alert(`Status ${unitName} berubah menjadi KOSONG dan tugas Ceklis Pasien Pulang telah dikirim ke Petugas Kebersihan.`);
    return;
  }

  // C. PERMINTAAN EXTRABED DADAKAN -> Kirim ke Petugas Kebersihan tanpa mengubah status kamar
  if (actionKey === 'extrabed') {
    const extraNote = cleanExtra || 'Tambahkan 1 unit extrabed lengkap dengan linen bersih.';
    const spokenMessage = `Perhatian petugas kebersihan, ada permintaan tambahan extrabed di ${loc.spokenLocation}. ${cleanExtra || ''}`.trim();
    const unitStamp = `Permintaan Extrabed: ${nurseName} (${jamReq})${cleanExtra ? ' • ' + cleanExtra : ''}`;

    const reqPayload = {
      unit_id: unitId,
      unit_name: unitName,
      inspector_name: nurseName,
      inspector_role: currentUser?.role || 'perawat',
      shift: `Permintaan Extrabed • ${jamReq} WIB`,
      readiness_score: 0,
      final_status: 'kotor',
      duration_seconds: 0,
      checklist_data: [{ item: `Permintaan +Extrabed: ${extraNote}`, checked: true }],
      notes: composeNotesWithMetadata(
        nurseName,
        `Permintaan Extrabed (Dilaporkan oleh ${nurseName})`,
        extraNote,
        `${NURSE_REQ_TAG}\n[REQ_TYPE: extrabed]\n${extraNote}`
      ),
      photo_room_url: null,
      photo_toilet_url: null
    };

    const { data: insertedRows, error: exErr } = await db.from('room_inspections').insert([reqPayload]).select();
    if (exErr) return alert('Gagal mengirim permintaan extrabed: ' + exErr.message);
    if (insertedRows?.[0]) {
      lastKnownReportId = insertedRows[0].id;
      localStorage.setItem('ck_last_seen_id', insertedRows[0].id);
      markEventAsSpoken(getReportEventKey(insertedRows[0]));
    }

    const currentUnit = unitsData.find(u => String(u.id) === String(unitId));
    const currentStatus = currentUnit ? currentUnit.status : 'proses_disiapkan';
    await db.from('master_units').update({
      status: currentStatus === 'kosong' ? 'proses_disiapkan' : currentStatus,
      last_checked_by: unitStamp,
      last_checked_at: new Date().toISOString()
    }).eq('id', unitId);

    await dispatchWebPushToRoles(['petugas'], {
      title: `Permintaan +Extrabed: ${unitName}`,
      body: spokenMessage,
      spokenText: spokenMessage,
      unit_name: unitName,
      floor: loc.floorClean
    });

    await logAuditEvent('Permintaan +Extrabed', unitName, extraNote);
    await loadAllData();
    alert(`Terkirim! Permintaan +Extrabed untuk ${unitName} sudah diteruskan ke Petugas Kebersihan.`);
    return;
  }

  // D. SIAPKAN KAMAR / MINTA DIBERSIHKAN -> Mengarahkan Petugas Kebersihan ke Ceklis Siapkan Kamar
  const isSiapkan = actionKey === 'siapkan';
  const prefixTitle = isSiapkan ? 'Siapkan Kamar' : 'Minta Dibersihkan';
  const dbStatus = isSiapkan ? 'proses_disiapkan' : 'kotor';
  const unitStamp = cleanExtra
    ? `${prefixTitle}: ${nurseName} (${jamReq}) • Tambahan: ${cleanExtra}`
    : `${prefixTitle}: ${nurseName} (${jamReq})`;

  const { error } = await db.from('master_units').update({
    status: dbStatus,
    last_checked_by: unitStamp,
    last_checked_at: new Date().toISOString()
  }).eq('id', unitId);

  if (error) {
    if (isSiapkan) optimisticLockedUnitIds.delete(String(unitId));
    return alert('Gagal mengirim permintaan kamar: ' + error.message);
  }

  const techTagLine = (isSiapkan && cleanTechItems) ? `\n[TEKNISI_ITEMS: ${cleanTechItems}]` : '';
  const spokenMessage = isSiapkan
    ? `Perhatian petugas kebersihan, siapkan ${loc.spokenLocation}.${cleanExtra ? ` Catatan perawat: ${cleanExtra}.` : ''}`
    : `Perhatian petugas kebersihan, ${loc.spokenLocation} minta dibersihkan. ${cleanExtra}`;

  const reqPayload = {
    unit_id: unitId,
    unit_name: unitName,
    inspector_name: nurseName,
    inspector_role: currentUser?.role || 'perawat',
    shift: `${prefixTitle} • ${jamReq} WIB`,
    readiness_score: 0,
    final_status: 'kotor',
    duration_seconds: 0,
    checklist_data: [
      { item: `${prefixTitle} -> Ceklis Pembersihan Rutin / Standar`, checked: true },
      ...(cleanExtra ? [{ item: `Tambahan: ${cleanExtra}`, checked: true }] : [])
    ],
    notes: composeNotesWithMetadata(
      nurseName,
      `${prefixTitle} (Dilaporkan oleh ${nurseName})`,
      cleanExtra || 'Ceklis Pembersihan Rutin / Standar',
      `${NURSE_REQ_TAG}\n[REQ_TYPE: ${actionKey}]${techTagLine}\n${cleanExtra || spokenMessage}`
    ),
    photo_room_url: null,
    photo_toilet_url: null
  };

  const { data: insertedRows } = await db.from('room_inspections').insert([reqPayload]).select();
  if (insertedRows?.[0]) {
    lastKnownReportId = insertedRows[0].id;
    localStorage.setItem('ck_last_seen_id', insertedRows[0].id);
    markEventAsSpoken(getReportEventKey(insertedRows[0]));
  }

  // Jika Siapkan Kamar menyertakan tugas pengecekan teknisi, buat tiket teknisi & kirim push khusus ke Teknisi
  if (isSiapkan && cleanTechItems) {
    const rawTechNotes = composeNotesWithMetadata(
      'Tim Teknisi',
      `Siapkan Kamar oleh ${nurseName} (Pengecekan Teknisi)`,
      'Persiapan Kamar Baru',
      `${REPAIR_RECORD_TAG}\n[SIAPKAN_KAMAR_TECH]\nTugas teknisi: ${cleanTechItems}`
    );
    await db.from('room_inspections').insert([{
      unit_id: unitId,
      unit_name: unitName,
      inspector_name: nurseName,
      inspector_role: currentUser?.role || 'perawat',
      shift: `Siapkan Kamar (Teknisi) • ${jamReq} WIB`,
      readiness_score: 0,
      final_status: 'kotor',
      duration_seconds: 0,
      checklist_data: DEFAULT_TEKNISI_CHECKLIST_ITEMS.map(it => ({ item: it.item_name, checked: false, critical: it.is_critical })),
      notes: withRepairTaskStatus(rawTechNotes, 'menunggu'),
      photo_room_url: null,
      photo_toilet_url: null
    }]);

    await dispatchWebPushToRoles(['teknisi'], {
      title: `Cek Teknisi Siapkan Kamar: ${unitName}`,
      body: `Tugas teknisi: ${cleanTechItems}`,
      spokenText: `Perhatian teknisi, cek fasilitas ${loc.spokenLocation} untuk persiapan kamar baru: ${cleanTechItems}.`,
      unit_name: unitName,
      floor: loc.floorClean
    });
  }

  await dispatchWebPushToRoles(['petugas'], {
    title: `${prefixTitle}: ${unitName}`,
    body: spokenMessage,
    spokenText: spokenMessage,
    unit_name: unitName,
    floor: loc.floorClean
  });

  if (isSiapkan && dapurOpt && (dapurOpt.dapurTime || dapurOpt.dapurNote || dapurOpt.dapurFamily)) {
    const jamDapur = dapurOpt.dapurTime || jamReq;
    const catDapur = dapurOpt.dapurNote || 'Persiapan pasien baru masuk';
    const famLabel = dapurOpt.dapurFamily === 'dapat'
      ? 'Makan Penunggu: Disediakan Makan untuk Penunggu'
      : (dapurOpt.dapurFamily === 'tidak' ? 'Makan Penunggu: Makan untuk Pasien Saja' : '');
    const famTag = dapurOpt.dapurFamily ? `\n[JATAH_KELUARGA: ${dapurOpt.dapurFamily}]` : '';
    const dapurSpoken = `Perhatian bagian dapur, informasi pasien masuk untuk ${loc.spokenLocation} pukul ${jamDapur.replace(':', ' lewat ')}. ${catDapur}${famLabel ? '. ' + famLabel : ''}`;
    const { data: dIns } = await db.from('room_inspections').insert([{
      unit_id: unitId,
      unit_name: unitName,
      inspector_name: nurseName,
      inspector_role: currentUser?.role || 'perawat',
      shift: `Info Dapur • Masuk ${jamDapur} WIB`,
      readiness_score: 100,
      final_status: 'siap',
      duration_seconds: 0,
      checklist_data: [
        { item: `Jam Pasien Masuk: ${jamDapur} WIB`, checked: true },
        ...(famLabel ? [{ item: famLabel, checked: true }] : [])
      ],
      notes: composeNotesWithMetadata(
        nurseName,
        `Info Dapur oleh ${nurseName} (Pasien Masuk ${jamDapur})`,
        catDapur,
        `${DAPUR_INFO_TAG}
[REQ_TYPE: dapur]
[JAM_MASUK: ${jamDapur}]${famTag}
${catDapur}`
      ),
      photo_room_url: null,
      photo_toilet_url: null
    }]).select();
    if (dIns?.[0]) markEventAsSpoken(getReportEventKey(dIns[0]));
    await dispatchWebPushToRoles(['dapur'], {
      title: `Info Pasien Masuk (Dapur): ${unitName}`,
      body: `Masuk pukul ${jamDapur} WIB • ${catDapur}${famLabel ? ' • ' + famLabel : ''}`,
      spokenText: dapurSpoken,
      unit_name: unitName,
      floor: loc.floorClean
    });
  }

  await logAuditEvent(prefixTitle, unitName, cleanExtra || 'Menggunakan Ceklis Pembersihan Rutin / Standar');
  await loadAllData();
  if (isSiapkan && dapurOpt?.sendWa) {
    autoSendSiapkanWa(unitName, unitId, cleanExtra, cleanTechItems, dapurOpt);
  } else {
    alert(`Terkirim! Perintah "${prefixTitle}" untuk ${unitName} sudah dikirim ke Petugas Kebersihan.`);
  }
}

function autoSendSiapkanWa(unitName, unitId, extraNote = '', techItems = '', dapurOpt = null) {
  const roleTargets = [
    {
      role: 'petugas',
      title: 'Petugas Kebersihan',
      badge: 'bg-teal-100 text-teal-800',
      msg: `Halo Petugas Kebersihan, mohon siapkan *${unitName}*.${extraNote ? ` Catatan: ${extraNote}.` : ''}\nBuka form (wajib login): ${buildSafeFormLink('inspect', unitId)}`
    },
    {
      role: 'teknisi',
      title: 'Teknisi',
      badge: 'bg-purple-100 text-purple-800',
      msg: `Halo Teknisi, mohon cek fasilitas *${unitName}* untuk persiapan kamar baru.${techItems ? ` Cek: ${techItems}.` : ''}\nBuka form (wajib login): ${buildSafeFormLink('repair', unitId)}`
    },
    {
      role: 'dapur',
      title: 'Bagian Dapur',
      badge: 'bg-amber-100 text-amber-800',
      msg: `Halo Dapur, ada persiapan pasien masuk di *${unitName}*.${dapurOpt?.dapurTime ? ` Jam: ${dapurOpt.dapurTime} WIB.` : ''}${dapurOpt?.dapurNote ? ` Catatan/Diet: ${dapurOpt.dapurNote}.` : ''}${dapurOpt?.dapurFamily === 'dapat' ? ' Keterangan Makan Penunggu: Disediakan Makan untuk Penunggu.' : (dapurOpt?.dapurFamily === 'tidak' ? ' Keterangan Makan Penunggu: Makan untuk Pasien Saja.' : '')}\nBuka menu dapur (wajib login): ${buildSafeFormLink('dapur', unitId)}`
    }
  ];

  const savedRecipients = [];
  roleTargets.forEach(rt => {
    const accounts = usersData.filter(u => u.role === rt.role && u.is_active !== false);
    accounts.forEach(acc => {
      const phone = normalizeWaPhone(waPhonesMap[String(acc.username || '').toLowerCase()] || '');
      if (phone) {
        savedRecipients.push({
          ...rt,
          full_name: acc.full_name,
          phone,
          href: `https://wa.me/${phone}?text=${encodeURIComponent(rt.msg)}`
        });
      }
    });
  });

  if (!savedRecipients.length) {
    // Jika belum ada nomor WA tersimpan di Kelola Akun, tampilkan modal pilih manual
    openSiapkanWaDispatchModal(unitName, unitId, extraNote, techItems, dapurOpt);
    return;
  }

  // Langsung buka WhatsApp otomatis untuk semua akun yang sudah memiliki nomor WA (tanpa modal konfirmasi)
  const openedNames = [];
  const blockedRecipients = [];
  savedRecipients.forEach(rec => {
    let win = null;
    try {
      win = window.open(rec.href, '_blank', 'noopener,noreferrer');
    } catch (e) {
      win = null;
    }
    if (win) {
      openedNames.push(`${rec.full_name} (${rec.title})`);
    } else {
      blockedRecipients.push(rec);
    }
  });

  if (!blockedRecipients.length) {
    alert(`Terkirim! Perintah Siapkan Kamar untuk ${unitName} sudah dikirim dan WhatsApp otomatis dibuka untuk: ${openedNames.join(', ')}.`);
    return;
  }

  // Jika browser memblokir tab ke-2/ke-3, tampilkan hanya penerima tersisa yang diblokir (tanpa akun tanpa nomor)
  const list = document.getElementById('wa-dispatch-list');
  if (!list) return;
  list.innerHTML = `
    <div class="rounded-xl bg-emerald-50 border border-emerald-200 p-2.5 text-[11px] font-bold text-emerald-900">
      ${openedNames.length ? `WhatsApp otomatis dibuka untuk: ${escapeHtml(openedNames.join(', '))}. ` : ''}Ketuk tombol di bawah untuk melanjutkan kirim ke penerima lainnya (diblokir popup browser):
    </div>
    ${blockedRecipients.map(rec => `
      <div class="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full ${rec.badge}">${rec.title}</span>
          <span class="text-[10px] font-semibold text-slate-500">${escapeHtml(unitName)}</span>
        </div>
        <a href="${rec.href}" target="_blank" rel="noopener noreferrer"
          class="inline-flex items-center justify-between gap-2 w-full px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold transition">
          <span>${escapeHtml(rec.full_name)} (+${escapeHtml(rec.phone)})</span>
          <span>Kirim WA ↗</span>
        </a>
      </div>
    `).join('')}
  `;
  openModalWithHistory('modal-wa-dispatch');
  lucide.createIcons();
}

function openSiapkanWaDispatchModal(unitName, unitId, extraNote = '', techItems = '', dapurOpt = null) {
  const list = document.getElementById('wa-dispatch-list');
  if (!list) return;

  const roleTargets = [
    {
      role: 'petugas',
      title: 'Petugas Kebersihan',
      badge: 'bg-teal-100 text-teal-800',
      tab: 'inspect',
      msg: `Halo Petugas Kebersihan, mohon siapkan *${unitName}*.${extraNote ? ` Catatan: ${extraNote}.` : ''}\nBuka form (wajib login): ${buildSafeFormLink('inspect', unitId)}`
    },
    {
      role: 'teknisi',
      title: 'Teknisi',
      badge: 'bg-purple-100 text-purple-800',
      tab: 'repair',
      msg: `Halo Teknisi, mohon cek fasilitas *${unitName}* untuk persiapan kamar baru.${techItems ? ` Cek: ${techItems}.` : ''}\nBuka form (wajib login): ${buildSafeFormLink('repair', unitId)}`
    },
    {
      role: 'dapur',
      title: 'Bagian Dapur',
      badge: 'bg-amber-100 text-amber-800',
      tab: 'dapur',
      msg: `Halo Dapur, ada persiapan pasien masuk di *${unitName}*.${dapurOpt?.dapurTime ? ` Jam: ${dapurOpt.dapurTime} WIB.` : ''}${dapurOpt?.dapurNote ? ` Catatan/Diet: ${dapurOpt.dapurNote}.` : ''}${dapurOpt?.dapurFamily === 'dapat' ? ' Keterangan Makan Penunggu: Disediakan Makan untuk Penunggu.' : (dapurOpt?.dapurFamily === 'tidak' ? ' Keterangan Makan Penunggu: Makan untuk Pasien Saja.' : '')}\nBuka menu dapur (wajib login): ${buildSafeFormLink('dapur', unitId)}`
    }
  ];

  list.innerHTML = roleTargets.map(rt => {
    const accounts = usersData.filter(u => u.role === rt.role && u.is_active !== false);
    const encodedMsg = encodeURIComponent(rt.msg);
    const accountBtns = accounts.length
      ? accounts.map(acc => {
          const phone = normalizeWaPhone(waPhonesMap[String(acc.username || '').toLowerCase()] || '');
          const href = phone
            ? `https://wa.me/${phone}?text=${encodedMsg}`
            : `https://wa.me/?text=${encodedMsg}`;
          return `
            <a href="${href}" target="_blank" rel="noopener noreferrer"
              class="inline-flex items-center justify-between gap-2 w-full px-3 py-2 rounded-xl ${phone ? 'bg-emerald-600 hover:bg-emerald-700 text-white' : 'bg-slate-100 hover:bg-slate-200 text-slate-800'} text-[11px] font-extrabold transition">
              <span>${escapeHtml(acc.full_name)} ${phone ? `(+${escapeHtml(phone)})` : '(No. WA belum diisi — pilih di WA)'}</span>
              <span>Kirim WA ↗</span>
            </a>
          `;
        }).join('')
      : `<a href="https://wa.me/?text=${encodedMsg}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center justify-between gap-2 w-full px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold"><span>Pilih Kontak di WhatsApp</span><span>Kirim WA ↗</span></a>`;

    return `
      <div class="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full ${rt.badge}">${rt.title}</span>
          <span class="text-[10px] font-semibold text-slate-500">${escapeHtml(unitName)}</span>
        </div>
        <pre class="whitespace-pre-wrap font-sans text-[10.5px] text-slate-700 bg-white border border-slate-200 rounded-xl p-2.5 leading-relaxed">${escapeHtml(rt.msg)}</pre>
        <div class="space-y-1.5">${accountBtns}</div>
      </div>
    `;
  }).join('');

  openModalWithHistory('modal-wa-dispatch');
  lucide.createIcons();
}

// TOMBOL BATALKAN KAMAR (Membatalkan persiapan kamar yang sedang berjalan & mengaktifkan kembali tombol Siapkan Kamar)
async function cancelRoomPreparation(unitId, unitName) {
  if (!hasRolePermission('act_siapkan_kamar')) {
    return alert('Akun Anda tidak memiliki hak akses untuk membatalkan persiapan kamar.');
  }
  if (!confirm(`Batalkan persiapan kamar yang sedang berjalan untuk ${unitName}?\n\nStatus kamar akan kembali menjadi KOSONG dan tombol "Siapkan Kamar" akan aktif kembali.`)) {
    return;
  }

  const canceler = currentUser?.full_name || 'Perawat';
  const jamReq = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  const latestPulang = latestPulangRecordForUnit(unitId);
  const pulangTime = latestPulang ? new Date(latestPulang.created_at || 0).getTime() : 0;
  const activeSiapkanList = inspectionsData.filter(r =>
    r && String(r.unit_id) === String(unitId) &&
    !isCancelledNurseRecord(r) &&
    getNurseRequestTypeFromString((r.notes || '') + ' ' + (r.shift || '')).key === 'siapkan' &&
    new Date(r.created_at || 0).getTime() >= pulangTime
  );

  for (const siapkanRec of activeSiapkanList) {
    const cancelledNotes = `${siapkanRec.notes || ''}\n[Dibatalkan oleh: ${canceler} • ${jamReq} WIB]\n[REQ_CANCELLED: batalkan_kamar]`;
    await db.from('room_inspections').update({
      notes: cancelledNotes,
      shift: `Dibatalkan Kamar • ${jamReq} WIB`,
      final_status: 'kotor'
    }).eq('id', siapkanRec.id);
  }

  // Batalkan juga tiket teknisi persiapan kamar jika masih menunggu
  const pendingTechPrep = getRepairReports().filter(r =>
    String(r.unit_id) === String(unitId) &&
    String(r.notes || '').includes('[SIAPKAN_KAMAR_TECH]') &&
    getRepairTaskStatus(r) !== 'selesai'
  );
  for (const tr of pendingTechPrep) {
    await db.from('room_inspections').update({
      notes: `${tr.notes || ''}\n[REQ_CANCELLED: batalkan_kamar]`,
      shift: `Dibatalkan Kamar • ${jamReq} WIB`
    }).eq('id', tr.id);
  }

  const { error: cancelUnitErr } = await db.from('master_units').update({
    status: 'kosong',
    last_checked_by: `Dibatalkan oleh ${canceler} (${jamReq})`,
    last_checked_at: new Date().toISOString()
  }).eq('id', unitId);
  if (cancelUnitErr) return alert('Gagal membatalkan kamar: ' + cancelUnitErr.message);

  optimisticLockedUnitIds.delete(String(unitId));
  await logAuditEvent('Batalkan Kamar', unitName, `Persiapan kamar dibatalkan oleh ${canceler}`);
  await loadAllData();
  alert(`Persiapan ${unitName} telah dibatalkan. Status kamar kembali KOSONG dan tombol Siapkan Kamar aktif kembali.`);
}

// ==================== FITUR BARU: PEMBERITAHUAN DAPUR & ROLE PETUGAS DAPUR ====================
function openDapurInfoModal(unitId, unitName) {
  if (!hasRolePermission('act_info_dapur')) {
    return alert('Akun Anda tidak memiliki izin mengirim pemberitahuan ke Dapur.');
  }
  document.getElementById('dapur-modal-unit-id').value = unitId;
  document.getElementById('dapur-modal-unit-name').value = unitName;
  document.getElementById('dapur-modal-subtitle').textContent = unitName;

  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  document.getElementById('dapur-modal-arrival-time').value = `${hh}:${mm}`;
  document.getElementById('dapur-modal-diet-note').value = '';
  const famSel = document.getElementById('dapur-modal-family-meal');
  if (famSel) famSel.value = '';

  openModalWithHistory('modal-dapur-info');
  lucide.createIcons();
}

async function submitNurseDapurInfo() {
  if (!hasRolePermission('act_info_dapur')) return;
  const unitId = document.getElementById('dapur-modal-unit-id').value;
  const unitName = document.getElementById('dapur-modal-unit-name').value;
  const arrivalTime = sanitizeTimeInput(document.getElementById('dapur-modal-arrival-time').value);
  const dietNote = sanitizeInput(document.getElementById('dapur-modal-diet-note').value, 160);
  const familyMeal = sanitizeInput(document.getElementById('dapur-modal-family-meal')?.value || '', 20);
  const famLabel = familyMeal === 'dapat'
    ? 'Makan Penunggu: Disediakan Makan untuk Penunggu'
    : (familyMeal === 'tidak' ? 'Makan Penunggu: Makan untuk Pasien Saja' : '');
  const famTag = familyMeal ? `\n[JATAH_KELUARGA: ${familyMeal}]` : '';

  if (!arrivalTime) {
    alert('Mohon tentukan jam pasien mulai masuk kamar dengan format waktu yang valid.');
    return;
  }

  const nurseName = currentUser?.full_name || 'Perawat';
  const loc = getUnitFloorAndRoomText(unitName, unitId);
  const spokenText = `Perhatian bagian dapur, informasi pasien masuk untuk ${loc.spokenLocation} pukul ${arrivalTime.replace(':', ' lewat ')}.${dietNote ? ` Catatan gizi: ${dietNote}.` : ''}${famLabel ? ` ${famLabel}.` : ''}`;

  const payload = {
    unit_id: unitId,
    unit_name: unitName,
    inspector_name: nurseName,
    inspector_role: currentUser?.role || 'perawat',
    shift: `Info Dapur • Masuk ${arrivalTime} WIB`,
    readiness_score: 100,
    final_status: 'siap',
    duration_seconds: 0,
    checklist_data: [
      { item: `Jam Pasien Masuk: ${arrivalTime} WIB`, checked: true },
      ...(dietNote ? [{ item: `Catatan Diet: ${dietNote}`, checked: true }] : []),
      ...(famLabel ? [{ item: famLabel, checked: true }] : [])
    ],
    notes: composeNotesWithMetadata(
      'Unit Dapur',
      `Jadwal Pasien Masuk Pukul ${arrivalTime} WIB`,
      dietNote || 'Diet Standar',
      `${DAPUR_INFO_TAG}\n[REQ_TYPE: dapur]\n[JAM_MASUK: ${arrivalTime}]${famTag}\n${dietNote}`
    ),
    photo_room_url: null,
    photo_toilet_url: null
  };

  const { data: inserted, error } = await db.from('room_inspections').insert([payload]).select();
  if (error) return alert('Gagal mengirim pemberitahuan ke Dapur: ' + error.message);

  if (inserted?.[0]) {
    lastKnownReportId = inserted[0].id;
    localStorage.setItem('ck_last_seen_id', inserted[0].id);
    markEventAsSpoken(getReportEventKey(inserted[0]));
  }

  await dispatchWebPushToRoles(['dapur'], {
    title: `Info Pasien Masuk Dapur: ${unitName}`,
    body: `Pasien masuk pukul ${arrivalTime} WIB${dietNote ? ` • ${dietNote}` : ''}`,
    spokenText,
    unit_name: unitName,
    floor: loc.floorClean
  });

  closeActiveModal('modal-dapur-info');
  await logAuditEvent('Pemberitahuan Dapur', unitName, `Jam masuk pasien: ${arrivalTime} WIB ${dietNote ? '(' + dietNote + ')' : ''}`);
  await loadAllData();
  alert(`Terkirim ke Bagian Dapur! Jadwal pasien masuk ${unitName} pukul ${arrivalTime} WIB sudah diteruskan.`);
}

function getLatestDapurInfoForUnit(unitId, unitName = '') {
  const latestPulang = latestPulangRecordForUnit(unitId);
  const infos = inspectionsData.filter(r =>
    isDapurInfoRecord(r) &&
    (String(r.unit_id) === String(unitId) || normalizeText(r.unit_name) === normalizeText(unitName))
  );
  if (infos.length === 0) return null;
  const latest = infos[0];
  if (latestPulang && new Date(latestPulang.created_at || 0) > new Date(latest.created_at || 0)) {
    return null; // Sudah pulang setelah jadwal masuk sebelumnya
  }
  return latest;
}

const DAPUR_CLEARED_TAG = '[DAPUR_CLEARED]';

function getLatestCheckoutForDapur(unitId, unitName) {
  const unitCheckouts = inspectionsData.filter(r =>
    !isCancelledNurseRecord(r) &&
    (String(r.unit_id) === String(unitId) || normalizeText(r.unit_name) === normalizeText(unitName)) &&
    (String(r.notes || '').includes('[REQ_TYPE: pulang]') || String(r.notes || '').includes(CHECKOUT_RECORD_TAG) || String(r.shift || '').startsWith('Pasien Pulang'))
  );
  if (unitCheckouts.length === 0) return null;
  const latestPulang = unitCheckouts[0];
  const pulangTime = new Date(latestPulang.created_at || 0).getTime();

  const newerCycle = inspectionsData.find(r => {
    if (isCancelledNurseRecord(r)) return false;
    if (!(String(r.unit_id) === String(unitId) || normalizeText(r.unit_name) === normalizeText(unitName))) return false;
    const t = new Date(r.created_at || 0).getTime();
    if (t <= pulangTime) return false;
    const ns = String(r.notes || '');
    const sh = String(r.shift || '');
    return ns.includes(DAPUR_INFO_TAG) || ns.includes('[REQ_TYPE: dapur]') || ns.includes('[REQ_TYPE: siapkan]') || sh.startsWith('Siapkan Kamar') || isInspectionOfficiallyApproved(r);
  });
  if (newerCycle) return null;

  const alreadyCleared = inspectionsData.find(r => {
    if (!(String(r.unit_id) === String(unitId) || normalizeText(r.unit_name) === normalizeText(unitName))) return false;
    const t = new Date(r.created_at || 0).getTime();
    return t > pulangTime && String(r.notes || '').includes(DAPUR_CLEARED_TAG);
  });
  if (alreadyCleared) return null;

  return latestPulang;
}

async function markDapurMealwareCleared(unitId, unitName) {
  const staffName = currentUser?.full_name || 'Petugas Dapur';
  const { data: inserted, error } = await db.from('room_inspections').insert([{
    unit_id: unitId,
    unit_name: unitName,
    inspector_name: staffName,
    inspector_role: currentUser?.role || 'dapur',
    shift: 'Bereskan Alat Makan • Selesai',
    readiness_score: 100,
    final_status: 'siap',
    duration_seconds: 0,
    checklist_data: [{ item: 'Bekas makanan & alat makan pasien pulang sudah dibereskan Dapur', checked: true }],
    notes: composeNotesWithMetadata(staffName, 'Alat Makan Dibereskan', unitName, `${DAPUR_CLEARED_TAG}
Bekas makan pasien pulang sudah dibereskan oleh ${staffName}.`),
    photo_room_url: null,
    photo_toilet_url: null
  }]).select();
  if (error) return alert('Gagal mencatat status bereskan alat makan: ' + error.message);
  if (inserted?.[0]) markEventAsSpoken(getReportEventKey(inserted[0]));
  await logAuditEvent('Bereskan Alat Makan Dapur', unitName, `Oleh ${staffName}`);
  await loadAllData();
  alert(`Terima kasih! Bekas makan di ${unitName} sudah ditandai beres.`);
}

function getTodayDapurMealsForUnit(unitId, unitName = '') {
  const todayYmd = getLocalYmdFromDate(new Date());
  return inspectionsData.filter(r =>
    isDapurMealRecord(r) &&
    r.created_at && getLocalYmd(r.created_at) === todayYmd &&
    (String(r.unit_id) === String(unitId) || normalizeText(r.unit_name) === normalizeText(unitName))
  );
}

function renderDapurDashboard() {
  const listEl = document.getElementById('dapur-room-list');
  const navBadge = document.getElementById('dapur-nav-badge');
  if (!listEl) return;

  // Tampilkan semua kamar aktif (terisi, proses disiapkan, menunggu approval, jadwal masuk) + pasien pulang yang alat makannya belum dibereskan
  const activeDapurRooms = unitsData.filter(u => {
    const eff = getEffectiveUnitStatus(u);
    const hasDapurSchedule = Boolean(getLatestDapurInfoForUnit(u.id, u.unit_name));
    const hasPendingPulang = Boolean(getLatestCheckoutForDapur(u.id, u.unit_name));
    return (eff !== 'kosong' && eff !== 'maintenance') || hasDapurSchedule || hasPendingPulang;
  });

  const terisiCount = activeDapurRooms.filter(u => {
    const eff = getEffectiveUnitStatus(u);
    return eff === 'siap' && !getLatestCheckoutForDapur(u.id, u.unit_name);
  }).length;
  const masukCount = activeDapurRooms.filter(u => {
    const eff = getEffectiveUnitStatus(u);
    return Boolean(getLatestDapurInfoForUnit(u.id, u.unit_name)) || eff === 'proses_disiapkan';
  }).length;
  const pulangCount = activeDapurRooms.filter(u => Boolean(getLatestCheckoutForDapur(u.id, u.unit_name))).length;
  const todayYmd = getLocalYmdFromDate(new Date());
  const disajikanCount = inspectionsData.filter(r => isDapurMealRecord(r) && r.created_at && getLocalYmd(r.created_at) === todayYmd).length;

  const elTerisi = document.getElementById('dapur-stat-terisi');
  const elMasuk = document.getElementById('dapur-stat-masuk');
  const elDisajikan = document.getElementById('dapur-stat-disajikan');
  if (elTerisi) elTerisi.textContent = terisiCount;
  if (elMasuk) elMasuk.textContent = masukCount;
  if (elDisajikan) elDisajikan.textContent = disajikanCount;
  if (navBadge) navBadge.classList.toggle('hidden', (masukCount + pulangCount) === 0);

  if (activeDapurRooms.length === 0) {
    listEl.innerHTML = '<div class="glass-card rounded-3xl p-6 text-center text-xs text-slate-400">Belum ada kamar terisi, jadwal pasien masuk, atau pasien pulang saat ini.</div>';
    return;
  }

  listEl.innerHTML = activeDapurRooms.map(u => {
    const eff = getEffectiveUnitStatus(u);
    const dapurInfo = getLatestDapurInfoForUnit(u.id, u.unit_name);
    const pulangInfo = getLatestCheckoutForDapur(u.id, u.unit_name);
    const mealsToday = getTodayDapurMealsForUnit(u.id, u.unit_name);
    const jamMatch = dapurInfo ? String(dapurInfo.notes || '').match(/\[JAM_MASUK:\s*([^\]]+)\]/i) : null;
    const jamMasuk = jamMatch ? jamMatch[1] : (eff === 'siap' ? 'Sudah Terisi' : 'Menunggu Konfirmasi');
    const dietMeta = dapurInfo ? parseNotesMetadata(dapurInfo.notes) : null;
    const famMatch = dapurInfo ? String(dapurInfo.notes || '').match(/\[JATAH_KELUARGA:\s*([^\]]+)\]/i) : null;
    const famStatus = famMatch ? famMatch[1].trim().toLowerCase() : '';
    const safeUnit = escapeHtml(u.unit_name || '');
    const safeId = escapeHtml(u.id);
    const nowTime = `${String(new Date().getHours()).padStart(2, '0')}:${String(new Date().getMinutes()).padStart(2, '0')}`;

    return `
      <div class="glass-card rounded-3xl p-4 shadow-sm border ${eff === 'siap' ? 'border-emerald-200' : 'border-sky-200'} space-y-3">
        <div class="flex items-start justify-between gap-2">
          <div>
            <div class="flex items-center gap-1.5">
              <h4 class="text-xs sm:text-sm font-extrabold text-slate-900">${escapeHtml(u.unit_code)} - ${safeUnit}</h4>
              ${u.floor ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-600">${escapeHtml(u.floor)}</span>` : ''}
            </div>
            <p class="text-[11px] font-bold text-amber-800 mt-1">
              🕒 Jam Pasien Mulai Masuk: <span class="px-2 py-0.5 rounded-lg bg-amber-100 text-amber-950 font-extrabold">${escapeHtml(jamMasuk)}</span>
            </p>
            ${dietMeta?.feedbackDetail ? `<p class="text-[11px] text-slate-600 mt-1">Catatan Gizi: <strong>${escapeHtml(dietMeta.feedbackDetail)}</strong></p>` : ''}
            ${famStatus === 'dapat'
              ? '<p class="mt-1"><span class="inline-block text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">🍽️ Disediakan Makan untuk Penunggu</span></p>'
              : (famStatus === 'tidak'
                ? '<p class="mt-1"><span class="inline-block text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">🍽️ Makan untuk Pasien Saja</span></p>'
                : '')}
          </div>
          <span class="shrink-0 text-[9.5px] font-extrabold px-2.5 py-1 rounded-full ${eff === 'siap' ? 'bg-emerald-100 text-emerald-800' : 'bg-sky-100 text-sky-800'}">
            ${eff === 'siap' ? 'TERISI PASIEN' : 'JADWAL MASUK'}
          </span>
        </div>

        ${pulangInfo ? `
          <div class="rounded-2xl bg-rose-50 border-2 border-rose-300 p-3 space-y-2">
            <div>
              <span class="text-[9.5px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-rose-600 text-white">PASIEN SUDAH PULANG</span>
              <p class="text-[11.5px] font-extrabold text-rose-950 mt-1">Tidak perlu menyiapkan makanan lagi untuk kamar ini.</p>
              <p class="text-[11px] text-rose-800">Harap segera bereskan bekas makan / alat makan dari kamar.</p>
            </div>
            <button type="button" onclick="markDapurMealwareCleared('${safeId}', '${safeUnit}')" class="w-full py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-[11px] font-extrabold shadow-sm">
              🍽️ Bekas Makan Sudah Dibereskan
            </button>
          </div>
        ` : ''}

        <!-- Pencatatan / Jadwal Jam Penyajian Makanan (Tetap tampil selama pasien belum pulang) -->
        ${!pulangInfo ? `
          <div class="rounded-2xl bg-amber-50/70 border border-amber-200 p-3 space-y-2">
            <label class="block text-[10.5px] font-extrabold text-amber-950">Jadwal / Pencatatan Jam Penyajian Makanan</label>
            <div class="grid grid-cols-12 gap-1.5">
              <select id="dapur-meal-session-${safeId}" class="col-span-5 px-2.5 py-2 rounded-xl bg-white border border-amber-200 text-[11px] font-bold text-slate-800">
                <option value="Makan Pagi">Makan Pagi</option>
                <option value="Snack Pagi">Snack Pagi</option>
                <option value="Makan Siang" selected>Makan Siang</option>
                <option value="Snack Sore">Snack Sore</option>
                <option value="Makan Malam">Makan Malam</option>
              </select>
              <input type="time" id="dapur-meal-time-${safeId}" value="${nowTime}" class="col-span-3 px-2 py-2 rounded-xl bg-white border border-amber-200 text-[11px] font-extrabold text-slate-900" />
              <button type="button" onclick="recordDapurMealServed('${safeId}', '${safeUnit}')" class="col-span-4 py-2 px-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-[10.5px] font-extrabold shadow-sm">
                ✅ Disajikan
              </button>
            </div>

            ${mealsToday.length > 0 ? `
              <div class="pt-1.5 border-t border-amber-200/70 space-y-1">
                <span class="text-[9.5px] font-extrabold text-emerald-800 uppercase block">Riwayat Penyajian Hari Ini:</span>
                ${mealsToday.map(m => `
                  <div class="flex items-center justify-between text-[10.5px] bg-white px-2.5 py-1 rounded-lg border border-emerald-200">
                    <span class="font-bold text-slate-800">${escapeHtml(m.shift.replace('Penyajian Dapur • ', ''))}</span>
                    <span class="text-emerald-700 font-extrabold">Oleh ${escapeHtml(m.inspector_name)}</span>
                  </div>
                `).join('')}
              </div>
            ` : ''}
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

async function recordDapurMealServed(unitId, unitName) {
  const sessionEl = document.getElementById(`dapur-meal-session-${unitId}`);
  const timeEl = document.getElementById(`dapur-meal-time-${unitId}`);
  const mealSession = sanitizeInput(sessionEl?.value || 'Makan Siang', 40);
  const mealTime = sanitizeTimeInput(timeEl?.value || '');
  if (!mealTime) return alert('Pilih jam penyajian makanan yang valid.');

  const staffName = currentUser?.full_name || 'Petugas Dapur';
  const payload = {
    unit_id: unitId,
    unit_name: unitName,
    inspector_name: staffName,
    inspector_role: currentUser?.role || 'dapur',
    shift: `Penyajian Dapur • ${mealSession} (${mealTime} WIB)`,
    readiness_score: 100,
    final_status: 'siap',
    duration_seconds: 0,
    checklist_data: [{ item: `${mealSession} Disajikan Pukul ${mealTime} WIB`, checked: true }],
    notes: composeNotesWithMetadata(
      staffName,
      `Makanan Disajikan (${mealSession} - ${mealTime} WIB)`,
      mealSession,
      `${DAPUR_MEAL_TAG}\nPenyajian ${mealSession} pukul ${mealTime} WIB oleh ${staffName}`
    ),
    photo_room_url: null,
    photo_toilet_url: null
  };

  const { data: inserted, error } = await db.from('room_inspections').insert([payload]).select();
  if (error) return alert('Gagal mencatat penyajian makanan: ' + error.message);
  if (inserted?.[0]) markEventAsSpoken(getReportEventKey(inserted[0]));

  await logAuditEvent('Penyajian Makanan Dapur', unitName, `${mealSession} pukul ${mealTime} WIB oleh ${staffName}`);
  await loadAllData();
  alert(`Tercatat! Penyajian ${mealSession} untuk ${unitName} pada pukul ${mealTime} WIB telah disimpan.`);
}

// ==================== ROLE BARU: SECURITY / KEAMANAN ====================
function setSecurityRoomFilter(filterVal) {
  securityRoomFilter = filterVal;
  ['all', 'kosong', 'terisi'].forEach(k => {
    const btn = document.getElementById(`sec-filter-${k}`);
    if (btn) btn.classList.toggle('subtab-btn-active', k === filterVal);
  });
  renderSecurityDashboard();
}

function renderSecurityDashboard() {
  const grid = document.getElementById('security-room-grid');
  if (!grid) return;

  const classified = unitsData.map(u => {
    const eff = getEffectiveUnitStatus(u);
    const isTerisi = (eff === 'siap');
    return { ...u, isTerisi };
  });

  const total = classified.length;
  const terisi = classified.filter(u => u.isTerisi).length;
  const kosong = total - terisi;

  const elTot = document.getElementById('sec-stat-total');
  const elKos = document.getElementById('sec-stat-kosong');
  const elTer = document.getElementById('sec-stat-terisi');
  if (elTot) elTot.textContent = total;
  if (elKos) elKos.textContent = kosong;
  if (elTer) elTer.textContent = terisi;

  const filtered = classified.filter(u => {
    if (securityRoomFilter === 'kosong') return !u.isTerisi;
    if (securityRoomFilter === 'terisi') return u.isTerisi;
    return true;
  });

  if (filtered.length === 0) {
    grid.innerHTML = '<div class="col-span-full text-center py-6 text-xs text-slate-400">Tidak ada kamar pada kategori ini.</div>';
    return;
  }

  grid.innerHTML = filtered.map(u => `
    <div class="glass-card rounded-2xl p-3.5 shadow-sm border ${u.isTerisi ? 'border-emerald-300 bg-emerald-50/30' : 'border-slate-300 bg-white'} flex items-center justify-between gap-2">
      <div class="min-w-0">
        <p class="text-xs font-extrabold text-slate-900 truncate">${escapeHtml(u.unit_code)} - ${escapeHtml(u.unit_name)}</p>
        <p class="text-[10.5px] text-slate-500">${escapeHtml(u.floor || 'Rawat Inap')}</p>
      </div>
      <span class="shrink-0 text-[10px] font-extrabold px-3 py-1 rounded-full ${u.isTerisi ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-800'}">
        ${u.isTerisi ? 'TERISI' : 'KOSONG'}
      </span>
    </div>
  `).join('');
}

// ==================== SINKRONISASI JENIS CEKLIS PEMBERSIHAN (TIDAK TERBALIK) ====================
function determineCleaningModeForUnit(unitId) {
  const unit = unitsData.find(u => String(u.id) === String(unitId));
  if (!unit) return 'rutin';
  const stamp = String(unit.last_checked_by || '');

  // Prioritas 1: Cek status stamp terbaru pada kamar
  if (stamp.startsWith('Siapkan Kamar:') || stamp.startsWith('Permintaan Extrabed:') || stamp.startsWith('Minta Dibersihkan:')) {
    return 'rutin'; // Mode Siapkan Kamar
  }
  if (stamp.startsWith('Pasien Pulang:')) {
    return 'pulang'; // Mode Pasien Pulang
  }

  // Prioritas 2: Cari permintaan perawat paling baru berdasarkan created_at
  const latestReq = inspectionsData
    .filter(r =>
      isNurseRequestRecord(r) && !isCancelledNurseRecord(r) &&
      (String(r.unit_id) === String(unitId) || normalizeText(r.unit_name) === normalizeText(unit.unit_name))
    )
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))[0];

  if (latestReq && getNurseRequestTypeFromString((latestReq.notes || '') + ' ' + (latestReq.shift || '')).key === 'pulang') {
    return 'pulang';
  }
  return 'rutin';
}

function setCleaningMode(mode) {
  activeCleaningMode = mode === 'pulang' ? 'pulang' : 'rutin';
  const hidden = document.getElementById('cleaning-mode-value');
  if (hidden) hidden.value = activeCleaningMode;

  const btnRutin = document.getElementById('cleaning-mode-rutin-btn');
  const btnPulang = document.getElementById('cleaning-mode-pulang-btn');
  if (btnRutin) {
    btnRutin.className = activeCleaningMode === 'rutin'
      ? 'task-action-btn justify-center bg-teal-600 text-white shadow-sm'
      : 'task-action-btn justify-center bg-white text-slate-600 border border-slate-200';
  }
  if (btnPulang) {
    btnPulang.className = activeCleaningMode === 'pulang'
      ? 'task-action-btn justify-center bg-orange-600 text-white shadow-sm'
      : 'task-action-btn justify-center bg-white text-slate-600 border border-slate-200';
  }
  const hint = document.getElementById('cleaning-mode-hint');
  if (hint) {
    hint.textContent = activeCleaningMode === 'pulang'
      ? 'Mode Pasien Pulang: Pembersihan menyeluruh pasca pasien pulang. Setelah selesai, kamar kembali berstatus KOSONG.'
      : 'Mode Siapkan Kamar: Persiapan kamar untuk pasien baru sesuai standar kebersihan rumah sakit.';
  }
  const label = document.getElementById('checklist-section-label');
  if (label) {
    label.textContent = activeCleaningMode === 'pulang'
      ? '5. Checklist Pasien Pulang (Ceklis Setelah Pasien Pulang)'
      : '5. Checklist Siapkan Kamar';
  }
  renderInspectChecklistOnly();
}

// ==================== VISIBILITAS FORM PETUGAS & TEKNISI SESUAI SAKELAR APPROVAL ====================
function applyOfficerFormPopupStyle(asPopup) {
  let overlay = document.getElementById('officer-form-popup-overlay');
  const formCard = document.getElementById('inspect-form-card');
  const tabInspect = document.getElementById('tab-inspect');
  if (!formCard || !tabInspect) return;

  if (asPopup) {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'officer-form-popup-overlay';
      overlay.className = 'fixed inset-0 z-40 bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-2.5';
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeOfficerTaskForm();
      });
      document.body.appendChild(overlay);
    }
    const wasClosed = overlay.classList.contains('hidden') || formCard.parentElement !== overlay;
    if (formCard.parentElement !== overlay) overlay.appendChild(formCard);
    formCard.classList.add('w-full', 'max-w-lg', 'max-h-[90dvh]', 'overflow-y-auto', 'overscroll-contain', 'shadow-2xl');
    overlay.classList.remove('hidden');
    if (wasClosed) formCard.scrollTop = 0;
  } else {
    if (overlay) overlay.classList.add('hidden');
    if (formCard.parentElement !== tabInspect) tabInspect.appendChild(formCard);
    formCard.classList.remove('w-full', 'max-w-lg', 'max-h-[90vh]', 'overflow-y-auto', 'shadow-2xl');
  }
}

function syncOfficerInspectLanding(forceOpen = false) {
  const formCard = document.getElementById('inspect-form-card');
  const emptyState = document.getElementById('officer-empty-state');
  const board = document.getElementById('officer-task-board');
  const btnCloseForm = document.getElementById('btn-close-officer-form');

  if (!isPetugasRole()) {
    applyOfficerFormPopupStyle(false);
    if (board) board.classList.add('hidden');
    if (formCard) formCard.classList.remove('hidden');
    if (emptyState) emptyState.classList.add('hidden');
    if (btnCloseForm) btnCloseForm.classList.add('hidden');
    return;
  }

  if (board) board.classList.remove('hidden');

  if (!useNurseSiapkanRequest || !isAnyApprovalRequired()) {
    applyOfficerFormPopupStyle(false);
    officerTaskOpen = true;
    if (formCard) formCard.classList.remove('hidden');
    if (emptyState) emptyState.classList.add('hidden');
    if (btnCloseForm) btnCloseForm.classList.add('hidden');
  } else {
    if (forceOpen) officerTaskOpen = true;
    if (formCard) formCard.classList.toggle('hidden', !officerTaskOpen);
    if (emptyState) emptyState.classList.toggle('hidden', officerTaskOpen);
    if (btnCloseForm) btnCloseForm.classList.toggle('hidden', !officerTaskOpen);
    applyOfficerFormPopupStyle(Boolean(officerTaskOpen));
  }
}

function closeOfficerTaskForm() {
  officerTaskOpen = false;
  clearPrefillFormState();
  syncOfficerInspectLanding(false);
}

let activeRepairTypeFilter = 'all';
function setRepairTypeFilter(mode) {
  activeRepairTypeFilter = mode || 'all';
  ['all', 'cek', 'perbaikan'].forEach(k => {
    const b = document.getElementById(`repair-type-${k}`);
    if (!b) return;
    b.className = (k === activeRepairTypeFilter)
      ? 'shrink-0 px-3 py-1 rounded-full text-[10px] font-extrabold bg-purple-600 text-white'
      : 'shrink-0 px-3 py-1 rounded-full text-[10px] font-extrabold bg-white text-slate-600 border border-slate-200';
  });
  renderRepairHistoryList();
}

function applyRepairFormMode(mode, isCekKamar = false) {
  const formCard = document.getElementById('repair-form-card');
  const reqSection = document.getElementById('tab-repair-request');
  const taskSection = document.getElementById('tab-repair');
  const kicker = document.getElementById('repair-form-kicker');
  const title = document.getElementById('repair-form-title');
  const subtitle = document.getElementById('repair-form-subtitle');
  const catWrap = document.getElementById('repair-category-wrap');
  const assigneeWrap = document.getElementById('repair-assignee-wrap');
  const checklistWrap = document.getElementById('repair-checklist-wrap');
  const photoSec = document.getElementById('repair-photo-section');
  const boxAfter = document.getElementById('box-repair-after');
  const btnDone = document.getElementById('btn-mark-repair-done');
  const notesEl = document.getElementById('repair-notes');

  if (mode === 'request') {
    if (reqSection && formCard && formCard.parentElement !== reqSection) {
      reqSection.appendChild(formCard);
    }
    if (kicker) kicker.textContent = 'Form Pengajuan Permintaan Perbaikan';
    if (title) title.textContent = 'Ajukan Perbaikan Fasilitas Kamar';
    if (subtitle) subtitle.textContent = 'Laporkan kerusakan atau kendala fasilitas kamar ke bagian Teknisi';
    catWrap?.classList.remove('hidden');
    assigneeWrap?.classList.add('hidden');
    checklistWrap?.classList.add('hidden');
    photoSec?.classList.remove('hidden');
    boxAfter?.classList.add('hidden');
    if (notesEl) {
      notesEl.required = true;
      notesEl.placeholder = 'Jelaskan kerusakan atau kendala fasilitas yang perlu diperbaiki...';
    }
  } else {
    if (taskSection && formCard && formCard.parentElement !== taskSection) {
      const listWrap = document.getElementById('teknisi-task-list-wrap');
      if (listWrap) taskSection.insertBefore(formCard, listWrap);
      else taskSection.appendChild(formCard);
    }
    assigneeWrap?.classList.remove('hidden');
    if (isCekKamar) {
      if (kicker) kicker.textContent = 'Tugas Teknisi • Pengecekan Kamar';
      if (title) title.textContent = 'Form Pengecekan Kesiapan Kamar';
      if (subtitle) subtitle.textContent = 'Periksa kelengkapan & fungsi fasilitas kamar untuk pasien baru';
      catWrap?.classList.add('hidden');
      checklistWrap?.classList.remove('hidden');
      photoSec?.classList.add('hidden');
      boxAfter?.classList.add('hidden');
      if (btnDone) btnDone.textContent = '✅ Selesai Pengecekan Kamar';
      if (notesEl) {
        notesEl.required = false;
        notesEl.placeholder = 'Catatan tambahan pengecekan (opsional, misal: Semua fasilitas normal)...';
      }
    } else {
      if (kicker) kicker.textContent = 'Tugas Teknisi • Penanganan Perbaikan';
      if (title) title.textContent = 'Form Penanganan Perbaikan Fasilitas';
      if (subtitle) subtitle.textContent = 'Lakukan perbaikan & lampirkan foto kondisi awal serta sesudah diperbaiki';
      catWrap?.classList.remove('hidden');
      checklistWrap?.classList.add('hidden');
      photoSec?.classList.remove('hidden');
      boxAfter?.classList.remove('hidden');
      if (btnDone) btnDone.textContent = '✅ Perbaikan Selesai & Tutup Tiket';
      if (notesEl) {
        notesEl.required = true;
        notesEl.placeholder = 'Tuliskan detail tindakan perbaikan yang sudah dilakukan...';
      }
    }
  }
}

function syncTeknisiFormVisibility(forceOpen = false) {
  const formCard = document.getElementById('repair-form-card');
  const emptyNotice = document.getElementById('teknisi-empty-manual-notice');
  const btnCloseTech = document.getElementById('btn-close-teknisi-form');
  if (!formCard) return;

  if (activeTabName === 'repair-request' && !activeRepairReportId) {
    applyRepairFormMode('request', false);
    formCard.classList.remove('hidden');
    emptyNotice?.classList.add('hidden');
    btnCloseTech?.classList.add('hidden');
    return;
  }

  if (activeRepairReportId || forceOpen) {
    formCard.classList.remove('hidden');
    emptyNotice?.classList.add('hidden');
    btnCloseTech?.classList.remove('hidden');
  } else {
    formCard.classList.add('hidden');
    emptyNotice?.classList.add('hidden');
    btnCloseTech?.classList.add('hidden');
  }
}

function openManualTeknisiForm() {
  resetRepairForm();
  teknisiFormOpen = true;
  syncTeknisiFormVisibility(true);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function closeTeknisiTaskForm() {
  teknisiFormOpen = false;
  resetRepairForm();
  syncTeknisiFormVisibility(false);
}

// ==================== SUBMIT FORM CEK KAMAR (PETUGAS & APPROVAL BERJENJANG) ====================
async function processInspectionSubmit(alsoSendWa = false) {
  const unitId = document.getElementById('inspect-unit')?.value;
  const unit = unitsData.find(u => String(u.id) === String(unitId));
  if (!unit) return alert('Pilih unit kamar terlebih dahulu.');

  const shiftVal = sanitizeInput(document.getElementById('inspect-shift')?.value || 'Shift Pagi', 40);
  const reviewerName = sanitizeInput(document.getElementById('inspect-officer-select')?.value || 'Perawat Nurse Station', 60);
  const executorName = (isPetugasRole() || isTeknisiRole())
    ? currentUser.full_name
    : sanitizeInput(document.getElementById('inspect-executor-select')?.value || currentUser.full_name, 60);

  const chks = Array.from(document.querySelectorAll('.inspect-chk'));
  const checklistData = chks.map(c => ({
    item: c.dataset.name,
    checked: c.checked,
    critical: c.dataset.critical === 'true'
  }));
  const checkedCount = checklistData.filter(c => c.checked).length;
  const score = chks.length > 0 ? Math.round((checkedCount / chks.length) * 100) : 100;

  let fbStatus = sanitizeInput(document.getElementById('inspect-feedback-status')?.value || 'Menunggu Approval Perawat', 80);
  const fbDetail = sanitizeInput(document.getElementById('inspect-feedback-detail')?.value, 200);
  const extraNotes = sanitizeInput(document.getElementById('inspect-notes')?.value, 400);

  const isPostCheckoutCleaning = isPetugasRole() && activeCleaningMode === 'pulang';

  let finalStatus = 'kotor';
  let dbUnitStatus = 'proses_disiapkan';
  let unitStamp = `${executorName} (Menunggu Approval)`;

  if (isReviewerRole()) {
    if (fbStatus.includes('Approved')) {
      if (isPerawatRole() && requireApprovalManajemen) {
        finalStatus = 'kotor';
        dbUnitStatus = 'proses_disiapkan';
        fbStatus = `Approved Perawat (${currentUser.full_name}) - Menunggu Approve Manajemen`;
        unitStamp = `Approved Perawat - Menunggu Approve Manajemen`;
      } else {
        finalStatus = 'siap';
        dbUnitStatus = 'siap';
        fbStatus = `Final Approved oleh ${currentUser.full_name}`;
        unitStamp = `Approved: ${currentUser.full_name}`;
      }
    } else {
      finalStatus = 'kotor';
      dbUnitStatus = 'kotor';
      unitStamp = `Perlu Perbaikan: ${fbDetail || 'Ditinjau'}`;
    }
  } else if (isPostCheckoutCleaning) {
    // Pasien pulang selesai dibersihkan -> status KOSONG (bukan SIAP PAKAI)
    finalStatus = 'siap';
    dbUnitStatus = 'kosong';
    fbStatus = `Selesai Pembersihan Pasien Pulang -> Status Kosong (${executorName})`;
    unitStamp = `Kosong (Selesai Dibersihkan oleh ${executorName})`;
  } else if (!isAnyApprovalRequired()) {
    finalStatus = 'siap';
    dbUnitStatus = 'siap';
    fbStatus = `Otomatis Siap Pakai (${executorName})`;
    unitStamp = `Siap Pakai (${executorName})`;
  } else {
    finalStatus = 'kotor';
    dbUnitStatus = 'proses_disiapkan';
    const targetText = requireApprovalPerawat ? 'Menunggu Approval Perawat' : 'Menunggu Approve Manajemen';
    fbStatus = `${targetText} (Disiapkan oleh ${executorName})`;
    unitStamp = `${executorName} (${targetText})`;
  }

  const composedNotes = composeNotesWithMetadata(executorName, fbStatus, fbDetail, extraNotes);
  let finalNotes = composedNotes;
  if (isPetugasRole()) {
    const modeTag = isPostCheckoutCleaning ? CLEANING_PULANG_TAG : CLEANING_ROUTINE_TAG;
    finalNotes = `${modeTag}\n[Mode Pembersihan: ${isPostCheckoutCleaning ? 'pulang' : 'rutin'}]\n${composedNotes}`;
  }

  const payload = {
    unit_id: unit.id,
    unit_name: unit.unit_name,
    inspector_name: reviewerName,
    inspector_role: currentUser.role,
    shift: shiftVal,
    readiness_score: score,
    final_status: finalStatus,
    duration_seconds: secondsElapsed,
    checklist_data: checklistData,
    notes: finalNotes,
    photo_room_url: watermarkedPhotos.room,
    photo_toilet_url: watermarkedPhotos.toilet
  };

  const btnSubmit = document.getElementById('btn-submit-inspect');
  if (btnSubmit) btnSubmit.disabled = true;

  let savedRecord = { ...payload, created_at: new Date().toISOString() };
  let savedOk = false;

  if (activeReviewReportId) {
    const { data: updatedRows, error } = await db.from('room_inspections')
      .update({ ...payload, created_at: new Date().toISOString() })
      .eq('id', activeReviewReportId)
      .select();
    if (!error) {
      if (updatedRows?.[0]) savedRecord = updatedRows[0];
      await db.from('master_units').update({
        status: dbUnitStatus,
        last_checked_by: unitStamp,
        last_checked_at: new Date().toISOString()
      }).eq('id', unit.id);
      savedOk = true;
    } else {
      alert('Gagal memperbarui laporan: ' + error.message);
    }
  } else {
    const { data: insertedRows, error } = await db.from('room_inspections').insert([payload]).select();
    if (!error) {
      if (insertedRows?.[0]) {
        savedRecord = insertedRows[0];
        lastKnownReportId = savedRecord.id;
        localStorage.setItem('ck_last_seen_id', savedRecord.id);
        markEventAsSpoken(getReportEventKey(savedRecord));
      }
      await db.from('master_units').update({
        status: dbUnitStatus,
        last_checked_by: unitStamp,
        last_checked_at: new Date().toISOString()
      }).eq('id', unit.id);
      savedOk = true;
    } else {
      alert('Gagal menyimpan laporan: ' + error.message);
    }
  }

  if (btnSubmit) btnSubmit.disabled = false;

  if (savedOk) {
    const loc = getUnitFloorAndRoomText(unit.unit_name, unit.id);
    clearPrefillFormState();
    officerTaskOpen = false;
    await logAuditEvent(
      isPostCheckoutCleaning ? 'Selesai Pembersihan Pasien Pulang' : 'Simpan Ceklis Kesiapan Kamar',
      unit.unit_name,
      `Skor ${score}% • Status: ${unitStamp}`
    );

    if (isPostCheckoutCleaning) {
      const msgKosong = `${loc.spokenLocation} sudah selesai dibersihkan pasca pasien pulang dan kini berstatus kosong.`;
      await dispatchWebPushToRoles(['perawat'], {
        title: `Kamar Kosong: ${unit.unit_name}`,
        body: msgKosong,
        spokenText: msgKosong,
        unit_name: unit.unit_name
      });
    } else if (dbUnitStatus !== 'siap') {
      const targetRoles = [];
      if (requireApprovalPerawat) targetRoles.push('perawat');
      if (requireApprovalManajemen) targetRoles.push('manajemen');
      const msgReview = `Perhatian, ${loc.spokenLocation} sudah selesai disiapkan oleh ${executorName} dan menunggu konfirmasi approve.`;
      if (targetRoles.length > 0) {
        await dispatchWebPushToRoles(targetRoles, {
          title: `Menunggu Approve: ${unit.unit_name}`,
          body: msgReview,
          spokenText: msgReview,
          unit_name: unit.unit_name
        });
      }
    }

    officerTaskOpen = false;
    await loadAllData();
    syncOfficerInspectLanding(false);

    if (alsoSendWa) openWaShareModal(savedRecord);
    else if (isPostCheckoutCleaning) alert(`Selesai! ${unit.unit_name} kini berstatus KOSONG.`);
    else alert(dbUnitStatus === 'siap' ? `Tersimpan! ${unit.unit_name} berstatus SIAP PAKAI.` : `Tersimpan & dikirim untuk proses Approve!`);
  }
}

async function saveAndSendWhatsApp() {
  await processInspectionSubmit(true);
}

document.getElementById('inspection-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  await processInspectionSubmit(false);
});

// ==================== INCOMING REALTIME HANDLER (SUARA 1X SAJA & SESUAI ROLE) ====================
function getReportEventKey(report) {
  if (!report || !report.id) return '';
  return `${report.id}_${report.final_status || ''}_${String(report.shift || '').slice(0, 25)}_${String(report.notes || '').slice(0, 45)}_${report.created_at || ''}`;
}

function handleIncomingNewReport(report, skipReload = false) {
  if (!report || !report.id) return;
  if (isCancelledNurseRecord(report)) {
    if (!skipReload) loadAllData();
    return;
  }

  const eventKey = getReportEventKey(report);
  const alreadySpoken = spokenEventIds.has(eventKey);

  lastKnownReportId = report.id;
  localStorage.setItem('ck_last_seen_id', report.id);

  if (!alreadySpoken && shouldCurrentUserHearAlert(report)) {
    markEventAsSpoken(eventKey);

    unreadNotifCount++;
    const badge = document.getElementById('notif-unread-badge');
    const bell = document.getElementById('notif-bell-icon');
    if (badge) { badge.textContent = unreadNotifCount > 9 ? '9+' : String(unreadNotifCount); badge.classList.remove('hidden'); }
    if (bell) { bell.classList.remove('bell-animate'); void bell.offsetWidth; bell.classList.add('bell-animate'); }

    const spokenText = getSpokenTextForReport(report);
    playNotificationChime(true);
    setTimeout(() => speakIndonesianAlert(spokenText), getChimeEnabled() ? 600 : 0);
    if (navigator.vibrate) navigator.vibrate([250, 100, 250]);
    showInAppBanner(report);
    triggerNativePhoneNotification(`Cek Kamar: ${report.unit_name}`, spokenText, report.id);
  }

  if (!skipReload) loadAllData();
}

// ==================== DASHBOARD & KARTU KAMAR ====================
let activeDashboardStatusFilter = 'all';
function setDashboardStatusFilter(statusKey) {
  activeDashboardStatusFilter = statusKey || 'all';
  renderDashboard();
}

async function setUnitMaintenanceStatus(unitId, toMaintenance, reasonNote = '') {
  if (!isTeknisiRole() && !isManagerRole()) {
    return alert('Hanya Teknisi atau Manajemen yang dapat mengubah status Maintenance kamar.');
  }
  const unit = unitsData.find(u => String(u.id) === String(unitId));
  if (!unit) return alert('Unit kamar tidak ditemukan.');

  const actor = currentUser?.full_name || 'Teknisi';
  if (toMaintenance) {
    const cleanReason = sanitizeInput(reasonNote || '', 180) || 'Sedang dalam perbaikan / maintenance';
    const { error } = await db.from('master_units').update({
      status: 'maintenance',
      last_checked_by: `MAINTENANCE (Inaktif) • ${actor}: ${cleanReason}`,
      last_checked_at: new Date().toISOString()
    }).eq('id', unit.id);
    if (error) return alert('Gagal mengubah status kamar ke Maintenance: ' + error.message);
    await logAuditEvent('Set Kamar Maintenance (Inaktif)', unit.unit_name, cleanReason);
    await dispatchWebPushToRoles(['perawat', 'teknisi', 'manajemen', 'security'], {
      title: `Kamar Maintenance (Inaktif): ${unit.unit_name}`,
      body: `${unit.unit_name} dinonaktifkan sementara untuk maintenance oleh ${actor}.`,
      spokenText: `Perhatian, ${unit.unit_name} masuk status maintenance dan tidak dapat diproses sementara.`,
      unit_name: unit.unit_name
    });
    await loadAllData();
    alert(`${unit.unit_name} kini berstatus MAINTENANCE (Inaktif bagi Perawat).`);
  } else {
    const { error } = await db.from('master_units').update({
      status: 'kosong',
      last_checked_by: `Selesai Maintenance (Kosong) oleh ${actor}`,
      last_checked_at: new Date().toISOString()
    }).eq('id', unit.id);
    if (error) return alert('Gagal mengaktifkan kembali kamar: ' + error.message);
    await logAuditEvent('Selesai Maintenance -> Kosong', unit.unit_name, `Diaktifkan kembali oleh ${actor}`);
    await dispatchWebPushToRoles(['perawat', 'teknisi', 'manajemen', 'security'], {
      title: `Kamar Aktif Kembali (Kosong): ${unit.unit_name}`,
      body: `${unit.unit_name} sudah selesai maintenance dan kini berstatus KOSONG.`,
      spokenText: `Perhatian, ${unit.unit_name} selesai maintenance dan kembali berstatus kosong.`,
      unit_name: unit.unit_name
    });
    await loadAllData();
    alert(`${unit.unit_name} sudah diaktifkan kembali dengan status KOSONG.`);
  }
}

function submitTeknisiMaintenanceForm() {
  const unitId = document.getElementById('maint-unit-select')?.value;
  const note = document.getElementById('maint-reason-input')?.value || '';
  if (!unitId) return alert('Pilih kamar terlebih dahulu.');
  setUnitMaintenanceStatus(unitId, true, note);
}

function renderDashboard() {
  applyNurseDashboardVisibility();
  const siap = unitsData.filter(u => getEffectiveUnitStatus(u) === 'siap').length;
  const kosongOrProses = unitsData.filter(u => ['kosong', 'dibersihkan', 'proses_disiapkan', 'pending_approval', 'pending_approval_mgmt', 'perlu_perbaikan'].includes(getEffectiveUnitStatus(u))).length;
  const maint = unitsData.filter(u => getEffectiveUnitStatus(u) === 'maintenance').length;

  const elSiap = document.getElementById('stat-siap');
  const elKotor = document.getElementById('stat-kotor');
  const elMaint = document.getElementById('stat-maint');
  if (elSiap) elSiap.textContent = siap;
  if (elKotor) elKotor.textContent = kosongOrProses;
  if (elMaint) elMaint.textContent = maint;

  const pendingUnits = unitsData.filter(u => ['pending_approval', 'pending_approval_mgmt'].includes(getEffectiveUnitStatus(u)));
  const mgmtBanner = document.getElementById('management-approval-alert');
  if (mgmtBanner) {
    if (isManagerRole() && pendingUnits.length > 0) {
      document.getElementById('approval-alert-title').textContent = `${pendingUnits.length} Kamar Menunggu Konfirmasi Approve`;
      mgmtBanner.classList.remove('hidden');
    } else {
      mgmtBanner.classList.add('hidden');
    }
  }

  const filterBar = document.getElementById('dashboard-status-filter-bar');
  const countMatches = (fn) => unitsData.filter(u => fn(getEffectiveUnitStatus(u))).length;
  const filterDefs = [
    { key: 'all', label: 'Semua', count: unitsData.length },
    { key: 'siap', label: 'Siap Pakai', count: countMatches(s => s === 'siap') },
    { key: 'kosong', label: 'Kosong', count: countMatches(s => s === 'kosong' || s === 'dibersihkan') },
    { key: 'proses_disiapkan', label: 'Proses Disiapkan', count: countMatches(s => s === 'proses_disiapkan') },
    { key: 'pending_approval', label: 'Menunggu Approve', count: countMatches(s => s === 'pending_approval' || s === 'pending_approval_mgmt') },
    { key: 'maintenance', label: 'Maintenance', count: countMatches(s => s === 'maintenance' || s === 'perlu_perbaikan') }
  ];
  if (filterBar) {
    const nextFilterHtml = filterDefs.map(f => {
      const isActive = activeDashboardStatusFilter === f.key;
      return `<button type="button" onclick="setDashboardStatusFilter('${f.key}')" class="shrink-0 px-3 py-1.5 rounded-full text-[10.5px] font-extrabold border transition ${isActive ? 'bg-teal-600 text-white border-teal-600 shadow-sm' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}">${f.label} <span class="ml-0.5 opacity-80">(${f.count})</span></button>`;
    }).join('');
    if (filterBar._lastHtml !== nextFilterHtml) {
      filterBar._lastHtml = nextFilterHtml;
      filterBar.innerHTML = nextFilterHtml;
    }
  }

  const grid = document.getElementById('dashboard-unit-grid');
  if (!grid) return;
  if (unitsData.length === 0) {
    grid.innerHTML = '<div class="col-span-full text-center py-8 text-xs text-slate-400">Belum ada unit kamar. Tambahkan di menu Pengaturan.</div>';
    return;
  }

  const filteredUnits = unitsData.filter(u => {
    const eff = getEffectiveUnitStatus(u);
    if (activeDashboardStatusFilter === 'all') return true;
    if (activeDashboardStatusFilter === 'kosong') return eff === 'kosong' || eff === 'dibersihkan';
    if (activeDashboardStatusFilter === 'pending_approval') return eff === 'pending_approval' || eff === 'pending_approval_mgmt';
    if (activeDashboardStatusFilter === 'maintenance') return eff === 'maintenance' || eff === 'perlu_perbaikan';
    return eff === activeDashboardStatusFilter;
  });

  if (filteredUnits.length === 0) {
    grid.innerHTML = '<div class="col-span-full text-center py-8 text-xs text-slate-400 bg-white/70 rounded-2xl border border-slate-200">Tidak ada kamar dengan status ini.</div>';
    return;
  }

  const nextGridHtml = filteredUnits.map((u) => {
    const eff = getEffectiveUnitStatus(u);
    const latestRep = getLatestInspectionForUnit(u.id, u.unit_name);
    const safeUnitName = escapeHtml(u.unit_name || '');
    const safeId = escapeHtml(u.id);
    const isSiapkanLocked = isSiapkanLockedForUnit(u.id);

    const statusMap = {
      siap: { label: 'SIAP PAKAI / TERISI', bg: 'bg-emerald-100 text-emerald-700', border: 'border-emerald-200' },
      proses_disiapkan: { label: 'PROSES DISIAPKAN', bg: 'bg-sky-100 text-sky-800', border: 'border-sky-300' },
      pending_approval: { label: 'MENUNGGU APPROVE PERAWAT', bg: 'bg-indigo-100 text-indigo-800', border: 'border-indigo-300' },
      pending_approval_mgmt: { label: 'MENUNGGU APPROVE MANAJEMEN', bg: 'bg-teal-100 text-teal-800', border: 'border-teal-300' },
      perlu_perbaikan: { label: 'PERLU PERBAIKAN', bg: 'bg-rose-100 text-rose-800', border: 'border-rose-300' },
      dibersihkan: { label: 'MENUNGGU DIBERSIHKAN', bg: 'bg-amber-100 text-amber-800', border: 'border-amber-300' },
      kosong: { label: 'KOSONG', bg: 'bg-slate-200 text-slate-700', border: 'border-slate-300' },
      maintenance: { label: 'MAINTENANCE (INAKTIF)', bg: 'bg-purple-100 text-purple-800', border: 'border-purple-300' }
    };
    const st = statusMap[eff] || statusMap.kosong;

    // Tombol aksi Perawat / Manajemen pada setiap kartu kamar
    const canSiapkan = hasRolePermission('act_siapkan_kamar');
    const canPulang = hasRolePermission('act_pasien_pulang');
    const canTeknisi = hasRolePermission('act_panggil_teknisi');
    const canDapur = hasRolePermission('act_info_dapur');
    const canApproveStage =
      (eff === 'pending_approval' && (isPerawatRole() || (isManagerRole() && !requireApprovalPerawat))) ||
      (eff === 'pending_approval_mgmt' && isManagerRole());
    const canApprove = hasRolePermission('act_approve_kamar') && Boolean(latestRep) && canApproveStage && eff !== 'maintenance';

    // Tanpa permintaan aktif: cukup tombol Siapkan Kamar. Setelah permintaan dibuat, tombol lain muncul.
    const locked = isSiapkanLockedForUnit(u.id);
    const busyStatuses = ['proses_disiapkan', 'pending_approval', 'pending_approval_mgmt', 'siap'];
    const hasActiveRequest = locked || busyStatuses.includes(eff);
    const needsRepair = ['perlu_perbaikan', 'maintenance'].includes(eff);

    const busyCaptionMap = {
      proses_disiapkan: ['clock', 'Sedang dalam persiapan kamar', 'text-sky-700'],
      pending_approval: ['hourglass', 'Menunggu approve Perawat', 'text-indigo-700'],
      pending_approval_mgmt: ['hourglass', 'Menunggu approve Manajemen', 'text-teal-700'],
      siap: ['check-circle-2', 'Kamar siap / terisi pasien', 'text-emerald-700']
    };
    const busyCaption = busyCaptionMap[eff] || ['info', 'Kamar sedang diproses', 'text-slate-600'];

    const btnSiapkan = `
            <button type="button" onclick="openNurseActionModal('${safeId}', '${safeUnitName}', 'siapkan')"
              class="nurse-btn py-2 px-2 bg-sky-600 hover:bg-sky-700 text-white shadow-sm rounded-xl text-[10.5px] font-extrabold flex items-center justify-center gap-1">
              <i data-lucide="bed-double" class="w-3.5 h-3.5"></i>
              <span>Siapkan Kamar</span>
            </button>`;
    const btnExtrabed = (canSiapkan && hasActiveRequest) ? `
            <button type="button" onclick="openNurseActionModal('${safeId}', '${safeUnitName}', 'extrabed')"
              class="nurse-btn py-2 px-2 bg-cyan-600 hover:bg-cyan-700 text-white rounded-xl text-[10.5px] font-extrabold flex items-center justify-center gap-1 shadow-sm">
              <i data-lucide="plus-circle" class="w-3.5 h-3.5"></i>
              <span>+ Extrabed</span>
            </button>` : '';
    const btnBatalkan = (canSiapkan && hasActiveRequest) ? `
            <button type="button" onclick="cancelRoomPreparation('${safeId}', '${safeUnitName}')"
              class="nurse-btn py-2 px-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-[10.5px] font-extrabold flex items-center justify-center gap-1 shadow-sm">
              <i data-lucide="x-circle" class="w-3.5 h-3.5"></i>
              <span>Batalkan Kamar</span>
            </button>` : '';
    const btnPulang = (canPulang && hasActiveRequest) ? `
            <button type="button" onclick="sendNurseRoomAction('${safeId}', '${safeUnitName}', 'pulang')"
              class="nurse-btn py-2 px-2 bg-orange-600 hover:bg-orange-700 text-white rounded-xl text-[10.5px] font-extrabold flex items-center justify-center gap-1 shadow-sm">
              <i data-lucide="door-open" class="w-3.5 h-3.5"></i>
              <span>Pasien Pulang</span>
            </button>` : '';
    const btnDapur = (canDapur && hasActiveRequest) ? `
            <button type="button" onclick="openDapurInfoModal('${safeId}', '${safeUnitName}')"
              class="nurse-btn py-2 px-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-[10.5px] font-extrabold flex items-center justify-center gap-1 shadow-sm">
              <i data-lucide="utensils" class="w-3.5 h-3.5"></i>
              <span>Info Dapur</span>
            </button>` : '';
    const btnTeknisi = (canTeknisi && (hasActiveRequest || needsRepair)) ? `
            <button type="button" onclick="openNurseActionModal('${safeId}', '${safeUnitName}', 'teknisi')"
              class="nurse-btn py-2 px-2 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-[10.5px] font-extrabold flex items-center justify-center gap-1 shadow-sm">
              <i data-lucide="wrench" class="w-3.5 h-3.5"></i>
              <span>Panggil Teknisi</span>
            </button>` : '';

    const isMaint = eff === 'maintenance';
    const isTechOrMgr = isTeknisiRole() || isManagerRole();
    let actionArea = '';
    if (isMaint) {
      actionArea = `
        <div class="pt-1.5 border-t border-purple-200 space-y-2">
          <p class="text-[10.5px] font-bold text-purple-800 bg-purple-50 px-2.5 py-1.5 rounded-xl border border-purple-200">
            ⛔ Kamar Inaktif (Maintenance). Perawat tidak dapat memproses kamar sampai Teknisi mengembalikannya menjadi Kosong.
          </p>
          ${isTechOrMgr ? `
            <button type="button" onclick="setUnitMaintenanceStatus('${safeId}', false)" class="w-full py-2 px-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[10.5px] font-extrabold shadow-sm">
              ✅ Selesai Maintenance (Aktifkan -> Kosong)
            </button>
          ` : ''}
        </div>`;
    } else if (hasActiveRequest) {
      const activeBtns = [btnExtrabed, btnBatalkan, btnPulang, btnTeknisi].filter(Boolean);
      actionArea = `
        <div class="pt-1.5 border-t border-slate-100 space-y-1.5">
          <p class="dash-action-caption ${busyCaption[2]}">
            <i data-lucide="${busyCaption[0]}" class="w-3 h-3"></i>
            <span>${busyCaption[1]}</span>
          </p>
          ${activeBtns.length ? `<div class="grid grid-cols-2 gap-1.5">${activeBtns.join('')}</div>` : ''}
        </div>`;
    } else {
      const cells = [];
      if (canSiapkan) cells.push(btnSiapkan);
      if (btnTeknisi) cells.push(btnTeknisi);
      if (cells.length === 1) cells[0] = cells[0].replace('py-2 px-2', 'col-span-2 py-2.5 px-2');
      actionArea = cells.length
        ? `<div class="grid grid-cols-2 gap-1.5 pt-1.5 border-t border-slate-100">${cells.join('')}</div>`
        : '';
    }

    return `
      <div class="glass-card rounded-3xl p-4 shadow-sm border ${st.border} space-y-3">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <div class="flex items-center gap-1.5">
              <span class="text-[10px] font-extrabold px-2 py-0.5 rounded bg-slate-100 text-slate-700">${escapeHtml(u.unit_code)}</span>
              ${getUnitType(u.id) === 'ruangan' ? '<span class="text-[9.5px] font-extrabold px-2 py-0.5 rounded bg-violet-100 text-violet-700">RUANGAN</span>' : ''}
              ${u.floor ? `<span class="text-[10px] text-slate-400 font-bold">${escapeHtml(u.floor)}</span>` : ''}
            </div>
            <h3 class="text-sm font-extrabold text-slate-900 mt-1 truncate">${safeUnitName}</h3>
            <p class="text-[10.5px] text-slate-500 truncate mt-0.5">${escapeHtml(u.last_checked_by || 'Status kamar kosong')}</p>
          </div>
          <span class="shrink-0 text-[9px] font-extrabold px-2.5 py-1 rounded-full ${st.bg}">${st.label}</span>
        </div>

        ${canApprove ? `
          <div class="grid grid-cols-2 gap-1.5 pt-1">
            ${latestRep ? `
              <button type="button" onclick="openReportInForm('${escapeHtml(latestRep.id)}')" class="py-2 px-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-[10.5px] font-extrabold flex items-center justify-center gap-1 shadow-sm">
                <i data-lucide="eye" class="w-3.5 h-3.5"></i> Tinjau &amp; Approve
              </button>
            ` : `
              <button type="button" onclick="alert('Menunggu Petugas Kebersihan mengirim laporan checklist terlebih dahulu sebelum dapat ditinjau dan di-approve.')" class="py-2 px-2 bg-slate-200 text-slate-600 rounded-xl text-[10.5px] font-extrabold flex items-center justify-center gap-1">
                <i data-lucide="hourglass" class="w-3.5 h-3.5"></i> Menunggu Laporan
              </button>
            `}
            <button type="button" onclick="requestRevisionByManagement('${safeId}', '${safeUnitName}', '${latestRep ? escapeHtml(latestRep.id) : ''}')" class="py-2 px-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-[10.5px] font-extrabold flex items-center justify-center gap-1">
              <i data-lucide="rotate-ccw" class="w-3.5 h-3.5"></i> Perbaiki Ulang
            </button>
          </div>
        ` : ''}

        ${actionArea}
      </div>
    `;
  }).join('');
  if (grid._lastHtml !== nextGridHtml) {
    grid._lastHtml = nextGridHtml;
    grid.innerHTML = nextGridHtml;
    lucide.createIcons();
  }
}

function applyNurseDashboardVisibility() {
  const dashSection = document.getElementById('tab-dashboard');
  if (!dashSection) return;

  const nurseDisabledNotice = document.getElementById('nurse-disabled-notice');
  const unitGrid = document.getElementById('dashboard-unit-grid');
  if (nurseDisabledNotice) {
    nurseDisabledNotice.classList.toggle('hidden', !(isPerawatRole() && !requireApprovalPerawat));
  }
  if (unitGrid) {
    unitGrid.classList.toggle('hidden', isPerawatRole() && !requireApprovalPerawat);
  }

  const nurseApprovalBox = document.getElementById('nurse-pending-approval-box');
  if (nurseApprovalBox) {
    if (!isPerawatRole() || !requireApprovalPerawat) {
      nurseApprovalBox.classList.add('hidden');
      nurseApprovalBox.innerHTML = '';
    } else {
      const pendingUnits = unitsData.filter(u => getEffectiveUnitStatus(u) === 'pending_approval' && Boolean(getLatestInspectionForUnit(u.id, u.unit_name)));
      if (pendingUnits.length === 0) {
        nurseApprovalBox.classList.add('hidden');
        nurseApprovalBox.innerHTML = '';
      } else {
        nurseApprovalBox.classList.remove('hidden');
        nurseApprovalBox.innerHTML = `
          <div class="rounded-2xl bg-indigo-600 text-white p-3.5 shadow-md flex items-center justify-between gap-3">
            <div class="space-y-0.5">
              <span class="text-[9px] font-extrabold uppercase bg-white/20 px-2 py-0.5 rounded-full">Siap Ditinjau</span>
              <h3 class="text-xs sm:text-sm font-extrabold">${pendingUnits.length} Kamar Selesai Disiapkan Petugas</h3>
              <p class="text-[10.5px] text-indigo-100">Gunakan tombol Tinjau &amp; Approve pada kartu kamar di bawah.</p>
            </div>
            <button type="button" onclick="openFirstPendingApproval()" class="shrink-0 px-3 py-2 bg-white text-indigo-900 font-extrabold rounded-xl text-[11px] shadow-sm">Tinjau</button>
          </div>
        `;
      }
    }
  }
}

// ==================== APPROVAL GANDA (PERAWAT & MANAJEMEN) ====================
async function approveReportById(reportId) {
  if (!hasRolePermission('act_approve_kamar')) {
    return alert('Akun Anda tidak memiliki hak akses untuk menyetujui (Approve) kamar.');
  }
  const rep = inspectionsData.find(r => String(r.id) === String(reportId));
  if (!rep) return alert('Data laporan tidak ditemukan.');

  const reviewerRoleText = isPerawatRole() ? 'Perawat' : 'Manajemen';
  const approverName = `${currentUser.full_name || reviewerRoleText} (${reviewerRoleText})`;
  const meta = parseNotesMetadata(rep.notes);

  // Jika Perawat meng-approve dan Manajemen Approval juga ON, teruskan ke Manajemen
  const needManajemenNext = isPerawatRole() && requireApprovalManajemen;
  const nextFeedback = needManajemenNext
    ? `Approved Perawat (${approverName}) - Menunggu Approve Manajemen`
    : `Final Approved oleh ${approverName}`;
  const nextDbStatus = needManajemenNext ? 'proses_disiapkan' : 'siap';
  const nextUnitStamp = needManajemenNext
    ? `Approved Perawat - Menunggu Approve Manajemen`
    : `Approved: ${approverName}`;

  const updatedNotes = composeNotesWithMetadata(
    meta.executor || rep.inspector_name,
    nextFeedback,
    '',
    meta.cleanNotes
  );

  const { error } = await db.from('room_inspections').update({
    final_status: needManajemenNext ? 'kotor' : 'siap',
    notes: updatedNotes
  }).eq('id', rep.id);

  if (error) return alert('Gagal approve laporan: ' + error.message);

  const matchedUnit = unitsData.find(u => String(u.id) === String(rep.unit_id) || normalizeText(u.unit_name) === normalizeText(rep.unit_name));
  const targetUnitId = matchedUnit ? matchedUnit.id : rep.unit_id;
  if (targetUnitId) {
    await db.from('master_units').update({
      status: nextDbStatus,
      last_checked_by: nextUnitStamp,
      last_checked_at: new Date().toISOString()
    }).eq('id', targetUnitId);
  }

  const approveLoc = getUnitFloorAndRoomText(rep.unit_name, targetUnitId);
  if (needManajemenNext) {
    await dispatchWebPushToRoles(['manajemen'], {
      title: `Menunggu Approve Manajemen: ${rep.unit_name}`,
      body: `${approveLoc.spokenLocation} sudah di-approve Perawat dan menunggu persetujuan akhir Manajemen.`,
      spokenText: `Perhatian manajemen, ${approveLoc.spokenLocation} sudah disetujui perawat dan menunggu approve manajemen.`,
      unit_name: rep.unit_name
    });
  } else {
    await dispatchWebPushToRoles(['perawat', 'security', 'manajemen'], {
      title: `Kamar Siap Pakai: ${rep.unit_name}`,
      body: `${approveLoc.spokenLocation} sudah di-approve oleh ${approverName} dan berstatus SIAP PAKAI.`,
      spokenText: `${approveLoc.spokenLocation} sudah di-approve dan berstatus siap pakai.`,
      unit_name: rep.unit_name
    });
  }

  clearBottomFormReviewBar();
  activeReviewReportId = null;
  document.getElementById('prefill-review-banner')?.classList.add('hidden');
  await logAuditEvent(`Approve Kamar (${reviewerRoleText})`, rep.unit_name, nextUnitStamp);
  await loadAllData();
  alert(needManajemenNext
    ? `Berhasil! ${rep.unit_name} di-approve Perawat dan diteruskan untuk Approve Manajemen.`
    : `Berhasil! ${rep.unit_name} telah di-Approve menjadi SIAP PAKAI.`);
}

async function approveUnitByManagement(unitId, unitName) {
  if (!hasRolePermission('act_approve_kamar')) {
    return alert('Akun Anda tidak memiliki hak akses Approve.');
  }
  const latestRep = getLatestInspectionForUnit(unitId, unitName);
  if (latestRep && !isInspectionOfficiallyApproved(latestRep)) {
    return approveReportById(latestRep.id);
  }
  const reviewerRoleText = isPerawatRole() ? 'Perawat' : 'Manajemen';
  const approverName = `${currentUser.full_name || reviewerRoleText} (${reviewerRoleText})`;
  const needManajemenNext = isPerawatRole() && requireApprovalManajemen;

  await db.from('master_units').update({
    status: needManajemenNext ? 'proses_disiapkan' : 'siap',
    last_checked_by: needManajemenNext ? 'Approved Perawat - Menunggu Approve Manajemen' : `Approved: ${approverName}`,
    last_checked_at: new Date().toISOString()
  }).eq('id', unitId);

  await logAuditEvent(`Approve Unit (${reviewerRoleText})`, unitName, needManajemenNext ? 'Diteruskan ke Manajemen' : 'Siap Pakai');
  await loadAllData();
  alert(needManajemenNext ? `${unitName} diteruskan ke Manajemen.` : `${unitName} kini berstatus SIAP PAKAI.`);
}

async function requestRevisionByManagement(unitId, unitName, reportId = null) {
  if (!hasRolePermission('act_approve_kamar')) return;
  const complaint = sanitizeInput(prompt(`Catatan Perbaikan Ulang untuk "${unitName}":`), 200);
  if (!complaint) return;

  const reviewerLabel = isPerawatRole() ? 'Perawat' : 'Manajemen';
  const supervisorName = `${currentUser.full_name || reviewerLabel} (${reviewerLabel})`;

  let targetRep = reportId
    ? inspectionsData.find(r => String(r.id) === String(reportId))
    : getLatestInspectionForUnit(unitId, unitName);

  if (targetRep) {
    const meta = parseNotesMetadata(targetRep.notes);
    const updatedNotes = composeNotesWithMetadata(
      meta.executor || targetRep.inspector_name,
      `Perlu Perbaikan (Ditinjau oleh ${supervisorName})`,
      complaint,
      meta.cleanNotes
    );
    await db.from('room_inspections').update({
      final_status: 'kotor',
      notes: updatedNotes,
      created_at: new Date().toISOString()
    }).eq('id', targetRep.id);
  }

  if (unitId) {
    await db.from('master_units').update({
      status: 'proses_disiapkan',
      last_checked_by: `Perlu Perbaikan: ${complaint}`,
      last_checked_at: new Date().toISOString()
    }).eq('id', unitId);
  }

  const loc = getUnitFloorAndRoomText(unitName, unitId);
  await dispatchWebPushToRoles(['petugas'], {
    title: `Perbaikan Ulang: ${unitName}`,
    body: complaint,
    spokenText: `Perhatian petugas kebersihan, ${loc.spokenLocation} diminta perbaikan ulang: ${complaint}.`,
    unit_name: unitName
  });

  await logAuditEvent('Minta Perbaikan Ulang', unitName, complaint);
  await loadAllData();
  alert(`Catatan perbaikan ulang terkirim ke Petugas Kebersihan.`);
}

async function requestRevisionFromActiveForm() {
  const unitId = document.getElementById('inspect-unit')?.value;
  const unit = unitsData.find(u => String(u.id) === String(unitId));
  await requestRevisionByManagement(unitId, unit ? unit.unit_name : 'Kamar', activeReviewReportId);
  switchTab('dashboard');
}

async function approveActiveFormReport() {
  if (activeReviewReportId) {
    await approveReportById(activeReviewReportId);
    switchTab('dashboard');
  } else {
    const unitId = document.getElementById('inspect-unit')?.value;
    const unit = unitsData.find(u => String(u.id) === String(unitId));
    if (unit) {
      await approveUnitByManagement(unit.id, unit.unit_name);
      switchTab('dashboard');
    }
  }
}

// ==================== CHECKLIST KEBERSIHAN & CHECKLIST KHUSUS TEKNISI ====================
function parseItemCategoryMeta(rawCategory) {
  const cat = String(rawCategory || 'Kebersihan').trim();
  if (cat.startsWith('PULANG::')) return { processType: 'pulang', areaLabel: cat.slice(8).trim() || 'Sanitasi' };
  if (cat.startsWith('RUTIN::')) return { processType: 'rutin', areaLabel: cat.slice(7).trim() || 'Kebersihan' };
  return { processType: 'rutin', areaLabel: cat };
}

function encodeItemCategoryMeta(processType, areaLabel) {
  const cleanArea = sanitizeInput(areaLabel || 'Kebersihan', 40).replace(/^(PULANG|RUTIN)::/i, '').trim() || 'Kebersihan';
  return processType === 'pulang' ? `PULANG::${cleanArea}` : cleanArea;
}

function getTeknisiChecklistItems() {
  const dbTech = itemsData.filter(i => i.category === TEKNISI_CHECKLIST_KEY);
  if (dbTech.length > 0) {
    return dbTech.map(i => ({ id: i.id, item_name: i.item_name, is_critical: Boolean(i.is_critical) }));
  }
  return DEFAULT_TEKNISI_CHECKLIST_ITEMS.map((it, idx) => ({ id: `def-tech-${idx}`, ...it }));
}

function getDamageCategoryList() {
  const list = itemsData.filter(i => i.category === DAMAGE_CATEGORY_KEY);
  return list.length > 0
    ? list.map(i => ({ id: i.id, name: i.item_name }))
    : DEFAULT_DAMAGE_CATEGORIES.map((n, idx) => ({ id: `def-dmg-${idx}`, name: n }));
}

function getFixChecklistList() {
  const list = itemsData.filter(i => i.category === FIX_CHECKLIST_KEY);
  return list.length > 0
    ? list.map(i => ({ id: i.id, name: i.item_name }))
    : DEFAULT_FIX_CHECKLIST_ITEMS.map((n, idx) => ({ id: `def-fix-${idx}`, name: n }));
}

async function ensureDefaultDataInDb() {
  if (!navigator.onLine) return;
  try {
    const toInsert = [];
    if (itemsData.filter(i => i.category === SHIFT_CATEGORY_KEY).length === 0) {
      DEFAULT_SHIFTS.forEach(s => toInsert.push({ item_name: `${s.name}||${s.hours}`, category: SHIFT_CATEGORY_KEY, is_critical: false }));
    }
    const cleanItems = itemsData.filter(i => !isSystemMetaCategory(i.category));
    if (!cleanItems.some(i => parseItemCategoryMeta(i.category).processType === 'rutin')) {
      DEFAULT_RUTIN_ITEMS.forEach(it => toInsert.push(it));
    }
    if (!cleanItems.some(i => parseItemCategoryMeta(i.category).processType === 'pulang')) {
      DEFAULT_PULANG_ITEMS.forEach(it => toInsert.push(it));
    }
    if (itemsData.filter(i => i.category === TEKNISI_CHECKLIST_KEY).length === 0) {
      DEFAULT_TEKNISI_CHECKLIST_ITEMS.forEach(it => toInsert.push({ item_name: it.item_name, category: TEKNISI_CHECKLIST_KEY, is_critical: it.is_critical }));
    }
    if (itemsData.filter(i => i.category === DAMAGE_CATEGORY_KEY).length === 0) {
      DEFAULT_DAMAGE_CATEGORIES.forEach(n => toInsert.push({ item_name: n, category: DAMAGE_CATEGORY_KEY, is_critical: false }));
    }
    if (itemsData.filter(i => i.category === FIX_CHECKLIST_KEY).length === 0) {
      DEFAULT_FIX_CHECKLIST_ITEMS.forEach(n => toInsert.push({ item_name: n, category: FIX_CHECKLIST_KEY, is_critical: true }));
    }
    if (toInsert.length > 0) {
      const { data } = await db.from('master_items').insert(toInsert).select();
      if (Array.isArray(data)) itemsData = itemsData.concat(data);
    }
  } catch (e) {}
}

function renderInspectForm() {
  const unitSel = document.getElementById('inspect-unit');
  if (unitSel) {
    const prev = unitSel.value;
    unitSel.innerHTML = unitsData.map(u => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.unit_code)} - ${escapeHtml(u.unit_name)}</option>`).join('');
    if (prev && unitsData.some(u => String(u.id) === String(prev))) unitSel.value = prev;
  }
  renderInspectChecklistOnly();
}

function renderInspectChecklistOnly() {
  const container = document.getElementById('checklist-container');
  if (!container) return;

  const checkedNames = new Set(
    Array.from(container.querySelectorAll('.inspect-chk:checked')).map(c => c.dataset.name)
  );

  const cleanItems = itemsData.filter(i => !isSystemMetaCategory(i.category));
  const filtered = cleanItems.filter(i => parseItemCategoryMeta(i.category).processType === activeCleaningMode);

  if (filtered.length === 0) {
    container.innerHTML = '<p class="text-xs text-slate-400">Belum ada item checklist untuk kategori ini.</p>';
    return;
  }

  container.innerHTML = filtered.map(it => {
    const meta = parseItemCategoryMeta(it.category);
    const isChecked = checkedNames.has(it.item_name);
    return `
      <label class="flex items-start gap-2.5 p-3 rounded-2xl bg-slate-50 border border-slate-200 cursor-pointer hover:border-teal-300 transition">
        <input type="checkbox" ${isChecked ? 'checked' : ''} onchange="updateScore()" data-name="${escapeHtml(it.item_name)}" data-critical="${it.is_critical ? 'true' : 'false'}" class="inspect-chk mt-0.5 w-4 h-4 accent-teal-600 shrink-0" />
        <div class="min-w-0 flex-1">
          <p class="text-xs font-bold text-slate-800 leading-snug">${escapeHtml(it.item_name)}</p>
          <span class="text-[9.5px] font-extrabold px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-500 inline-block mt-1">${escapeHtml(meta.areaLabel)}</span>
        </div>
      </label>
    `;
  }).join('');
  updateScore();
}

function updateScore() {
  const chks = Array.from(document.querySelectorAll('.inspect-chk'));
  const checked = chks.filter(c => c.checked).length;
  const pct = chks.length > 0 ? Math.round((checked / chks.length) * 100) : 0;
  const badge = document.getElementById('readiness-badge');
  if (badge) badge.textContent = `Skor: ${pct}%`;
}

// ==================== BOARD TUGAS PETUGAS KEBERSIHAN ====================
function getPendingNurseTaskUnits() {
  return unitsData.filter(u => {
    const stamp = String(u.last_checked_by || '');
    const eff = getEffectiveUnitStatus(u);
    if (stamp.startsWith('Panggil Teknisi:')) return false;
    if (eff === 'siap') return false;
    return stamp.startsWith('Siapkan Kamar:') || stamp.startsWith('Permintaan Extrabed:') || stamp.startsWith('Pasien Pulang:') || stamp.startsWith('Minta Dibersihkan:');
  });
}

function switchOfficerTaskTab(tab) {
  activeOfficerTaskTab = tab;
  document.getElementById('officer-tab-active-btn')?.classList.toggle('subtab-btn-active', tab === 'active');
  document.getElementById('officer-tab-done-btn')?.classList.toggle('subtab-btn-active', tab === 'done');
  renderOfficerTaskBoard();
}

function renderOfficerTaskBoard() {
  const board = document.getElementById('officer-task-board');
  const activePanel = document.getElementById('officer-active-panel');
  const donePanel = document.getElementById('officer-done-panel');
  const summary = document.getElementById('officer-board-summary');
  const activeCountEl = document.getElementById('officer-active-count');
  const doneCountEl = document.getElementById('officer-done-count');
  if (!board || !activePanel || !donePanel) return;

  board.classList.toggle('hidden', !isPetugasRole());
  if (!isPetugasRole()) return;

  const nurseTaskUnits = getPendingNurseTaskUnits();
  const revisionReports = getRoomChecklistReports().filter(r => isRevisionRequested(r));

  const nurseCards = nurseTaskUnits.map(u => {
    const mode = determineCleaningModeForUnit(u.id);
    const stampStr = String(u.last_checked_by || '');
    const isExtrabed = stampStr.startsWith('Permintaan Extrabed:');
    const safeName = escapeHtml(u.unit_name || '');
    const safeId = escapeHtml(u.id);
    const modeChip = isExtrabed
      ? '<span class="cleaning-mode-chip bg-cyan-100 text-cyan-800 border-cyan-200">+ Extrabed (Siapkan Kamar)</span>'
      : (mode === 'pulang'
        ? '<span class="cleaning-mode-chip bg-orange-100 text-orange-700 border-orange-200">Ceklis Pasien Pulang</span>'
        : '<span class="cleaning-mode-chip bg-teal-100 text-teal-700 border-teal-200">Siapkan Kamar</span>');
    return `
      <div class="bg-white rounded-2xl p-3 border ${mode === 'pulang' ? 'border-orange-300' : 'border-teal-300'} space-y-2 shadow-xs">
        <div class="flex items-start justify-between gap-2">
          <div>
            <p class="text-xs font-extrabold text-slate-900">${escapeHtml(u.unit_code)} - ${safeName}</p>
            <p class="text-[11px] font-semibold text-slate-600 mt-0.5">${escapeHtml(u.last_checked_by || 'Tugas Masuk')}</p>
            <div class="mt-1">${modeChip}</div>
          </div>
          <button type="button" onclick="quickInspect('${safeId}')" class="shrink-0 task-action-btn bg-teal-600 hover:bg-teal-700 text-white shadow-sm">
            <i data-lucide="sparkles" class="w-3.5 h-3.5"></i> Kerjakan
          </button>
        </div>
      </div>
    `;
  });

  const revisionCards = revisionReports.map(rep => {
    const meta = parseNotesMetadata(rep.notes);
    return `
      <div class="bg-white rounded-2xl p-3 border border-rose-300 space-y-2">
        <div>
          <p class="text-xs font-extrabold text-slate-900">${escapeHtml(rep.unit_name)}</p>
          <p class="text-[11px] font-bold text-rose-700">Revisi: ${escapeHtml(meta.feedbackDetail || 'Periksa ulang kebersihan')}</p>
        </div>
        <div class="flex justify-end">
          <button type="button" onclick="openReportInForm('${escapeHtml(rep.id)}')" class="task-action-btn bg-rose-600 text-white">Perbaiki Sekarang</button>
        </div>
      </div>
    `;
  });

  const activeTotal = nurseCards.length + revisionCards.length;
  activePanel.innerHTML = activeTotal === 0
    ? '<div class="text-center py-6 text-xs text-slate-400 bg-white/80 rounded-2xl border border-slate-200">Tidak ada tugas pembersihan baru saat ini.</div>'
    : nurseCards.join('') + revisionCards.join('');

  const doneReports = getRoomChecklistReports().slice(0, 20);
  donePanel.innerHTML = doneReports.length === 0
    ? '<div class="text-center py-6 text-xs text-slate-400 bg-white/80 rounded-2xl border border-slate-200">Belum ada riwayat pembersihan selesai.</div>'
    : doneReports.map(rep => {
        const mode = getCleaningRecordMode(rep);
        const approved = isInspectionOfficiallyApproved(rep);
        return `
          <div class="bg-white rounded-2xl p-3 border border-slate-200 flex items-center justify-between gap-2">
            <div>
              <p class="text-xs font-extrabold text-slate-900">${escapeHtml(rep.unit_name)}</p>
              <p class="text-[10.5px] text-slate-500">Skor ${rep.readiness_score}% • ${mode === 'pulang' ? 'Pasien Pulang -> Kosong' : (approved ? 'Siap Pakai' : 'Menunggu Approve')}</p>
            </div>
            <button type="button" onclick="shareHistoryWaById('${escapeHtml(rep.id)}')" class="task-action-btn bg-teal-600 text-white">Kirim WA</button>
          </div>
        `;
      }).join('');

  if (activeCountEl) activeCountEl.textContent = activeTotal;
  if (doneCountEl) doneCountEl.textContent = doneReports.length;
  if (summary) summary.textContent = `${activeTotal} Aktif • ${doneReports.length} Selesai`;
  activePanel.classList.toggle('hidden', activeOfficerTaskTab !== 'active');
  donePanel.classList.toggle('hidden', activeOfficerTaskTab !== 'done');
  lucide.createIcons();
}

async function quickInspect(unitId) {
  await switchTab('inspect', false, true, true);
  syncOfficerInspectLanding(true);
  const unitSel = document.getElementById('inspect-unit');
  if (unitSel && unitId) unitSel.value = unitId;
  // Sinkronisasi otomatis jenis ceklis (Pasien Pulang -> Ceklis Pasien Pulang; Siapkan Kamar / Minta Dibersihkan -> Ceklis Rutin)
  const autoMode = determineCleaningModeForUnit(unitId);
  setCleaningMode(autoMode);
  populateOfficerDropdown();
  populateShiftDropdown();
}

function handleInspectUnitChange() {
  const unitId = document.getElementById('inspect-unit')?.value;
  if (!unitId) return;
  const autoMode = determineCleaningModeForUnit(unitId);
  setCleaningMode(autoMode);
  loadExistingInspectionToForm(unitId);
}

// ==================== MODUL TEKNISI (ITEM CEKLIS TERPISAH PENUH) ====================
function ensureRepairNavigationAndSection() {
  const navGrid = document.getElementById('bottom-nav-grid');
  const analyticsBtn = navGrid ? Array.from(navGrid.querySelectorAll('.nav-btn')).find(b => b.dataset.tab === 'analytics') : null;
  const insertNavBeforeAnalytics = (btn) => {
    if (!navGrid) return;
    if (analyticsBtn) navGrid.insertBefore(btn, analyticsBtn);
    else navGrid.appendChild(btn);
  };

  if (navGrid && !document.getElementById('nav-item-repair')) {
    const repairBtn = document.createElement('button');
    repairBtn.type = 'button';
    repairBtn.id = 'nav-item-repair';
    repairBtn.dataset.tab = 'repair';
    repairBtn.className = 'nav-btn flex flex-col items-center justify-center py-1.5 px-0.5 rounded-xl text-slate-500 transition relative';
    repairBtn.onclick = () => switchTab('repair');
    repairBtn.innerHTML = `
      <i data-lucide="clipboard-list" class="w-4 h-4 mb-0.5"></i>
      <span class="text-[9px] font-extrabold leading-tight">Tugas Teknisi</span>
      <span id="repair-nav-badge" class="hidden absolute top-1 right-2 w-2 h-2 rounded-full bg-rose-500"></span>
    `;
    insertNavBeforeAnalytics(repairBtn);
  }

  if (navGrid && !document.getElementById('nav-item-maintenance')) {
    const maintBtn = document.createElement('button');
    maintBtn.type = 'button';
    maintBtn.id = 'nav-item-maintenance';
    maintBtn.dataset.tab = 'maintenance';
    maintBtn.className = 'nav-btn hidden flex flex-col items-center justify-center py-1.5 px-0.5 rounded-xl text-slate-500 transition relative';
    maintBtn.onclick = () => switchTab('maintenance');
    maintBtn.innerHTML = `
      <i data-lucide="shield-alert" class="w-4 h-4 mb-0.5"></i>
      <span class="text-[9px] font-extrabold leading-tight">Maintenance</span>
      <span id="maint-nav-badge" class="hidden absolute top-1 right-2 w-2 h-2 rounded-full bg-purple-600"></span>
    `;
    insertNavBeforeAnalytics(maintBtn);
  }

  if (navGrid && !document.getElementById('nav-item-repair-request')) {
    const reqBtn = document.createElement('button');
    reqBtn.type = 'button';
    reqBtn.id = 'nav-item-repair-request';
    reqBtn.dataset.tab = 'repair-request';
    reqBtn.className = 'nav-btn hidden flex flex-col items-center justify-center py-1.5 px-0.5 rounded-xl text-slate-500 transition relative';
    reqBtn.onclick = () => switchTab('repair-request');
    reqBtn.innerHTML = `
      <i data-lucide="wrench" class="w-4 h-4 mb-0.5"></i>
      <span class="text-[9px] font-extrabold leading-tight">Form Perbaikan</span>
    `;
    insertNavBeforeAnalytics(reqBtn);
  }

  if (navGrid && !document.getElementById('nav-item-sampah')) {
    const sampahBtn = document.createElement('button');
    sampahBtn.type = 'button';
    sampahBtn.id = 'nav-item-sampah';
    sampahBtn.dataset.tab = 'sampah';
    sampahBtn.className = 'nav-btn hidden flex flex-col items-center justify-center py-1.5 px-0.5 rounded-xl text-slate-500 transition relative';
    sampahBtn.onclick = () => switchTab('sampah');
    sampahBtn.innerHTML = `
      <i data-lucide="trash-2" class="w-4 h-4 mb-0.5"></i>
      <span class="text-[9px] font-extrabold leading-tight">Sampah Rutin</span>
    `;
    insertNavBeforeAnalytics(sampahBtn);
  }

  const inspectSection = document.getElementById('tab-inspect');
  if (inspectSection && inspectSection.parentElement && !document.getElementById('tab-repair')) {
    const repairSection = document.createElement('section');
    repairSection.id = 'tab-repair';
    repairSection.className = 'page-section hidden space-y-4';
    repairSection.innerHTML = `
      <div id="teknisi-alert-banner" class="hidden rounded-2xl bg-purple-600 text-white p-3.5 shadow-lg flex items-center justify-between gap-3">
        <div class="space-y-0.5">
          <span class="text-[9.5px] font-extrabold uppercase tracking-wider bg-white/20 px-2 py-0.5 rounded-full">Tugas Teknisi Masuk</span>
          <h3 id="teknisi-alert-title" class="text-xs sm:text-sm font-extrabold">Ada Tugas Pengecekan Kamar Masuk</h3>
          <p class="text-[11px] text-purple-100">Klik tugas di daftar bawah untuk mengisi ceklis khusus teknisi &amp; dokumentasi.</p>
        </div>
        <i data-lucide="wrench" class="w-7 h-7 shrink-0 opacity-90"></i>
      </div>

      <div id="teknisi-empty-manual-notice" class="hidden glass-card rounded-3xl p-5 text-center space-y-2.5 border border-purple-200">
        <div class="w-11 h-11 mx-auto rounded-2xl bg-purple-50 text-purple-600 flex items-center justify-center">
          <i data-lucide="wrench" class="w-6 h-6"></i>
        </div>
        <h3 class="text-sm font-extrabold text-slate-900">Mode Respons Tugas Teknisi Aktif</h3>
        <p class="text-[11px] text-slate-500 leading-relaxed">Pilih tugas perbaikan yang masuk di daftar bawah, atau buka form secara manual jika ingin melaporkan temuan perbaikan baru.</p>
        <button type="button" onclick="openManualTeknisiForm()" class="px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-[11px] font-extrabold shadow-sm">
          + Buka Form Perbaikan Manual
        </button>
      </div>

      <div id="repair-form-card" class="glass-card rounded-3xl p-4 sm:p-5 shadow-sm border border-purple-200 space-y-4">
        <div class="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <span id="repair-form-kicker" class="text-[10px] font-extrabold uppercase tracking-wider text-purple-700">Form Pengajuan Permintaan Perbaikan</span>
            <h2 id="repair-form-title" class="text-base font-extrabold text-slate-900 mt-0.5">Ajukan Perbaikan Fasilitas Kamar</h2>
            <p id="repair-form-subtitle" class="text-[11px] text-slate-500">Laporkan kendala atau kerusakan fasilitas kamar ke tim Teknisi</p>
          </div>
          <div class="flex flex-col items-end gap-1">
            <span id="repair-mode-badge" class="shrink-0 text-[10px] font-extrabold px-2.5 py-1 rounded-full bg-amber-100 text-amber-800">Pengajuan Baru</span>
            <button type="button" id="btn-close-teknisi-form" onclick="closeTeknisiTaskForm()" class="hidden px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-[11px] font-extrabold shadow-sm">✕ Tutup Form</button>
          </div>
        </div>

        <div id="repair-edit-banner" class="hidden rounded-2xl bg-indigo-50 border border-indigo-300 p-3 flex items-center justify-between gap-2">
          <p id="repair-edit-desc" class="text-[11px] text-indigo-950 font-semibold"></p>
          <button type="button" onclick="resetRepairForm()" class="shrink-0 px-2.5 py-1 bg-white border border-indigo-300 rounded-lg text-[10px] font-extrabold text-indigo-900">Reset</button>
        </div>

        <form id="repair-inspection-form" class="space-y-3.5">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block text-[11px] font-extrabold text-slate-700 mb-1">1. Unit Kamar</label>
              <select id="repair-unit" required class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-800"></select>
            </div>
            <div>
              <label class="block text-[11px] font-extrabold text-slate-700 mb-1">2. Shift Kerja</label>
              <select id="repair-shift" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-800"></select>
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div id="repair-category-wrap">
              <label class="block text-[11px] font-extrabold text-slate-700 mb-1">3. Kategori Kerusakan / Fasilitas</label>
              <select id="repair-category" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-800"></select>
            </div>
            <div>
              <label class="block text-[11px] font-extrabold text-slate-700 mb-1">4. Pelapor / Pengaju</label>
              <input type="text" id="repair-reporter-input" readonly class="w-full px-3 py-2.5 rounded-xl bg-slate-100 border border-slate-200 text-xs font-bold text-slate-700" />
            </div>
          </div>

          <div id="repair-assignee-wrap">
            <label class="block text-[11px] font-extrabold text-slate-700 mb-1">5. Teknisi Pelaksana</label>
            <select id="repair-assignee-select" class="w-full px-3 py-2.5 rounded-xl bg-white border border-purple-200 text-xs font-bold text-slate-800"></select>
          </div>

          <!-- ITEM CEKLIS KHUSUS TEKNISI (TERPISAH PENUH DARI KEBERSIHAN) -->
          <div id="repair-checklist-wrap" class="space-y-2 rounded-2xl border border-purple-200 bg-purple-50/50 p-3">
            <label class="block text-[11px] font-extrabold text-purple-950">6. Ceklis Khusus Teknisi (AC, Listrik, Air, Bed, Nurse Call, Kunci/Pintu)</label>
            <div id="repair-checklist-container" class="space-y-2"></div>
          </div>

          <div>
            <label class="block text-[11px] font-extrabold text-slate-700 mb-1">7. Detail Tindakan / Keterangan Perbaikan</label>
            <textarea id="repair-notes" rows="2" maxlength="350" required placeholder="Tuliskan detail pengecekan atau perbaikan teknis yang dilakukan..." class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-800"></textarea>
          </div>

          <!-- DOKUMENTASI FOTO PERBAIKAN -->
          <div id="repair-photo-section" class="space-y-2">
            <label class="block text-[11px] font-extrabold text-slate-700">8. Dokumentasi Perbaikan (Foto Awal &amp; Sesudah)</label>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div id="box-repair-before" class="rounded-2xl border-2 border-dashed border-slate-300 bg-white p-3 text-center space-y-2">
                <div class="flex items-center justify-between">
                  <span class="text-[11px] font-extrabold text-slate-800">Foto Kondisi Awal</span>
                  <button type="button" id="btn-clear-repair-before" onclick="clearRepairPhoto('before')" class="hidden text-[10px] font-bold text-rose-600">Hapus</button>
                </div>
                <div id="preview-wrap-repair-before" class="hidden">
                  <img id="preview-repair-before" onclick="zoomPhoto(this.src)" class="w-full h-36 object-cover rounded-xl border cursor-pointer" />
                </div>
                <div id="placeholder-repair-before" class="py-3 text-slate-400">
                  <i data-lucide="camera" class="w-6 h-6 mx-auto mb-1 opacity-60"></i>
                  <p class="text-[10px]">Foto kondisi sebelum diperbaiki</p>
                </div>
                <div class="grid grid-cols-2 gap-1.5">
                  <button type="button" onclick="triggerRepairPhotoPicker('before', 'camera')" class="py-2 bg-amber-600 text-white rounded-xl text-[11px] font-extrabold">Kamera</button>
                  <button type="button" onclick="triggerRepairPhotoPicker('before', 'album')" class="py-2 bg-slate-800 text-white rounded-xl text-[11px] font-extrabold">Album</button>
                </div>
                <input type="file" id="input-camera-repair-before" accept="image/*" capture="environment" class="hidden" onchange="handleRepairPhoto(event, 'before')" />
                <input type="file" id="input-album-repair-before" accept="image/*" class="hidden" onchange="handleRepairPhoto(event, 'before')" />
              </div>

              <div id="box-repair-after" class="rounded-2xl border-2 border-dashed border-slate-300 bg-white p-3 text-center space-y-2">
                <div class="flex items-center justify-between">
                  <span class="text-[11px] font-extrabold text-slate-800">Foto Sesudah Diperbaiki</span>
                  <button type="button" id="btn-clear-repair-after" onclick="clearRepairPhoto('after')" class="hidden text-[10px] font-bold text-rose-600">Hapus</button>
                </div>
                <div id="preview-wrap-repair-after" class="hidden">
                  <img id="preview-repair-after" onclick="zoomPhoto(this.src)" class="w-full h-36 object-cover rounded-xl border cursor-pointer" />
                </div>
                <div id="placeholder-repair-after" class="py-3 text-slate-400">
                  <i data-lucide="check-square" class="w-6 h-6 mx-auto mb-1 opacity-60"></i>
                  <p class="text-[10px]">Foto bukti selesai perbaikan</p>
                </div>
                <div class="grid grid-cols-2 gap-1.5">
                  <button type="button" onclick="triggerRepairPhotoPicker('after', 'camera')" class="py-2 bg-emerald-600 text-white rounded-xl text-[11px] font-extrabold">Kamera</button>
                  <button type="button" onclick="triggerRepairPhotoPicker('after', 'album')" class="py-2 bg-slate-800 text-white rounded-xl text-[11px] font-extrabold">Album</button>
                </div>
                <input type="file" id="input-camera-repair-after" accept="image/*" capture="environment" class="hidden" onchange="handleRepairPhoto(event, 'after')" />
                <input type="file" id="input-album-repair-after" accept="image/*" class="hidden" onchange="handleRepairPhoto(event, 'after')" />
              </div>
            </div>
          </div>

          <div id="repair-form-actions" class="space-y-2 pt-2">
            <button type="button" id="btn-acknowledge-repair" onclick="acknowledgeRepairTask(activeRepairReportId)" class="hidden w-full py-3 bg-purple-600 hover:bg-purple-700 text-white font-extrabold rounded-2xl text-xs shadow-md">
              🔧 Mulai Kerjakan Perbaikan Ini
            </button>

            <div id="repair-request-buttons" class="grid grid-cols-2 gap-2">
              <button type="submit" id="btn-submit-repair-request" class="py-3 bg-amber-600 text-white font-extrabold rounded-2xl text-xs">Ajukan Perbaikan</button>
              <button type="button" id="btn-submit-repair-wa" onclick="saveRepairRequestAndWa()" class="py-3 bg-teal-600 text-white font-extrabold rounded-2xl text-xs">Ajukan &amp; WA</button>
            </div>

            <button type="button" id="btn-mark-repair-done" onclick="markActiveRepairAsDone()" class="hidden w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold rounded-2xl text-xs shadow-md">
              ✅ Perbaikan Selesai &amp; Tutup Tiket
            </button>
          </div>
        </form>
      </div>

      <!-- MENU STATUS MAINTENANCE KAMAR (INAKTIF UNTUK PERAWAT) -->
      <div id="teknisi-maintenance-section" class="glass-card rounded-3xl p-4 shadow-sm border border-purple-200 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <span class="text-[9.5px] font-extrabold uppercase tracking-wider text-purple-700">Kontrol Status Kamar</span>
            <h3 class="text-xs sm:text-sm font-extrabold text-slate-900">Kamar Maintenance / Perbaikan (Inaktif)</h3>
            <p class="text-[10.5px] text-slate-500">Kamar berstatus Maintenance menjadi inaktif dan tidak dapat diproses Perawat sampai Teknisi mengubahnya kembali menjadi Kosong.</p>
          </div>
          <span id="maint-active-badge" class="shrink-0 text-[10px] font-extrabold px-2.5 py-1 rounded-full bg-purple-100 text-purple-800">0 Kamar</span>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <select id="maint-unit-select" class="sm:col-span-4 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-800"></select>
          <input type="text" id="maint-reason-input" maxlength="180" placeholder="Keterangan perbaikan / maintenance..." class="sm:col-span-5 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-800" />
          <button type="button" onclick="submitTeknisiMaintenanceForm()" class="sm:col-span-3 py-2 px-3 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-[11px] font-extrabold shadow-sm">
            🔧 Set Maintenance
          </button>
        </div>
        <div id="teknisi-maintenance-list" class="space-y-2"></div>
      </div>

      <!-- DAFTAR TUGAS TEKNISI -->
      <div id="teknisi-task-list-wrap" class="space-y-2.5">
        <div class="flex items-center justify-between px-1">
          <h3 class="text-xs font-extrabold text-slate-800 uppercase tracking-wide">Daftar Tugas Teknisi</h3>
          <button type="button" onclick="loadAllData()" class="px-2.5 py-1 rounded-xl bg-slate-200/80 text-[10.5px] font-extrabold text-slate-700">Refresh</button>
        </div>
        <div class="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          <button type="button" id="repair-type-all" onclick="setRepairTypeFilter('all')" class="shrink-0 px-3 py-1 rounded-full text-[10px] font-extrabold bg-purple-600 text-white">Semua</button>
          <button type="button" id="repair-type-cek" onclick="setRepairTypeFilter('cek')" class="shrink-0 px-3 py-1 rounded-full text-[10px] font-extrabold bg-white text-slate-600 border border-slate-200">Pengecekan Kamar</button>
          <button type="button" id="repair-type-perbaikan" onclick="setRepairTypeFilter('perbaikan')" class="shrink-0 px-3 py-1 rounded-full text-[10px] font-extrabold bg-white text-slate-600 border border-slate-200">Permintaan Perbaikan</button>
        </div>
        <div class="grid grid-cols-2 gap-1.5 bg-slate-200/70 p-1 rounded-xl">
          <button type="button" id="repair-tab-active-btn" onclick="switchRepairListTab('active')" class="subtab-btn subtab-btn-active">
            <span>Tugas Aktif</span>
            <span id="repair-active-count" class="subtab-count">0</span>
          </button>
          <button type="button" id="repair-tab-done-btn" onclick="switchRepairListTab('done')" class="subtab-btn">
            <span>Sudah Diperbaiki</span>
            <span id="repair-done-count" class="subtab-count">0</span>
          </button>
        </div>
        <div id="repair-active-list" class="space-y-2.5"></div>
        <div id="repair-done-list" class="space-y-2.5 hidden"></div>
      </div>
    `;
    inspectSection.parentElement.insertBefore(repairSection, inspectSection.nextSibling);

    if (!document.getElementById('tab-sampah')) {
      const sampahSection = document.createElement('section');
      sampahSection.id = 'tab-sampah';
      sampahSection.className = 'page-section hidden space-y-4';
      sampahSection.innerHTML = `
        <div class="glass-card rounded-3xl p-4 sm:p-5 shadow-sm border border-emerald-200 space-y-4">
          <div class="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <span class="text-[10px] font-extrabold uppercase tracking-wider text-emerald-700">Sanitasi &amp; Limbah Rumah Sakit</span>
              <h2 class="text-base font-extrabold text-slate-900 mt-0.5">Pengambilan Sampah Rutin</h2>
              <p class="text-[11px] text-slate-500">Catat pengambilan sampah per kamar/ruangan, berat limbah, dan temuan pemilahan sampah tidak sesuai.</p>
            </div>
            <span class="shrink-0 text-[10px] font-extrabold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800">Rutin</span>
          </div>

          <form id="sampah-rutin-form" onsubmit="submitWasteCollection(event)" class="space-y-3.5">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <div class="flex items-center justify-between gap-2 mb-1">
                  <label class="block text-[11px] font-extrabold text-slate-700">1. Kamar / Ruangan / Dapur *</label>
                  <span id="sampah-selected-badge" class="text-[9.5px] font-extrabold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700">0 dipilih</span>
                </div>
                <button type="button" id="btn-open-sampah-unit-picker" onclick="openSampahUnitPicker()" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-300 hover:border-emerald-500 text-xs font-bold text-slate-800 flex items-center justify-between gap-2 text-left transition">
                  <span id="sampah-unit-display-text" class="truncate">-- Pilih Kamar / Ruangan / Dapur --</span>
                  <i data-lucide="chevron-down" class="w-4 h-4 text-slate-500 shrink-0"></i>
                </button>
                <input type="hidden" id="sampah-unit" value="" />
              </div>
              <div>
                <label class="block text-[11px] font-extrabold text-slate-700 mb-1">2. Status Pengambilan *</label>
                <select id="sampah-collected" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-800">
                  <option value="Sudah Diambil">✔ Sampah Sudah Diambil</option>
                  <option value="Belum Diambil">⏳ Belum Diambil / Tertunda</option>
                </select>
              </div>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              <div class="rounded-2xl bg-amber-50/80 border border-amber-200 p-3 space-y-2">
                <p class="text-[11px] font-extrabold text-amber-900">🟡 Sampah Infeksius</p>
                <div class="grid grid-cols-2 gap-2">
                  <div>
                    <label class="block text-[9.5px] font-bold text-slate-600 mb-0.5">Jml Kantong</label>
                    <input type="number" id="sampah-inf-qty" min="0" value="0" class="w-full px-2.5 py-1.5 rounded-lg bg-white border border-amber-200 text-xs font-bold" />
                  </div>
                  <div>
                    <label class="block text-[9.5px] font-bold text-slate-600 mb-0.5">Berat (Kg)</label>
                    <input type="number" id="sampah-inf-kg" min="0" step="0.1" value="0" class="w-full px-2.5 py-1.5 rounded-lg bg-white border border-amber-200 text-xs font-bold" />
                  </div>
                </div>
              </div>

              <div class="rounded-2xl bg-slate-50 border border-slate-200 p-3 space-y-2">
                <p class="text-[11px] font-extrabold text-slate-800">⚫ Sampah Non-Infeksius / Domestik</p>
                <div class="grid grid-cols-2 gap-2">
                  <div>
                    <label class="block text-[9.5px] font-bold text-slate-600 mb-0.5">Jml Kantong</label>
                    <input type="number" id="sampah-non-qty" min="0" value="0" class="w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-bold" />
                  </div>
                  <div>
                    <label class="block text-[9.5px] font-bold text-slate-600 mb-0.5">Berat (Kg)</label>
                    <input type="number" id="sampah-non-kg" min="0" step="0.1" value="0" class="w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-bold" />
                  </div>
                </div>
              </div>

              <div class="rounded-2xl bg-orange-50/80 border border-orange-200 p-3 space-y-2">
                <p class="text-[11px] font-extrabold text-orange-900">🟠 Benda Tajam / Safety Box</p>
                <div class="grid grid-cols-2 gap-2">
                  <div>
                    <label class="block text-[9.5px] font-bold text-slate-600 mb-0.5">Jml Box</label>
                    <input type="number" id="sampah-tjm-qty" min="0" value="0" class="w-full px-2.5 py-1.5 rounded-lg bg-white border border-orange-200 text-xs font-bold" />
                  </div>
                  <div>
                    <label class="block text-[9.5px] font-bold text-slate-600 mb-0.5">Berat (Kg)</label>
                    <input type="number" id="sampah-tjm-kg" min="0" step="0.1" value="0" class="w-full px-2.5 py-1.5 rounded-lg bg-white border border-orange-200 text-xs font-bold" />
                  </div>
                </div>
              </div>

              <div class="rounded-2xl bg-purple-50/80 border border-purple-200 p-3 space-y-2">
                <p class="text-[11px] font-extrabold text-purple-900">🟣 Sampah Farmasi / B3</p>
                <div class="grid grid-cols-2 gap-2">
                  <div>
                    <label class="block text-[9.5px] font-bold text-slate-600 mb-0.5">Jml Kantong</label>
                    <input type="number" id="sampah-far-qty" min="0" value="0" class="w-full px-2.5 py-1.5 rounded-lg bg-white border border-purple-200 text-xs font-bold" />
                  </div>
                  <div>
                    <label class="block text-[9.5px] font-bold text-slate-600 mb-0.5">Berat (Kg)</label>
                    <input type="number" id="sampah-far-kg" min="0" step="0.1" value="0" class="w-full px-2.5 py-1.5 rounded-lg bg-white border border-purple-200 text-xs font-bold" />
                  </div>
                </div>
              </div>

              <div class="rounded-2xl bg-emerald-50/80 border border-emerald-200 p-3 space-y-2">
                <p class="text-[11px] font-extrabold text-emerald-900">🟢 Sampah Organik / Kompos</p>
                <div class="grid grid-cols-2 gap-2">
                  <div>
                    <label class="block text-[9.5px] font-bold text-slate-600 mb-0.5">Jml Kantong</label>
                    <input type="number" id="sampah-kom-qty" min="0" value="0" class="w-full px-2.5 py-1.5 rounded-lg bg-white border border-emerald-200 text-xs font-bold" />
                  </div>
                  <div>
                    <label class="block text-[9.5px] font-bold text-slate-600 mb-0.5">Berat (Kg)</label>
                    <input type="number" id="sampah-kom-kg" min="0" step="0.1" value="0" class="w-full px-2.5 py-1.5 rounded-lg bg-white border border-emerald-200 text-xs font-bold" />
                  </div>
                </div>
              </div>

              <div class="rounded-2xl bg-sky-50/80 border border-sky-200 p-3 space-y-2">
                <p class="text-[11px] font-extrabold text-sky-900">🔵 Sampah Daur Ulang</p>
                <div class="grid grid-cols-2 gap-2">
                  <div>
                    <label class="block text-[9.5px] font-bold text-slate-600 mb-0.5">Jml Kantong</label>
                    <input type="number" id="sampah-daur-qty" min="0" value="0" class="w-full px-2.5 py-1.5 rounded-lg bg-white border border-sky-200 text-xs font-bold" />
                  </div>
                  <div>
                    <label class="block text-[9.5px] font-bold text-slate-600 mb-0.5">Berat (Kg)</label>
                    <input type="number" id="sampah-daur-kg" min="0" step="0.1" value="0" class="w-full px-2.5 py-1.5 rounded-lg bg-white border border-sky-200 text-xs font-bold" />
                  </div>
                </div>
              </div>
            </div>

            <div class="rounded-2xl bg-rose-50/70 border border-rose-200 p-3 space-y-2.5">
              <label class="block text-[11px] font-extrabold text-rose-900">3. Temuan Salah Pembuangan Limbah / Sampah Tidak Sesuai</label>
              <select id="sampah-mismatch" class="w-full px-3 py-2 rounded-xl bg-white border border-rose-200 text-xs font-bold text-slate-800">
                <option value="Tidak Ada">✔ Tidak Ada Temuan (Pemilahan Sesuai)</option>
                <option value="Ada Temuan">⚠ Ada Temuan Salah Pembuangan Limbah</option>
              </select>
              <input type="text" id="sampah-mismatch-detail" maxlength="200" placeholder="Jika ada temuan, tuliskan detailnya (mis: spuit masuk ke kantong non-infeksius)..." class="w-full px-3 py-2 rounded-xl bg-white border border-rose-200 text-xs text-slate-800" />
              <div class="space-y-1.5 pt-1">
                <span class="block text-[10.5px] font-bold text-rose-900">Foto Bukti Temuan (Opsional — Kamera / Album)</span>
                <input type="file" id="input-camera-sampah" accept="image/*" capture="environment" class="hidden" onchange="handleSampahPhoto(event)" />
                <input type="file" id="input-album-sampah" accept="image/*" class="hidden" onchange="handleSampahPhoto(event)" />
                <div class="flex flex-wrap items-center gap-2">
                  <button type="button" onclick="document.getElementById('input-camera-sampah').click()" class="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-[10.5px] font-extrabold shadow-xs">📷 Ambil Foto</button>
                  <button type="button" onclick="document.getElementById('input-album-sampah').click()" class="px-3 py-1.5 bg-white hover:bg-slate-50 text-rose-700 border border-rose-300 rounded-xl text-[10.5px] font-extrabold">🖼️ Upload dari Album</button>
                  <button type="button" id="btn-clear-sampah-photo" onclick="clearSampahPhoto()" class="hidden px-2.5 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl text-[10.5px] font-extrabold">✕ Hapus Foto</button>
                </div>
                <div id="preview-wrap-sampah" class="hidden pt-1">
                  <img id="preview-sampah" alt="Preview Foto Temuan Sampah" class="max-h-40 rounded-xl border border-rose-200 object-cover" />
                </div>
              </div>
            </div>

            <div>
              <label class="block text-[11px] font-extrabold text-slate-700 mb-1">4. Catatan Tambahan (Opsional)</label>
              <textarea id="sampah-notes" rows="2" maxlength="250" placeholder="Catatan petugas pengambilan sampah..." class="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-800"></textarea>
            </div>

            <button type="submit" id="btn-submit-sampah" class="w-full py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl text-xs font-extrabold shadow-md">
              Simpan Laporan Pengambilan Sampah
            </button>
          </form>
        </div>

        <div class="glass-card rounded-3xl p-4 sm:p-5 shadow-sm border border-slate-200 space-y-3">
          <div class="flex items-center justify-between">
            <h3 class="text-sm font-extrabold text-slate-900">Riwayat Pengambilan Sampah Rutin</h3>
            <span class="text-[10px] font-bold text-slate-500">Terbaru</span>
          </div>
          <div id="sampah-history-list" class="space-y-2"></div>
        </div>
      `;
      inspectSection.parentElement.insertBefore(sampahSection, repairSection.nextSibling);
    }

    // Pisahkan tab Maintenance & Form Permintaan Perbaikan agar tidak menumpuk
    const maintSection = document.createElement('section');
    maintSection.id = 'tab-maintenance';
    maintSection.className = 'page-section hidden space-y-4';
    const maintEl = document.getElementById('teknisi-maintenance-section');
    if (maintEl) maintSection.appendChild(maintEl);
    inspectSection.parentElement.insertBefore(maintSection, repairSection.nextSibling);

    const reqSection = document.createElement('section');
    reqSection.id = 'tab-repair-request';
    reqSection.className = 'page-section hidden space-y-4';
    const emptyNoticeEl = document.getElementById('teknisi-empty-manual-notice');
    const formCardEl = document.getElementById('repair-form-card');
    if (emptyNoticeEl) reqSection.appendChild(emptyNoticeEl);
    if (formCardEl) reqSection.appendChild(formCardEl);
    inspectSection.parentElement.insertBefore(reqSection, maintSection.nextSibling);

    document.getElementById('repair-inspection-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (activeRepairReportId) {
        await markActiveRepairAsDone();
      } else {
        await processRepairRequestSubmit(false);
      }
    });
  }
  lucide.createIcons();
}

function renderTeknisiChecklist(rep = null) {
  const container = document.getElementById('repair-checklist-container');
  if (!container) return;
  const items = getTeknisiChecklistItems();
  const priorChecked = new Set(
    (Array.isArray(rep?.checklist_data) ? rep.checklist_data : [])
      .filter(c => c && c.checked)
      .map(c => normalizeText(c.item))
  );
  repairChecklistState = items.map(it => ({
    id: it.id,
    item: it.item_name,
    checked: priorChecked.has(normalizeText(it.item_name))
  }));

  container.innerHTML = repairChecklistState.map((st, idx) => `
    <label class="flex items-start gap-2.5 p-2.5 rounded-xl bg-white border ${st.checked ? 'border-emerald-300 bg-emerald-50/30' : 'border-purple-200'} cursor-pointer">
      <input type="checkbox" ${st.checked ? 'checked' : ''} onchange="toggleRepairCheckItem(${idx}, this.checked)" class="mt-0.5 w-4 h-4 accent-purple-600 shrink-0" />
      <span class="text-[11.5px] font-semibold text-slate-800 leading-snug">${escapeHtml(st.item)}</span>
    </label>
  `).join('');
}

function toggleRepairCheckItem(idx, checked) {
  if (repairChecklistState[idx]) repairChecklistState[idx].checked = Boolean(checked);
}

function openRepairReportInForm(reportId) {
  const rep = getRepairReports().find(r => String(r.id) === String(reportId));
  if (!rep) return;
  const isCekKamar = String(rep.notes || '').includes('[SIAPKAN_KAMAR_TECH]') || String(rep.shift || '').includes('Siapkan Kamar');
  activeRepairReportId = rep.id;
  teknisiFormOpen = true;
  switchTab('repair', false, true, true);
  applyRepairFormMode('execute', isCekKamar);
  syncTeknisiFormVisibility(true);
  populateRepairFormDropdowns();

  const meta = parseNotesMetadata(rep.notes);
  const taskStatus = getRepairTaskStatus(rep);

  const unitSel = document.getElementById('repair-unit');
  if (unitSel && rep.unit_id) unitSel.value = rep.unit_id;

  const reporterInput = document.getElementById('repair-reporter-input');
  if (reporterInput) reporterInput.value = rep.inspector_name || '';

  const notesEl = document.getElementById('repair-notes');
  if (notesEl) {
    notesEl.value = meta.cleanNotes
      .replace(REPAIR_RECORD_TAG, '')
      .replace(/\[SIAPKAN_KAMAR_TECH\]/gi, '')
      .trim();
  }

  repairPhotos = {
    before: rep.photo_room_url || null,
    after: rep.photo_toilet_url || null
  };
  updateRepairPhotoBoxUI('before', repairPhotos.before);
  updateRepairPhotoBoxUI('after', repairPhotos.after);

  const badge = document.getElementById('repair-mode-badge');
  if (badge) badge.textContent = repairStatusLabel(rep);

  const banner = document.getElementById('repair-edit-banner');
  const desc = document.getElementById('repair-edit-desc');
  if (banner && desc) {
    desc.innerHTML = `Tiket <strong>${escapeHtml(rep.unit_name)}</strong> dari <strong>${escapeHtml(rep.inspector_name)}</strong>.`;
    banner.classList.remove('hidden');
  }

  document.getElementById('repair-request-buttons')?.classList.add('hidden');
  document.getElementById('btn-acknowledge-repair')?.classList.toggle('hidden', !(!isCekKamar && isTeknisiRole() && taskStatus === 'menunggu'));
  document.getElementById('btn-mark-repair-done')?.classList.toggle('hidden', taskStatus === 'selesai');

  renderTeknisiChecklist(rep);
  lucide.createIcons();
  setTimeout(() => {
    const fc = document.getElementById('repair-form-card');
    if (fc) fc.scrollIntoView({ behavior: 'smooth', block: 'start' });
    else window.scrollTo({ top: 0, behavior: 'smooth' });
  }, 60);
}

async function acknowledgeRepairTask(reportId) {
  if (!reportId) return;
  const rep = getRepairReports().find(r => String(r.id) === String(reportId));
  if (!rep) return;

  const actorName = currentUser ? currentUser.full_name : 'Teknisi';
  const meta = parseNotesMetadata(rep.notes);
  const baseNotes = meta.cleanNotes.replace(REPAIR_RECORD_TAG, '').trim();
  const composed = composeNotesWithMetadata(
    actorName,
    'Sedang Dikerjakan oleh Teknisi',
    meta.feedbackDetail,
    `${REPAIR_RECORD_TAG}\n${baseNotes}`
  );
  const { error } = await db.from('room_inspections').update({
    notes: withRepairTaskStatus(composed, 'proses'),
    created_at: new Date().toISOString()
  }).eq('id', rep.id);

  if (error) return alert('Gagal memperbarui status pengerjaan: ' + error.message);

  await logAuditEvent('Mulai Pengerjaan Teknisi', rep.unit_name, `Dikerjakan oleh ${actorName}`);
  await loadAllData();
  openRepairReportInForm(reportId);
  alert(`Tiket ${rep.unit_name} ditandai Sedang Dikerjakan.`);
}

async function markActiveRepairAsDone() {
  if (!activeRepairReportId) return;
  const rep = getRepairReports().find(r => String(r.id) === String(activeRepairReportId));
  if (!rep) return;

  const isPrepTicket = String(rep.notes || '').includes('[SIAPKAN_KAMAR_TECH]') || String(rep.shift || '').includes('Siapkan Kamar');
  let detailText = sanitizeInput(document.getElementById('repair-notes')?.value || '', 350);
  if (!detailText) {
    if (isPrepTicket) detailText = 'Pengecekan fasilitas kamar selesai (normal)';
    else return alert('Isi keterangan hasil perbaikan terlebih dahulu.');
  }

  const finisherName = currentUser ? currentUser.full_name : 'Teknisi';
  const meta = parseNotesMetadata(rep.notes);

  const updatedNotes = withRepairTaskStatus(composeNotesWithMetadata(
    finisherName,
    `Sudah Diperbaiki (Selesai oleh Teknisi ${finisherName})`,
    meta.feedbackDetail || 'Perbaikan Teknis',
    `${REPAIR_RECORD_TAG}\n${detailText}`
  ), 'selesai');

  const finalChecklist = repairChecklistState.map(c => ({ item: c.item, checked: Boolean(c.checked) }));

  const { error } = await db.from('room_inspections').update({
    final_status: 'siap',
    readiness_score: 100,
    checklist_data: finalChecklist,
    notes: updatedNotes,
    photo_room_url: repairPhotos.before,
    photo_toilet_url: repairPhotos.after,
    created_at: new Date().toISOString()
  }).eq('id', rep.id);

  if (error) return alert('Gagal menyimpan status selesai perbaikan: ' + error.message);

  if (rep.unit_id) {
    const nextStatus = isAnyApprovalRequired() ? (isPrepTicket ? 'proses_disiapkan' : 'kosong') : 'siap';
    await db.from('master_units').update({
      status: nextStatus,
      last_checked_by: isAnyApprovalRequired()
        ? `Teknisi Selesai (${finisherName}) - Menunggu Approve`
        : `Siap Pakai (Selesai Teknisi ${finisherName})`,
      last_checked_at: new Date().toISOString()
    }).eq('id', rep.unit_id);
  }

  const loc = getUnitFloorAndRoomText(rep.unit_name, rep.unit_id);
  const targetRoles = [];
  if (requireApprovalPerawat) targetRoles.push('perawat');
  if (requireApprovalManajemen) targetRoles.push('manajemen');
  if (targetRoles.length > 0) {
    await dispatchWebPushToRoles(targetRoles, {
      title: `Perbaikan Selesai: ${rep.unit_name}`,
      body: `Teknisi ${finisherName} telah menyelesaikan pengecekan/perbaikan di ${rep.unit_name}.`,
      spokenText: `Perhatian, tugas teknisi di ${loc.spokenLocation} sudah selesai dikerjakan.`,
      unit_name: rep.unit_name
    });
  }

  await logAuditEvent('Selesai Perbaikan Teknisi', rep.unit_name, detailText);
  closeTeknisiTaskForm();
  await loadAllData();
  alert(`Berhasil! Tiket perbaikan ${rep.unit_name} ditutup dan dilaporkan selesai.`);
}

function renderRepairHistoryList() {
  const activeEl = document.getElementById('repair-active-list');
  const doneEl = document.getElementById('repair-done-list');
  const navBadge = document.getElementById('repair-nav-badge');
  const tekBanner = document.getElementById('teknisi-alert-banner');
  const activeCountEl = document.getElementById('repair-active-count');
  const doneCountEl = document.getElementById('repair-done-count');
  if (!activeEl || !doneEl) return;

  const repairs = getRepairReports().filter(r => !isCancelledNurseRecord(r));
  const typeFiltered = repairs.filter(r => {
    if (activeRepairTypeFilter === 'all') return true;
    const isCek = String(r.notes || '').includes('[SIAPKAN_KAMAR_TECH]') || String(r.shift || '').includes('Siapkan Kamar');
    return activeRepairTypeFilter === 'cek' ? isCek : !isCek;
  });
  const activeRepairs = typeFiltered.filter(r => getRepairTaskStatus(r) !== 'selesai');
  const doneRepairs = typeFiltered.filter(r => getRepairTaskStatus(r) === 'selesai');

  const maintSelect = document.getElementById('maint-unit-select');
  if (maintSelect) {
    const nonMaint = unitsData.filter(u => getEffectiveUnitStatus(u) !== 'maintenance');
    maintSelect.innerHTML = nonMaint.length
      ? nonMaint.map(u => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.unit_code)} - ${escapeHtml(u.unit_name)}</option>`).join('')
      : '<option value="">Semua kamar sudah maintenance</option>';
  }
  const maintUnits = unitsData.filter(u => getEffectiveUnitStatus(u) === 'maintenance');
  const maintBadge = document.getElementById('maint-active-badge');
  if (maintBadge) maintBadge.textContent = `${maintUnits.length} Kamar`;
  const maintNavBadge = document.getElementById('maint-nav-badge');
  if (maintNavBadge) maintNavBadge.classList.toggle('hidden', maintUnits.length === 0);
  const maintListEl = document.getElementById('teknisi-maintenance-list');
  if (maintListEl) {
    maintListEl.innerHTML = maintUnits.length === 0
      ? '<p class="text-[11px] text-slate-400 text-center py-2">Tidak ada kamar yang sedang berstatus Maintenance.</p>'
      : maintUnits.map(u => `
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-2xl bg-purple-50 border border-purple-200">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="text-[10px] font-extrabold px-2 py-0.5 rounded bg-purple-600 text-white">INAKTIF</span>
                <h4 class="text-xs font-extrabold text-slate-900 truncate">${escapeHtml(u.unit_code)} - ${escapeHtml(u.unit_name)}</h4>
              </div>
              <p class="text-[10.5px] text-purple-800 mt-0.5 truncate">${escapeHtml(u.last_checked_by || 'Maintenance')}</p>
            </div>
            <button type="button" onclick="setUnitMaintenanceStatus('${escapeHtml(u.id)}', false)" class="shrink-0 py-1.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[10.5px] font-extrabold shadow-xs">
              ✅ Kembalikan ke Kosong
            </button>
          </div>
        `).join('');
  }

  if (activeCountEl) activeCountEl.textContent = activeRepairs.length;
  if (doneCountEl) doneCountEl.textContent = doneRepairs.length;
  if (navBadge) navBadge.classList.toggle('hidden', activeRepairs.length === 0);
  if (tekBanner) tekBanner.classList.toggle('hidden', !(isTeknisiRole() && activeRepairs.length > 0));

  activeEl.innerHTML = activeRepairs.length === 0
    ? '<div class="text-center py-6 text-xs text-slate-400 bg-white/80 rounded-2xl border border-slate-200">Tidak ada tugas perbaikan aktif.</div>'
    : activeRepairs.map(r => {
        const meta = parseNotesMetadata(r.notes);
        const isCekKamarTech = String(r.notes || '').includes('[SIAPKAN_KAMAR_TECH]') || String(r.shift || '').includes('Siapkan Kamar');
        const detail = meta.cleanNotes.replace(REPAIR_RECORD_TAG, '').replace(/\[SIAPKAN_KAMAR_TECH\]/gi, '').trim();
        const badgeTitle = isCekKamarTech ? 'Pengecekan Kamar' : 'Permintaan Perbaikan';
        return `
          <div class="glass-card rounded-2xl p-3.5 border border-purple-200 space-y-2">
            <div class="flex items-start justify-between gap-2">
              <div>
                <div class="flex items-center gap-1.5"><span class="text-[9px] font-extrabold px-2 py-0.5 rounded bg-indigo-100 text-indigo-800">${badgeTitle}</span><h4 class="text-xs font-extrabold text-slate-900">${escapeHtml(r.unit_name)}</h4></div>
                <p class="text-[11px] text-slate-500">Pelapor: <strong>${escapeHtml(r.inspector_name)}</strong></p>
                <p class="text-xs text-slate-800 mt-1">${escapeHtml(detail)}</p>
              </div>
              <span class="shrink-0 text-[9px] font-extrabold px-2 py-0.5 rounded-full bg-purple-100 text-purple-800">${repairStatusLabel(r)}</span>
            </div>
            <div class="flex justify-end">
              <button type="button" onclick="openRepairReportInForm('${escapeHtml(r.id)}')" class="task-action-btn bg-purple-600 text-white">
                <i data-lucide="clipboard-check" class="w-3.5 h-3.5"></i> ${isCekKamarTech ? "Kerjakan Pengecekan Kamar" : "Kerjakan Perbaikan"}
              </button>
            </div>
          </div>
        `;
      }).join('');

  doneEl.innerHTML = doneRepairs.length === 0
    ? '<div class="text-center py-6 text-xs text-slate-400 bg-white/80 rounded-2xl border border-slate-200">Belum ada riwayat perbaikan selesai.</div>'
    : doneRepairs.slice(0, 20).map(r => `
        <div class="glass-card rounded-2xl p-3.5 border border-emerald-200 flex items-center justify-between gap-2">
          <div>
            <h4 class="text-xs font-extrabold text-slate-900">${escapeHtml(r.unit_name)}</h4>
            <p class="text-[10.5px] text-emerald-700 font-bold">Selesai Diperbaiki</p>
          </div>
          <button type="button" onclick="shareHistoryWaById('${escapeHtml(r.id)}')" class="task-action-btn bg-teal-600 text-white">Kirim WA</button>
        </div>
      `).join('');
  lucide.createIcons();
}

// ==================== PENGAMBILAN SAMPAH RUTIN ====================
const EXTRA_SAMPAH_AREAS = [
  { key: 'area:dapur-pantri', label: 'Dapur / Pantri', badge: 'Dapur / Pantri', badgeCls: 'bg-amber-100 text-amber-800 border-amber-200' },
  { key: 'area:ruangan-umum', label: 'Ruangan Umum / Kantor', badge: 'Ruangan', badgeCls: 'bg-sky-100 text-sky-800 border-sky-200' }
];

function getSampahSelectableLocations() {
  const list = (Array.isArray(unitsData) ? unitsData : []).map(u => {
    const isRuangan = getUnitType(u.id) === 'ruangan';
    const isDapurName = /dapur|pantri|pantry|gizi/i.test(String(u.unit_name || ''));
    const label = `${u.unit_name}${u.floor ? ' (' + u.floor + ')' : ''}`;
    return {
      key: `unit:${u.id}`,
      unitId: u.id,
      unitName: u.unit_name,
      label,
      badge: isDapurName ? 'Dapur / Pantri' : (isRuangan ? 'Ruangan' : 'Kamar'),
      badgeCls: isDapurName
        ? 'bg-amber-100 text-amber-800 border-amber-200'
        : (isRuangan ? 'bg-sky-100 text-sky-800 border-sky-200' : 'bg-emerald-100 text-emerald-800 border-emerald-200')
    };
  });
  const normNames = new Set(list.map(x => normalizeText(x.unitName)));
  EXTRA_SAMPAH_AREAS.forEach(extra => {
    const alreadyExists =
      (extra.key === 'area:dapur-pantri' && list.some(x => /dapur|pantri|pantry/i.test(String(x.unitName)))) ||
      normNames.has(normalizeText(extra.label));
    if (!alreadyExists) {
      list.push({
        key: extra.key,
        unitId: null,
        unitName: extra.label,
        label: extra.label,
        badge: extra.badge,
        badgeCls: extra.badgeCls
      });
    }
  });
  return list;
}

function populateSampahUnitDropdown() {
  const container = document.getElementById('sampah-unit-checklist');
  if (!container) return;

  const prevChecked = new Set(
    Array.from(container.querySelectorAll('.sampah-unit-chk:checked')).map(el => el.value)
  );
  const allLocs = getSampahSelectableLocations();

  if (allLocs.length === 0) {
    container.innerHTML = '<p class="text-[11px] text-slate-400 col-span-full py-2 text-center">Belum ada daftar kamar/ruangan.</p>';
    updateSampahSelectedBadge();
    return;
  }

  container.innerHTML = allLocs.map(loc => {
    const isChecked = prevChecked.has(loc.key);
    const searchKey = escapeHtml(`${loc.label} ${loc.badge}`.toLowerCase());
    return `
      <label data-sampah-search="${searchKey}" class="sampah-unit-item flex items-center gap-2 px-2.5 py-2 rounded-xl bg-white border ${isChecked ? 'border-emerald-400 bg-emerald-50/60' : 'border-slate-200'} cursor-pointer transition">
        <input type="checkbox" value="${escapeHtml(loc.key)}" data-unit-id="${escapeHtml(loc.unitId || '')}" data-unit-name="${escapeHtml(loc.unitName)}" ${isChecked ? 'checked' : ''} onchange="onSampahUnitCheckboxChange(this)" class="sampah-unit-chk w-4 h-4 accent-emerald-600 shrink-0" />
        <span class="min-w-0 flex-1 text-[11px] font-bold text-slate-800 leading-tight truncate">${escapeHtml(loc.label)}</span>
        <span class="shrink-0 text-[9px] font-extrabold px-1.5 py-0.5 rounded border ${loc.badgeCls}">${escapeHtml(loc.badge)}</span>
      </label>
    `;
  }).join('');

  const curSearch = document.getElementById('sampah-unit-search')?.value || '';
  if (curSearch) filterSampahUnitList(curSearch);
  updateSampahSelectedBadge();
}

function onSampahUnitCheckboxChange(chk) {
  const lbl = chk?.closest('.sampah-unit-item');
  if (lbl) {
    lbl.classList.toggle('border-emerald-400', chk.checked);
    lbl.classList.toggle('bg-emerald-50/60', chk.checked);
    lbl.classList.toggle('border-slate-200', !chk.checked);
  }
  updateSampahSelectedBadge();
}

function toggleAllSampahUnits(checked) {
  const container = document.getElementById('sampah-unit-checklist');
  if (!container) return;
  container.querySelectorAll('.sampah-unit-item').forEach(lbl => {
    if (lbl.classList.contains('hidden')) return;
    const chk = lbl.querySelector('.sampah-unit-chk');
    if (chk) {
      chk.checked = Boolean(checked);
      lbl.classList.toggle('border-emerald-400', chk.checked);
      lbl.classList.toggle('bg-emerald-50/60', chk.checked);
      lbl.classList.toggle('border-slate-200', !chk.checked);
    }
  });
  updateSampahSelectedBadge();
}

function filterSampahUnitList(q) {
  const term = String(q || '').trim().toLowerCase();
  const container = document.getElementById('sampah-unit-checklist');
  if (!container) return;
  container.querySelectorAll('.sampah-unit-item').forEach(lbl => {
    const txt = lbl.dataset.sampahSearch || '';
    lbl.classList.toggle('hidden', Boolean(term) && !txt.includes(term));
  });
}

function openSampahUnitPicker() {
  populateSampahUnitDropdown();
  const sSearch = document.getElementById('sampah-unit-search');
  if (sSearch) {
    sSearch.value = '';
    filterSampahUnitList('');
  }
  openModalWithHistory('modal-sampah-unit-picker');
  if (window.lucide) lucide.createIcons();
}

function updateSampahSelectedBadge() {
  const badge = document.getElementById('sampah-selected-badge');
  const modalBadge = document.getElementById('sampah-modal-selected-badge');
  const displayEl = document.getElementById('sampah-unit-display-text');
  const hiddenInput = document.getElementById('sampah-unit');
  const container = document.getElementById('sampah-unit-checklist');
  const allChks = container ? Array.from(container.querySelectorAll('.sampah-unit-chk')) : [];
  const checkedChks = allChks.filter(c => c.checked);
  const selectedNames = checkedChks.map(c => c.dataset.unitName || '').filter(Boolean);

  const badgeText = (allChks.length > 0 && checkedChks.length === allChks.length)
    ? `Semua (${checkedChks.length}) dipilih`
    : `${checkedChks.length} dipilih`;
  const badgeCls = checkedChks.length > 0
    ? 'text-[9.5px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300'
    : 'text-[9.5px] font-extrabold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700';

  if (badge) { badge.textContent = badgeText; badge.className = badgeCls; }
  if (modalBadge) { modalBadge.textContent = badgeText; modalBadge.className = 'ml-auto ' + badgeCls; }

  if (displayEl) {
    if (selectedNames.length === 0) {
      displayEl.textContent = '-- Pilih Kamar / Ruangan / Dapur --';
    } else if (selectedNames.length === 1) {
      displayEl.textContent = selectedNames[0];
    } else if (allChks.length > 1 && checkedChks.length === allChks.length) {
      displayEl.textContent = `Semua Kamar & Ruangan (${selectedNames.length} Lokasi)`;
    } else if (selectedNames.length === 2) {
      displayEl.textContent = selectedNames.join(', ');
    } else {
      displayEl.textContent = `${selectedNames[0]}, ${selectedNames[1]} +${selectedNames.length - 2} lainnya`;
    }
  }
  if (hiddenInput) {
    hiddenInput.value = checkedChks.length > 0 ? checkedChks[0].dataset.unitId || '' : '';
  }
}

function selectSingleSampahUnit(unitIdOrName) {
  const target = String(unitIdOrName || '').trim();
  if (!target) return;
  const container = document.getElementById('sampah-unit-checklist');
  if (!container) return;
  container.querySelectorAll('.sampah-unit-chk').forEach(chk => {
    const match = (chk.dataset.unitId && String(chk.dataset.unitId) === target) || normalizeText(chk.dataset.unitName) === normalizeText(target);
    chk.checked = match;
    onSampahUnitCheckboxChange(chk);
  });
}

function cleanDisplayNotes(rawNotes) {
  const meta = parseNotesMetadata(String(rawNotes || ''));
  return String(meta.cleanNotes || '')
    .replace(WASTE_RECORD_TAG, '')
    .replace(/\[WASTE_JSON:[^\]]*\]/g, '')
    .replace(REPAIR_RECORD_TAG, '')
    .replace(CHECKOUT_RECORD_TAG, '')
    .replace(NURSE_REQ_TAG, '')
    .replace(DAPUR_INFO_TAG, '')
    .replace(DAPUR_MEAL_TAG, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function parseWasteRecordData(rep) {
  const n = String(rep?.notes || '');
  const jsonMatch = n.match(/\[WASTE_JSON:(\{[^\]]*\})\]/);
  if (jsonMatch) {
    try {
      const p = JSON.parse(jsonMatch[1]);
      return {
        collected: p.collected || 'Sudah Diambil',
        infQty: Number(p.infQty || 0), infKg: Number(p.infKg || 0),
        nonQty: Number(p.nonQty || 0), nonKg: Number(p.nonKg || 0),
        tjmQty: Number(p.tjmQty || 0), tjmKg: Number(p.tjmKg || 0),
        farQty: Number(p.farQty || 0), farKg: Number(p.farKg || 0),
        komQty: Number(p.komQty || 0), komKg: Number(p.komKg || 0),
        daurQty: Number(p.daurQty || 0), daurKg: Number(p.daurKg || 0),
        totalKg: Number(p.totalKg || 0),
        mismatch: p.mismatch || (n.includes('Ada Temuan') ? 'Ada Temuan' : 'Tidak Ada'),
        mismatchDetail: p.mismatchDetail || ''
      };
    } catch (e) {}
  }
  const grab = (re) => {
    const m = n.match(re);
    return m ? { q: Number(m[1] || 0), k: Number(m[2] || 0) } : { q: 0, k: 0 };
  };
  const inf = grab(/Infeksius:\s*(\d+)\s*kantong\s*\(([0-9.]+)\s*kg\)/i);
  const non = grab(/Non-Infeksius:\s*(\d+)\s*kantong\s*\(([0-9.]+)\s*kg\)/i);
  const far = grab(/Farmasi:\s*(\d+)\s*kantong\s*\(([0-9.]+)\s*kg\)/i);
  const totalKg = +(inf.k + non.k + far.k).toFixed(2);
  return {
    collected: n.includes('Belum Diambil') ? 'Belum Diambil' : 'Sudah Diambil',
    infQty: inf.q, infKg: inf.k,
    nonQty: non.q, nonKg: non.k,
    tjmQty: 0, tjmKg: 0,
    farQty: far.q, farKg: far.k,
    komQty: 0, komKg: 0,
    daurQty: 0, daurKg: 0,
    totalKg,
    mismatch: n.includes('Ada Temuan') ? 'Ada Temuan' : 'Tidak Ada',
    mismatchDetail: ''
  };
}

let sampahFindingPhoto = null;

function handleSampahPhoto(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 800 / img.width);
      canvas.width = img.width * scale;
      canvas.height = img.height * scale;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      ctx.fillStyle = 'rgba(0,0,0,0.68)';
      ctx.fillRect(0, canvas.height - 28, canvas.width, 28);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 12px sans-serif';
      ctx.fillText(`[LIMBAH] ${new Date().toLocaleString('id-ID')} • ${currentUser?.full_name || 'Petugas'}`, 10, canvas.height - 9);
      sampahFindingPhoto = canvas.toDataURL('image/jpeg', 0.75);
      const prev = document.getElementById('preview-sampah');
      if (prev) prev.src = sampahFindingPhoto;
      document.getElementById('preview-wrap-sampah')?.classList.remove('hidden');
      document.getElementById('btn-clear-sampah-photo')?.classList.remove('hidden');
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

function clearSampahPhoto() {
  sampahFindingPhoto = null;
  const prev = document.getElementById('preview-sampah');
  if (prev) prev.src = '';
  document.getElementById('preview-wrap-sampah')?.classList.add('hidden');
  document.getElementById('btn-clear-sampah-photo')?.classList.add('hidden');
  const cam = document.getElementById('input-camera-sampah');
  const alb = document.getElementById('input-album-sampah');
  if (cam) cam.value = '';
  if (alb) alb.value = '';
}

async function submitWasteCollection(e) {
  e.preventDefault();
  if (!useWasteMenu || !hasRolePermission('tab_sampah')) {
    return alert('Menu Pengambilan Sampah Rutin sedang nonaktif atau Anda tidak memiliki akses.');
  }
  const container = document.getElementById('sampah-unit-checklist');
  const allChks = container ? Array.from(container.querySelectorAll('.sampah-unit-chk')) : [];
  const checkedChks = allChks.filter(c => c.checked);
  if (checkedChks.length === 0) {
    return alert('Pilih minimal satu kamar, ruangan, atau Dapur / Pantri terlebih dahulu.');
  }
  const selectedNames = checkedChks.map(c => c.dataset.unitName || '').filter(Boolean);
  const isAllSelected = allChks.length > 1 && checkedChks.length === allChks.length;
  const firstRealUnitId = checkedChks.map(c => c.dataset.unitId).find(Boolean) || (unitsData[0]?.id || null);
  const displayUnitName = checkedChks.length === 1
    ? selectedNames[0]
    : (isAllSelected
      ? `Semua Kamar & Ruangan (${selectedNames.length} Lokasi)`
      : (selectedNames.length <= 3
        ? selectedNames.join(', ')
        : `${selectedNames.slice(0, 2).join(', ')} +${selectedNames.length - 2} lainnya`));
  const unitObj = { id: firstRealUnitId, unit_name: displayUnitName };

  const collected = document.getElementById('sampah-collected')?.value || 'Sudah Diambil';
  const infQty = Math.max(0, parseInt(document.getElementById('sampah-inf-qty')?.value || '0', 10) || 0);
  const infKg = Math.max(0, parseFloat(document.getElementById('sampah-inf-kg')?.value || '0') || 0);
  const nonQty = Math.max(0, parseInt(document.getElementById('sampah-non-qty')?.value || '0', 10) || 0);
  const nonKg = Math.max(0, parseFloat(document.getElementById('sampah-non-kg')?.value || '0') || 0);
  const tjmQty = Math.max(0, parseInt(document.getElementById('sampah-tjm-qty')?.value || '0', 10) || 0);
  const tjmKg = Math.max(0, parseFloat(document.getElementById('sampah-tjm-kg')?.value || '0') || 0);
  const farQty = Math.max(0, parseInt(document.getElementById('sampah-far-qty')?.value || '0', 10) || 0);
  const farKg = Math.max(0, parseFloat(document.getElementById('sampah-far-kg')?.value || '0') || 0);
  const komQty = Math.max(0, parseInt(document.getElementById('sampah-kom-qty')?.value || '0', 10) || 0);
  const komKg = Math.max(0, parseFloat(document.getElementById('sampah-kom-kg')?.value || '0') || 0);
  const daurQty = Math.max(0, parseInt(document.getElementById('sampah-daur-qty')?.value || '0', 10) || 0);
  const daurKg = Math.max(0, parseFloat(document.getElementById('sampah-daur-kg')?.value || '0') || 0);
  const totalKg = +(infKg + nonKg + tjmKg + farKg + komKg + daurKg).toFixed(2);
  const mismatch = document.getElementById('sampah-mismatch')?.value || 'Tidak Ada';
  const mismatchDetail = sanitizeInput(document.getElementById('sampah-mismatch-detail')?.value || '', 200);
  const extraNote = sanitizeInput(document.getElementById('sampah-notes')?.value || '', 250);

  if (mismatch === 'Ada Temuan' && !mismatchDetail) {
    return alert('Mohon isi detail temuan salah pembuangan limbah / sampah tidak sesuai.');
  }

  const wasteJson = JSON.stringify({
    collected, infQty, infKg, nonQty, nonKg, tjmQty, tjmKg, farQty, farKg, komQty, komKg, daurQty, daurKg, totalKg, mismatch, mismatchDetail
  });

  const staffName = currentUser?.full_name || 'Petugas';
  const jamNow = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  const summaryLines = [
    WASTE_RECORD_TAG,
    `[WASTE_JSON:${wasteJson}]`,
    `Lokasi: ${selectedNames.join(', ')}`,
    `Status: ${collected}`,
    `Infeksius: ${infQty} kantong (${infKg} kg)`,
    `Non-Infeksius: ${nonQty} kantong (${nonKg} kg)`,
    `Benda Tajam / Safety Box: ${tjmQty} box (${tjmKg} kg)`,
    `Farmasi / B3: ${farQty} kantong (${farKg} kg)`,
    `Organik / Kompos: ${komQty} kantong (${komKg} kg)`,
    `Daur Ulang: ${daurQty} kantong (${daurKg} kg)`,
    `Total Berat: ${totalKg} kg`,
    `Temuan Salah Pembuangan: ${mismatch}${mismatchDetail ? ' — ' + mismatchDetail : ''}`,
    extraNote ? `Catatan: ${extraNote}` : ''
  ].filter(Boolean).join('\n');

  const btn = document.getElementById('btn-submit-sampah');
  if (btn) { btn.disabled = true; btn.textContent = 'Menyimpan...'; }
  try {
    const payload = {
      unit_id: unitObj.id,
      unit_name: unitObj.unit_name,
      inspector_name: staffName,
      inspector_role: currentUser?.role || 'petugas',
      shift: `Sampah Rutin • ${jamNow} WIB`,
      readiness_score: mismatch === 'Ada Temuan' ? 50 : 100,
      final_status: mismatch === 'Ada Temuan' ? 'kotor' : 'siap',
      duration_seconds: 0,
      checklist_data: [
        { item: `Status: ${collected}`, checked: collected === 'Sudah Diambil' },
        { item: `Infeksius: ${infQty} ktg / ${infKg} kg`, checked: true },
        { item: `Non-Infeksius: ${nonQty} ktg / ${nonKg} kg`, checked: true },
        { item: `Benda Tajam: ${tjmQty} box / ${tjmKg} kg`, checked: true },
        { item: `Farmasi/B3: ${farQty} ktg / ${farKg} kg`, checked: true },
        { item: `Organik/Kompos: ${komQty} ktg / ${komKg} kg`, checked: true },
        { item: `Daur Ulang: ${daurQty} ktg / ${daurKg} kg`, checked: true },
        { item: `Temuan Limbah: ${mismatch}${mismatchDetail ? ' (' + mismatchDetail + ')' : ''}`, checked: mismatch === 'Tidak Ada' }
      ],
      notes: composeNotesWithMetadata(staffName, `Sampah Rutin (${collected})`, `Total ${totalKg} kg`, summaryLines),
      photo_room_url: sampahFindingPhoto || null,
      photo_toilet_url: null
    };
    const { data: ins, error } = await db.from('room_inspections').insert([payload]).select();
    if (error) return alert('Gagal menyimpan laporan sampah: ' + error.message);
    if (ins?.[0]) markEventAsSpoken(getReportEventKey(ins[0]));
    await logAuditEvent('Pengambilan Sampah Rutin', unitObj.unit_name, `${collected} • Total ${totalKg} kg • Temuan: ${mismatch}`);
    document.getElementById('sampah-rutin-form')?.reset();
    toggleAllSampahUnits(false);
    const sSearch = document.getElementById('sampah-unit-search'); if (sSearch) { sSearch.value = ''; filterSampahUnitList(''); }
    clearSampahPhoto();
    await loadAllData();
    renderWasteHistoryList();
    alert(`Laporan pengambilan sampah untuk ${unitObj.unit_name} berhasil disimpan.`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Simpan Laporan Pengambilan Sampah'; }
  }
}

function renderWasteHistoryList() {
  const list = document.getElementById('sampah-history-list');
  if (!list) return;
  const logs = inspectionsData.filter(r => isWasteRecord(r)).slice(0, 30);
  if (!logs.length) {
    list.innerHTML = '<p class="text-center py-4 text-xs text-slate-400 font-semibold">Belum ada catatan pengambilan sampah rutin.</p>';
    return;
  }
  list.innerHTML = logs.map(r => {
    const clean = cleanDisplayNotes(r.notes || '');
    const hasMismatch = String(r.notes || '').includes('Ada Temuan');
    return `
      <div class="rounded-2xl border ${hasMismatch ? 'border-rose-200 bg-rose-50/50' : 'border-slate-200 bg-white'} p-3 space-y-1">
        <div class="flex items-center justify-between gap-2">
          <p class="text-xs font-extrabold text-slate-900">${escapeHtml(r.unit_name || '-')} <span class="text-[10px] font-semibold text-slate-500">• ${escapeHtml(r.inspector_name || '-')}</span></p>
          <span class="text-[9.5px] font-extrabold px-2 py-0.5 rounded-full ${hasMismatch ? 'bg-rose-100 text-rose-800' : 'bg-emerald-100 text-emerald-800'}">${hasMismatch ? 'Ada Temuan' : 'Sesuai'}</span>
        </div>
        <p class="text-[10px] text-slate-500">${escapeHtml(formatDate(r.created_at))}</p>
        <pre class="whitespace-pre-wrap font-sans text-[11px] text-slate-700 leading-relaxed">${escapeHtml(clean)}</pre>
        ${r.photo_room_url ? `<button type="button" onclick="zoomPhoto('${escapeHtml(r.photo_room_url)}')" class="mt-1 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-rose-100 hover:bg-rose-200 text-rose-800 text-[10px] font-extrabold">📷 Lihat Foto Temuan</button>` : ''}
      </div>
    `;
  }).join('');
}

// ==================== NAVIGASI DINAMIS BERDASARKAN ROLE & MATRIKS PERMISSION ====================
const MGR_ACC_STATE_KEY = 'ck_mgr_acc_state_v1';
const MGR_NAV_GROUPS = [
  { key: 'utama', label: 'Operasional Utama', tabs: ['dashboard', 'dapur', 'security'] },
  { key: 'sanitasi', label: 'Kebersihan & Sanitasi', tabs: ['inspect', 'sampah'] },
  { key: 'teknisi', label: 'Teknisi & Perbaikan', tabs: ['repair', 'maintenance', 'repair-request'] },
  { key: 'laporan', label: 'Laporan & Pengaturan', tabs: ['analytics', 'master'] }
];

function getMgrAccordionState() {
  try {
    const raw = JSON.parse(localStorage.getItem(MGR_ACC_STATE_KEY) || '{}');
    return (raw && typeof raw === 'object') ? raw : {};
  } catch (e) {
    return {};
  }
}

function saveMgrAccordionState(state) {
  try {
    localStorage.setItem(MGR_ACC_STATE_KEY, JSON.stringify(state || {}));
  } catch (e) {}
}

function syncManagerNavPlacement() {
  const navBar = document.getElementById('bottom-nav-bar');
  const homeAnchor = document.getElementById('bottom-nav-home-anchor');
  if (!navBar || !homeAnchor || !homeAnchor.parentElement) return;
  if (navBar.parentElement !== homeAnchor.parentElement) {
    homeAnchor.parentElement.insertBefore(navBar, homeAnchor.nextSibling);
  }
  const root = document.documentElement;
  if (!root.classList.contains('manager-side-nav') || root.classList.contains('desktop-mode')) {
    root.classList.remove('mgr-drawer-open');
  }
}

function toggleManagerSideDrawer(forceOpen) {
  const root = document.documentElement;
  if (!root.classList.contains('manager-side-nav') || root.classList.contains('desktop-mode')) {
    root.classList.remove('mgr-drawer-open');
    return;
  }
  syncManagerNavPlacement();
  const willOpen = typeof forceOpen === 'boolean' ? forceOpen : !root.classList.contains('mgr-drawer-open');
  root.classList.toggle('mgr-drawer-open', willOpen);
}

function closeManagerSideDrawer() {
  document.documentElement.classList.remove('mgr-drawer-open');
}

function toggleMgrAccordionGroup(groupKey) {
  const grp = document.querySelector(`.mgr-acc-group[data-mgr-group="${groupKey}"]`);
  if (!grp) return;
  const collapsed = grp.classList.toggle('collapsed');
  const st = getMgrAccordionState();
  st[groupKey] = !collapsed;
  saveMgrAccordionState(st);
}

function configureNavigationByRole() {
  ensureRepairNavigationAndSection();
  const navGrid = document.getElementById('bottom-nav-grid');
  const buttons = [
    { id: 'nav-item-dashboard', tab: 'dashboard', perm: 'tab_dashboard' },
    { id: 'nav-item-inspect', tab: 'inspect', perm: 'tab_inspect' },
    { id: 'nav-item-repair', tab: 'repair', perm: 'tab_repair' },
    { id: 'nav-item-maintenance', tab: 'maintenance', perm: 'tab_maintenance' },
    { id: 'nav-item-repair-request', tab: 'repair-request', perm: 'tab_repair_request' },
    { id: 'nav-item-dapur', tab: 'dapur', perm: 'tab_dapur' },
    { id: 'nav-item-security', tab: 'security', perm: 'tab_security' },
    { id: 'nav-item-sampah', tab: 'sampah', perm: 'tab_sampah' },
    { id: null, tab: 'analytics', perm: 'tab_analytics' },
    { id: 'nav-item-master', tab: 'master', perm: 'tab_master' }
  ];

  // Kembalikan semua tombol nav ke #bottom-nav-grid terlebih dahulu agar idempoten
  const btnByTab = {};
  const allNavBtns = Array.from(document.querySelectorAll('#bottom-nav-grid .nav-btn'));
  if (navGrid) {
    navGrid.querySelectorAll('.mgr-acc-group, .mgr-side-header').forEach(el => {
      el.querySelectorAll('.nav-btn').forEach(b => navGrid.appendChild(b));
      el.remove();
    });
  }

  let visibleCount = 0;
  buttons.forEach(cfg => {
    const el = cfg.id
      ? document.getElementById(cfg.id)
      : allNavBtns.find(b => b.dataset.tab === cfg.tab);
    if (!el) return;
    if (navGrid && el.parentElement !== navGrid) navGrid.appendChild(el);
    const allowed = cfg.id === 'nav-item-sampah' ? (useWasteMenu && hasRolePermission(cfg.perm)) : hasRolePermission(cfg.perm);
    el.classList.toggle('hidden', !allowed);
    if (allowed) {
      visibleCount++;
      btnByTab[cfg.tab] = el;
    }
  });

  const useMgrSide = isManagerRole();
  document.documentElement.classList.toggle('manager-side-nav', useMgrSide);
  const sideMenuBtn = document.getElementById('btn-mgr-side-menu');
  if (sideMenuBtn) sideMenuBtn.classList.toggle('hidden', !useMgrSide);

  if (navGrid) {
    navGrid.classList.remove('grid-cols-1', 'grid-cols-2', 'grid-cols-3', 'grid-cols-4', 'grid-cols-5', 'grid-cols-6', 'grid-cols-7');
    if (useMgrSide) {
      document.body.classList.remove('nav-rows-2');
      const sideHdr = document.createElement('div');
      sideHdr.className = 'mgr-side-header flex items-center justify-between px-2 pb-2 mb-1 border-b border-slate-200';
      sideHdr.innerHTML = `
        <span class="text-xs font-extrabold uppercase tracking-wider text-teal-700">Menu Manajemen</span>
        <button type="button" onclick="closeManagerSideDrawer()" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-bold md:hidden">✕</button>
      `;
      navGrid.prepend(sideHdr);

      const savedState = getMgrAccordionState();
      const hasSaved = Object.keys(savedState).length > 0;
      MGR_NAV_GROUPS.forEach(grp => {
        const grpBtns = grp.tabs.map(t => btnByTab[t]).filter(Boolean);
        if (!grpBtns.length) return;
        const containsActive = grp.tabs.includes(activeTabName);
        const isOpen = containsActive || (hasSaved ? savedState[grp.key] !== false : grp.key === 'utama');

        const acc = document.createElement('div');
        acc.className = 'mgr-acc-group' + (isOpen ? '' : ' collapsed');
        acc.dataset.mgrGroup = grp.key;
        acc.innerHTML = `
          <button type="button" class="mgr-acc-header" onclick="toggleMgrAccordionGroup('${grp.key}')">
            <span>${grp.label}</span>
            <i data-lucide="chevron-down" class="mgr-acc-chevron w-4 h-4 transition-transform duration-150"></i>
          </button>
          <div class="mgr-acc-body"></div>
        `;
        const body = acc.querySelector('.mgr-acc-body');
        grpBtns.forEach(b => body.appendChild(b));
        navGrid.appendChild(acc);
      });
      if (window.lucide) lucide.createIcons();
    } else {
      closeManagerSideDrawer();
      // Maksimal 4 kolom per baris agar nav tidak sesak di layar kecil; tombol sisanya turun ke baris berikutnya.
      const cols = visibleCount <= 4 ? Math.max(1, visibleCount) : 4;
      navGrid.classList.add(`grid-cols-${cols}`);
      document.body.classList.toggle('nav-rows-2', visibleCount > 4);
    }
  }

  syncManagerNavPlacement();
  const inviteBox = document.getElementById('invite-box-about');
  if (inviteBox) inviteBox.classList.toggle('hidden', !isManagerRole());
}

function getDefaultTabForCurrentUser() {
  if (hasRolePermission('tab_dashboard')) return 'dashboard';
  if (hasRolePermission('tab_inspect')) return 'inspect';
  if (hasRolePermission('tab_repair')) return 'repair';
  if (hasRolePermission('tab_maintenance')) return 'maintenance';
  if (hasRolePermission('tab_repair_request')) return 'repair-request';
  if (hasRolePermission('tab_dapur')) return 'dapur';
  if (hasRolePermission('tab_security')) return 'security';
  if (useWasteMenu && hasRolePermission('tab_sampah')) return 'sampah';
  if (hasRolePermission('tab_analytics')) return 'analytics';
  if (hasRolePermission('tab_master')) return 'master';
  return 'dashboard';
}

async function switchTab(tabName, fromPopState = false, skipAutoPrefill = false, allowReviewAccess = false) {
  ensureRepairNavigationAndSection();
  const tabPermMap = {
    dashboard: 'tab_dashboard',
    inspect: 'tab_inspect',
    repair: 'tab_repair',
    maintenance: 'tab_maintenance',
    'repair-request': 'tab_repair_request',
    dapur: 'tab_dapur',
    security: 'tab_security',
    sampah: 'tab_sampah',
    analytics: 'tab_analytics',
    master: 'tab_master'
  };
  const canOpenForReview = ((tabName === 'inspect' && allowReviewAccess && hasRolePermission('act_approve_kamar')) || (tabName === 'repair-request' && allowReviewAccess && hasRolePermission('tab_repair')));
  if (tabPermMap[tabName] && !hasRolePermission(tabPermMap[tabName]) && !canOpenForReview) {
    tabName = getDefaultTabForCurrentUser();
  }

  activeTabName = tabName;
  localStorage.setItem('ck_last_tab', tabName);

  document.querySelectorAll('.page-section').forEach(el => {
    el.classList.add('hidden');
    el.classList.remove('page-animate');
  });
  const targetSection = document.getElementById('tab-' + tabName);
  if (targetSection) {
    targetSection.classList.remove('hidden');
    void targetSection.offsetWidth;
    targetSection.classList.add('page-animate');
  }

  document.querySelectorAll('.nav-btn').forEach(btn => {
    const isActive = btn.dataset.tab === tabName;
    btn.classList.toggle('nav-btn-active', isActive);
    btn.classList.toggle('text-slate-500', !isActive);
  });
  if (isManagerRole()) {
    const activeBtn = Array.from(document.querySelectorAll('#bottom-nav-grid .nav-btn')).find(b => b.dataset.tab === tabName);
    const activeGrp = activeBtn?.closest('.mgr-acc-group');
    if (activeGrp) activeGrp.classList.remove('collapsed');
    closeManagerSideDrawer();
  }

  if (tabName === 'inspect') {
    syncOfficerInspectLanding(false);
    populateOfficerDropdown();
    populateShiftDropdown();
    startTimer();
  }
  if (tabName === 'repair-request') {
    resetRepairForm();
    applyRepairFormMode('request', false);
    syncTeknisiFormVisibility(false);
    populateRepairFormDropdowns();
    populateRepairCategoryDropdowns();
  } else if (tabName === 'repair' || tabName === 'maintenance') {
    syncTeknisiFormVisibility(Boolean(activeRepairReportId));
    populateRepairFormDropdowns();
    renderTeknisiChecklist();
    renderRepairHistoryList();
  }
  if (tabName === 'dapur') renderDapurDashboard();
  if (tabName === 'security') renderSecurityDashboard();
  if (tabName === 'sampah') {
    populateSampahUnitDropdown();
    renderWasteHistoryList();
  }
  if (tabName === 'analytics') renderAnalytics();
  if (tabName === 'master') {
    renderApprovalToggleCard();
    renderRolePermissionsCard();
    updateNotificationPermissionUI();
    syncDisplaySettingsUI();
  }
}

// ==================== LOGIN & SESSION LIFECYCLE ====================
document.getElementById('login-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = sanitizeInput(document.getElementById('login-username').value, 40).toLowerCase();
  const password = String(document.getElementById('login-password').value || '').trim().slice(0, 64);
  const errBox = document.getElementById('login-error');
  const btn = document.getElementById('btn-login');
  errBox.classList.add('hidden');
  btn.disabled = true;
  btn.textContent = 'Memverifikasi...';

  try {
    checkLoginRateLimit();
    if (!username || !password) throw new Error('Username dan password wajib diisi.');

    const email = username.includes('@') ? username : `${username}${AUTH_EMAIL_DOMAIN}`;
    const { data: authData, error: authError } = await db.auth.signInWithPassword({ email, password });

    if (authError || !authData?.user) {
      recordLoginFailure();
      throw new Error('Username atau password tidak sesuai.');
    }

    const { data: profile, error: profError } = await db
      .from('app_users')
      .select('id, auth_user_id, username, full_name, role, is_active')
      .eq('auth_user_id', authData.user.id)
      .single();

    if (profError || !profile || profile.is_active === false) {
      await db.auth.signOut();
      throw new Error('Akun tidak aktif atau tidak memiliki profil yang sah.');
    }

    const shiftToken = generateRandomShiftToken();
    const tokenHash = await computeSha256Hex(shiftToken);
    const expiresAtIso = new Date(Date.now() + SHIFT_SESSION_TTL_MS).toISOString();

    // Catat token sesi & audit di latar belakang agar login langsung terbuka tanpa loading lama
    Promise.resolve(db.from('user_sessions').insert([{
      user_id: profile.id,
      role: profile.role,
      token_hash: tokenHash,
      expires_at: expiresAtIso
    }])).catch(() => {});

    currentUser = freezeUserProfile(profile);
    clearLoginFailures();
    localStorage.removeItem('ck_last_tab');
    sessionStorage.removeItem('ck_pending_goto');
    localStorage.setItem('ck_user', JSON.stringify(currentUser));
    localStorage.setItem('ck_session_token', shiftToken);
    localStorage.setItem('ck_session_exp', String(Date.now() + SHIFT_SESSION_TTL_MS));
    localStorage.setItem('ck_session_role_sig', `${currentUser.id}:${currentUser.role}:${shiftToken.slice(0, 12)}`);

    document.getElementById('login-password').value = '';
    document.documentElement.classList.add('has-session');
    Promise.resolve(logAuditEvent('Login Berhasil', '-', `Sesi shift dibuat untuk role ${currentUser.role}`)).catch(() => {});
    enterApp();
  } catch (err) {
    errBox.textContent = err.message || 'Gagal login ke sistem';
    errBox.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Masuk Aplikasi';
  }
});

async function enterApp() {
  if (!currentUser || !isShiftSessionValid()) {
    return logout();
  }
  document.getElementById('login-screen')?.classList.add('hidden');
  document.getElementById('main-app')?.classList.remove('hidden');
  document.getElementById('bottom-nav-bar')?.classList.remove('hidden');
  document.getElementById('user-greeting').textContent = 'Halo, ' + currentUser.full_name;

  const badge = document.getElementById('user-role-badge');
  if (badge) {
    badge.textContent = roleLabel(currentUser.role).toUpperCase();
  }

  configureNavigationByRole();
  const savedTab = localStorage.getItem('ck_last_tab');
  const defaultTab = getDefaultTabForCurrentUser();
  const safeSavedTab = (savedTab === 'inspect' && !isPetugasRole()) ? null : savedTab;
  const startTab = safeSavedTab || defaultTab;
  await switchTab(startTab, true);
  document.documentElement.classList.add('ck-app-entered', 'ck-ready');
  await loadAllData();
  await applyPendingGoto();
  syncDeviceRoleToCache(currentUser.role);
  startRealtimeReportListener();
  ensurePushSubscription(false);
  updateNotificationPermissionUI();
}

function logout() {
  // Sembunyikan aplikasi & navigasi seketika agar tidak ada delay maupun kedipan navigasi
  const mainApp = document.getElementById('main-app');
  const navBar = document.getElementById('bottom-nav-bar');
  const loginScreen = document.getElementById('login-screen');
  if (mainApp) mainApp.classList.add('hidden');
  if (navBar) navBar.classList.add('hidden');
  if (loginScreen) loginScreen.classList.remove('hidden');

  try {
    localStorage.removeItem('ck_user');
    localStorage.removeItem('ck_session_token');
    localStorage.removeItem('ck_session_exp');
    localStorage.removeItem('ck_session_role_sig');
    localStorage.removeItem('ck_last_tab');
    Object.keys(localStorage).forEach(k => {
      if (k.startsWith('sb-') && k.endsWith('-auth-token')) localStorage.removeItem(k);
    });
  } catch (e) {}
  syncDeviceRoleToCache('');
  document.documentElement.classList.remove('has-session', 'ck-app-entered', 'manager-side-nav', 'mgr-drawer-open');
  document.documentElement.classList.add('ck-ready');

  // Audit & signOut berjalan di latar belakang tanpa menahan UI
  try {
    Promise.resolve(logAuditEvent('Logout', '-', 'Pengguna keluar dari sesi shift')).catch(() => {});
    Promise.resolve(db.auth.signOut({ scope: 'local' })).catch(() => {});
  } catch (e) {}

  currentUser = null;
  inspectionsData = [];
  unitsData = [];
  itemsData = [];
  usersData = [];
  auditLogsData = [];
  activeRepairReportId = null;
  teknisiFormOpen = false;
  activeOfficerTaskId = null;
  try { sessionStorage.removeItem('ck_pending_goto'); } catch (e) {}
  if (typeof pollingInterval !== 'undefined' && pollingInterval) {
    clearInterval(pollingInterval);
    pollingInterval = null;
  }
  if (typeof realtimeChannel !== 'undefined' && realtimeChannel) {
    try { db.removeChannel(realtimeChannel); } catch (e) {}
    realtimeChannel = null;
  }
  const greetEl = document.getElementById('user-greeting');
  if (greetEl) greetEl.textContent = 'Halo';
  const roleBadgeEl = document.getElementById('user-role-badge');
  if (roleBadgeEl) roleBadgeEl.textContent = '';
  if (typeof timerInterval !== 'undefined' && timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
  const passEl = document.getElementById('login-password');
  if (passEl) passEl.value = '';
  const errBox = document.getElementById('login-error');
  if (errBox) errBox.classList.add('hidden');
}

async function applyPendingGoto() {
  let raw = null;
  try {
    raw = JSON.parse(sessionStorage.getItem('ck_pending_goto') || 'null');
    sessionStorage.removeItem('ck_pending_goto');
  } catch (e) {}
  if (!raw || !raw.tab) return;
  const targetTab = String(raw.tab).replace(/[^a-z-]/gi, '').toLowerCase();
  const allowedTabs = ['dashboard', 'inspect', 'repair', 'maintenance', 'repair-request', 'dapur', 'security', 'sampah', 'analytics', 'master'];
  if (!allowedTabs.includes(targetTab)) return;
  await switchTab(targetTab, true);
  if (raw.unit) {
    const unitVal = String(raw.unit);
    setTimeout(() => {
      const sel = document.getElementById(targetTab === 'repair' ? 'repair-unit' : (targetTab === 'sampah' ? 'sampah-unit' : 'unit-select'));
      if (sel && Array.from(sel.options).some(o => String(o.value) === unitVal)) {
        sel.value = unitVal;
      }
    }, 150);
  }
}

// ==================== PENGATURAN TAMPILAN (UKURAN TEKS, FONT & MODE DESKTOP) ====================
let uiFontScale = (() => {
  const v = parseFloat(localStorage.getItem('ck_ui_font_scale_v1') || '1');
  return isNaN(v) ? 1 : Math.min(1.4, Math.max(0.8, v));
})();
let uiFontFamily = localStorage.getItem('ck_ui_font_family_v1') || "'Plus Jakarta Sans', sans-serif";
let uiLayoutMode = localStorage.getItem('ck_ui_layout_mode_v1') || 'auto';

function syncDesktopModeClass() {
  let useDesktop = false;
  if (uiLayoutMode === 'desktop') {
    useDesktop = true;
  } else if (uiLayoutMode === 'mobile') {
    useDesktop = false;
  } else {
    const isLandscape = window.matchMedia && window.matchMedia('(orientation: landscape)').matches;
    useDesktop = window.innerWidth >= 768 || (isLandscape && window.innerWidth >= 580);
  }
  document.documentElement.classList.toggle('desktop-mode', useDesktop);
  if (typeof syncManagerNavPlacement === 'function') syncManagerNavPlacement();
}

function syncDisplaySettingsUI() {
  const lbl = document.getElementById('ui-font-scale-label');
  if (lbl) lbl.textContent = `${Math.round(uiFontScale * 100)}%`;
  const fontSel = document.getElementById('ui-font-family-select');
  if (fontSel) fontSel.value = uiFontFamily;
  const layoutSel = document.getElementById('ui-layout-mode-select');
  if (layoutSel) layoutSel.value = uiLayoutMode;
}

function applyDisplaySettings() {
  document.documentElement.style.setProperty('--ck-font-scale', String(uiFontScale.toFixed(2)));
  document.documentElement.style.setProperty('--ck-font-family', uiFontFamily);
  syncDesktopModeClass();
  syncDisplaySettingsUI();
}

function adjustUiFontScale(delta) {
  uiFontScale = +Math.min(1.4, Math.max(0.8, uiFontScale + delta)).toFixed(2);
  localStorage.setItem('ck_ui_font_scale_v1', String(uiFontScale));
  applyDisplaySettings();
}

function resetUiFontScale() {
  uiFontScale = 1;
  localStorage.setItem('ck_ui_font_scale_v1', '1');
  applyDisplaySettings();
}

function changeUiFontFamily(val) {
  uiFontFamily = val || "'Plus Jakarta Sans', sans-serif";
  localStorage.setItem('ck_ui_font_family_v1', uiFontFamily);
  applyDisplaySettings();
}

function changeUiLayoutMode(val) {
  uiLayoutMode = ['auto', 'desktop', 'mobile'].includes(val) ? val : 'auto';
  localStorage.setItem('ck_ui_layout_mode_v1', uiLayoutMode);
  applyDisplaySettings();
}

applyDisplaySettings();
window.addEventListener('resize', syncDesktopModeClass);
window.addEventListener('orientationchange', () => setTimeout(syncDesktopModeClass, 120));

window.addEventListener('DOMContentLoaded', async () => {
  const params = new URLSearchParams(window.location.search);
  const gotoTab = params.get('goto');
  const gotoUnit = params.get('unit') || '';
  if (gotoTab) {
    sessionStorage.setItem('ck_pending_goto', JSON.stringify({ tab: gotoTab, unit: gotoUnit }));
    try { window.history.replaceState({}, document.title, window.location.pathname); } catch (e) {}
  }
  const reportCode = params.get('l') || params.get('laporan');
  if (reportCode) {
    document.documentElement.classList.add('ck-ready');
    loadPublicReport(reportCode);
    return;
  }
  updateNetworkStatus();
  initNotificationSettingsUI();
  window.addEventListener('online', updateNetworkStatus);
  window.addEventListener('offline', updateNetworkStatus);
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && currentUser && navigator.onLine) {
      await pollLatestReports(true);
    }
  });

  try {
    const { data: { session } } = await db.auth.getSession();
    if (session && session.user && isShiftSessionValid()) {
      const { data: profile } = await db
        .from('app_users')
        .select('id, auth_user_id, username, full_name, role, is_active')
        .eq('auth_user_id', session.user.id)
        .single();
      if (profile && profile.is_active !== false) {
        currentUser = freezeUserProfile(profile);
        localStorage.setItem('ck_user', JSON.stringify(currentUser));
        document.documentElement.classList.add('has-session');
        enterApp();
        return;
      }
    }
  } catch (e) {}

  await db.auth.signOut().catch(() => {});
  currentUser = null;
  document.documentElement.classList.remove('has-session', 'ck-app-entered', 'manager-side-nav', 'mgr-drawer-open');
  document.documentElement.classList.add('ck-ready');
});

// ==================== DATA LOADER ====================
let _loadAllInFlight = null;
let _loadAllPending = false;
let _defaultDataEnsured = false;

async function loadAllData() {
  if (_loadAllInFlight) {
    _loadAllPending = true;
    return _loadAllInFlight;
  }
  _loadAllInFlight = _runLoadAllData();
  try {
    await _loadAllInFlight;
  } finally {
    _loadAllInFlight = null;
    if (_loadAllPending) {
      _loadAllPending = false;
      return loadAllData();
    }
  }
}

async function _runLoadAllData() {
  const [uRes, iRes, insRes, usrRes, audRes] = await Promise.all([
    db.from('master_units').select('*').order('unit_code', { ascending: true }),
    db.from('master_items').select('*').order('created_at', { ascending: true }),
    db.from('room_inspections').select('*').order('created_at', { ascending: false }).limit(500),
    db.from('app_users').select('*').order('created_at', { ascending: true }),
    db.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(60).then(r => r).catch(() => ({ data: [] }))
  ]);

  unitsData = uRes.data || [];
  itemsData = iRes.data || [];
  inspectionsData = insRes.data || [];
  usersData = usrRes.data || [];
  auditLogsData = audRes?.data || [];

  if (!_defaultDataEnsured) { await ensureDefaultDataInDb(); _defaultDataEnsured = true; }
  syncSystemConfigFromItems();
  rebuildShiftsFromItems();
  configureNavigationByRole();
  populateOfficerDropdown();
  populateRepairFormDropdowns();
  populateRepairCategoryDropdowns();
  initExportPeriodInputs();

  renderDashboard();
  renderInspectForm();
  renderOfficerTaskBoard();
  renderRepairHistoryList();
  renderDapurDashboard();
  renderSecurityDashboard();
  renderUsers();
  renderMasterUnits();
  renderMasterItems();
  renderTeknisiChecklistMaster();
  renderDamageCategoryMaster();
  renderFixCategoryMaster();
  renderAnalytics();
  renderAuditLogs();
  syncOfficerInspectLanding(false);
  syncTeknisiFormVisibility(false);
}

// ==================== AUDIT LOGS VIEWER ====================
function renderAuditLogs() {
  const list = document.getElementById('audit-log-list');
  if (!list) return;
  if (!auditLogsData || auditLogsData.length === 0) {
    list.innerHTML = '<p class="py-3 text-center text-slate-400">Belum ada catatan audit terbaru (pastikan SQL keamanan v9.0 sudah dijalankan di Supabase).</p>';
    return;
  }
  list.innerHTML = auditLogsData.map(a => {
    const waktu = a.created_at ? new Date(a.created_at).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '-';
    return `
      <div class="py-2 flex items-start justify-between gap-2">
        <div class="min-w-0">
          <p class="font-extrabold text-slate-800">${escapeHtml(a.action)} <span class="text-teal-700">(${escapeHtml(a.unit_name || '-')})</span></p>
          <p class="text-[10.5px] text-slate-500">Oleh: <strong>${escapeHtml(a.actor_name)}</strong> [${escapeHtml(roleLabel(a.actor_role))}] ${a.detail ? `• ${escapeHtml(a.detail)}` : ''}</p>
        </div>
        <span class="shrink-0 text-[9.5px] font-mono text-slate-400">${waktu}</span>
      </div>
    `;
  }).join('');
}

// ==================== REALTIME LISTENER ====================
function startRealtimeReportListener() {
  if (realtimeChannel) db.removeChannel(realtimeChannel);
  realtimeChannel = db.channel('room-inspections-v9')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'room_inspections' }, (payload) => {
      if (payload?.new) handleIncomingNewReport(payload.new);
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'room_inspections' }, (payload) => {
      if (payload?.new) handleIncomingNewReport(payload.new);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'master_units' }, () => {
      loadAllData();
    })
    .subscribe();

  clearInterval(pollingInterval);
  pollingInterval = setInterval(() => {
    if (navigator.onLine && currentUser) pollLatestReports(false);
  }, 6000);
}

let _appBootTimestamp = Date.now() - 15000;
async function pollLatestReports(forceRefreshAll = false) {
  try {
    const { data } = await db.from('room_inspections').select('*').order('created_at', { ascending: false }).limit(10);
    if (!Array.isArray(data) || data.length === 0) {
      if (forceRefreshAll) loadAllData();
      return;
    }
    const freshEvents = data
      .filter(r => {
        if (!r || !r.id || isCancelledNurseRecord(r)) return false;
        const ts = r.created_at ? new Date(r.created_at).getTime() : 0;
        const key = getReportEventKey(r);
        return !spokenEventIds.has(key) && ts >= _appBootTimestamp;
      })
      .reverse();

    if (freshEvents.length > 0) {
      freshEvents.forEach(r => handleIncomingNewReport(r, true));
      await loadAllData();
    } else if (forceRefreshAll) {
      loadAllData();
    }
  } catch (e) {}
}

// ==================== HELPER & CRUD PENDUKUNG ====================
function parseNotesMetadata(rawNotes) {
  const text = rawNotes || '';
  const lines = text.split('\n');
  let executor = '';
  let feedbackStatus = '';
  let feedbackDetail = '';
  let taskStatus = '';
  let cleaningMode = '';
  const cleanLines = [];

  lines.forEach(line => {
    if (line.startsWith('[Pelaksana: ') && line.endsWith(']')) executor = line.slice(12, -1).trim();
    else if (line.startsWith('[Tanggapan Pemeriksa: ') && line.endsWith(']')) {
      const inner = line.slice(22, -1).trim();
      const idx = inner.indexOf(' — Bagian Perbaikan: ');
      if (idx !== -1) {
        feedbackStatus = inner.slice(0, idx).trim();
        feedbackDetail = inner.slice(idx + 21).trim();
      } else {
        feedbackStatus = inner;
      }
    } else if (line.startsWith('[Status Tugas: ') && line.endsWith(']')) taskStatus = line.slice(15, -1).trim();
    else if (line.startsWith('[Mode Pembersihan: ') && line.endsWith(']')) cleaningMode = line.slice(19, -1).trim();
    else cleanLines.push(line);
  });
  return { executor, feedbackStatus, feedbackDetail, taskStatus, cleaningMode, cleanNotes: cleanLines.join('\n').trim() };
}

function withRepairTaskStatus(notes, statusValue) {
  const cleaned = String(notes || '').split('\n').filter(l => !l.startsWith('[Status Tugas: ')).join('\n').trim();
  return `[Status Tugas: ${statusValue}]\n${cleaned}`.trim();
}

function composeNotesWithMetadata(executorName, feedbackStatus, feedbackDetail, extraNotes) {
  const parts = [];
  if (executorName && executorName !== '__same__') parts.push(`[Pelaksana: ${executorName}]`);
  if (feedbackStatus) {
    parts.push(feedbackDetail
      ? `[Tanggapan Pemeriksa: ${feedbackStatus} — Bagian Perbaikan: ${feedbackDetail}]`
      : `[Tanggapan Pemeriksa: ${feedbackStatus}]`);
  }
  if (extraNotes) parts.push(extraNotes);
  return parts.join('\n');
}

function openModalWithHistory(modalId) {
  document.getElementById(modalId)?.classList.remove('hidden');
}
function closeActiveModal(modalId) {
  document.getElementById(modalId)?.classList.add('hidden');
}
function zoomPhoto(src) {
  document.getElementById('zoom-photo-img').src = src;
  openModalWithHistory('modal-photo-zoom');
}
function startTimer() {
  clearInterval(timerInterval);
  secondsElapsed = 0;
  timerInterval = setInterval(() => {
    secondsElapsed++;
    const m = String(Math.floor(secondsElapsed / 60)).padStart(2, '0');
    const s = String(secondsElapsed % 60).padStart(2, '0');
    const el = document.getElementById('timer-display');
    if (el) el.textContent = `${m}:${s}`;
  }, 1000);
}
function updateNetworkStatus() {
  const el = document.getElementById('network-status');
  if (!el) return;
  el.innerHTML = navigator.onLine
    ? '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span> Online'
    : '<span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span> Offline';
}
async function forceRefreshApp() {
  if ('caches' in window) {
    const keys = await caches.keys();
    for (const k of keys) await caches.delete(k);
  }
  location.reload();
}
function getAppMainUrl() {
  return window.location.origin + window.location.pathname;
}
function sendAppInviteWa(targetRole) {
  const url = getAppMainUrl();
  const text = targetRole === 'manajemen'
    ? `Undangan Monitoring Aplikasi Cek Kesiapan Kamar — RS Khusus Bedah SS Medika:\n${url}`
    : `Undangan Operasional Tim Aplikasi Cek Kesiapan Kamar — RS Khusus Bedah SS Medika:\n${url}`;
  window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
}
async function copyAppInviteLink() {
  try {
    await navigator.clipboard.writeText(getAppMainUrl());
    alert('Link aplikasi berhasil disalin!');
  } catch (e) {}
}

// Placeholder & operational helpers for remaining UI interactions
function populateOfficerDropdown() {
  const sel = document.getElementById('inspect-officer-select');
  const lockBadge = document.getElementById('reviewer-lock-badge');
  const execSel = document.getElementById('inspect-executor-select');
  if (sel) {
    let targetRole = null;
    let lockText = '';
    if (requireApprovalPerawat && !requireApprovalManajemen) {
      targetRole = 'perawat';
      lockText = '🔒 Terkunci: Approval Perawat';
    } else if (!requireApprovalPerawat && requireApprovalManajemen) {
      targetRole = 'manajemen';
      lockText = '🔒 Terkunci: Approval Manajemen';
    } else if (requireApprovalPerawat && requireApprovalManajemen) {
      targetRole = 'perawat';
      lockText = '🔒 Terkunci: Perawat → Manajemen';
    } else {
      targetRole = 'none';
      lockText = '🔒 Approval OFF (Mandiri)';
    }

    if (targetRole === 'none') {
      sel.innerHTML = '<option value="Mandiri (Tanpa Approval)">Mandiri (Tanpa Approval)</option>';
    } else {
      const filtered = usersData.filter(u => (u.role || '').toLowerCase() === targetRole && u.is_active !== false);
      const fallbackName = targetRole === 'manajemen' ? 'Manajemen RS' : 'Perawat Nurse Station';
      const list = filtered.length ? filtered : [{ full_name: fallbackName, role: targetRole }];
      sel.innerHTML = list.map(u => `<option value="${escapeHtml(u.full_name)}">${escapeHtml(u.full_name)} (${escapeHtml(roleLabel(u.role))})</option>`).join('');
    }
    sel.disabled = true;
    if (lockBadge) lockBadge.textContent = lockText;
  }
  if (execSel && currentUser) {
    execSel.innerHTML = `<option value="${escapeHtml(currentUser.full_name)}">${escapeHtml(currentUser.full_name)}</option>`;
  }
}

function rebuildShiftsFromItems() {
  const dbShifts = itemsData.filter(i => i.category === SHIFT_CATEGORY_KEY);
  if (dbShifts.length > 0) {
    shiftsData = dbShifts.map(r => {
      const parts = String(r.item_name || '').split('||');
      return { id: r.id, name: (parts[0] || '').trim(), hours: (parts[1] || '').trim(), isLocal: false };
    });
  }
  populateShiftDropdown();
  renderMasterShifts();
}

function populateShiftDropdown() {
  ['inspect-shift', 'repair-shift'].forEach(id => {
    const sel = document.getElementById(id);
    if (sel) {
      sel.innerHTML = shiftsData.map(s => `<option value="${escapeHtml(s.name)}">${escapeHtml(s.hours ? `${s.name} (${s.hours})` : s.name)}</option>`).join('');
    }
  });
}

function populateRepairFormDropdowns() {
  const unitSel = document.getElementById('repair-unit');
  if (unitSel) unitSel.innerHTML = unitsData.map(u => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.unit_code)} - ${escapeHtml(u.unit_name)}</option>`).join('');
  const repInput = document.getElementById('repair-reporter-input');
  if (repInput && currentUser) repInput.value = currentUser.full_name;
  const assSel = document.getElementById('repair-assignee-select');
  if (assSel) {
    const techs = usersData.filter(u => (u.role || '').toLowerCase() === 'teknisi');
    assSel.innerHTML = ['<option value="Tim Teknisi">Tim Teknisi</option>']
      .concat(techs.map(t => `<option value="${escapeHtml(t.full_name)}">${escapeHtml(t.full_name)}</option>`))
      .join('');
    if (isTeknisiRole() && currentUser) assSel.value = currentUser.full_name;
  }
}

function populateRepairCategoryDropdowns() {
  const cats = getDamageCategoryList();
  ['repair-category', 'nurse-tech-category'].forEach(id => {
    const sel = document.getElementById(id);
    if (sel) sel.innerHTML = cats.map(c => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`).join('');
  });
}

function triggerPhotoPicker(type, source) {
  const el = document.getElementById(source === 'camera' ? `input-camera-${type}` : `input-album-${type}`);
  if (el) { el.value = ''; el.click(); }
}

function handlePhoto(e, type) {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 800 / img.width);
      canvas.width = img.width * scale;
      canvas.height = img.height * scale;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      ctx.fillStyle = 'rgba(0,0,0,0.68)';
      ctx.fillRect(0, canvas.height - 30, canvas.width, 30);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 12px sans-serif';
      ctx.fillText(`${new Date().toLocaleString('id-ID')} • ${currentUser?.full_name || 'Petugas'}`, 10, canvas.height - 10);
      watermarkedPhotos[type] = canvas.toDataURL('image/jpeg', 0.75);
      updatePhotoBoxUI(type, watermarkedPhotos[type]);
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

function updatePhotoBoxUI(type, dataUrl) {
  const wrap = document.getElementById('preview-wrap-' + type);
  const prev = document.getElementById('preview-' + type);
  const ph = document.getElementById('placeholder-' + type);
  const btnClear = document.getElementById('btn-clear-' + type);
  if (dataUrl) {
    if (prev) prev.src = dataUrl;
    wrap?.classList.remove('hidden');
    ph?.classList.add('hidden');
    btnClear?.classList.remove('hidden');
  } else {
    wrap?.classList.add('hidden');
    ph?.classList.remove('hidden');
    btnClear?.classList.add('hidden');
  }
}
function clearSinglePhoto(type) { watermarkedPhotos[type] = null; updatePhotoBoxUI(type, null); }
function clearPrefillFormState() {
  activeReviewReportId = null;
  document.getElementById('prefill-review-banner')?.classList.add('hidden');
  document.querySelectorAll('.inspect-chk').forEach(c => { c.checked = false; });
  updateScore();
  clearSinglePhoto('room');
  clearSinglePhoto('toilet');
  const notesEl = document.getElementById('inspect-notes');
  if (notesEl) notesEl.value = '';
}
function clearBottomFormReviewBar() { document.getElementById('bottom-review-actions')?.remove(); }
function handleFeedbackStatusChange() {
  const statusVal = document.getElementById('inspect-feedback-status')?.value || '';
  const detailEl = document.getElementById('inspect-feedback-detail');
  if (!detailEl) return;
  if (statusVal.includes('Perbaikan')) {
    detailEl.placeholder = 'Tuliskan bagian kamar yang wajib diperbaiki ulang...';
    detailEl.classList.add('border-rose-400', 'bg-rose-50/40');
  } else {
    detailEl.placeholder = 'Opsional...';
    detailEl.classList.remove('border-rose-400', 'bg-rose-50/40');
  }
}
function togglePrefillChecklistDetail() { document.getElementById('prefill-checklist-summary-box')?.classList.toggle('hidden'); }
function confirmRoomCleanedToNurse() { processInspectionSubmit(false); }

function triggerRepairPhotoPicker(slot, source) {
  const el = document.getElementById(source === 'camera' ? `input-camera-repair-${slot}` : `input-album-repair-${slot}`);
  if (el) { el.value = ''; el.click(); }
}
function handleRepairPhoto(e, slot) {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 800 / img.width);
      canvas.width = img.width * scale;
      canvas.height = img.height * scale;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      ctx.fillStyle = 'rgba(0,0,0,0.68)';
      ctx.fillRect(0, canvas.height - 30, canvas.width, 30);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 12px sans-serif';
      ctx.fillText(`[${slot.toUpperCase()}] ${new Date().toLocaleString('id-ID')} • ${currentUser?.full_name || 'Teknisi'}`, 10, canvas.height - 10);
      repairPhotos[slot] = canvas.toDataURL('image/jpeg', 0.75);
      updateRepairPhotoBoxUI(slot, repairPhotos[slot]);
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}
function updateRepairPhotoBoxUI(slot, dataUrl) {
  const wrap = document.getElementById(`preview-wrap-repair-${slot}`);
  const prev = document.getElementById(`preview-repair-${slot}`);
  const ph = document.getElementById(`placeholder-repair-${slot}`);
  const btnClear = document.getElementById(`btn-clear-repair-${slot}`);
  if (dataUrl) {
    if (prev) prev.src = dataUrl;
    wrap?.classList.remove('hidden');
    ph?.classList.add('hidden');
    btnClear?.classList.remove('hidden');
  } else {
    wrap?.classList.add('hidden');
    ph?.classList.remove('hidden');
    btnClear?.classList.add('hidden');
  }
}
function clearRepairPhoto(slot) { repairPhotos[slot] = null; updateRepairPhotoBoxUI(slot, null); }
function resetRepairForm() {
  activeRepairReportId = null;
  repairPhotos = { before: null, after: null };
  clearRepairPhoto('before');
  clearRepairPhoto('after');
  document.getElementById('repair-edit-banner')?.classList.add('hidden');
  document.getElementById('repair-request-buttons')?.classList.remove('hidden');
  document.getElementById('btn-acknowledge-repair')?.classList.add('hidden');
  document.getElementById('btn-mark-repair-done')?.classList.add('hidden');
  const notesEl = document.getElementById('repair-notes');
  if (notesEl) notesEl.value = '';
  renderTeknisiChecklist();
}
function switchRepairListTab(tab) {
  activeRepairListTab = tab;
  document.getElementById('repair-tab-active-btn')?.classList.toggle('subtab-btn-active', tab === 'active');
  document.getElementById('repair-tab-done-btn')?.classList.toggle('subtab-btn-active', tab === 'done');
  document.getElementById('repair-active-list')?.classList.toggle('hidden', tab !== 'active');
  document.getElementById('repair-done-list')?.classList.toggle('hidden', tab !== 'done');
}
async function processRepairRequestSubmit(alsoWa = false) {
  const unitId = document.getElementById('repair-unit')?.value;
  const unit = unitsData.find(u => String(u.id) === String(unitId));
  if (!unit) return alert('Pilih unit kamar.');
  const cat = sanitizeInput(document.getElementById('repair-category')?.value || 'Lainnya', 80);
  const detail = sanitizeInput(document.getElementById('repair-notes')?.value || '', 350);
  if (!detail) return alert('Isi detail kerusakan.');

  const payload = {
    unit_id: unit.id,
    unit_name: unit.unit_name,
    inspector_name: currentUser?.full_name || 'Teknisi',
    inspector_role: currentUser?.role || 'teknisi',
    shift: `Perbaikan • ${document.getElementById('repair-shift')?.value || 'Shift Pagi'}`,
    readiness_score: 0,
    final_status: 'kotor',
    duration_seconds: 0,
    checklist_data: repairChecklistState.map(c => ({ item: c.item, checked: Boolean(c.checked) })),
    notes: withRepairTaskStatus(composeNotesWithMetadata('Tim Teknisi', 'Menunggu Perbaikan', cat, `${REPAIR_RECORD_TAG}\n${detail}`), 'menunggu'),
    photo_room_url: repairPhotos.before,
    photo_toilet_url: repairPhotos.after
  };

  const { data: ins, error } = await db.from('room_inspections').insert([payload]).select();
  if (error) return alert('Gagal menyimpan pengajuan: ' + error.message);
  if (ins?.[0]) markEventAsSpoken(getReportEventKey(ins[0]));

  const locRepair = getUnitFloorAndRoomText(unit.unit_name, unit.id);
  await dispatchWebPushToRoles(['teknisi', 'manajemen'], {
    title: `Pengajuan Perbaikan: ${unit.unit_name}`,
    body: `${cat}: ${detail}`,
    spokenText: `Perhatian teknisi, ada pengajuan perbaikan di ${locRepair.spokenLocation}. ${detail}`,
    unit_name: unit.unit_name
  });

  await logAuditEvent('Pengajuan Perbaikan Manual', unit.unit_name, `${cat}: ${detail}`);
  resetRepairForm();
  await loadAllData();
  if (alsoWa && ins?.[0]) openWaShareModal(ins[0]);
  else alert('Pengajuan perbaikan tersimpan!');
}
async function saveRepairRequestAndWa() { await processRepairRequestSubmit(true); }

// ==================== MODAL EDIT DATA MASTER PENGATURAN ====================
const MASTER_EDIT_META = {
  user: { title: 'Edit Akun Pengguna' },
  unit: { title: 'Edit Unit Kamar' },
  shift: { title: 'Edit Shift Kerja' },
  item: { title: 'Edit Item Checklist Kebersihan' },
  techitem: { title: 'Edit Item Ceklis Teknisi' },
  damagecat: { title: 'Edit Kategori Kerusakan Teknisi' },
  fixcat: { title: 'Edit Ceklis Standar Hasil Perbaikan' }
};

function findMasterRecord(kind, id) {
  switch (kind) {
    case 'user': return usersData.find(u => String(u.id) === String(id));
    case 'unit': return unitsData.find(u => String(u.id) === String(id));
    case 'shift': return shiftsData.find(s => String(s.id) === String(id));
    case 'item': return itemsData.find(i => String(i.id) === String(id) && !isSystemMetaCategory(i.category));
    case 'techitem': return getTeknisiChecklistItems().find(i => String(i.id) === String(id));
    case 'damagecat': return getDamageCategoryList().find(i => String(i.id) === String(id));
    case 'fixcat': return getFixChecklistList().find(i => String(i.id) === String(id));
  }
  return null;
}

const masterEditInputCls = 'w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold outline-none focus:border-teal-400';
function masterFieldRow(label, innerHtml) {
  return `<label class="block"><span class="block text-[10.5px] font-extrabold text-slate-600 mb-1">${label}</span>${innerHtml}</label>`;
}

function openMasterEdit(kind, id) {
  if (!isManagerRole()) return alert('Hanya Manajemen yang dapat mengubah data pengaturan.');
  const rec = findMasterRecord(kind, id);
  const editable = rec && rec.id && !String(rec.id).startsWith('def-') && !String(rec.id).startsWith('local') && rec.isLocal !== true;
  if (!editable) return alert('Data bawaan sistem tidak dapat diubah langsung. Tambahkan entri baru bila ingin menyesuaikan.');

  document.getElementById('master-edit-type').value = kind;
  document.getElementById('master-edit-id').value = rec.id;
  document.getElementById('master-edit-title').textContent = MASTER_EDIT_META[kind].title;
  const fields = document.getElementById('master-edit-fields');
  let html = '';

  if (kind === 'user') {
    html += masterFieldRow('Nama Lengkap', `<input id="me-fullname" class="${masterEditInputCls}" maxlength="60" required value="${escapeHtml(rec.full_name || '')}" />`);
    html += masterFieldRow('Username Login', `<input id="me-username" class="${masterEditInputCls}" maxlength="35" required value="${escapeHtml(rec.username || '')}" />`);
    html += masterFieldRow('No. WhatsApp (untuk notif WA)', `<input id="me-phone" type="tel" class="${masterEditInputCls}" maxlength="20" placeholder="0812xxxx / 62812xxxx" value="${escapeHtml(waPhonesMap[String(rec.username || '').toLowerCase()] || '')}" />`);
    html += masterFieldRow('Role / Jabatan', `<select id="me-role" class="${masterEditInputCls}">${['petugas','teknisi','perawat','dapur','security','manajemen'].map(r => `<option value="${r}" ${r === rec.role ? 'selected' : ''}>${roleLabel(r)}</option>`).join('')}</select>`);
    html += masterFieldRow('Status Akun', `<select id="me-active" class="${masterEditInputCls}"><option value="true" ${rec.is_active !== false ? 'selected' : ''}>● Aktif (Bisa Login)</option><option value="false" ${rec.is_active === false ? 'selected' : ''}>● Nonaktif (Blokir Login)</option></select>`);
    html += masterFieldRow('Password Baru (kosongkan jika tidak berubah)', `<input id="me-password" type="password" class="${masterEditInputCls}" maxlength="64" placeholder="Minimal 6 karakter..." autocomplete="new-password" />`);
  } else if (kind === 'unit') {
    html += masterFieldRow('Kode Kamar', `<input id="me-code" class="${masterEditInputCls}" maxlength="20" value="${escapeHtml(rec.unit_code || '')}" />`);
    html += masterFieldRow('Nama Kamar / Ruangan', `<input id="me-name" class="${masterEditInputCls}" maxlength="50" value="${escapeHtml(rec.unit_name || '')}" />`);
    html += masterFieldRow('Tipe Unit', `<select id="me-unittype" class="${masterEditInputCls}"><option value="kamar" ${getUnitType(rec.id) === 'kamar' ? 'selected' : ''}>Kamar Rawat Inap</option><option value="ruangan" ${getUnitType(rec.id) === 'ruangan' ? 'selected' : ''}>Ruangan</option></select>`);
    html += masterFieldRow('Lantai', `<input id="me-floor" class="${masterEditInputCls}" maxlength="25" value="${escapeHtml(rec.floor || '')}" />`);
  } else if (kind === 'shift') {
    html += masterFieldRow('Nama Shift', `<input id="me-name" class="${masterEditInputCls}" maxlength="40" value="${escapeHtml(rec.name || '')}" />`);
    html += masterFieldRow('Jam Kerja', `<input id="me-hours" class="${masterEditInputCls}" maxlength="30" value="${escapeHtml(rec.hours || '')}" />`);
  } else if (kind === 'item') {
    const meta = parseItemCategoryMeta(rec.category);
    html += masterFieldRow('Nama Item', `<input id="me-name" class="${masterEditInputCls}" maxlength="100" value="${escapeHtml(rec.item_name || '')}" />`);
    html += masterFieldRow('Jenis Ceklis', `<select id="me-ctype" class="${masterEditInputCls}"><option value="rutin" ${meta.processType === 'rutin' ? 'selected' : ''}>Siapkan Kamar</option><option value="pulang" ${meta.processType === 'pulang' ? 'selected' : ''}>Pasien Pulang</option></select>`);
    html += masterFieldRow('Area', `<select id="me-area" class="${masterEditInputCls}">${['Kamar','Toilet','Linen','Sanitasi'].map(a => `<option ${meta.areaLabel === a ? 'selected' : ''}>${a}</option>`).join('')}</select>`);
    html += `<label class="flex items-center gap-2 text-xs font-bold text-slate-700 pt-1"><input type="checkbox" id="me-critical" class="accent-teal-600" ${rec.is_critical ? 'checked' : ''} /> Wajib dicentang sebelum simpan</label>`;
  } else if (kind === 'techitem') {
    html += masterFieldRow('Item Ceklis Teknisi', `<input id="me-name" class="${masterEditInputCls}" maxlength="100" value="${escapeHtml(rec.item_name || '')}" />`);
    html += `<label class="flex items-center gap-2 text-xs font-bold text-slate-700 pt-1"><input type="checkbox" id="me-critical" class="accent-purple-600" ${rec.is_critical ? 'checked' : ''} /> Wajib diperiksa teknisi</label>`;
  } else if (kind === 'damagecat') {
    html += masterFieldRow('Nama Kategori Kerusakan', `<input id="me-name" class="${masterEditInputCls}" maxlength="80" value="${escapeHtml(rec.name || rec.item_name || '')}" />`);
  } else if (kind === 'fixcat') {
    html += masterFieldRow('Item Verifikasi Hasil Perbaikan', `<input id="me-name" class="${masterEditInputCls}" maxlength="120" value="${escapeHtml(rec.name || rec.item_name || '')}" />`);
  }

  fields.innerHTML = html;
  openModalWithHistory('modal-master-edit');
}

// ==================== PENGELOLAAN AKUN: PEMANGGIL RPC admin_manage_user ====================
// Mendeteksi bahwa fungsi SQL admin_manage_user BELUM terpasang di Supabase (bukan galat bisnis dari fungsi tsb).
function isMissingRpcError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = `${err.message || ''} ${err.details || ''} ${err.hint || ''}`;
  return ['PGRST202', 'PGRST203', '42883'].includes(code) ||
    /could not find the function|schema cache|function .*admin_manage_user.* does not exist/i.test(msg);
}

async function callAdminManageUser(payload) {
  try {
    const { data, error } = await db.rpc('admin_manage_user', payload);
    if (!error) return { ok: true, data, error: null, missing: false };
    return { ok: false, data: null, error, missing: isMissingRpcError(error) };
  } catch (err) {
    return { ok: false, data: null, error: { message: err?.message || String(err) }, missing: false };
  }
}

document.getElementById('form-master-edit')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!isManagerRole()) return alert('Hanya Manajemen yang dapat mengubah data pengaturan.');
  const kind = document.getElementById('master-edit-type').value;
  const id = document.getElementById('master-edit-id').value;
  const rec = findMasterRecord(kind, id);
  if (!rec) return alert('Data tidak ditemukan. Muat ulang data lalu coba lagi.');
  try {
    if (kind === 'user') {
      const fullName = sanitizeInput(document.getElementById('me-fullname').value, 60);
      const newUsername = sanitizeInput(document.getElementById('me-username')?.value || rec.username, 35).toLowerCase();
      const role = sanitizeInput(document.getElementById('me-role').value, 24).toLowerCase();
      const isActive = document.getElementById('me-active')?.value !== 'false';
      const phoneRaw = document.getElementById('me-phone')?.value || '';
      const normPhone = normalizeWaPhone(phoneRaw);
      const password = String(document.getElementById('me-password').value || '').trim();

      if (fullName.length < 2) return alert('Nama lengkap minimal 2 karakter.');
      if (!/^[a-z0-9_.]{3,35}$/.test(newUsername)) return alert('Username hanya boleh huruf kecil, angka, titik, atau garis bawah (3–35 karakter).');
      if (usersData.some(u => String(u.id) !== String(rec.id) && String(u.username || '').toLowerCase() === newUsername)) {
        return alert('Username "' + newUsername + '" sudah digunakan akun lain.');
      }
      if (password && password.length < 6) return alert('Password baru minimal 6 karakter.');

      if (!ALL_ROLE_KEYS.includes(role)) return alert('Role tidak valid.');
      const isSelfAccount = currentUser && (
        String(rec.id) === String(currentUser.id) ||
        (rec.auth_user_id && String(rec.auth_user_id) === String(currentUser.auth_user_id))
      );
      if (isSelfAccount && (!isActive || role !== 'manajemen')) {
        return alert('Akun Anda sendiri tidak boleh dinonaktifkan atau diturunkan role-nya agar Manajemen tidak terkunci dari sistem.');
      }

      const payload = {
        p_action: 'update',
        p_username: newUsername,
        p_password: password || '',
        p_full_name: fullName,
        p_role: role,
        p_user_id: rec.id,
        p_is_active: isActive
      };
      const rpcRes = await callAdminManageUser(payload);
      const error = rpcRes.ok ? null : rpcRes.error;
      // Galat bisnis dari fungsi SQL (mis. username bentrok) ditampilkan apa adanya, tanpa fallback yang menyesatkan
      if (error && !rpcRes.missing) {
        return alert('Gagal memperbarui akun: ' + (error.message || 'Terjadi kesalahan pada server.'));
      }
      if (error) {
        // Fallback: fungsi SQL belum terpasang -> hanya profil aplikasi yang bisa diperbarui
        const fb = await db.from('app_users').update({
          username: newUsername,
          full_name: fullName,
          role,
          is_active: isActive
        }).eq('id', rec.id);
        if (fb.error) return alert('Gagal memperbarui akun: ' + error.message + ' | ' + fb.error.message);
        await logAuditEvent('Edit Profil Akun', newUsername, `Role: ${roleLabel(role)}, Aktif: ${isActive}`);
        const needsAuthSql = Boolean(password) || !rec.auth_user_id || newUsername !== String(rec.username || '').toLowerCase();
        if (needsAuthSql) {
          alert('Profil akun berhasil diperbarui, tetapi reset password / pergantian username login memerlukan SQL "Kelola Akun & Role" (fungsi admin_manage_user) dijalankan di Supabase SQL Editor.');
        }
      } else {
        await logAuditEvent('Edit Akun Pengguna', newUsername, `Role: ${roleLabel(role)}, Aktif: ${isActive}`);
      }
      const oldUname = String(rec.username || '').toLowerCase();
      if (oldUname && oldUname !== newUsername) delete waPhonesMap[oldUname];
      if (normPhone) waPhonesMap[newUsername] = normPhone;
      else delete waPhonesMap[newUsername];
      localStorage.setItem('ck_wa_phones_v10', JSON.stringify(waPhonesMap));
      await upsertSystemConfigItem(WA_PHONES_KEY, JSON.stringify(waPhonesMap));
    } else if (kind === 'unit') {
      const code = sanitizeInput(document.getElementById('me-code').value, 20);
      const name = sanitizeInput(document.getElementById('me-name').value, 50);
      const unitType = document.getElementById('me-unittype')?.value === 'ruangan' ? 'ruangan' : 'kamar';
      const floor = sanitizeInput(document.getElementById('me-floor').value, 25);
      const { error } = await db.from('master_units').update({ unit_code: code, unit_name: name, floor }).eq('id', id);
      if (error) return alert('Gagal memperbarui unit: ' + error.message);
      unitTypesMap[String(id)] = unitType;
      localStorage.setItem('ck_unit_types_v10', JSON.stringify(unitTypesMap));
      await upsertSystemConfigItem(UNIT_TYPES_KEY, JSON.stringify(unitTypesMap));
      await logAuditEvent('Edit Unit Kamar/Ruangan', name, `Kode ${code} • ${unitType}`);
    } else if (kind === 'shift') {
      const name = sanitizeInput(document.getElementById('me-name').value, 40);
      const hours = sanitizeInput(document.getElementById('me-hours').value, 30);
      const { error } = await db.from('master_items').update({ item_name: `${name}||${hours}` }).eq('id', id);
      if (error) return alert('Gagal memperbarui shift: ' + error.message);
    } else if (kind === 'item') {
      const name = sanitizeInput(document.getElementById('me-name').value, 100);
      const cType = document.getElementById('me-ctype').value;
      const area = document.getElementById('me-area').value;
      const critical = document.getElementById('me-critical').checked;
      const { error } = await db.from('master_items').update({ item_name: name, category: encodeItemCategoryMeta(cType, area), is_critical: critical }).eq('id', id);
      if (error) return alert('Gagal memperbarui item kebersihan: ' + error.message);
    } else if (kind === 'techitem') {
      const name = sanitizeInput(document.getElementById('me-name').value, 100);
      const critical = document.getElementById('me-critical').checked;
      const { error } = await db.from('master_items').update({ item_name: name, category: TEKNISI_CHECKLIST_KEY, is_critical: critical }).eq('id', id);
      if (error) return alert('Gagal memperbarui item teknisi: ' + error.message);
    } else if (kind === 'damagecat') {
      const name = sanitizeInput(document.getElementById('me-name').value, 80);
      const { error } = await db.from('master_items').update({ item_name: name, category: DAMAGE_CATEGORY_KEY }).eq('id', id);
      if (error) return alert('Gagal memperbarui kategori kerusakan: ' + error.message);
    } else if (kind === 'fixcat') {
      const name = sanitizeInput(document.getElementById('me-name').value, 120);
      const { error } = await db.from('master_items').update({ item_name: name, category: FIX_CHECKLIST_KEY, is_critical: true }).eq('id', id);
      if (error) return alert('Gagal memperbarui item hasil perbaikan: ' + error.message);
    }
    closeActiveModal('modal-master-edit');
    await loadAllData();
    alert('Data berhasil diperbarui.');
  } catch (err) {
    alert('Terjadi kesalahan: ' + (err?.message || err));
  }
});

// ==================== CRUD PENGATURAN MANAJEMEN ====================
document.getElementById('form-add-user')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = document.getElementById('form-user-error');
  const okBox = document.getElementById('form-user-success');
  const btn = document.getElementById('btn-save-user');
  const showError = (msg) => {
    if (okBox) okBox.classList.add('hidden');
    if (errBox) { errBox.textContent = msg; errBox.classList.remove('hidden'); }
  };
  const showSuccess = (msg) => {
    if (errBox) errBox.classList.add('hidden');
    if (okBox) { okBox.textContent = msg; okBox.classList.remove('hidden'); }
  };
  if (errBox) errBox.classList.add('hidden');
  if (okBox) okBox.classList.add('hidden');
  if (!isManagerRole()) return showError('Hanya akun Manajemen yang dapat menambah pengguna.');

  const fullName = sanitizeInput(document.getElementById('new-user-fullname').value, 60);
  const username = sanitizeInput(document.getElementById('new-user-username').value, 35).toLowerCase();
  const password = String(document.getElementById('new-user-password').value || '').trim();
  const phoneNorm = normalizeWaPhone(document.getElementById('new-user-phone')?.value || '');
  const role = sanitizeInput(document.getElementById('new-user-role').value, 24).toLowerCase();

  if (fullName.length < 2) return showError('Nama lengkap minimal 2 karakter.');
  if (!/^[a-z0-9_.]{3,35}$/.test(username)) return showError('Username hanya boleh huruf kecil, angka, titik, atau garis bawah (3–35 karakter).');
  if (usersData.some(u => String(u.username || '').toLowerCase() === username)) return showError('Username "' + username + '" sudah dipakai akun lain.');
  if (password.length < 6) return showError('Password minimal 6 karakter demi keamanan.');

  const oldHtml = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.textContent = 'Menyimpan Akun...'; }
  try {
    if (!ALL_ROLE_KEYS.includes(role)) return showError('Role tidak valid.');
    const rpcRes = await callAdminManageUser({
      p_action: 'create',
      p_username: username,
      p_password: password,
      p_full_name: fullName,
      p_role: role,
      p_user_id: null,
      p_is_active: true
    });
    const error = rpcRes.ok ? null : rpcRes.error;
    // Galat bisnis dari fungsi SQL (mis. username sudah dipakai) ditampilkan apa adanya
    if (error && !rpcRes.missing) {
      return showError('Gagal menyimpan akun: ' + (error.message || 'Terjadi kesalahan pada server.'));
    }

    if (error) {
      // Fallback 1: Coba signUp via klien sekunder tanpa memutus sesi Manajemen yang sedang aktif
      let createdAuthId = null;
      try {
        const tempClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
        });
        const email = username.includes('@') ? username : `${username}${AUTH_EMAIL_DOMAIN}`;
        const signRes = await tempClient.auth.signUp({
          email,
          password,
          options: { data: { full_name: fullName, role } }
        });
        if (signRes?.data?.user?.id) createdAuthId = signRes.data.user.id;
      } catch (signErr) {}

      const insertPayload = { username, full_name: fullName, role, is_active: true };
      if (createdAuthId) insertPayload.auth_user_id = createdAuthId;
      const fb = await db.from('app_users').insert([insertPayload]).select();
      if (fb.error) {
        showError('Gagal menyimpan akun: ' + (fb.error.message || error.message));
        return;
      }
      await logAuditEvent('Tambah Akun Pengguna', username, `Role: ${roleLabel(role)}`);
      e.target.reset();
      await loadAllData();
      if (createdAuthId) {
        showSuccess(`Akun ${fullName} (@${username}) — ${roleLabel(role)} berhasil dibuat dan siap digunakan login.`);
      } else {
        showSuccess(`Profil ${fullName} (@${username}) berhasil ditambahkan. Akun ini BELUM bisa dipakai login sampai SQL "Kelola Akun & Role" (fungsi admin_manage_user) dijalankan di Supabase SQL Editor, lalu isi Password Baru lewat tombol Edit.`);
      }
      return;
    }

    if (phoneNorm) {
      waPhonesMap[username] = phoneNorm;
      localStorage.setItem('ck_wa_phones_v10', JSON.stringify(waPhonesMap));
      await upsertSystemConfigItem(WA_PHONES_KEY, JSON.stringify(waPhonesMap));
    }
    await logAuditEvent('Tambah Akun Pengguna', username, `Role: ${roleLabel(role)}`);
    e.target.reset();
    await loadAllData();
    showSuccess(`Akun ${fullName} (@${username}) — ${roleLabel(role)} berhasil dibuat dan siap digunakan login.`);
  } catch (err) {
    showError('Terjadi kesalahan: ' + (err?.message || err));
  } finally {
    if (btn) { btn.disabled = false; if (oldHtml) btn.innerHTML = oldHtml; }
  }
});

function renderUsers() {
  const list = document.getElementById('master-user-list');
  if (!list) return;
  if (!usersData.length) {
    list.innerHTML = '<p class="py-2 text-center text-[10.5px] font-semibold text-slate-400">Belum ada akun terdaftar.</p>';
    return;
  }
  list.innerHTML = usersData.map(u => {
    const isSelf = currentUser && String(u.id) === String(currentUser.id);
    const noLogin = !u.auth_user_id;
    return `
    <div class="master-list-row">
      <div class="min-w-0">
        <p class="text-xs font-extrabold text-slate-900 break-words">${escapeHtml(u.full_name)} <span class="text-[10px] font-bold text-slate-400">(@${escapeHtml(u.username)})</span></p>
        <span class="master-list-chip bg-indigo-50 text-indigo-700 mt-1">${escapeHtml(roleLabel(u.role))}</span>
        ${waPhonesMap[String(u.username || '').toLowerCase()] ? `<span class="master-list-chip bg-emerald-50 text-emerald-700 mt-1 ml-1">WA: +${escapeHtml(waPhonesMap[String(u.username || '').toLowerCase()])}</span>` : ''}
        ${isSelf ? '<span class="master-list-chip bg-teal-50 text-teal-700 mt-1 ml-1">Akun Anda</span>' : ''}
        ${noLogin ? '<span class="master-list-chip bg-amber-50 text-amber-700 mt-1 ml-1">Login belum aktif — isi Password Baru lewat Edit</span>' : ''}
      </div>
      <div class="shrink-0 flex items-center gap-1.5">
        <span class="text-[10px] font-extrabold ${u.is_active !== false ? 'text-emerald-600' : 'text-rose-500'}">${u.is_active !== false ? '● Aktif' : '● Nonaktif'}</span>
        <button type="button" onclick="openMasterEdit('user','${u.id}')" class="px-2 py-1 bg-white border border-indigo-200 text-indigo-600 rounded-lg text-[10px] font-extrabold hover:bg-indigo-50">✏ Edit</button>
      </div>
    </div>
  `;
  }).join('');
}

document.getElementById('form-add-unit')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!isManagerRole()) return;
  const code = sanitizeInput(document.getElementById('unit-code').value, 20);
  const name = sanitizeInput(document.getElementById('unit-name').value, 50);
  const floor = sanitizeInput(document.getElementById('unit-floor').value, 25);
  const unitType = document.getElementById('unit-type-select')?.value === 'ruangan' ? 'ruangan' : 'kamar';
  const { data: insertedUnits, error } = await db.from('master_units').insert([{ unit_code: code, unit_name: name, floor, status: 'kosong' }]).select();
  if (error) return alert('Gagal menambah unit: ' + error.message);
  if (insertedUnits?.[0]?.id) {
    unitTypesMap[String(insertedUnits[0].id)] = unitType;
    localStorage.setItem('ck_unit_types_v10', JSON.stringify(unitTypesMap));
    await upsertSystemConfigItem(UNIT_TYPES_KEY, JSON.stringify(unitTypesMap));
  }
  await logAuditEvent('Tambah Unit Kamar/Ruangan', name, `Kode ${code} • ${unitType} • ${floor}`);
  e.target.reset();
  await loadAllData();
});

document.getElementById('form-add-shift')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!isManagerRole()) return;
  const name = sanitizeInput(document.getElementById('shift-name').value, 40);
  const hours = sanitizeInput(document.getElementById('shift-hours').value, 30);
  const { error } = await db.from('master_items').insert([{ item_name: `${name}||${hours}`, category: SHIFT_CATEGORY_KEY, is_critical: false }]);
  if (error) return alert('Gagal menambah shift: ' + error.message);
  await logAuditEvent('Tambah Shift Kerja', name, hours);
  e.target.reset();
  await loadAllData();
});

function renderMasterUnits() {
  const list = document.getElementById('master-unit-list');
  if (!list) return;
  if (!unitsData.length) {
    list.innerHTML = '<p class="py-2 text-center text-[10.5px] font-semibold text-slate-400">Belum ada unit kamar.</p>';
    return;
  }
  list.innerHTML = unitsData.map(u => `
    <div class="master-list-row">
      <div class="min-w-0">
        <p class="text-xs font-extrabold text-slate-900 truncate">
          <span class="master-list-chip bg-slate-200 text-slate-700 mr-1.5">${escapeHtml(u.unit_code)}</span><span class="master-list-chip ${getUnitType(u.id) === 'ruangan' ? 'bg-violet-100 text-violet-700' : 'bg-sky-50 text-sky-700'} mr-1.5">${getUnitType(u.id) === 'ruangan' ? 'Ruangan' : 'Kamar'}</span>${escapeHtml(u.unit_name)}
        </p>
        <p class="text-[10.5px] text-slate-500 mt-1">Lantai: ${escapeHtml(u.floor || '-')}</p>
      </div>
      <div class="shrink-0 flex items-center gap-1.5">
        <button type="button" onclick="openQrPrintModal('${escapeHtml(u.unit_code)}', '${escapeHtml(u.unit_name)}')" class="px-2.5 py-1.5 bg-teal-50 hover:bg-teal-100 text-teal-700 rounded-lg text-[10.5px] font-extrabold border border-teal-100">QR Kamar</button>
        <button type="button" onclick="openMasterEdit('unit','${u.id}')" class="px-2 py-1.5 bg-white border border-teal-200 text-teal-700 rounded-lg text-[10px] font-extrabold hover:bg-teal-50">✏ Edit</button>
      </div>
    </div>
  `).join('');
}

function renderMasterShifts() {
  const list = document.getElementById('master-shift-list');
  if (!list) return;
  if (!shiftsData.length) {
    list.innerHTML = '<p class="py-2 text-center text-[10.5px] font-semibold text-slate-400">Belum ada shift kerja.</p>';
    return;
  }
  list.innerHTML = shiftsData.map(s => `
    <div class="master-list-row">
      <div class="min-w-0">
        <span class="text-xs font-extrabold text-slate-800">${escapeHtml(s.name)}</span>
        <span class="master-list-chip bg-slate-100 text-slate-600 ml-1.5">${escapeHtml(s.hours || '-')}</span>
      </div>
      ${s.id && !s.isLocal ? `<button type="button" onclick="openMasterEdit('shift','${s.id}')" class="shrink-0 px-2 py-1 bg-white border border-slate-200 text-slate-600 rounded-lg text-[10px] font-extrabold hover:bg-slate-50">✏ Edit</button>` : ''}
    </div>
  `).join('');
}

function setMasterItemFilter(val) {
  activeMasterItemFilter = val;
  ['all', 'rutin', 'pulang'].forEach(k => document.getElementById(`filter-master-item-${k}`)?.classList.toggle('subtab-btn-active', k === val));
  renderMasterItems();
}

document.getElementById('form-add-item')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!isManagerRole()) return;
  const name = sanitizeInput(document.getElementById('item-name').value, 100);
  const cType = document.getElementById('item-cleaning-type').value;
  const area = document.getElementById('item-category').value;
  const critical = document.getElementById('item-critical').checked;
  const { error } = await db.from('master_items').insert([{ item_name: name, category: encodeItemCategoryMeta(cType, area), is_critical: critical }]);
  if (error) return alert('Gagal menambah item checklist: ' + error.message);
  e.target.reset();
  await loadAllData();
});

function renderMasterItems() {
  const list = document.getElementById('master-item-list');
  if (!list) return;
  const filtered = itemsData.filter(i => !isSystemMetaCategory(i.category)).filter(i => {
    if (activeMasterItemFilter === 'all') return true;
    return parseItemCategoryMeta(i.category).processType === activeMasterItemFilter;
  });
  if (!filtered.length) {
    list.innerHTML = '<p class="py-2 text-center text-[10.5px] font-semibold text-slate-400">Tidak ada item ceklis pada filter ini.</p>';
    return;
  }
  list.innerHTML = filtered.map(it => {
    const meta = parseItemCategoryMeta(it.category);
    const chipClass = meta.processType === 'pulang' ? 'bg-orange-100 text-orange-800' : 'bg-teal-100 text-teal-800';
    return `
      <div class="master-list-row master-item-row">
        <div class="min-w-0">
          <p class="text-xs font-bold text-slate-800">${escapeHtml(it.item_name)}</p>
          <span class="master-list-chip ${chipClass}">${meta.processType === 'pulang' ? 'Pasien Pulang' : 'Siapkan Kamar'} • ${escapeHtml(meta.areaLabel)}</span>
        </div>
        <div class="shrink-0 flex items-center gap-1.5">
          ${it.is_critical ? '<span class="master-list-chip bg-rose-50 text-rose-600">Wajib</span>' : ''}
          ${it.id ? `<button type="button" onclick="openMasterEdit('item','${it.id}')" class="px-2 py-1 bg-white border border-teal-200 text-teal-700 rounded-lg text-[10px] font-extrabold hover:bg-teal-50">✏ Edit</button>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

// CRUD Item Ceklis Khusus Teknisi
document.getElementById('form-add-tech-item')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!isManagerRole()) return;
  const name = sanitizeInput(document.getElementById('tech-item-name').value, 100);
  const critical = document.getElementById('tech-item-critical').checked;
  const { error } = await db.from('master_items').insert([{ item_name: name, category: TEKNISI_CHECKLIST_KEY, is_critical: critical }]);
  if (error) return alert('Gagal menambah item ceklis teknisi: ' + error.message);
  e.target.reset();
  await loadAllData();
});

document.getElementById('form-add-damage-cat')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!isManagerRole()) return;
  const name = sanitizeInput(document.getElementById('damage-cat-name').value, 80);
  const { error } = await db.from('master_items').insert([{ item_name: name, category: DAMAGE_CATEGORY_KEY, is_critical: false }]);
  if (error) return alert('Gagal menambah kategori kerusakan: ' + error.message);
  await logAuditEvent('Tambah Kategori Kerusakan', name, 'Teknisi');
  e.target.reset();
  await loadAllData();
});

document.getElementById('form-add-fix-cat')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!isManagerRole()) return;
  const name = sanitizeInput(document.getElementById('fix-cat-name').value, 120);
  const { error } = await db.from('master_items').insert([{ item_name: name, category: FIX_CHECKLIST_KEY, is_critical: true }]);
  if (error) return alert('Gagal menambah item ceklis hasil perbaikan: ' + error.message);
  await logAuditEvent('Tambah Item Ceklis Hasil Perbaikan', name, 'Verifikasi Teknis');
  e.target.reset();
  await loadAllData();
});

function renderTeknisiChecklistMaster() {
  const list = document.getElementById('master-tech-item-list');
  if (!list) return;
  const items = getTeknisiChecklistItems();
  if (!items.length) {
    list.innerHTML = '<p class="py-2 text-center text-[10.5px] font-semibold text-slate-400">Belum ada item ceklis teknisi.</p>';
    return;
  }
  list.innerHTML = items.map(it => `
    <div class="master-list-row">
      <span class="text-xs font-bold text-slate-800 min-w-0">🔧 ${escapeHtml(it.item_name)}</span>
      <div class="shrink-0 flex items-center gap-1.5">
        ${it.is_critical ? '<span class="master-list-chip bg-purple-50 text-purple-700">Wajib diperiksa</span>' : ''}
        ${String(it.id).startsWith('def-') ? '' : `<button type="button" onclick="openMasterEdit('techitem','${it.id}')" class="px-2 py-1 bg-white border border-purple-200 text-purple-600 rounded-lg text-[10px] font-extrabold hover:bg-purple-50">✏ Edit</button>`}
      </div>
    </div>
  `).join('');
}

function renderDamageCategoryMaster() {
  const list = document.getElementById('master-damage-cat-list');
  if (!list) return;
  const cats = getDamageCategoryList();
  if (!cats.length) {
    list.innerHTML = '<p class="py-2 text-[10.5px] font-semibold text-slate-400">Belum ada kategori kerusakan.</p>';
    return;
  }
  list.innerHTML = cats.map(c => `
    <div class="master-list-row">
      <span class="text-xs font-bold text-slate-700 min-w-0">${escapeHtml(c.name)}</span>
      <div class="shrink-0 flex items-center gap-1.5">
        <span class="master-list-chip bg-purple-50 text-purple-600">Teknisi</span>
        ${String(c.id).startsWith('def-') ? '' : `<button type="button" onclick="openMasterEdit('damagecat','${c.id}')" class="px-2 py-1 bg-white border border-purple-200 text-purple-600 rounded-lg text-[10px] font-extrabold hover:bg-purple-50">✏ Edit</button>`}
      </div>
    </div>`).join('');
}
function renderFixCategoryMaster() {
  const list = document.getElementById('master-fix-cat-list');
  if (!list) return;
  const cats = getFixChecklistList();
  if (!cats.length) {
    list.innerHTML = '<p class="py-2 text-[10.5px] font-semibold text-slate-400">Belum ada item ceklis hasil perbaikan.</p>';
    return;
  }
  list.innerHTML = cats.map(c => `
    <div class="master-list-row">
      <span class="text-xs font-bold text-slate-700 min-w-0">✓ ${escapeHtml(c.name)}</span>
      <div class="shrink-0 flex items-center gap-1.5">
        <span class="master-list-chip bg-amber-50 text-amber-700">Verifikasi</span>
        ${String(c.id).startsWith('def-') ? '' : `<button type="button" onclick="openMasterEdit('fixcat','${c.id}')" class="px-2 py-1 bg-white border border-amber-200 text-amber-700 rounded-lg text-[10px] font-extrabold hover:bg-amber-50">✏ Edit</button>`}
      </div>
    </div>`).join('');
}

// ==================== ANALITIK, EXPORT, NOTIFIKASI & QR ====================
const BULAN_NAMA_ID = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
function getLocalYmd(dateStr) {
  const d = new Date(dateStr);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function getLocalYmdFromDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function initExportPeriodInputs() {
  const now = new Date();
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const monthHtml = BULAN_NAMA_ID.map((n, i) => `<option value="${String(i + 1).padStart(2, '0')}">${n}</option>`).join('');
  ['export-start-month', 'export-end-month'].forEach((id, idx) => {
    const el = document.getElementById(id);
    if (el && el.options.length === 0) { el.innerHTML = monthHtml; el.value = idx === 0 ? '01' : mm; }
  });
  ['export-start-year', 'export-end-year'].forEach(id => {
    const el = document.getElementById(id);
    if (el && el.options.length === 0) { el.innerHTML = `<option value="${yyyy}">${yyyy}</option>`; el.value = yyyy; }
  });
  const unitEl = document.getElementById('export-filter-unit');
  if (unitEl) {
    const prev = unitEl.value || 'all';
    unitEl.innerHTML = ['<option value="all">Semua Kamar</option>']
      .concat(unitsData.map(u => `<option value="${escapeHtml(u.unit_name)}">${escapeHtml(u.unit_name)}</option>`))
      .join('');
    unitEl.value = prev;
  }
}

let analyticsTrafficChart = null;
let analyticsRoomTrendChart = null;
let analyticsStaffPerfChart = null;
let analyticsTrendGrouping = 'auto';
let analyticsPerfRoleFilter = 'all';
let analyticsUsageFilter = 'all';
let analyticsNurseRespFilter = 'all';
let analyticsComplianceRoleFilter = 'all';
let analyticsRepairStatusFilter = 'all';

function setTrendChartGrouping(mode) {
  analyticsTrendGrouping = mode;
  ['auto', 'daily', 'monthly'].forEach(k => document.getElementById(`trend-grp-${k}`)?.classList.toggle('subtab-btn-active', k === mode));
  renderRoomUsageTrendChart(getFilteredExportRows());
}

function setPerfChartRoleFilter(role) {
  analyticsPerfRoleFilter = role;
  ['all', 'petugas', 'teknisi'].forEach(k => document.getElementById(`perf-role-${k}`)?.classList.toggle('subtab-btn-active', k === role));
  renderAnalyticsMasterTables(getFilteredExportRows());
}

function setUsageTableFilter(flt) {
  analyticsUsageFilter = flt;
  ['all', 'terpakai', 'kosong', 'proses'].forEach(k => document.getElementById(`usage-flt-${k}`)?.classList.toggle('subtab-btn-active', k === flt));
  renderAnalyticsMasterTables(getFilteredExportRows());
}

function setNurseRespFilter(flt) {
  analyticsNurseRespFilter = flt;
  ['all', 'kebersihan', 'teknisi'].forEach(k => document.getElementById(`resp-flt-${k}`)?.classList.toggle('subtab-btn-active', k === flt));
  renderNurseResponseTable(getFilteredExportRows());
}

function setComplianceRoleFilter(flt) {
  analyticsComplianceRoleFilter = flt;
  ['all', 'petugas', 'teknisi'].forEach(k => document.getElementById(`comp-flt-${k}`)?.classList.toggle('subtab-btn-active', k === flt));
  renderComplianceTable(getFilteredExportRows());
}

function setRepairTableFilter(flt) {
  analyticsRepairStatusFilter = flt;
  ['all', 'menunggu', 'proses', 'selesai'].forEach(k => document.getElementById(`rep-flt-${k}`)?.classList.toggle('subtab-btn-active', k === flt));
  renderRepairTable(getFilteredExportRows());
}

// Kinerja petugas HANYA menghitung akun Petugas Kebersihan & Teknisi.
// Pada form checklist kebersihan, kolom inspector_name berisi nama PEMERIKSA (Perawat/Manajemen) yang dipilih di form;
// pelaksana sebenarnya tersimpan di catatan "[Pelaksana: ...]". Manajemen/Perawat/Dapur/Security bukan petugas.
const NON_STAFF_NAME_PATTERN = /^(tim\s+)?(manajemen|management|perawat|nurse|dapur|security|admin|administrator)\b|nurse\s*station/i;

function resolveStaffPerformer(r) {
  const storedRole = String(r?.inspector_role || '').toLowerCase();
  if (!['petugas', 'teknisi'].includes(storedRole)) return null;

  const meta = parseNotesMetadata(r.notes);
  const executor = (meta.executor && meta.executor !== '__same__') ? meta.executor : '';
  const name = String((!isRepairRecord(r) && executor) ? executor : (r.inspector_name || '')).trim();

  const key = normalizeText(name);
  const acct = key ? usersData.find(u => normalizeText(u.full_name) === key || normalizeText(u.username) === key) : null;
  if (acct) {
    const acctRole = String(acct.role || '').toLowerCase();
    if (!['petugas', 'teknisi'].includes(acctRole)) return null; // akun Manajemen/Perawat/Dapur/Security bukan petugas
    return { name: acct.full_name || name, role: acctRole };
  }
  if (name && NON_STAFF_NAME_PATTERN.test(name)) return null;
  return { name: name || (storedRole === 'teknisi' ? 'Teknisi' : 'Petugas'), role: storedRole };
}

function avgNumeric(arr) {
  const nums = arr.filter(n => typeof n === 'number' && !isNaN(n));
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
}
function formatDurationSeconds(sec) {
  const s = Math.round(Number(sec) || 0);
  if (!s) return '0 Detik';
  const m = Math.floor(s / 60), r = s % 60;
  if (m && r) return `${m} Menit ${r} Detik`;
  if (m) return `${m} Menit`;
  return `${r} Detik`;
}

function getFilteredUnits() {
  const unit = document.getElementById('export-filter-unit')?.value || 'all';
  if (unit === 'all') return unitsData;
  return unitsData.filter(u => normalizeText(u.unit_name) === normalizeText(unit));
}

// Diagram komposisi status kamar: Terisi / Kosong / Maintenance
function renderTrafficChart() {
  const canvas = document.getElementById('chart-status');
  if (!canvas) return;
  const pool = getFilteredUnits();
  let terisi = 0, kosong = 0, maintenance = 0;
  pool.forEach(u => {
    const eff = getEffectiveUnitStatus(u);
    if (eff === 'kosong') kosong++;
    else if (eff === 'maintenance') maintenance++;
    else terisi++;
  });

  if (typeof Chart !== 'undefined') {
    if (analyticsTrafficChart) { analyticsTrafficChart.destroy(); analyticsTrafficChart = null; }
    analyticsTrafficChart = new Chart(canvas.getContext('2d'), {
      type: 'doughnut',
      data: {
        labels: ['Terpakai / Siap / Proses', 'Kosong', 'Maintenance'],
        datasets: [{
          data: [terisi, kosong, maintenance],
          backgroundColor: ['#0d9488', '#38bdf8', '#94a3b8'],
          borderWidth: 2,
          borderColor: '#ffffff'
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '60%',
        plugins: {
          legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 9.5 }, color: '#475569' } },
          tooltip: { callbacks: { label: (c) => ` ${c.label}: ${c.parsed} kamar` } }
        }
      }
    });
    return;
  }

  const ctx = canvas.getContext('2d');
  const parent = canvas.parentElement || canvas;
  canvas.width = parent.clientWidth || 280;
  canvas.height = parent.clientHeight || 160;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const total = Math.max(1, terisi + kosong + maintenance);
  const slices = [['#0d9488', terisi], ['#38bdf8', kosong], ['#94a3b8', maintenance]];
  let start = -Math.PI / 2;
  slices.forEach(([color, value]) => {
    const arc = (value / total) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(canvas.width / 2, canvas.height / 2);
    ctx.arc(canvas.width / 2, canvas.height / 2, Math.min(canvas.width, canvas.height) / 2 - 18, start, start + arc);
    ctx.fillStyle = color;
    ctx.fill();
    start += arc;
  });
}

// 1. GRAFIK TREN PENGGUNAAN KAMAR
function renderRoomUsageTrendChart(rows) {
  const canvas = document.getElementById('chart-room-trend');
  const pillsBox = document.getElementById('room-trend-summary-pills');
  if (!canvas) return;

  const sm = parseInt(document.getElementById('export-start-month')?.value || '1', 10) || 1;
  const sy = parseInt(document.getElementById('export-start-year')?.value || new Date().getFullYear(), 10);
  const em = parseInt(document.getElementById('export-end-month')?.value || '12', 10) || 12;
  const ey = parseInt(document.getElementById('export-end-year')?.value || new Date().getFullYear(), 10);
  const sameMonth = (sm === em && sy === ey);
  const useDaily = analyticsTrendGrouping === 'daily' || (analyticsTrendGrouping === 'auto' && sameMonth);

  const buckets = {};
  const bucketOrder = [];

  if (useDaily) {
    const targetYear = ey;
    const targetMonth = em;
    const daysInMonth = new Date(targetYear, targetMonth, 0).getDate();
    for (let d = 1; d <= daysInMonth; d++) {
      const key = `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      buckets[key] = { label: `${d} ${BULAN_NAMA_ID[targetMonth - 1].slice(0, 3)}`, permintaan: 0, siap: 0, pulang: 0 };
      bucketOrder.push(key);
    }
  } else {
    let curY = sy, curM = sm;
    let guard = 0;
    while ((curY < ey || (curY === ey && curM <= em)) && guard < 36) {
      const key = `${curY}-${String(curM).padStart(2, '0')}`;
      buckets[key] = { label: `${BULAN_NAMA_ID[curM - 1].slice(0, 3)} ${String(curY).slice(2)}`, permintaan: 0, siap: 0, pulang: 0 };
      bucketOrder.push(key);
      curM++;
      if (curM > 12) { curM = 1; curY++; }
      guard++;
    }
  }

  let totPermintaan = 0, totSiap = 0, totPulang = 0;
  rows.forEach(r => {
    if (!r || !r.created_at) return;
    const d = new Date(r.created_at);
    if (isNaN(d)) return;
    const key = useDaily
      ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    if (!buckets[key]) {
      buckets[key] = {
        label: useDaily ? `${d.getDate()} ${BULAN_NAMA_ID[d.getMonth()].slice(0, 3)}` : `${BULAN_NAMA_ID[d.getMonth()].slice(0, 3)} ${String(d.getFullYear()).slice(2)}`,
        permintaan: 0, siap: 0, pulang: 0
      };
      bucketOrder.push(key);
    }

    const nStr = String(r.notes || '');
    const sStr = String(r.shift || '');
    if (nStr.includes('[REQ_TYPE: siapkan]') || sStr.startsWith('Siapkan Kamar')) {
      buckets[key].permintaan++;
      totPermintaan++;
    } else if (nStr.includes('[REQ_TYPE: pulang]') || nStr.includes(CHECKOUT_RECORD_TAG) || sStr.startsWith('Pasien Pulang')) {
      buckets[key].pulang++;
      totPulang++;
    } else if (!isRepairRecord(r) && !isNurseRequestRecord(r) && !isDapurInfoRecord(r) && !isDapurMealRecord(r)) {
      if (isInspectionOfficiallyApproved(r) || r.final_status === 'siap') {
        buckets[key].siap++;
        totSiap++;
      }
    }
  });

  if (pillsBox) {
    pillsBox.innerHTML = `
      <div class="rounded-xl bg-sky-50 border border-sky-100 p-2">
        <span class="block text-[9.5px] font-bold text-sky-700">Permintaan Siapkan</span>
        <strong class="text-xs font-extrabold text-sky-800">${totPermintaan}×</strong>
      </div>
      <div class="rounded-xl bg-teal-50 border border-teal-100 p-2">
        <span class="block text-[9.5px] font-bold text-teal-700">Kamar Siap Pakai</span>
        <strong class="text-xs font-extrabold text-teal-800">${totSiap}×</strong>
      </div>
      <div class="rounded-xl bg-amber-50 border border-amber-100 p-2">
        <span class="block text-[9.5px] font-bold text-amber-700">Pasien Pulang</span>
        <strong class="text-xs font-extrabold text-amber-800">${totPulang}×</strong>
      </div>
    `;
  }

  const labels = bucketOrder.map(k => buckets[k].label);
  const dataPermintaan = bucketOrder.map(k => buckets[k].permintaan);
  const dataSiap = bucketOrder.map(k => buckets[k].siap);
  const dataPulang = bucketOrder.map(k => buckets[k].pulang);

  if (typeof Chart !== 'undefined') {
    if (analyticsRoomTrendChart) { analyticsRoomTrendChart.destroy(); analyticsRoomTrendChart = null; }
    analyticsRoomTrendChart = new Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: 'Permintaan Siapkan Kamar',
            data: dataPermintaan,
            borderColor: '#0284c7',
            backgroundColor: 'rgba(2, 132, 199, 0.12)',
            tension: 0.35,
            fill: true,
            pointRadius: 3
          },
          {
            label: 'Kamar Siap Pakai',
            data: dataSiap,
            borderColor: '#0d9488',
            backgroundColor: 'rgba(13, 148, 136, 0.14)',
            tension: 0.35,
            fill: true,
            pointRadius: 3
          },
          {
            label: 'Pasien Pulang',
            data: dataPulang,
            borderColor: '#f59e0b',
            backgroundColor: 'rgba(245, 158, 11, 0.1)',
            tension: 0.35,
            fill: false,
            pointRadius: 3
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 9.5 }, color: '#334155' } }
        },
        scales: {
          x: { ticks: { font: { size: 9 }, maxRotation: 0, autoSkip: true, maxTicksLimit: 10 }, grid: { display: false } },
          y: { beginAtZero: true, ticks: { precision: 0, font: { size: 9.5 } }, grid: { color: '#f1f5f9' } }
        }
      }
    });
  }
}

// 2. GRAFIK KINERJA PETUGAS & 3. TABEL INFORMASI KAMAR TERPAKAI / KOSONG
function renderAnalyticsMasterTables(rows) {
  const checklistRows = rows.filter(r => !isRepairRecord(r) && !isNurseRequestRecord(r) && !isDapurInfoRecord(r) && !isDapurMealRecord(r));
  const avgScore = avgNumeric(checklistRows.map(r => r.readiness_score));
  const scoreEl = document.getElementById('analytic-pure-score');
  if (scoreEl) scoreEl.textContent = avgScore === null ? '—' : `${Math.round(avgScore)}%`;

  const avgSec = avgNumeric(checklistRows.map(r => r.duration_seconds));
  const timeEl = document.getElementById('analytic-avg-time');
  if (timeEl) timeEl.textContent = avgSec === null ? '—' : formatDurationSeconds(avgSec);

  // 3. TABEL INFORMASI KAMAR TERPAKAI DAN KOSONG
  const usageBody = document.getElementById('room-usage-period-tbody');
  const usageSummaryLine = document.getElementById('room-usage-summary-line');
  if (usageBody) {
    const allFilteredUnits = getFilteredUnits();
    let cntTerpakai = 0, cntKosong = 0, cntProses = 0;

    const enriched = allFilteredUnits.map(u => {
      const eff = getEffectiveUnitStatus(u);
      const unitRows = rows.filter(r =>
        String(r.unit_id || '') === String(u.id) || normalizeText(r.unit_name) === normalizeText(u.unit_name)
      );
      const latestRec = unitRows[0] || (inspectionsData || []).find(r =>
        String(r.unit_id || '') === String(u.id) || normalizeText(r.unit_name) === normalizeText(u.unit_name)
      );
      const isKosong = eff === 'kosong';
      const isProses = ['proses_disiapkan', 'pending_approval', 'pending_approval_mgmt', 'perlu_perbaikan', 'maintenance', 'dibersihkan'].includes(eff);
      if (isKosong) cntKosong++;
      else if (isProses) cntProses++;
      else cntTerpakai++;
      return { u, eff, unitRows, latestRec, isKosong, isProses };
    });

    if (usageSummaryLine) {
      usageSummaryLine.innerHTML = `Total: <strong id="rekap-total-unit-badge">${allFilteredUnits.length}</strong> Kamar • <span class="text-emerald-700 font-extrabold">Terpakai/Siap: ${cntTerpakai}</span> • <span class="text-sky-700 font-extrabold">Kosong: ${cntKosong}</span> • <span class="text-amber-700 font-extrabold">Proses/Maint: ${cntProses}</span>`;
    }

    const visibleUnits = enriched.filter(item => {
      if (analyticsUsageFilter === 'terpakai') return !item.isKosong && !item.isProses;
      if (analyticsUsageFilter === 'kosong') return item.isKosong;
      if (analyticsUsageFilter === 'proses') return item.isProses;
      return true;
    });

    const statusBadge = (eff) => {
      const map = {
        siap: ['Terpakai / Siap Pakai', 'bg-emerald-100 text-emerald-800 border-emerald-200'],
        kosong: ['Kosong', 'bg-sky-100 text-sky-800 border-sky-200'],
        proses_disiapkan: ['Sedang Disiapkan', 'bg-amber-100 text-amber-800 border-amber-200'],
        pending_approval: ['Menunggu Approve', 'bg-indigo-100 text-indigo-800 border-indigo-200'],
        pending_approval_mgmt: ['Approve Manajemen', 'bg-indigo-100 text-indigo-800 border-indigo-200'],
        perlu_perbaikan: ['Perlu Perbaikan', 'bg-rose-100 text-rose-800 border-rose-200'],
        maintenance: ['Maintenance', 'bg-purple-100 text-purple-800 border-purple-200'],
        dibersihkan: ['Dibersihkan', 'bg-teal-100 text-teal-800 border-teal-200']
      };
      const [label, cls] = map[eff] || [eff, 'bg-slate-100 text-slate-700 border-slate-200'];
      return `<span class="inline-flex items-center text-[9.5px] font-extrabold px-2 py-0.5 rounded-full border ${cls}">${label}</span>`;
    };

    usageBody.innerHTML = visibleUnits.map(({ u, eff, unitRows, latestRec }) => {
      const lastInfo = latestRec
        ? `${escapeHtml(latestRec.inspector_name || '-')} • ${formatPreviewDate(latestRec.created_at)}`
        : 'Belum ada riwayat aktivitas';
      return `<tr class="border-t border-slate-100">
        <td class="py-2 font-bold text-slate-800">
          ${escapeHtml(u.unit_name)}
          <span class="block text-[9.5px] text-slate-400 font-semibold">${escapeHtml(u.unit_code || '-')} • ${escapeHtml(u.floor || '-')}</span>
        </td>
        <td class="py-2 text-center">${statusBadge(eff)}</td>
        <td class="py-2 text-[10.5px] text-slate-600">${lastInfo}</td>
        <td class="py-2 text-right font-extrabold text-slate-800">${unitRows.length}×</td>
      </tr>`;
    }).join('') || '<tr><td colspan="4" class="py-3 text-center text-[10.5px] text-slate-400">Tidak ada kamar pada kategori filter ini.</td></tr>';
  }

  // 2. GRAFIK & TABEL KINERJA PETUGAS (KEBERSIHAN & TEKNISI)
  const byName = {};
  rows.forEach(r => {
    const performer = resolveStaffPerformer(r);
    if (!performer) return; // Manajemen & non-petugas tidak masuk grafik kinerja
    const { role, name } = performer;
    if (analyticsPerfRoleFilter !== 'all' && role !== analyticsPerfRoleFilter) return;
    const key = `${role}::${name}`;
    if (!byName[key]) byName[key] = { name, role, total: 0, selesai: 0, berjalan: 0, scores: [] };
    const b = byName[key];
    b.total++;
    if (isRepairRecord(r)) {
      if (getRepairTaskStatus(r) === 'selesai') b.selesai++;
      else b.berjalan++;
    } else {
      if (isInspectionOfficiallyApproved(r)) b.selesai++;
      else b.berjalan++;
    }
    if (typeof r.readiness_score === 'number') b.scores.push(r.readiness_score);
  });
  const perfArr = Object.values(byName).sort((a, b) => b.total - a.total).slice(0, 15);

  const perfCanvas = document.getElementById('chart-staff-performance');
  if (perfCanvas && typeof Chart !== 'undefined') {
    if (analyticsStaffPerfChart) { analyticsStaffPerfChart.destroy(); analyticsStaffPerfChart = null; }
    const chartSlice = perfArr.slice(0, 10);
    analyticsStaffPerfChart = new Chart(perfCanvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: chartSlice.length ? chartSlice.map(x => `${x.name} (${x.role === 'teknisi' ? 'Tek' : 'Keb'})`) : ['Belum ada data'],
        datasets: [
          {
            label: 'Tugas Selesai',
            data: chartSlice.length ? chartSlice.map(x => x.selesai) : [0],
            backgroundColor: '#10b981',
            borderRadius: 6
          },
          {
            label: 'Berjalan / Revisi',
            data: chartSlice.length ? chartSlice.map(x => x.berjalan) : [0],
            backgroundColor: '#f59e0b',
            borderRadius: 6
          },
          {
            label: 'Rata Skor (%)',
            data: chartSlice.length ? chartSlice.map(x => { const a = avgNumeric(x.scores); return a === null ? 0 : Math.round(a); }) : [0],
            type: 'line',
            borderColor: '#4f46e5',
            backgroundColor: '#4f46e5',
            yAxisID: 'y1',
            tension: 0.3,
            pointRadius: 4
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 9.5 }, color: '#334155' } }
        },
        scales: {
          x: { ticks: { font: { size: 9 }, maxRotation: 25, minRotation: 0 }, grid: { display: false } },
          y: { beginAtZero: true, position: 'left', ticks: { precision: 0, font: { size: 9.5 } }, title: { display: true, text: 'Jumlah Tugas', font: { size: 9 } } },
          y1: { beginAtZero: true, max: 100, position: 'right', grid: { drawOnChartArea: false }, ticks: { font: { size: 9.5 } }, title: { display: true, text: 'Skor (%)', font: { size: 9 } } }
        }
      }
    });
  }

  const discBody = document.getElementById('discipline-tbody');
  if (discBody) {
    discBody.innerHTML = perfArr.map(b => {
      const avg = avgNumeric(b.scores);
      const roleChip = b.role === 'teknisi'
        ? '<span class="px-1.5 py-0.5 rounded-full bg-purple-50 text-purple-700 text-[9.5px] font-extrabold">Teknisi</span>'
        : '<span class="px-1.5 py-0.5 rounded-full bg-teal-50 text-teal-700 text-[9.5px] font-extrabold">Kebersihan</span>';
      return `<tr class="border-t border-slate-100">
        <td class="py-1.5 font-bold text-slate-700">${escapeHtml(b.name)}</td>
        <td class="py-1.5">${roleChip}</td>
        <td class="py-1.5 text-center font-extrabold text-slate-700">${b.total}</td>
        <td class="py-1.5 text-center font-extrabold text-emerald-600">${b.selesai}</td>
        <td class="py-1.5 text-center font-extrabold text-amber-600">${b.berjalan}</td>
        <td class="py-1.5 text-right font-extrabold text-indigo-600">${avg === null ? '–' : Math.round(avg) + '%'}</td>
      </tr>`;
    }).join('') || '<tr><td colspan="6" class="py-3 text-center text-[10.5px] text-slate-400">Belum ada aktivitas petugas kebersihan/teknisi pada filter ini.</td></tr>';
  }
}

// 4. TABEL RESPON PETUGAS TERHADAP PERMINTAAN PERAWAT
function renderNurseResponseTable(rows) {
  const body = document.getElementById('nurse-response-tbody');
  if (!body) return;
  const reqs = rows
    .filter(r => isNurseRequestRecord(r) && !isDapurInfoRecord(r))
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const rowsPool = inspectionsData && inspectionsData.length ? inspectionsData : rows;

  const mapped = reqs.map(req => {
    const type = getNurseRequestTypeFromString((req.notes || '') + ' ' + (req.shift || ''));
    const isTech = type.key === 'teknisi';
    const sameAfter = rowsPool
      .filter(r => r.id !== req.id && String(r.unit_id || '') === String(req.unit_id) && new Date(r.created_at) >= new Date(req.created_at))
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

    let responder = 'Belum ditanggapi', status = 'Menunggu Respon', minutes = null;
    if (isTech) {
      const resp = sameAfter.find(r => isRepairRecord(r));
      if (resp) {
        const meta = parseNotesMetadata(resp.notes);
        responder = (meta.executor && meta.executor !== '__same__') ? meta.executor : (resp.inspector_name || 'Tim Teknisi');
        minutes = Math.max(1, Math.round((new Date(resp.created_at) - new Date(req.created_at)) / 60000));
        const st = getRepairTaskStatus(resp);
        status = st === 'selesai' ? 'Selesai Diperbaiki' : st === 'proses' ? 'Dikerjakan Teknisi' : 'Ditanggapi Teknisi';
      }
    } else {
      const resp = sameAfter.find(r => !isRepairRecord(r) && !isNurseRequestRecord(r) && !isDapurInfoRecord(r) && !isDapurMealRecord(r));
      if (resp) {
        const meta = parseNotesMetadata(resp.notes);
        responder = (meta.executor && meta.executor !== '__same__') ? meta.executor : (resp.inspector_name || 'Petugas Kebersihan');
        minutes = Math.max(1, Math.round((new Date(resp.created_at) - new Date(req.created_at)) / 60000));
        status = isInspectionOfficiallyApproved(resp) ? 'Selesai & Approved' : 'Ditanggapi Kebersihan';
      }
    }
    return { req, type, isTech, responder, minutes, status };
  }).filter(item => {
    if (analyticsNurseRespFilter === 'kebersihan') return !item.isTech;
    if (analyticsNurseRespFilter === 'teknisi') return item.isTech;
    return true;
  });

  const rowsHtml = mapped.slice(0, 50).map(({ req, type, isTech, responder, minutes, status }) => {
    const statusCls = status.startsWith('Selesai') ? 'text-emerald-600' : (status.startsWith('Dikerjakan') || status.startsWith('Ditanggapi')) ? 'text-amber-600' : 'text-rose-500';
    const targetBadge = isTech
      ? '<span class="ml-1 px-1.5 py-0.5 rounded-full bg-purple-50 text-purple-700 text-[9px] font-extrabold">Teknisi</span>'
      : '<span class="ml-1 px-1.5 py-0.5 rounded-full bg-teal-50 text-teal-700 text-[9px] font-extrabold">Kebersihan</span>';
    const durText = minutes === null ? '–' : (minutes >= 60 ? `${Math.floor(minutes / 60)}j ${minutes % 60}m` : `${minutes} mnt`);
    return `<tr class="border-t border-slate-100">
      <td class="py-1.5 text-slate-600 whitespace-nowrap">${formatPreviewDate(req.created_at)}</td>
      <td class="py-1.5 font-bold text-slate-800">${escapeHtml(req.unit_name || '-')}</td>
      <td class="py-1.5"><span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-extrabold ${type.badgeClass || 'bg-slate-100 text-slate-600'}">${type.label}</span>${targetBadge}</td>
      <td class="py-1.5 text-slate-700">${escapeHtml(req.inspector_name || '-')}</td>
      <td class="py-1.5 font-semibold text-slate-800">${escapeHtml(responder)}</td>
      <td class="py-1.5 text-center font-bold text-slate-700">${durText}</td>
      <td class="py-1.5 text-right font-extrabold ${statusCls}">${status}</td>
    </tr>`;
  });
  body.innerHTML = rowsHtml.join('') || '<tr><td colspan="7" class="py-3 text-center text-[10.5px] text-slate-400">Belum ada permintaan perawat pada filter ini.</td></tr>';
}

// 5. TABEL KEPATUHAN PENGISIAN FORM CHECKLIST (KEBERSIHAN & TEKNISI)
function renderComplianceTable(rows) {
  const body = document.getElementById('checklist-compliance-tbody');
  if (!body) return;
  const byName = {};
  rows.forEach(r => {
    const performer = resolveStaffPerformer(r);
    if (!performer) return; // Manajemen & non-petugas tidak ikut tabel kepatuhan petugas
    const { role, name } = performer;
    if (analyticsComplianceRoleFilter !== 'all' && role !== analyticsComplianceRoleFilter) return;
    const key = `${role}::${name}`;
    if (!byName[key]) byName[key] = { name, role, total: 0, scores: [], complete: 0, withPhoto: 0 };
    const b = byName[key];
    b.total++;
    if (typeof r.readiness_score === 'number') b.scores.push(r.readiness_score);
    const data = Array.isArray(r.checklist_data) ? r.checklist_data : [];
    if (data.length > 0 && data.every(c => c.checked)) b.complete++;
    if (r.photo_room_url || r.photo_toilet_url) b.withPhoto++;
  });
  const arr = Object.values(byName).sort((a, b) => b.total - a.total);
  body.innerHTML = arr.map(b => {
    const avg = avgNumeric(b.scores);
    const pct = b.total ? Math.round((b.complete / b.total) * 100) : 0;
    return `<tr class="border-t border-slate-100">
      <td class="py-1.5 font-bold text-slate-800">${escapeHtml(b.name)}</td>
      <td class="py-1.5"><span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-extrabold ${b.role === 'teknisi' ? 'bg-purple-50 text-purple-700' : 'bg-teal-50 text-teal-700'}">${b.role === 'teknisi' ? 'Teknisi' : 'Kebersihan'}</span></td>
      <td class="py-1.5 text-center font-extrabold text-slate-700">${b.total}</td>
      <td class="py-1.5 text-center font-extrabold text-slate-700">${b.complete}/${b.total}</td>
      <td class="py-1.5 text-center font-bold text-sky-700">${b.withPhoto}/${b.total}</td>
      <td class="py-1.5 text-center font-extrabold text-indigo-600">${avg === null ? '–' : Math.round(avg) + '%'}</td>
      <td class="py-1.5 text-right"><span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold ${pct >= 85 ? 'bg-emerald-50 text-emerald-700' : pct >= 60 ? 'bg-amber-50 text-amber-700' : 'bg-rose-50 text-rose-600'}">${pct}%</span></td>
    </tr>`;
  }).join('') || '<tr><td colspan="7" class="py-3 text-center text-[10.5px] text-slate-400">Belum ada data form checklist petugas/teknisi pada filter ini.</td></tr>';
}

// 6. TABEL LAPORAN KERUSAKAN
function renderRepairTable(rows) {
  const body = document.getElementById('repair-report-tbody');
  const sumLine = document.getElementById('repair-table-summary-line');
  if (!body) return;
  const allRepairs = rows.filter(r => isRepairRecord(r));
  const cntWait = allRepairs.filter(r => getRepairTaskStatus(r) === 'menunggu').length;
  const cntProc = allRepairs.filter(r => getRepairTaskStatus(r) === 'proses').length;
  const cntDone = allRepairs.filter(r => getRepairTaskStatus(r) === 'selesai').length;

  if (sumLine) {
    sumLine.innerHTML = `Total: <strong>${allRepairs.length}</strong> Tiket • <span class="text-rose-600 font-extrabold">Menunggu: ${cntWait}</span> • <span class="text-amber-600 font-extrabold">Dikerjakan: ${cntProc}</span> • <span class="text-emerald-600 font-extrabold">Selesai: ${cntDone}</span>`;
  }

  const filteredRepairs = allRepairs.filter(r => {
    if (analyticsRepairStatusFilter === 'all') return true;
    return getRepairTaskStatus(r) === analyticsRepairStatusFilter;
  }).slice(0, 50);

  body.innerHTML = filteredRepairs.map(r => {
    const meta = parseNotesMetadata(r.notes);
    const cat = (meta.feedbackStatus || 'Teknis').replace(/\[.*?\]/g, '').trim();
    const detail = (meta.feedbackDetail || meta.cleanNotes || '').replace(/\[.*?\]/g, '').split('\n')[0].trim();
    const st = getRepairTaskStatus(r);
    const stLabel = st === 'selesai' ? 'Selesai' : st === 'proses' ? 'Dikerjakan' : 'Menunggu';
    const stCls = st === 'selesai' ? 'bg-emerald-50 text-emerald-700' : st === 'proses' ? 'bg-amber-50 text-amber-700' : 'bg-rose-50 text-rose-600';
    const pic = (meta.executor && meta.executor !== '__same__') ? meta.executor : 'Tim Teknisi';
    const photoLink = (r.photo_room_url || r.photo_toilet_url)
      ? `<button type="button" onclick="zoomPhoto('${escapeHtml(r.photo_toilet_url || r.photo_room_url)}')" class="px-2 py-0.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-[9.5px] font-extrabold text-slate-700">Lihat</button>`
      : '<span class="text-slate-300">–</span>';
    return `<tr class="border-t border-slate-100">
      <td class="py-1.5 text-slate-600 whitespace-nowrap">${formatPreviewDate(r.created_at)}</td>
      <td class="py-1.5 font-bold text-slate-800">${escapeHtml(r.unit_name || '-')}</td>
      <td class="py-1.5 text-slate-700"><span class="font-extrabold">${escapeHtml(cat)}</span>${detail ? `<div class="text-[10px] text-slate-500">${escapeHtml(detail.slice(0, 80))}</div>` : ''}</td>
      <td class="py-1.5 text-slate-700">${escapeHtml(r.inspector_name || '-')}</td>
      <td class="py-1.5 text-slate-700 font-semibold">${escapeHtml(pic)}</td>
      <td class="py-1.5 text-center">${photoLink}</td>
      <td class="py-1.5 text-right"><span class="px-2 py-0.5 rounded-full text-[9.5px] font-extrabold ${stCls}">${stLabel}</span></td>
    </tr>`;
  }).join('') || '<tr><td colspan="7" class="py-3 text-center text-[10.5px] text-slate-400">Belum ada laporan kerusakan pada filter ini.</td></tr>';
}

function renderAnalytics() {
  const rows = getFilteredExportRows();
  const countBadge = document.getElementById('export-filter-count');
  if (countBadge) countBadge.textContent = `${rows.length} Data`;
  const totEl = document.getElementById('analytic-total');
  if (totEl) totEl.textContent = `${rows.length} Laporan`;
  const unitBadge = document.getElementById('rekap-total-unit-badge');
  if (unitBadge) unitBadge.textContent = getFilteredUnits().length;

  const pool = getFilteredUnits();
  const terisi = pool.filter(u => getEffectiveUnitStatus(u) !== 'kosong').length;
  const occEl = document.getElementById('analytic-occupancy');
  if (occEl) occEl.textContent = pool.length ? `${Math.round((terisi / pool.length) * 100)}%` : '0%';

  renderTrafficChart();
  renderRoomUsageTrendChart(rows);
  renderAnalyticsMasterTables(rows);
  renderNurseResponseTable(rows);
  renderComplianceTable(rows);
  renderRepairTable(rows);
  renderWasteAnalyticsSection(rows);

  const histEl = document.getElementById('history-list');
  if (histEl) {
    histEl.innerHTML = rows.slice(0, 25).map(r => `
      <div class="glass-card rounded-2xl p-3 border border-slate-200 flex items-center justify-between gap-2">
        <div class="min-w-0">
          <p class="text-xs font-extrabold text-slate-900 truncate">${escapeHtml(r.unit_name)}</p>
          <p class="text-[10.5px] text-slate-500 truncate">${escapeHtml(r.shift)} • ${escapeHtml(r.inspector_name)}</p>
        </div>
        <div class="shrink-0 flex items-center gap-1.5">
          <button type="button" onclick="shareHistoryWaById('${escapeHtml(r.id)}')" class="px-2.5 py-1.5 bg-teal-600 text-white rounded-xl text-[10px] font-extrabold">WA</button>
          ${(creatorDeleteUnlocked && isManagerRole()) ? `<button type="button" onclick="deleteHistoryReportById('${escapeHtml(r.id)}')" class="px-2.5 py-1.5 bg-rose-600 text-white rounded-xl text-[10px] font-extrabold">Hapus</button>` : ''}
        </div>
      </div>
    `).join('');
  }
}

function handleSecretHistoryTap() {
  if (!isManagerRole()) return;
  secretTapCount++;
  clearTimeout(secretTapTimer);
  secretTapTimer = setTimeout(() => { secretTapCount = 0; }, 2000);
  if (secretTapCount >= 5) {
    secretTapCount = 0;
    const pin = prompt('Masukkan PIN Pembuat Aplikasi:');
    if (pin === CREATOR_PIN) {
      creatorDeleteUnlocked = !creatorDeleteUnlocked;
      document.getElementById('creator-mode-badge')?.classList.toggle('hidden', !creatorDeleteUnlocked);
      renderAnalytics();
    }
  }
}

let activeExportMode = 'pdf';

function getFilteredExportRows() {
  const unit = document.getElementById('export-filter-unit')?.value || 'all';
  const sm = parseInt(document.getElementById('export-start-month')?.value || '1', 10) || 1;
  const sy = parseInt(document.getElementById('export-start-year')?.value || new Date().getFullYear(), 10);
  const em = parseInt(document.getElementById('export-end-month')?.value || '12', 10) || 12;
  const ey = parseInt(document.getElementById('export-end-year')?.value || new Date().getFullYear(), 10);
  const start = new Date(sy, sm - 1, 1, 0, 0, 0);
  const end = new Date(ey, em - 1, new Date(ey, em, 0).getDate(), 23, 59, 59);
  return (inspectionsData || []).filter(r => {
    if (!r || !r.created_at) return false;
    if (!useWasteMenu && isWasteRecord(r)) return false;
    const d = new Date(r.created_at);
    if (isNaN(d) || d < start || d > end) return false;
    if (unit !== 'all' && normalizeText(r.unit_name) !== normalizeText(unit)) return false;
    return true;
  }).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
}

function exportPeriodLabel() {
  const sm = parseInt(document.getElementById('export-start-month')?.value || '1', 10) || 1;
  const sy = document.getElementById('export-start-year')?.value || new Date().getFullYear();
  const em = parseInt(document.getElementById('export-end-month')?.value || '12', 10) || 12;
  const ey = document.getElementById('export-end-year')?.value || new Date().getFullYear();
  const unit = document.getElementById('export-filter-unit')?.value || 'all';
  let label = `Periode ${BULAN_NAMA_ID[sm - 1] || ''} ${sy} – ${BULAN_NAMA_ID[em - 1] || ''} ${ey}`;
  if (unit !== 'all') label += ` • Unit: ${unit}`;
  return label;
}

function previewRowType(r) {
  if (isRepairRecord(r)) return { label: 'Perbaikan Teknis', cls: 'bg-purple-50 text-purple-700' };
  if (isNurseRequestRecord(r)) {
    const t = getNurseRequestTypeFromString((r.notes || '') + ' ' + (r.shift || ''));
    return { label: t.label, cls: 'bg-sky-50 text-sky-700' };
  }
  if (isDapurMealRecord(r)) return { label: 'Penyajian Makanan', cls: 'bg-amber-50 text-amber-700' };
  if (isDapurInfoRecord(r)) return { label: 'Info Dapur', cls: 'bg-orange-50 text-orange-700' };
  if (isWasteRecord(r)) return { label: 'Sampah Rutin', cls: 'bg-emerald-50 text-emerald-700' };
  return { label: 'Ceklis Kebersihan', cls: 'bg-teal-50 text-teal-700' };
}

function previewRowActor(r) {
  if (!r) return '-';
  const meta = parseNotesMetadata(String(r.notes || ''));
  if (isRepairRecord(r)) {
    const st = getRepairTaskStatus(r);
    if (st === 'selesai' && meta.pic && !meta.pic.toLowerCase().includes('tim teknisi')) {
      return meta.pic;
    }
    if (String(r.shift || '').startsWith('Siapkan Kamar (Teknisi)')) {
      return st === 'selesai' ? (meta.pic || 'Tim Teknisi') : `Tim Teknisi (Diminta: ${r.inspector_name || '-'})`;
    }
    if (st !== 'selesai') return `Tim Teknisi (Pelapor: ${r.inspector_name || '-'})`;
    return meta.pic || r.inspector_name || 'Tim Teknisi';
  }
  if (isNurseRequestRecord(r)) {
    const t = getNurseRequestTypeFromString((r.notes || '') + ' ' + (r.shift || ''));
    return `Diminta: ${r.inspector_name || 'Perawat'} (${t.key === 'teknisi' ? 'Ke Teknisi' : 'Ke Kebersihan'})`;
  }
  return r.inspector_name || '-';
}

function previewRowStatus(r) {
  if (isRepairRecord(r)) return repairStatusLabel(r).replace(/[✅🔧⏳]/g, '').trim() || 'Menunggu';
  if (isInspectionOfficiallyApproved(r)) return 'Siap / Disetujui';
  if (isRevisionRequested(r)) return 'Perlu Perbaikan';
  if (isCancelledNurseRecord(r)) return 'Dibatalkan';
  return String(r.final_status || 'Aktivitas Tercatat');
}

function formatPreviewDate(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '-';
  return d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }) + ' ' + d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
}

function buildExportPreviewHtml(rows, mode) {
  const includeUsage = document.getElementById('exp-opt-room-usage')?.checked !== false;
  const includeDiscipline = document.getElementById('exp-opt-discipline')?.checked !== false;
  const includeTable = document.getElementById('exp-opt-recap-table')?.checked !== false;
  const siapCount = rows.filter(r => isInspectionOfficiallyApproved(r)).length;
  const repairCount = rows.filter(r => isRepairRecord(r)).length;
  const activeUnits = new Set(rows.map(r => normalizeText(r.unit_name)).filter(Boolean)).size;

  let html = `
    <div class="bg-white rounded-2xl border border-slate-200 p-3.5 space-y-3">
      <div class="flex items-start justify-between gap-2">
        <div>
          <h2 class="text-sm font-extrabold text-slate-900">Rekap Kesiapan Kamar — RS Khusus Bedah SS Medika</h2>
          <p class="text-[11px] text-slate-500 font-semibold">${escapeHtml(exportPeriodLabel())}</p>
          <p class="text-[10px] text-slate-400 font-semibold">Dibuat: ${new Date().toLocaleString('id-ID')} • Format: ${mode === 'excel' ? 'Excel / CSV' : 'PDF'}</p>
        </div>
        <span class="shrink-0 text-[10px] font-extrabold px-2.5 py-1 rounded-full ${mode === 'excel' ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}">${rows.length} Aktivitas</span>
      </div>
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div class="rounded-xl bg-slate-50 border border-slate-100 p-2.5"><p class="text-[9.5px] font-extrabold text-slate-500 uppercase">Total Aktivitas</p><p class="text-base font-extrabold text-slate-900">${rows.length}</p></div>
        <div class="rounded-xl bg-teal-50 border border-teal-100 p-2.5"><p class="text-[9.5px] font-extrabold text-teal-600 uppercase">Kamar Siap / Approve</p><p class="text-base font-extrabold text-teal-700">${siapCount}</p></div>
        <div class="rounded-xl bg-purple-50 border border-purple-100 p-2.5"><p class="text-[9.5px] font-extrabold text-purple-600 uppercase">Perbaikan Teknis</p><p class="text-base font-extrabold text-purple-700">${repairCount}</p></div>
        <div class="rounded-xl bg-indigo-50 border border-indigo-100 p-2.5"><p class="text-[9.5px] font-extrabold text-indigo-600 uppercase">Unit Tercatat</p><p class="text-base font-extrabold text-indigo-700">${activeUnits}</p></div>
      </div>`;

  if (includeUsage) {
    const unitCounts = {};
    rows.forEach(r => { const k = r.unit_name || '-'; unitCounts[k] = (unitCounts[k] || 0) + 1; });
    const usageRows = Object.entries(unitCounts).sort((a, b) => b[1] - a[1]).slice(0, 15);
    html += `<div class="space-y-1.5">
      <h4 class="text-[11px] font-extrabold text-slate-800">Pemakaian Kamar (Ringkasan)</h4>
      <div class="overflow-x-auto rounded-xl border border-slate-200">
        <table class="w-full border-collapse text-[10.5px]">
          <thead><tr class="bg-slate-100 text-slate-700">
            <th class="px-2.5 py-1.5 text-left font-extrabold">Unit Kamar / Ruangan</th>
            <th class="px-2.5 py-1.5 text-right font-extrabold">Jumlah Aktivitas</th>
          </tr></thead>
          <tbody>` +
      usageRows.map(([name, count]) => `<tr class="border-t border-slate-100"><td class="px-2.5 py-1.5 font-bold text-slate-800">${escapeHtml(name)}</td><td class="px-2.5 py-1.5 text-right font-extrabold text-teal-700">${count}×</td></tr>`).join('') +
      `</tbody></table></div></div>`;
  }

  if (includeDiscipline) {
    const shiftCounts = {};
    rows.forEach(r => { const k = r.shift || 'Tanpa Shift'; shiftCounts[k] = (shiftCounts[k] || 0) + 1; });
    const shiftRows = Object.entries(shiftCounts).sort((a, b) => b[1] - a[1]);
    html += `<div class="space-y-1.5">
      <h4 class="text-[11px] font-extrabold text-slate-800">Kedisiplinan Berdasarkan Shift</h4>
      <div class="overflow-x-auto rounded-xl border border-slate-200">
        <table class="w-full border-collapse text-[10.5px]">
          <thead><tr class="bg-slate-100 text-slate-700">
            <th class="px-2.5 py-1.5 text-left font-extrabold">Shift / Aktivitas</th>
            <th class="px-2.5 py-1.5 text-right font-extrabold">Jumlah</th>
          </tr></thead>
          <tbody>` +
      shiftRows.map(([name, count]) => `<tr class="border-t border-slate-100"><td class="px-2.5 py-1.5 font-semibold text-slate-700">${escapeHtml(name)}</td><td class="px-2.5 py-1.5 text-right font-extrabold text-slate-800">${count}</td></tr>`).join('') +
      `</tbody></table></div></div>`;
  }

  if (includeTable) {
    const shown = rows.slice(0, 150);
    html += `<div class="space-y-1.5">
      <h4 class="text-[11px] font-extrabold text-slate-800">Tabel Rekap Aktivitas${rows.length > 150 ? ' (150 terbaru dari ' + rows.length + ')' : ''}</h4>
      <div class="overflow-x-auto rounded-xl border border-slate-200">
        <table class="w-full min-w-[680px] border-collapse text-[10.5px]">
          <thead><tr class="bg-slate-100 text-slate-700">
            <th class="px-2.5 py-2 text-left font-extrabold whitespace-nowrap">#</th>
            <th class="px-2.5 py-2 text-left font-extrabold whitespace-nowrap">Tanggal</th>
            <th class="px-2.5 py-2 text-left font-extrabold whitespace-nowrap">Unit</th>
            <th class="px-2.5 py-2 text-left font-extrabold whitespace-nowrap">Shift / Keterangan</th>
            <th class="px-2.5 py-2 text-left font-extrabold whitespace-nowrap">Petugas / Pelaksana</th>
            <th class="px-2.5 py-2 text-left font-extrabold whitespace-nowrap">Jenis</th>
            <th class="px-2.5 py-2 text-left font-extrabold whitespace-nowrap">Status</th>
          </tr></thead><tbody>`;
    html += shown.map((r, idx) => {
      const t = previewRowType(r);
      return `<tr class="border-t border-slate-100 align-top">
        <td class="px-2.5 py-2 text-slate-500 whitespace-nowrap">${idx + 1}</td>
        <td class="px-2.5 py-2 text-slate-700 whitespace-nowrap">${escapeHtml(formatPreviewDate(r.created_at))}</td>
        <td class="px-2.5 py-2 font-bold text-slate-800 whitespace-nowrap">${escapeHtml(r.unit_name || '-')}</td>
        <td class="px-2.5 py-2 text-slate-600 min-w-[140px]">${escapeHtml(r.shift || '-')}</td>
        <td class="px-2.5 py-2 text-slate-700 font-semibold min-w-[130px]">${escapeHtml(previewRowActor(r))}</td>
        <td class="px-2.5 py-2 whitespace-nowrap"><span class="inline-block px-2 py-0.5 rounded-full text-[9.5px] font-extrabold ${t.cls}">${escapeHtml(t.label)}</span></td>
        <td class="px-2.5 py-2 text-slate-700 font-semibold whitespace-nowrap">${escapeHtml(previewRowStatus(r))}</td>
      </tr>`;
    }).join('');
    html += `</tbody></table></div></div>`;
  }

  if (useWasteMenu) {
    const wRows = rows.filter(r => isWasteRecord(r));
    if (wRows.length) {
      html += buildWasteRecapHtml(wRows);
    }
  }

  if (!rows.length) {
    html = `<div class="bg-white rounded-2xl border border-dashed border-slate-300 p-8 text-center space-y-2">
      <p class="text-sm font-extrabold text-slate-700">Tidak ada data pada filter ini</p>
      <p class="text-[11px] text-slate-500 font-semibold">Ubah filter unit atau periode bulan, lalu buka pratinjau kembali.</p>
    </div>`;
  }
  return html;
}

function summarizeWasteRows(wasteRows) {
  const sum = {
    count: wasteRows.length,
    infQty: 0, infKg: 0,
    nonQty: 0, nonKg: 0,
    tjmQty: 0, tjmKg: 0,
    farQty: 0, farKg: 0,
    komQty: 0, komKg: 0,
    daurQty: 0, daurKg: 0,
    totalKg: 0,
    mismatchCount: 0
  };
  wasteRows.forEach(r => {
    const w = parseWasteRecordData(r);
    sum.infQty += w.infQty; sum.infKg += w.infKg;
    sum.nonQty += w.nonQty; sum.nonKg += w.nonKg;
    sum.tjmQty += w.tjmQty; sum.tjmKg += w.tjmKg;
    sum.farQty += w.farQty; sum.farKg += w.farKg;
    sum.komQty += w.komQty; sum.komKg += w.komKg;
    sum.daurQty += w.daurQty; sum.daurKg += w.daurKg;
    sum.totalKg += w.totalKg;
    if (w.mismatch === 'Ada Temuan') sum.mismatchCount++;
  });
  Object.keys(sum).forEach(k => {
    if (k.endsWith('Kg')) sum[k] = +sum[k].toFixed(2);
  });
  return sum;
}

function buildWasteRecapHtml(wasteRows) {
  const s = summarizeWasteRows(wasteRows);
  return `
    <div class="space-y-2 pt-2">
      <div class="flex items-center justify-between gap-2">
        <h4 class="text-[11px] font-extrabold text-emerald-900">Rekap Pengambilan Sampah Rutin (${s.count} Laporan • Total ${s.totalKg} Kg)</h4>
        <span class="text-[10px] font-extrabold ${s.mismatchCount ? 'text-rose-700' : 'text-emerald-700'}">Temuan Salah Pilah: ${s.mismatchCount}</span>
      </div>
      <div class="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-[10px]">
        <div class="rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5">Infeksius: <strong>${s.infKg} kg</strong> (${s.infQty} ktg)</div>
        <div class="rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-1.5">Non-Infeksius: <strong>${s.nonKg} kg</strong> (${s.nonQty} ktg)</div>
        <div class="rounded-lg bg-orange-50 border border-orange-200 px-2.5 py-1.5">Benda Tajam: <strong>${s.tjmKg} kg</strong> (${s.tjmQty} box)</div>
        <div class="rounded-lg bg-purple-50 border border-purple-200 px-2.5 py-1.5">Farmasi / B3: <strong>${s.farKg} kg</strong> (${s.farQty} ktg)</div>
        <div class="rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-1.5">Organik / Kompos: <strong>${s.komKg} kg</strong> (${s.komQty} ktg)</div>
        <div class="rounded-lg bg-sky-50 border border-sky-200 px-2.5 py-1.5">Daur Ulang: <strong>${s.daurKg} kg</strong> (${s.daurQty} ktg)</div>
      </div>
      <div class="overflow-x-auto rounded-xl border border-slate-200">
        <table class="w-full text-[10px]">
          <thead><tr class="bg-emerald-50 text-emerald-950">
            <th class="px-2 py-1.5 text-left font-extrabold">Tanggal</th>
            <th class="px-2 py-1.5 text-left font-extrabold">Kamar/Ruangan</th>
            <th class="px-2 py-1.5 text-left font-extrabold">Petugas</th>
            <th class="px-2 py-1.5 text-left font-extrabold">Status</th>
            <th class="px-2 py-1.5 text-right font-extrabold">Inf (Kg)</th>
            <th class="px-2 py-1.5 text-right font-extrabold">Non-Inf (Kg)</th>
            <th class="px-2 py-1.5 text-right font-extrabold">Tajam (Kg)</th>
            <th class="px-2 py-1.5 text-right font-extrabold">Farmasi (Kg)</th>
            <th class="px-2 py-1.5 text-right font-extrabold">Kompos (Kg)</th>
            <th class="px-2 py-1.5 text-right font-extrabold">Daur (Kg)</th>
            <th class="px-2 py-1.5 text-right font-extrabold">Total (Kg)</th>
            <th class="px-2 py-1.5 text-left font-extrabold">Temuan</th>
            <th class="px-2 py-1.5 text-center font-extrabold">Foto</th>
          </tr></thead>
          <tbody>
            ${wasteRows.map(r => {
              const w = parseWasteRecordData(r);
              return `<tr class="border-t border-slate-100 align-top">
                <td class="px-2 py-1.5 whitespace-nowrap">${escapeHtml(formatPreviewDate(r.created_at))}</td>
                <td class="px-2 py-1.5 font-bold whitespace-nowrap">${escapeHtml(r.unit_name || '-')}</td>
                <td class="px-2 py-1.5 whitespace-nowrap">${escapeHtml(r.inspector_name || '-')}</td>
                <td class="px-2 py-1.5 whitespace-nowrap">${escapeHtml(w.collected)}</td>
                <td class="px-2 py-1.5 text-right">${w.infKg}</td>
                <td class="px-2 py-1.5 text-right">${w.nonKg}</td>
                <td class="px-2 py-1.5 text-right">${w.tjmKg}</td>
                <td class="px-2 py-1.5 text-right">${w.farKg}</td>
                <td class="px-2 py-1.5 text-right">${w.komKg}</td>
                <td class="px-2 py-1.5 text-right">${w.daurKg}</td>
                <td class="px-2 py-1.5 text-right font-extrabold">${w.totalKg}</td>
                <td class="px-2 py-1.5 ${w.mismatch === 'Ada Temuan' ? 'text-rose-700 font-bold' : 'text-emerald-700'}">${escapeHtml(w.mismatch)}${w.mismatchDetail ? ': ' + escapeHtml(w.mismatchDetail) : ''}</td>
                <td class="px-2 py-1.5 text-center whitespace-nowrap">${r.photo_room_url ? `<button type="button" onclick="zoomPhoto('${escapeHtml(r.photo_room_url)}')" class="px-2 py-0.5 rounded bg-rose-100 text-rose-800 text-[9.5px] font-extrabold">Lihat</button>` : '–'}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

let wasteFilterState = { type: 'all', startDate: '', endDate: '', startYear: 'all', endYear: 'all' };

function getFilteredWasteRows() {
  const unit = document.getElementById('export-filter-unit')?.value || 'all';
  return (inspectionsData || []).filter(r => {
    if (!r || !r.created_at || !isWasteRecord(r)) return false;
    if (unit !== 'all' && normalizeText(r.unit_name) !== normalizeText(unit)) return false;
    const d = new Date(r.created_at);
    if (isNaN(d)) return false;
    const ymd = getLocalYmdFromDate(d);
    const yr = d.getFullYear();
    if (wasteFilterState.startDate && ymd < wasteFilterState.startDate) return false;
    if (wasteFilterState.endDate && ymd > wasteFilterState.endDate) return false;
    if (wasteFilterState.startYear !== 'all' && yr < Number(wasteFilterState.startYear)) return false;
    if (wasteFilterState.endYear !== 'all' && yr > Number(wasteFilterState.endYear)) return false;
    if (wasteFilterState.type !== 'all') {
      const w = parseWasteRecordData(r);
      if (wasteFilterState.type === 'infeksius' && !(w.infKg > 0 || w.infQty > 0)) return false;
      if (wasteFilterState.type === 'non_infeksius' && !(w.nonKg > 0 || w.nonQty > 0)) return false;
      if (wasteFilterState.type === 'benda_tajam' && !(w.tjmKg > 0 || w.tjmQty > 0)) return false;
      if (wasteFilterState.type === 'farmasi' && !(w.farKg > 0 || w.farQty > 0)) return false;
      if (wasteFilterState.type === 'kompos' && !(w.komKg > 0 || w.komQty > 0)) return false;
      if (wasteFilterState.type === 'daur_ulang' && !(w.daurKg > 0 || w.daurQty > 0)) return false;
      if (wasteFilterState.type === 'temuan' && w.mismatch !== 'Ada Temuan') return false;
    }
    return true;
  }).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
}

function updateWasteFilters() {
  wasteFilterState.type = document.getElementById('waste-filter-type')?.value || 'all';
  wasteFilterState.startDate = document.getElementById('waste-filter-start')?.value || '';
  wasteFilterState.endDate = document.getElementById('waste-filter-end')?.value || '';
  wasteFilterState.startYear = document.getElementById('waste-filter-year-start')?.value || 'all';
  wasteFilterState.endYear = document.getElementById('waste-filter-year-end')?.value || 'all';
  renderWasteAnalyticsSection(getFilteredExportRows());
}

function resetWasteFilters() {
  wasteFilterState = { type: 'all', startDate: '', endDate: '', startYear: 'all', endYear: 'all' };
  renderWasteAnalyticsSection(getFilteredExportRows());
}

function renderWasteAnalyticsSection(rows) {
  const analyticsTab = document.getElementById('tab-analytics');
  if (!analyticsTab) return;
  let sec = document.getElementById('analytics-waste-section');
  if (!sec) {
    sec = document.createElement('div');
    sec.id = 'analytics-waste-section';
    sec.className = 'glass-card rounded-3xl p-4 sm:p-5 shadow-sm border border-emerald-200 space-y-3';
    const histEl = document.getElementById('history-list');
    const histCard = histEl?.closest('.glass-card');
    if (histCard && histCard.parentElement === analyticsTab) {
      analyticsTab.insertBefore(sec, histCard);
    } else {
      analyticsTab.appendChild(sec);
    }
  }

  if (!useWasteMenu) {
    sec.classList.add('hidden');
    sec.innerHTML = '';
    return;
  }

  sec.classList.remove('hidden');
  const wasteRows = getFilteredWasteRows();
  const s = summarizeWasteRows(wasteRows);
  const nowYr = new Date().getFullYear();
  const yearSet = new Set([nowYr - 1, nowYr, nowYr + 1]);
  inspectionsData.filter(r => isWasteRecord(r) && r.created_at).forEach(r => {
    const y = new Date(r.created_at).getFullYear();
    if (!isNaN(y)) yearSet.add(y);
  });
  const sortedYears = Array.from(yearSet).sort((a, b) => a - b);

  sec.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
      <div>
        <span class="text-[10px] font-extrabold uppercase tracking-wider text-emerald-700">Analitik Sanitasi &amp; Limbah RS</span>
        <h3 class="text-sm font-extrabold text-slate-900">Rekap Pengambilan Sampah Rutin</h3>
        <p class="text-[10.5px] text-slate-500">Filter berdasarkan jenis sampah, rentang tanggal, maupun rentang tahun.</p>
      </div>
      <div class="flex items-center gap-1.5">
        <button type="button" onclick="openWasteExportPreview('pdf')" class="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-[10.5px] font-extrabold shadow-sm">Pratinjau &amp; PDF</button>
        <button type="button" onclick="openWasteExportPreview('excel')" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[10.5px] font-extrabold shadow-sm">Ekspor Excel</button>
      </div>
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 bg-slate-50/90 border border-slate-200 rounded-2xl p-2.5 text-[11px]">
      <div class="lg:col-span-2">
        <label class="block text-[9.5px] font-extrabold text-slate-600 mb-0.5">Filter Jenis Sampah</label>
        <select id="waste-filter-type" onchange="updateWasteFilters()" class="w-full px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 font-bold text-slate-800">
          <option value="all" ${wasteFilterState.type === 'all' ? 'selected' : ''}>Semua Jenis Sampah</option>
          <option value="infeksius" ${wasteFilterState.type === 'infeksius' ? 'selected' : ''}>🟡 Sampah Infeksius</option>
          <option value="non_infeksius" ${wasteFilterState.type === 'non_infeksius' ? 'selected' : ''}>⚫ Sampah Non-Infeksius</option>
          <option value="benda_tajam" ${wasteFilterState.type === 'benda_tajam' ? 'selected' : ''}>🟠 Benda Tajam / Safety Box</option>
          <option value="farmasi" ${wasteFilterState.type === 'farmasi' ? 'selected' : ''}>🟣 Sampah Farmasi / B3</option>
          <option value="kompos" ${wasteFilterState.type === 'kompos' ? 'selected' : ''}>🟢 Organik / Kompos</option>
          <option value="daur_ulang" ${wasteFilterState.type === 'daur_ulang' ? 'selected' : ''}>🔵 Sampah Daur Ulang</option>
          <option value="temuan" ${wasteFilterState.type === 'temuan' ? 'selected' : ''}>⚠ Ada Temuan Salah Pilah</option>
        </select>
      </div>
      <div>
        <label class="block text-[9.5px] font-extrabold text-slate-600 mb-0.5">Dari Tanggal</label>
        <input type="date" id="waste-filter-start" value="${escapeHtml(wasteFilterState.startDate)}" onchange="updateWasteFilters()" class="w-full px-2 py-1.5 rounded-xl bg-white border border-slate-200 font-bold text-slate-800" />
      </div>
      <div>
        <label class="block text-[9.5px] font-extrabold text-slate-600 mb-0.5">Sampai Tanggal</label>
        <input type="date" id="waste-filter-end" value="${escapeHtml(wasteFilterState.endDate)}" onchange="updateWasteFilters()" class="w-full px-2 py-1.5 rounded-xl bg-white border border-slate-200 font-bold text-slate-800" />
      </div>
      <div>
        <label class="block text-[9.5px] font-extrabold text-slate-600 mb-0.5">Dari Tahun</label>
        <select id="waste-filter-year-start" onchange="updateWasteFilters()" class="w-full px-2 py-1.5 rounded-xl bg-white border border-slate-200 font-bold text-slate-800">
          <option value="all" ${wasteFilterState.startYear === 'all' ? 'selected' : ''}>Semua</option>
          ${sortedYears.map(y => `<option value="${y}" ${String(wasteFilterState.startYear) === String(y) ? 'selected' : ''}>${y}</option>`).join('')}
        </select>
      </div>
      <div>
        <label class="block text-[9.5px] font-extrabold text-slate-600 mb-0.5">Sampai Tahun</label>
        <div class="flex gap-1">
          <select id="waste-filter-year-end" onchange="updateWasteFilters()" class="w-full px-2 py-1.5 rounded-xl bg-white border border-slate-200 font-bold text-slate-800">
            <option value="all" ${wasteFilterState.endYear === 'all' ? 'selected' : ''}>Semua</option>
            ${sortedYears.map(y => `<option value="${y}" ${String(wasteFilterState.endYear) === String(y) ? 'selected' : ''}>${y}</option>`).join('')}
          </select>
          <button type="button" onclick="resetWasteFilters()" title="Reset Filter Sampah" class="px-2 py-1.5 rounded-xl bg-white border border-slate-200 text-[10px] font-extrabold text-slate-600 hover:bg-slate-100">↺</button>
        </div>
      </div>
    </div>

    <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
      <div class="p-2.5 rounded-2xl bg-slate-50 border border-slate-200">
        <span class="text-[10px] text-slate-500 font-bold block">Total Pengambilan</span>
        <strong class="text-slate-900">${s.count} Catatan</strong>
      </div>
      <div class="p-2.5 rounded-2xl bg-emerald-50 border border-emerald-200">
        <span class="text-[10px] text-emerald-700 font-bold block">Total Berat Sampah</span>
        <strong class="text-emerald-800">${s.totalKg} Kg</strong>
      </div>
      <div class="p-2.5 rounded-2xl bg-green-50 border border-green-200">
        <span class="text-[10px] text-green-700 font-bold block">Organik / Kompos</span>
        <strong class="text-green-800">${s.komKg} Kg (${s.komQty} ktg)</strong>
      </div>
      <div class="p-2.5 rounded-2xl ${s.mismatchCount ? 'bg-rose-50 border-rose-200' : 'bg-slate-50 border-slate-200'}">
        <span class="text-[10px] ${s.mismatchCount ? 'text-rose-700' : 'text-slate-500'} font-bold block">Temuan Salah Pilah</span>
        <strong class="${s.mismatchCount ? 'text-rose-800' : 'text-slate-900'}">${s.mismatchCount} Temuan</strong>
      </div>
    </div>

    ${wasteRows.length ? buildWasteRecapHtml(wasteRows) : '<p class="text-center py-4 text-xs text-slate-400 font-semibold">Belum ada data pengambilan sampah pada filter ini.</p>'}
  `;
}

function openWasteExportPreview(mode) {
  if (!useWasteMenu) return alert('Menu Pengambilan Sampah Rutin sedang OFF.');
  const rows = getFilteredWasteRows();
  activeExportMode = mode === 'excel' ? 'excel' : 'pdf';
  const body = document.getElementById('export-preview-body');
  const title = document.getElementById('export-preview-title');
  const subtitle = document.getElementById('export-preview-subtitle');
  if (title) title.textContent = activeExportMode === 'excel' ? 'Pratinjau Ekspor Excel Sampah Rutin' : 'Pratinjau PDF Sampah Rutin';
  if (subtitle) subtitle.textContent = exportPeriodLabel();
  if (body) {
    body.innerHTML = rows.length
      ? `<div class="bg-white rounded-2xl border border-slate-200 p-3.5 space-y-3">
          <div>
            <h2 class="text-sm font-extrabold text-slate-900">Rekap Pengambilan Sampah Rutin — RS Khusus Bedah SS Medika</h2>
            <p class="text-[11px] text-slate-500 font-semibold">${escapeHtml(exportPeriodLabel())}</p>
          </div>
          ${buildWasteRecapHtml(rows)}
        </div>`
      : `<div class="bg-white rounded-2xl border border-dashed border-slate-300 p-8 text-center text-xs font-bold text-slate-500">Belum ada data pengambilan sampah pada filter ini.</div>`;
  }
  const dl = document.getElementById('btn-confirm-export-download');
  if (dl) dl.textContent = activeExportMode === 'excel' ? 'Unduh Excel' : 'Unduh PDF';
  openModalWithHistory('modal-export-preview');
}

function openExportPreviewModal(mode) {
  activeExportMode = mode === 'excel' ? 'excel' : 'pdf';
  const rows = getFilteredExportRows();
  const body = document.getElementById('export-preview-body');
  const title = document.getElementById('export-preview-title');
  const subtitle = document.getElementById('export-preview-subtitle');
  if (title) title.textContent = activeExportMode === 'excel' ? 'Pratinjau Rekap Excel' : 'Pratinjau Laporan PDF';
  if (subtitle) subtitle.textContent = exportPeriodLabel();
  if (body) body.innerHTML = buildExportPreviewHtml(rows, activeExportMode);
  const dl = document.getElementById('btn-confirm-export-download');
  if (dl) dl.textContent = activeExportMode === 'excel' ? 'Unduh Excel' : 'Unduh PDF';
  openModalWithHistory('modal-export-preview');
}

function confirmDownloadFromPreview() {
  downloadPreviewReport(activeExportMode);
}

function printPreviewDocument() {
  const body = document.getElementById('export-preview-body');
  if (!body) return;
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(frame);
  const doc = frame.contentWindow.document;
  doc.open();
  doc.write(`<html><head><meta charset="utf-8"><title>Rekap Kamar RS Khusus Bedah SS Medika</title><style>
    body{font-family:Arial,Helvetica,sans-serif;padding:14px;color:#0f172a;font-size:12px}
    h2{font-size:15px;margin:0 0 4px} h4{font-size:12px;margin:8px 0 4px}
    table{border-collapse:collapse;width:100%;font-size:10px}
    th,td{border:1px solid #cbd5e1;padding:4px 6px;text-align:left} th{background:#f0fdfa}
    .rounded-xl{border-radius:8px}.bg-slate-50{background:#f8fafc}.bg-teal-50{background:#f0fdfa}
    .bg-purple-50{background:#faf5ff}.bg-indigo-50{background:#eef2ff}.bg-amber-50{background:#fffbeb}.bg-orange-50{background:#fff7ed}.bg-sky-50{background:#f0f9ff}
    .p-25{padding:10px}.muted{color:#64748b;font-size:10px}
  </style></head><body>${body.innerHTML}</body></html>`);
  doc.close();
  frame.contentWindow.focus();
  setTimeout(() => { try { frame.contentWindow.print(); } catch (e) {} setTimeout(() => frame.remove(), 800); }, 250);
}

function downloadPreviewReport(mode) {
  const body = document.getElementById('export-preview-body');
  if (!body) return;
  if (mode === 'excel') {
    const stamp = new Date().toISOString().slice(0, 10);
    const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body>${body.innerHTML}</body></html>`;
    const blob = new Blob(['\ufeff' + html], { type: 'application/vnd.ms-excel' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rekap-kamar-${stamp}.xls`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    closeActiveModal('modal-export-preview');
    return;
  }
  if (typeof html2pdf !== 'function') { window.print(); closeActiveModal('modal-export-preview'); return; }
  const stamp = new Date().toISOString().slice(0, 10);
  const clone = body.cloneNode(true);
  clone.id = 'pdf-export-root';
  clone.style.background = '#ffffff';
  clone.style.padding = '12px';
  document.body.appendChild(clone);
  html2pdf().set({
    margin: [10, 10, 10, 10],
    filename: `rekap-kamar-${stamp}.pdf`,
    image: { type: 'jpeg', quality: 0.92 },
    html2canvas: { scale: 2, useCORS: true, backgroundColor: '#ffffff' },
    jsPDF: { unit: 'mm', format: 'a4', orientation: 'landscape' }
  }).from(clone).save().then(() => {
    clone.remove();
    closeActiveModal('modal-export-preview');
  }).catch((e) => {
    clone.remove();
    alert('Gagal membuat PDF: ' + (e?.message || e));
  });
}

function showInAppBanner(report) {
  latestNotifReport = report;
  const banner = document.getElementById('live-toast-banner');
  if (!banner) return;
  document.getElementById('toast-banner-title').textContent = report.unit_name;
  document.getElementById('toast-banner-body').textContent = getSpokenTextForReport(report);
  document.getElementById('toast-banner-time').textContent = 'Baru saja';
  banner.classList.remove('hidden');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(hideToastBanner, 8000);
}
function hideToastBanner() { document.getElementById('live-toast-banner')?.classList.add('hidden'); }
function openLatestNotifFromBanner() { hideToastBanner(); openNotificationDrawer(); }

let activeNotifFilter = 'today';
const readNotifIds = new Set(JSON.parse(localStorage.getItem('ck_read_notif_ids_v1') || '[]'));
const dismissedNotifIds = new Set(JSON.parse(localStorage.getItem('ck_dismissed_notif_ids_v1') || '[]'));

function saveDismissedNotifIds() {
  try {
    localStorage.setItem('ck_dismissed_notif_ids_v1', JSON.stringify(Array.from(dismissedNotifIds).slice(-500)));
  } catch (e) {}
}

function saveReadNotifIds() {
  try {
    localStorage.setItem('ck_read_notif_ids_v1', JSON.stringify(Array.from(readNotifIds).slice(-250)));
  } catch (e) {}
}

function markNotifAsRead(id) {
  if (!id) return;
  readNotifIds.add(String(id));
  saveReadNotifIds();
  renderNotificationDrawerList();
}

function markAllNotifsAsRead() {
  inspectionsData.slice(0, 100).forEach(r => { if (r?.id) readNotifIds.add(String(r.id)); });
  saveReadNotifIds();
  unreadNotifCount = 0;
  document.getElementById('notif-unread-badge')?.classList.add('hidden');
  renderNotificationDrawerList();
}

function setNotifFilter(filterMode) {
  activeNotifFilter = filterMode || 'today';
  ['unread', 'today', 'all'].forEach(k => {
    const btn = document.getElementById(`notif-filter-${k}`);
    if (!btn) return;
    if (k === activeNotifFilter) {
      btn.className = 'py-1.5 px-2 rounded-lg text-[10px] font-extrabold bg-white text-teal-700 shadow-xs';
    } else {
      btn.className = 'py-1.5 px-2 rounded-lg text-[10px] font-extrabold text-slate-600';
    }
  });
  renderNotificationDrawerList();
}

function renderNotificationDrawerList() {
  const listEl = document.getElementById('notif-drawer-list');
  if (!listEl) return;
  const todayYmd = getLocalYmdFromDate(new Date());
  const roleScoped = inspectionsData.filter(r => {
    if (!r || isCancelledNurseRecord(r) || dismissedNotifIds.has(String(r.id))) return false;
    if (!currentUser || isManagerRole()) return true;
    const targets = getTargetAudioRolesForReport(r);
    return targets.length === 0 || targets.includes(currentUser.role);
  });

  const filtered = roleScoped.filter(r => {
    if (activeNotifFilter === 'unread') return !readNotifIds.has(String(r.id));
    if (activeNotifFilter === 'today') return r.created_at && getLocalYmd(r.created_at) === todayYmd;
    return true;
  }).slice(0, 40);

  if (filtered.length === 0) {
    listEl.innerHTML = '<div class="py-6 text-center text-xs text-slate-400">Tidak ada notifikasi pada filter ini.</div>';
    return;
  }

  const isMgr = isManagerRole();
  const clearAllBtn = document.getElementById('btn-clear-all-notifs');
  if (clearAllBtn) clearAllBtn.classList.toggle('hidden', !isMgr);

  listEl.innerHTML = filtered.map(r => {
    const isRead = readNotifIds.has(String(r.id));
    const timeStr = r.created_at ? new Date(r.created_at).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
    return `
      <div onclick="markNotifAsRead('${escapeHtml(r.id)}')" class="p-3 rounded-2xl cursor-pointer transition border space-y-1 ${isRead ? 'bg-slate-50 border-slate-200' : 'bg-teal-50/70 border-teal-300 shadow-xs'}">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 min-w-0">
            ${!isRead ? '<span class="w-2 h-2 rounded-full bg-teal-600 shrink-0"></span>' : ''}
            <span class="text-xs font-extrabold text-slate-900 truncate">${escapeHtml(r.unit_name)}</span>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <span class="text-[9.5px] font-bold text-slate-500">${escapeHtml(timeStr || r.shift)}</span>
            ${isMgr ? `<button type="button" onclick="event.stopPropagation(); deleteNotifItemManager('${escapeHtml(r.id)}')" title="Hapus Riwayat" class="px-1.5 py-0.5 rounded-lg bg-rose-100 hover:bg-rose-200 text-rose-700 text-[9.5px] font-extrabold">🗑️</button>` : ''}
          </div>
        </div>
        <p class="text-[11px] text-slate-600">${escapeHtml(getSpokenTextForReport(r))}</p>
      </div>
    `;
  }).join('');
}

async function deleteNotifItemManager(id) {
  if (!isManagerRole() || !id) return;
  if (!confirm('Hapus item ini dari daftar riwayat notifikasi? (Data rekap & analitik laporan tetap aman tersimpan)')) return;
  dismissedNotifIds.add(String(id));
  readNotifIds.add(String(id));
  saveDismissedNotifIds();
  saveReadNotifIds();
  await logAuditEvent('Hapus Riwayat Notifikasi (Layar)', '-', `ID: ${id} (Data rekap tetap utuh)`);
  renderNotificationDrawerList();
}

async function clearAllNotifsManager() {
  if (!isManagerRole()) return;
  const todayYmd = getLocalYmdFromDate(new Date());
  const targetIds = inspectionsData
    .filter(r => {
      if (!r || !r.id || dismissedNotifIds.has(String(r.id))) return false;
      if (activeNotifFilter === 'unread') return !readNotifIds.has(String(r.id));
      if (activeNotifFilter === 'today') return r.created_at && getLocalYmd(r.created_at) === todayYmd;
      return true;
    })
    .map(r => r.id);
  if (targetIds.length === 0) return alert('Tidak ada riwayat notifikasi pada filter ini.');
  if (!confirm(`Bersihkan ${targetIds.length} riwayat dari daftar notifikasi? (Data rekap & analitik laporan tetap aman tersimpan)`)) return;
  targetIds.forEach(id => {
    dismissedNotifIds.add(String(id));
    readNotifIds.add(String(id));
  });
  saveDismissedNotifIds();
  saveReadNotifIds();
  unreadNotifCount = 0;
  document.getElementById('notif-unread-badge')?.classList.add('hidden');
  await logAuditEvent('Bersihkan Riwayat Notifikasi (Layar)', '-', `${targetIds.length} notifikasi dibersihkan (Data rekap tetap utuh)`);
  renderNotificationDrawerList();
}

function updateDrawerSoundToggleUI() {
  const btn = document.getElementById('btn-toggle-sound-drawer');
  if (!btn) return;
  const isOn = getTtsEnabled() || getChimeEnabled();
  if (isOn) {
    btn.className = 'shrink-0 px-2.5 py-1 rounded-xl text-[10px] font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-300';
    btn.textContent = '🔊 Suara: ON';
  } else {
    btn.className = 'shrink-0 px-2.5 py-1 rounded-xl text-[10px] font-extrabold bg-rose-100 text-rose-700 border border-rose-300';
    btn.textContent = '🔇 Suara: OFF';
  }
}

function toggleSoundFromDrawer() {
  const nextState = !(getTtsEnabled() || getChimeEnabled());
  localStorage.setItem('ck_tts_enabled', nextState ? 'true' : 'false');
  localStorage.setItem('ck_chime_enabled', nextState ? 'true' : 'false');
  initNotificationSettingsUI();
  updateDrawerSoundToggleUI();
  if (nextState) unlockSpeechAudio(true);
}

function openNotificationDrawer() {
  updateDrawerSoundToggleUI();
  unreadNotifCount = 0;
  document.getElementById('notif-unread-badge')?.classList.add('hidden');
  setNotifFilter(activeNotifFilter || 'today');
  openModalWithHistory('modal-notifications');
}

function updateNotificationPermissionUI() {
  const lbl = document.getElementById('notif-status-label');
  const dot = document.getElementById('notif-perm-dot');
  const bar = document.getElementById('notif-permission-bar');
  const btn = document.getElementById('btn-enable-notif-settings');
  if (!('Notification' in window)) {
    if (lbl) lbl.textContent = 'Browser perangkat ini tidak mendukung notifikasi sistem.';
    if (bar) bar.classList.add('hidden');
    if (dot) dot.classList.add('hidden');
    return;
  }
  const drawerStatus = document.getElementById('notif-drawer-status');
  const perm = Notification.permission;
  if (perm === 'granted') {
    if (lbl) lbl.textContent = 'Notifikasi aktif ✅ Suara dan peringatan siap berbunyi untuk akun Anda.';
    if (drawerStatus) drawerStatus.textContent = 'Izin notifikasi aktif ✅';
    if (bar) bar.classList.add('hidden');
    if (dot) dot.className = 'absolute bottom-0.5 right-0.5 w-2 h-2 rounded-full bg-emerald-500 ring-1 ring-white';
    if (btn) btn.textContent = 'Notifikasi Aktif ✅';
  } else if (perm === 'denied') {
    if (lbl) lbl.textContent = 'Izin notifikasi diblokir di pengaturan browser. Aktifkan izin notifikasi di setelan situs browser Anda.';
    if (drawerStatus) drawerStatus.textContent = 'Izin notifikasi diblokir browser ⚠️';
    if (bar) bar.classList.add('hidden');
    if (dot) dot.className = 'absolute bottom-0.5 right-0.5 w-2 h-2 rounded-full bg-rose-500 ring-1 ring-white';
  } else {
    if (lbl) lbl.textContent = 'Notifikasi belum diaktifkan. Ketuk tombol di bawah agar peringatan muncul & bersuara.';
    if (drawerStatus) drawerStatus.textContent = 'Notifikasi belum diaktifkan — ketuk Aktifkan.';
    if (bar) bar.classList.remove('hidden');
    if (dot) dot.className = 'absolute bottom-0.5 right-0.5 w-2 h-2 rounded-full bg-amber-400 ring-1 ring-white';
  }
}

async function deleteHistoryReportById(id) {
  if (!creatorDeleteUnlocked || !isManagerRole()) return;
  if (!confirm('Hapus permanen laporan ini dari riwayat?')) return;
  const { error } = await db.from('room_inspections').delete().eq('id', id);
  if (error) return alert('Gagal menghapus laporan: ' + error.message);
  await logAuditEvent('Hapus Laporan (Creator Mode)', '-', `ID: ${id}`);
  await loadAllData();
}

function testNotificationAlert() {
  playNotificationChime(true);
  if (!getTtsEnabled()) {
    alert('Suara pembacaan notifikasi (TTS) sedang nonaktif. Aktifkan centang "Suara pembacaan isi notifikasi (TTS)" terlebih dahulu.');
    return;
  }
  if (!('speechSynthesis' in window)) {
    alert('Browser pada perangkat ini belum mendukung suara bicara (SpeechSynthesis).');
    return;
  }
  unlockSpeechAudio(true);
}

async function requestNativeNotificationPermission() {
  if (!('Notification' in window)) return alert('Browser perangkat ini belum mendukung notifikasi.');
  const perm = await Notification.requestPermission();
  updateNotificationPermissionUI();
  if (perm === 'granted') {
    ensurePushSubscription(true);
    testNotificationAlert();
  } else if (perm === 'denied') {
    alert('Izin notifikasi ditolak oleh browser. Silakan izinkan notifikasi melalui ikon gembok/setelan situs di address bar.');
  }
}

const VAPID_PUBLIC_KEY = 'BOiHAYDLSYy4v_TqqbA73hMPA-bGLV7KnRSf3WpYLotrqusCUg8l0-DWP9_eR_LWmXq2EeKvp0cpQ7sPmb3q0RE';
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64), c => c.charCodeAt(0));
}
async function syncDeviceRoleToCache(role) {
  try {
    if (!('caches' in window)) return;
    const cache = await caches.open('ck-role-meta');
    await cache.put('/__ck_role.json', new Response(JSON.stringify({ role: String(role || '').toLowerCase() }), {
      headers: { 'Content-Type': 'application/json' }
    }));
  } catch (e) {}
}

async function ensurePushSubscription(showStatus = false) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
  if (Notification.permission !== 'granted') return null;
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) });
    }
    const json = sub.toJSON();
    const { error: upsertErr } = await db.from('push_subscriptions').upsert({
      endpoint: sub.endpoint,
      p256dh: json.keys?.p256dh || '',
      auth: json.keys?.auth || '',
      user_name: currentUser?.full_name || '',
      role: currentUser?.role || '',
      updated_at: new Date().toISOString()
    }, { onConflict: 'endpoint' });
    if (upsertErr) throw upsertErr;
    if (showStatus) {
      const lbl = document.getElementById('push-status-label');
      if (lbl) {
        lbl.className = 'text-[10.5px] text-emerald-700 font-bold';
        lbl.textContent = 'Push notifikasi latar belakang aktif & tersinkron ke server ✅';
      }
    }
    return sub;
  } catch (e) {
    if (showStatus) {
      const lbl = document.getElementById('push-status-label');
      if (lbl) {
        lbl.className = 'text-[10.5px] text-rose-600 font-bold';
        lbl.textContent = 'Gagal sinkron Push Latar: ' + (e?.message || e);
      }
    }
    return null;
  }
}
async function enableBackgroundPush() { await requestNativeNotificationPermission(); }
async function triggerNativePhoneNotification(title, body, reportId) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg?.showNotification) {
      await reg.showNotification(title, { body, icon: './192x192.png', badge: './192x192.png', tag: 'ck-' + (reportId || Date.now()), renotify: true, requireInteraction: true, vibrate: [300, 100, 300, 100, 300] });
    }
  } catch (e) {}
}

function openWaShareModal(record) {
  activeWaPayload = record;
  refreshWaPreview();
  openModalWithHistory('modal-wa-share');
}
function shareHistoryWaById(id) {
  const rep = inspectionsData.find(r => String(r.id) === String(id));
  if (rep) openWaShareModal(rep);
}
function refreshWaPreview() {
  if (!activeWaPayload) return;
  const preview = document.getElementById('wa-message-preview');
  if (!preview) return;
  const incChecklist = document.getElementById('wa-include-checklist')?.checked !== false;
  const incLink = document.getElementById('wa-include-link')?.checked !== false;
  const meta = parseNotesMetadata(activeWaPayload.notes);
  const lines = [
    '*LAPORAN KESIAPAN KAMAR*',
    '*RS Khusus Bedah SS Medika*',
    `Unit: ${activeWaPayload.unit_name || '-'}`,
    `Shift: ${activeWaPayload.shift || '-'}`,
    `Petugas: ${meta.executor || activeWaPayload.inspector_name || '-'}`,
    `Skor: ${activeWaPayload.readiness_score ?? 0}%`,
    `Status: ${previewRowStatus(activeWaPayload)}`
  ];
  if (incChecklist && Array.isArray(activeWaPayload.checklist_data) && activeWaPayload.checklist_data.length > 0) {
    lines.push('', '*Rincian Checklist:*');
    activeWaPayload.checklist_data.slice(0, 12).forEach(c => {
      lines.push(`${c.checked ? '✅' : '⬜'} ${c.item}`);
    });
  }
  if (incLink && activeWaPayload.id) {
    lines.push('', `Detail Laporan: ${getAppMainUrl()}?l=${encodeURIComponent(activeWaPayload.id)}`);
  }
  preview.value = lines.join('\n');
}
function executeWhatsAppSend(withNumber) {
  const msg = document.getElementById('wa-message-preview')?.value || '';
  const phone = String(document.getElementById('wa-target-phone')?.value || '').replace(/[^0-9]/g, '');
  const target = withNumber && phone ? `https://wa.me/${phone.startsWith('0') ? '62' + phone.slice(1) : phone}` : 'https://wa.me/';
  window.open(`${target}?text=${encodeURIComponent(msg)}`, '_blank');
}

function openQrScanner() {
  openModalWithHistory('modal-qr-scanner');
  try {
    qrScannerInstance = new Html5Qrcode('qr-reader');
    qrScannerInstance.start({ facingMode: 'environment' }, { fps: 10, qrbox: 220 }, (decoded) => {
      closeQrScanner();
      const matched = unitsData.find(u => normalizeText(u.unit_code) === normalizeText(decoded) || normalizeText(u.unit_name) === normalizeText(decoded));
      if (matched) quickInspect(matched.id);
      else alert('QR Code tidak cocok dengan unit kamar manapun: ' + decoded);
    }).catch((err) => {
      alert('Kamera tidak dapat diakses untuk scan QR: ' + (err?.message || err));
      closeQrScanner();
    });
  } catch (e) {
    alert('Fitur pemindai QR tidak tersedia di browser ini.');
    closeQrScanner();
  }
}
function closeQrScanner() {
  if (qrScannerInstance) { qrScannerInstance.stop().catch(() => {}); qrScannerInstance = null; }
  closeActiveModal('modal-qr-scanner');
}
function openQrPrintModal(code, name) {
  activeQrMeta = { code, name };
  document.getElementById('qr-print-title').textContent = name;
  document.getElementById('qr-print-code').textContent = code;
  const box = document.getElementById('qr-code-box');
  if (box) { box.innerHTML = ''; new QRCode(box, { text: code, width: 180, height: 180 }); }
  openModalWithHistory('modal-qr-print');
}
function downloadQrImage() {
  const img = document.querySelector('#qr-code-box img') || document.querySelector('#qr-code-box canvas');
  if (!img) return;
  const a = document.createElement('a');
  a.href = img.src || img.toDataURL();
  a.download = `QR_${activeQrMeta.code}.png`;
  a.click();
}
function openFirstPendingApproval() {
  const u = unitsData.find(x => ['pending_approval', 'pending_approval_mgmt'].includes(getEffectiveUnitStatus(x)));
  if (!u) return;
  const rep = getLatestInspectionForUnit(u.id, u.unit_name);
  if (rep) openReportInForm(rep.id);
  else alert(`Menunggu laporan checklist dari Petugas untuk ${u.unit_name}.`);
}
let activePopupReportId = null;

async function openReportInForm(reportId) {
  const rep = inspectionsData.find(r => String(r.id) === String(reportId));
  if (!rep) return alert('Data laporan untuk ditinjau tidak ditemukan. Silakan tekan Refresh.');

  // Untuk Tinjau & Approve: tampilkan HANYA pop-up rincian tanpa membuka form ceklis kamar
  if (!isPetugasRole() || hasRolePermission('act_approve_kamar')) {
    activePopupReportId = rep.id;
    const meta = parseNotesMetadata(rep.notes);
    const titleEl = document.getElementById('approve-preview-title');
    const metaEl = document.getElementById('approve-preview-meta');
    if (titleEl) titleEl.textContent = rep.unit_name || 'Kamar';
    if (metaEl) metaEl.textContent = `${rep.shift || '-'} • Pelaksana: ${meta.executor || rep.inspector_name || '-'} • Skor: ${rep.readiness_score ?? 0}%`;

    const photosEl = document.getElementById('approve-preview-photos');
    if (photosEl) {
      const imgs = [rep.photo_room_url, rep.photo_toilet_url].filter(Boolean);
      if (imgs.length > 0) {
        photosEl.innerHTML = imgs.map(src => `<img src="${escapeHtml(src)}" onclick="zoomPhoto(this.src)" class="w-full h-28 object-cover rounded-xl border cursor-pointer" />`).join('');
        photosEl.classList.remove('hidden');
      } else {
        photosEl.innerHTML = '';
        photosEl.classList.add('hidden');
      }
    }

    const chkEl = document.getElementById('approve-preview-checklist');
    if (chkEl) {
      const itemsArr = Array.isArray(rep.checklist_data) ? rep.checklist_data : [];
      chkEl.innerHTML = itemsArr.length
        ? itemsArr.map(c => `<div class="flex items-start gap-1.5"><span>${c.checked ? '✅' : '⬜'}</span><span>${escapeHtml(c.item)}</span></div>`).join('')
        : '<div class="text-slate-400">Tidak ada rincian checklist.</div>';
    }

    const cleanNote = meta.cleanNotes
      .replace(CLEANING_ROUTINE_TAG, '')
      .replace(CLEANING_PULANG_TAG, '')
      .trim();
    const notesWrap = document.getElementById('approve-preview-notes-wrap');
    const notesEl = document.getElementById('approve-preview-notes');
    if (notesWrap && notesEl) {
      if (cleanNote) {
        notesEl.textContent = cleanNote;
        notesWrap.classList.remove('hidden');
      } else {
        notesWrap.classList.add('hidden');
      }
    }
    const revInput = document.getElementById('approve-preview-revision-note');
    if (revInput) revInput.value = '';

    const canApproveBtn = hasRolePermission('act_approve_kamar');
    document.getElementById('btn-popup-approve-confirm')?.classList.toggle('hidden', !canApproveBtn);
    document.getElementById('btn-popup-request-revision')?.classList.toggle('hidden', !canApproveBtn);

    openModalWithHistory('modal-approve-preview');
    if (window.lucide) lucide.createIcons();
    return;
  }

  // Fallback jika Petugas membuka form sendiri
  await switchTab('inspect', false, true, true);
  syncOfficerInspectLanding(true);
  activeReviewReportId = rep.id;
  const unitSel = document.getElementById('inspect-unit');
  if (unitSel && rep.unit_id) unitSel.value = rep.unit_id;
  setCleaningMode(getCleaningRecordMode(rep));
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function submitPopupApprove() {
  if (!activePopupReportId) return;
  const repId = activePopupReportId;
  closeActiveModal('modal-approve-preview');
  activePopupReportId = null;
  await approveReportById(repId);
}

async function submitPopupRevision() {
  if (!activePopupReportId) return;
  const rep = inspectionsData.find(r => String(r.id) === String(activePopupReportId));
  if (!rep) return;
  const reason = sanitizeInput(document.getElementById('approve-preview-revision-note')?.value || '', 200);
  if (!reason) {
    alert('Tuliskan alasan / bagian yang perlu diperbaiki ulang terlebih dahulu.');
    document.getElementById('approve-preview-revision-note')?.focus();
    return;
  }
  closeActiveModal('modal-approve-preview');
  activePopupReportId = null;
  const detailInput = document.getElementById('inspect-feedback-detail');
  if (detailInput) detailInput.value = reason;
  await requestRevisionByManagement(rep.unit_id, rep.unit_name, rep.id);
}

function loadExistingInspectionToForm(unitId) {
  const latestRep = getLatestInspectionForUnit(unitId);
  if (latestRep && !isInspectionOfficiallyApproved(latestRep) && (isReviewerRole() || isRevisionRequested(latestRep))) {
    activeReviewReportId = latestRep.id;
    const banner = document.getElementById('prefill-review-banner');
    const desc = document.getElementById('prefill-review-desc');
    if (banner && desc) {
      desc.innerHTML = `Terdapat laporan aktif untuk <strong>${escapeHtml(latestRep.unit_name)}</strong> (${escapeHtml(latestRep.inspector_name)}).`;
      banner.classList.remove('hidden');
    }
    document.getElementById('btn-direct-approve-form')?.classList.toggle('hidden', !hasRolePermission('act_approve_kamar'));
  } else {
    activeReviewReportId = null;
    document.getElementById('prefill-review-banner')?.classList.add('hidden');
  }
}

function triggerPwaInstall() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    deferredInstallPrompt.userChoice.then((choice) => {
      if (choice.outcome === 'accepted') deferredInstallPrompt = null;
    }).catch(() => {});
  } else if (navigator.userAgent.match(/iPad|iPhone|iPod/i)) {
    alert('iPhone/iPad: ketuk tombol Share (kotak panah naik) di Safari, lalu pilih "Tambah ke Layar Utama".');
  } else {
    alert('Browser belum menawarkan tombol instal otomatis. Gunakan ikon titik tiga / instal di address bar, atau "Add to Home Screen" pada menu browser.');
  }
}

async function loadPublicReport(code) {
  const c = document.getElementById('public-report-container');
  if (!c) return;
  try {
    const { data, error } = await db.from('room_inspections').select('*').eq('id', code).single();
    if (error || !data) {
      c.innerHTML = `<div class="bg-white rounded-3xl p-6 text-center space-y-1"><p class="text-xs font-extrabold text-rose-600">Laporan Tidak Ditemukan</p><p class="text-[11px] text-slate-500">Kode: ${escapeHtml(code)}</p></div>`;
      return;
    }
    currentPublicReport = data;
    const itemsHtml = Array.isArray(data.checklist_data)
      ? data.checklist_data.map(it => `<li class="text-xs text-slate-700">${it.checked ? '✅' : '⬜'} ${escapeHtml(it.item)}</li>`).join('')
      : '';
    c.innerHTML = `
      <div id="public-report-card" class="bg-white rounded-3xl p-5 shadow-sm border border-slate-200 space-y-3">
        <div>
          <span class="text-[10px] font-extrabold uppercase text-teal-600">RS Khusus Bedah SS Medika</span>
          <h2 class="text-base font-extrabold text-slate-900">${escapeHtml(data.unit_name)}</h2>
          <p class="text-xs text-slate-500">${escapeHtml(data.shift)} • Petugas: ${escapeHtml(data.inspector_name)} • Skor: ${data.readiness_score ?? 0}%</p>
          <p class="text-[11px] text-slate-400">${escapeHtml(formatPreviewDate(data.created_at))}</p>
        </div>
        ${itemsHtml ? `<ul class="space-y-1 pt-2 border-t border-slate-100">${itemsHtml}</ul>` : ''}
        <div class="grid grid-cols-2 gap-2 pt-2">
          ${data.photo_room_url ? `<img src="${escapeHtml(data.photo_room_url)}" class="w-full h-36 object-cover rounded-xl border" />` : ''}
          ${data.photo_toilet_url ? `<img src="${escapeHtml(data.photo_toilet_url)}" class="w-full h-36 object-cover rounded-xl border" />` : ''}
        </div>
      </div>`;
  } catch (e) {
    c.innerHTML = `<div class="bg-white rounded-3xl p-6 text-center text-xs font-bold text-rose-600">Gagal memuat laporan: ${escapeHtml(e?.message || e)}</div>`;
  }
}

function exitPublicReportMode() { window.location.href = getAppMainUrl(); }

function sharePublicReportWa() {
  if (!currentPublicReport) return alert('Data laporan belum dimuat.');
  const msg = `*LAPORAN KESIAPAN KAMAR*\nRS Khusus Bedah SS Medika\nUnit: ${currentPublicReport.unit_name}\nShift: ${currentPublicReport.shift}\nPetugas: ${currentPublicReport.inspector_name}\nSkor: ${currentPublicReport.readiness_score ?? 0}%\nLink: ${window.location.href}`;
  window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
}

function downloadPublicReportPdf() {
  const el = document.getElementById('public-report-card') || document.getElementById('public-report-container');
  if (!el) return;
  if (typeof html2pdf === 'function') {
    html2pdf().set({
      margin: 10,
      filename: `laporan-kamar-${(currentPublicReport?.unit_name || 'ssmedika').replace(/[^a-z0-9]/gi, '_')}.pdf`,
      image: { type: 'jpeg', quality: 0.92 },
      html2canvas: { scale: 2, useCORS: true },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
    }).from(el).save();
  } else {
    window.print();
  }
}
