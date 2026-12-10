const APP_VERSION = '9.5';
const SUPABASE_URL = 'https://ymxpxrrjxnujygabrhsg.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_AXcmTZqRh9W-Qs0yoEcUdQ_bxLpar50';
const AUTH_EMAIL_DOMAIN = '@ssmedika.local';
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false
  }
});

// ==================== KEAMANAN APLIKASI & SANITASI XSS ====================
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const SESSION_TIMEOUT_MS = 12 * 60 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_LOCK_MS = 60 * 1000;

function checkLoginRateLimit() {
  const lockUntil = Number(localStorage.getItem('ck_login_lock_until') || 0);
  if (Date.now() < lockUntil) {
    const sec = Math.ceil((lockUntil - Date.now()) / 1000);
    throw new Error(`Terlalu banyak percobaan gagal. Silakan tunggu ${sec} detik demi keamanan.`);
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

function isSessionExpired() {
  const loginTs = Number(localStorage.getItem('ck_session_ts') || 0);
  if (!loginTs) return false;
  return (Date.now() - loginTs) > SESSION_TIMEOUT_MS;
}

(async function autoClearOldCache() {
  try {
    if (localStorage.getItem('ck_ver') !== APP_VERSION) {
      localStorage.setItem('ck_ver', APP_VERSION);
      if ('caches' in window) {
        const keys = await caches.keys();
        for (const k of keys) await caches.delete(k);
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const r of regs) await r.update();
      }
    }
  } catch (e) {}
})();

const CREATOR_PIN = '1908';
let creatorDeleteUnlocked = false;
let secretTapCount = 0;
let secretTapTimer = null;

const SHIFT_CATEGORY_KEY = '__SHIFT__';
const APPROVAL_CONFIG_KEY = '__CONFIG_APPROVAL__';
const DAMAGE_CATEGORY_KEY = '__KATEGORI_KERUSAKAN__';
const FIX_CHECKLIST_KEY = '__KATEGORI_PERBAIKAN__';
const REPAIR_RECORD_TAG = '[JENIS_LAPORAN: CEK_PERBAIKAN]';
const CHECKOUT_RECORD_TAG = '[JENIS_LAPORAN: PASIEN_PULANG]';
const NURSE_REQ_TAG = '[JENIS_LAPORAN: PERMINTAAN_PERAWAT]';
const CLEANING_ROUTINE_TAG = '[JENIS_LAPORAN: PEMBERSIHAN_RUTIN]';
const CLEANING_PULANG_TAG = '[JENIS_LAPORAN: PEMBERSIHAN_PASIEN_PULANG]';

const DEFAULT_DAMAGE_CATEGORIES = [
  'Kelistrikan & Lampu',
  'AC & Sirkulasi Udara',
  'Sanitasi, Keran & Toilet',
  'Bed Pasien, Pintu & Furnitur',
  'Gas Medis & Nurse Call',
  'Lainnya'
];

const DEFAULT_FIX_CHECKLIST_ITEMS = [
  'Kerusakan utama sudah diperbaiki sesuai keluhan perawat',
  'Fungsi komponen/alat sudah diuji coba dan berjalan normal',
  'Tidak ada lagi kebocoran, getaran, suara berisik, atau bahaya lain',
  'Sisa bahan/perkakas kerja dibersihkan dari area kamar',
  'Foto bukti kondisi awal (rusak) dan sesudah diperbaiki sudah diunggah'
];

let requireApprovalMode = localStorage.getItem('ck_require_approval') !== 'false';

const NURSE_REQUEST_TYPES = {
  siapkan: {
    key: 'siapkan',
    label: 'Siapkan Kamar',
    shortTag: 'SIAPKAN KAMAR',
    badgeClass: 'bg-sky-100 text-sky-800 border-sky-300',
    toastTitle: 'SIAPKAN KAMAR 🛏️',
    speak: (roomLabel, extra) => extra
      ? `Perhatian petugas, tolong siapkan kamar ${roomLabel}. Tambahan dari perawat: ${extra}.`
      : `Perhatian petugas, tolong siapkan kamar ${roomLabel} untuk pasien baru.`
  },
  teknisi: {
    key: 'teknisi',
    label: 'Panggil Teknisi Perbaikan',
    shortTag: 'PANGGIL TEKNISI',
    badgeClass: 'bg-purple-100 text-purple-800 border-purple-300',
    toastTitle: 'PANGGIL TEKNISI 🔧',
    speak: (roomLabel, extra) => extra
      ? `Perhatian teknisi, ada panggilan perbaikan di kamar ${roomLabel}. Keluhan: ${extra}.`
      : `Perhatian teknisi, segera cek perbaikan fasilitas di kamar ${roomLabel}.`
  },
  bersihkan: {
    key: 'bersihkan',
    label: 'Ruangan Minta Dibersihkan',
    shortTag: 'MINTA DIBERSIHKAN',
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-300',
    toastTitle: 'MINTA DIBERSIHKAN 🧹',
    speak: (roomLabel, extra) => extra
      ? `Perhatian petugas, ruangan kamar ${roomLabel} minta dibersihkan. Bagian yang perlu dibersihkan: ${extra}.`
      : `Perhatian petugas, ruangan kamar ${roomLabel} minta dibersihkan.`
  },
  pulang: {
    key: 'pulang',
    label: 'Pasien Pulang',
    shortTag: 'PASIEN PULANG',
    badgeClass: 'bg-orange-100 text-orange-800 border-orange-300',
    toastTitle: 'PASIEN PULANG 🚪',
    speak: (roomLabel) => `Perhatian petugas, pasien kamar ${roomLabel} sudah pulang, tolong segera dibersihkan.`
  }
};

const DEFAULT_SHIFTS = [
  { id: 'def-pagi', name: 'Shift Pagi', hours: '07:00 - 14:00', isLocal: true },
  { id: 'def-siang', name: 'Shift Siang', hours: '14:00 - 21:00', isLocal: true },
  { id: 'def-malam', name: 'Shift Malam', hours: '21:00 - 07:00', isLocal: true }
];

function getInitialShifts() {
  try {
    const saved = JSON.parse(localStorage.getItem('ck_shifts') || 'null');
    if (Array.isArray(saved) && saved.length > 0) return saved;
  } catch (e) {}
  return [...DEFAULT_SHIFTS];
}

let shiftsData = getInitialShifts();
let currentUser = JSON.parse(localStorage.getItem('ck_user') || 'null');
if (currentUser && isSessionExpired()) {
  localStorage.removeItem('ck_user');
  localStorage.removeItem('ck_session_ts');
  currentUser = null;
}

let unitsData = [];
let itemsData = [];
let inspectionsData = [];
let usersData = [];
let watermarkedPhotos = { room: null, toilet: null };
let repairPhotos = { before: null, after: null };
let activeRepairReportId = null;
let repairChecklistState = [];
let activeCleaningMode = 'rutin';
let activeRepairListTab = 'active';
let activeOfficerTaskTab = 'active';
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

let realtimeChannel = null;
let pollingInterval = null;
let lastKnownReportId = localStorage.getItem('ck_last_seen_id') || null;
let unreadNotifCount = 0;
let latestNotifReport = null;
let toastTimeout = null;

if (window.lucide) lucide.createIcons();

// ==================== MESIN SUARA LANTANG & JELAS BAHASA INDONESIA ====================
function extractSpokenRoomLabel(unitName) {
  const raw = String(unitName || '').trim();
  const numMatch = raw.match(/(?:kamar|kmr|ruang)?\s*(\d+[a-zA-Z]?)/i);
  if (numMatch && numMatch[1]) {
    return `nomor ${numMatch[1]}`;
  }
  return raw.replace(/^kamar\s*/i, '');
}

function speakIndonesianAlert(text) {
  if (!text || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'id-ID';
    utter.rate = 0.90;
    utter.pitch = 1.08;
    utter.volume = 1.0;

    const voices = window.speechSynthesis.getVoices();
    const idVoice = voices.find(v => (v.lang || '').toLowerCase().includes('id'));
    if (idVoice) utter.voice = idVoice;

    setTimeout(() => {
      try { window.speechSynthesis.speak(utter); } catch (e) {}
    }, 280);
  } catch (e) {}
}

if ('speechSynthesis' in window) {
  window.speechSynthesis.onvoiceschanged = () => {
    try { window.speechSynthesis.getVoices(); } catch (e) {}
  };
}

function getUnitFloorAndRoomText(unitOrName, unitId = null) {
  const unitObj = unitsData.find(u =>
    (unitId && String(u.id) === String(unitId)) ||
    normalizeText(u.unit_name) === normalizeText(unitOrName)
  );
  const rawName = unitObj?.unit_name || String(unitOrName || '');
  const floorRaw = String(unitObj?.floor || '').trim();
  const roomSpoken = extractSpokenRoomLabel(rawName);
  const floorSpoken = floorRaw
    ? (floorRaw.toLowerCase().includes('lantai') ? floorRaw : `lantai ${floorRaw}`)
    : '';
  return {
    unitObj,
    rawName,
    floorRaw,
    spokenLocation: floorSpoken ? `${roomSpoken} ${floorSpoken}` : roomSpoken
  };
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
    .replace(/\[REQ_TYPE:\s*[a-z]+\]/gi, '')
    .replace(/\[TEKNISI_ITEMS:[^\]]*\]/gi, '')
    .trim();

  const techItemsMatch = notesStr.match(/\[TEKNISI_ITEMS:\s*([^\]]+)\]/i);
  const techItemsText = techItemsMatch ? techItemsMatch[1].trim() : '';

  if (notesStr.includes('[REQ_TYPE: siapkan]') || shiftStr.startsWith('Siapkan Kamar')) {
    let kalimat = `Perhatian petugas, siapkan kamar ${loc.spokenLocation} untuk pasien baru.`;
    if (cleanExtra) kalimat += ` Catatan perawat: ${cleanExtra}.`;
    if (techItemsText) kalimat += ` Tugas pengecekan teknisi: ${techItemsText}.`;
    return kalimat;
  }
  if (notesStr.includes('[REQ_TYPE: teknisi]') || shiftStr.startsWith('Panggil Teknisi')) {
    return `Perhatian teknisi, ada panggilan pengecekan dan perbaikan di kamar ${loc.spokenLocation}. Bagian yang harus dicek: ${cleanExtra || meta.feedbackDetail || 'fasilitas kamar'}.`;
  }
  if (notesStr.includes('[REQ_TYPE: bersihkan]') || shiftStr.startsWith('Minta Dibersihkan')) {
    return `Perhatian petugas kebersihan, kamar ${loc.spokenLocation} minta dibersihkan. ${cleanExtra || meta.feedbackDetail || ''}`;
  }
  if (notesStr.includes('[REQ_TYPE: pulang]') || notesStr.includes(CHECKOUT_RECORD_TAG) || shiftStr.startsWith('Pasien Pulang')) {
    return `Perhatian petugas kebersihan, pasien kamar ${loc.spokenLocation} sudah pulang. Segera bersihkan kamar agar kembali kosong.`;
  }
  if (isRepairRecord(report)) {
    const detail = cleanExtra || meta.feedbackDetail || 'pengecekan fasilitas';
    return report.final_status === 'siap'
      ? `Perhatian, tugas teknisi di kamar ${loc.spokenLocation} sudah selesai dikerjakan.`
      : `Perhatian teknisi, siapkan dan cek kamar ${loc.spokenLocation}. Bagian yang harus dicek teknisi: ${detail}.`;
  }
  if (isInspectionOfficiallyApproved(report)) {
    return `Kamar ${loc.spokenLocation} sudah dikonfirmasi dan berstatus siap pakai.`;
  }
  if (isRevisionRequested(report)) {
    return `Perhatian petugas, kamar ${loc.spokenLocation} diminta perbaikan ulang oleh perawat.`;
  }
  return `Perhatian perawat, kamar ${loc.spokenLocation} sudah selesai disiapkan petugas dan menunggu konfirmasi siap pakai.`;
}

// ==================== PEMISAHAN ITEM CEKLIS ====================
let activeMasterItemFilter = 'all';

const DEFAULT_RUTIN_ITEMS = [
  { item_name: 'Kloset Bersih & Tidak Berbau', category: 'Toilet', is_critical: true },
  { item_name: 'Air Mengalir Lancar & Wastafel Kering', category: 'Toilet', is_critical: true },
  { item_name: 'Lampu & Stopkontak Berfungsi Normal', category: 'Kamar', is_critical: true },
  { item_name: 'TV & Remote Berfungsi Baik', category: 'Kamar', is_critical: false },
  { item_name: 'AC Dingin & Sirkulasi Udara Baik', category: 'Kamar', is_critical: true }
];

const DEFAULT_PULANG_ITEMS = [
  { item_name: 'Pengosongan Tempat Tidur & Dekontaminasi Matras', category: 'PULANG::Sanitasi', is_critical: true },
  { item_name: 'Penggantian Sprei, Sarung Bantal & Selimut Baru', category: 'PULANG::Linen', is_critical: true },
  { item_name: 'Sanitasi Menyeluruh Kamar Mandi & Lantai', category: 'PULANG::Toilet', is_critical: true },
  { item_name: 'Pembersihan & Disinfeksi Meja & Lemari Pasien', category: 'PULANG::Kamar', is_critical: true },
  { item_name: 'Pengosongan Tempat Sampah Infeksius & Non-Infeksius', category: 'PULANG::Sanitasi', is_critical: true }
];

function parseItemCategoryMeta(rawCategory) {
  const cat = String(rawCategory || 'Kebersihan').trim();
  if (cat.startsWith('PULANG::')) {
    return { processType: 'pulang', areaLabel: cat.slice(8).trim() || 'Sanitasi' };
  }
  if (cat.startsWith('RUTIN::')) {
    return { processType: 'rutin', areaLabel: cat.slice(7).trim() || 'Kebersihan' };
  }
  return { processType: 'rutin', areaLabel: cat };
}

function encodeItemCategoryMeta(processType, areaLabel) {
  const cleanArea = String(areaLabel || 'Kebersihan').replace(/^(PULANG|RUTIN)::/i, '').trim() || 'Kebersihan';
  return processType === 'pulang' ? `PULANG::${cleanArea}` : cleanArea;
}

async function ensureDefaultChecklistItemsInDb() {
  if (!navigator.onLine || !isManagerRole()) return;
  try {
    const realItems = itemsData.filter(i => !isSystemMetaCategory(i.category));
    const hasRutin = realItems.some(i => parseItemCategoryMeta(i.category).processType === 'rutin');
    const hasPulang = realItems.some(i => parseItemCategoryMeta(i.category).processType === 'pulang');
    const toInsert = [];
    if (!hasRutin) toInsert.push(...DEFAULT_RUTIN_ITEMS);
    if (!hasPulang) toInsert.push(...DEFAULT_PULANG_ITEMS);
    if (toInsert.length > 0) {
      const { data, error } = await db.from('master_items').insert(toInsert).select();
      if (!error && Array.isArray(data) && data.length > 0) {
        itemsData = itemsData.concat(data);
      }
    }
  } catch (e) {}
}

function setMasterItemFilter(filterVal) {
  activeMasterItemFilter = filterVal;
  ['all', 'rutin', 'pulang'].forEach(k => {
    const btn = document.getElementById(`filter-master-item-${k}`);
    if (btn) btn.classList.toggle('subtab-btn-active', k === filterVal);
  });
  renderMasterItems();
}

function isSystemMetaCategory(category) {
  return category === SHIFT_CATEGORY_KEY || category === APPROVAL_CONFIG_KEY ||
    category === DAMAGE_CATEGORY_KEY || category === FIX_CHECKLIST_KEY;
}

function isRepairRecord(rep) {
  if (!rep) return false;
  return String(rep.notes || '').includes(REPAIR_RECORD_TAG) || String(rep.shift || '').startsWith('Perbaikan');
}

function isNurseRequestRecord(rep) {
  if (!rep) return false;
  const n = String(rep.notes || '');
  const s = String(rep.shift || '');
  return n.includes(NURSE_REQ_TAG) || n.includes(CHECKOUT_RECORD_TAG) ||
    s.startsWith('Pasien Pulang') || s.startsWith('Siapkan Kamar') ||
    s.startsWith('Panggil Teknisi') || s.startsWith('Minta Dibersihkan');
}

function isCheckoutRecord(rep) {
  return isNurseRequestRecord(rep);
}

function getNurseRequestTypeFromString(str) {
  const s = String(str || '');
  if (s.includes('[REQ_TYPE: siapkan]') || s.startsWith('Siapkan Kamar')) return NURSE_REQUEST_TYPES.siapkan;
  if (s.includes('[REQ_TYPE: teknisi]') || s.startsWith('Panggil Teknisi')) return NURSE_REQUEST_TYPES.teknisi;
  if (s.includes('[REQ_TYPE: bersihkan]') || s.startsWith('Minta Dibersihkan')) return NURSE_REQUEST_TYPES.bersihkan;
  if (s.includes('[REQ_TYPE: pulang]') || s.includes(CHECKOUT_RECORD_TAG) || s.startsWith('Pasien Pulang')) return NURSE_REQUEST_TYPES.pulang;
  return NURSE_REQUEST_TYPES.pulang;
}

function getRoomChecklistReports() {
  return inspectionsData.filter(r => !isRepairRecord(r) && !isNurseRequestRecord(r));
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

function getCleaningCompletionReports() {
  return getRoomChecklistReports();
}

function getDamageCategoryList() {
  return itemsData.filter(i => i.category === DAMAGE_CATEGORY_KEY).map(i => ({ id: i.id, name: i.item_name }));
}

function getFixChecklistList() {
  return itemsData.filter(i => i.category === FIX_CHECKLIST_KEY).map(i => ({ id: i.id, name: i.item_name, critical: !!i.is_critical }));
}

function syncApprovalConfigFromItems() {
  const cfgRow = itemsData.find(i => i.category === APPROVAL_CONFIG_KEY);
  if (cfgRow) {
    requireApprovalMode = String(cfgRow.item_name).toUpperCase() !== 'OFF';
    localStorage.setItem('ck_require_approval', requireApprovalMode ? 'true' : 'false');
  }
  renderApprovalToggleCard();
}

function renderApprovalToggleCard() {
  const masterSection = document.getElementById('tab-master');
  if (!masterSection) return;

  let card = document.getElementById('approval-mode-config-card');
  if (!card) {
    card = document.createElement('div');
    card.id = 'approval-mode-config-card';
    masterSection.insertBefore(card, masterSection.firstChild);
  }

  if (!isManagerRole()) {
    card.classList.add('hidden');
    return;
  }

  card.classList.remove('hidden');
  card.innerHTML = `
    <div class="glass-card rounded-3xl p-4 sm:p-5 shadow-sm border ${requireApprovalMode ? 'border-indigo-200 bg-indigo-50/40' : 'border-emerald-200 bg-emerald-50/40'} mb-4">
      <div class="flex items-center justify-between gap-3">
        <div class="space-y-1">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-xs sm:text-sm font-extrabold text-slate-900">Mode Alur Kerja Perawat (Instruksi &amp; Verifikasi)</span>
            <span class="text-[9.5px] font-extrabold px-2 py-0.5 rounded-full ${requireApprovalMode ? 'bg-indigo-600 text-white' : 'bg-emerald-600 text-white'}">
              ${requireApprovalMode ? 'ON (AKTIF)' : 'OFF (MANDIRI)'}
            </span>
          </div>
          <p class="text-[11px] text-slate-600 leading-relaxed">
            ${requireApprovalMode
              ? '<strong>ON:</strong> Alur standar aktif. Petugas menunggu instruksi/approve Perawat &amp; Teknisi mengikuti alur panggilan Perawat.'
              : '<strong>OFF:</strong> Alur Perawat dinonaktifkan. Petugas Kebersihan langsung mengisi Form Ceklis &amp; kamar otomatis berstatus <strong>Selesai Dibersihkan / Siap</strong>. Teknisi dapat membuat &amp; menyelesaikan tiket perbaikan secara mandiri.'}
          </p>
        </div>
        <button type="button" id="btn-toggle-approval-mode" onclick="toggleApprovalMode()" aria-label="Toggle Mode Alur Kerja Perawat"
          class="relative inline-flex h-8 w-14 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${requireApprovalMode ? 'bg-indigo-600' : 'bg-emerald-600'}">
          <span class="pointer-events-none inline-block h-7 w-7 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out ${requireApprovalMode ? 'translate-x-6' : 'translate-x-0'}"></span>
        </button>
      </div>
    </div>
  `;
}

async function toggleApprovalMode() {
  if (!isManagerRole()) return;
  const btn = document.getElementById('btn-toggle-approval-mode');
  if (btn) btn.disabled = true;

  const nextState = !requireApprovalMode;
  requireApprovalMode = nextState;
  localStorage.setItem('ck_require_approval', nextState ? 'true' : 'false');
  renderApprovalToggleCard();
  populateOfficerDropdown();
  renderDashboard();
  syncOfficerInspectLanding(false);
  renderRepairHistoryList();
  if (activeRepairReportId) openRepairReportInForm(activeRepairReportId);

  if (navigator.onLine) {
    try {
      const valueStr = nextState ? 'ON' : 'OFF';
      const existingCfg = itemsData.find(i => i.category === APPROVAL_CONFIG_KEY);
      if (existingCfg) {
        await db.from('master_items').update({ item_name: valueStr }).eq('id', existingCfg.id);
        existingCfg.item_name = valueStr;
      } else {
        const { data } = await db.from('master_items').insert([{
          item_name: valueStr,
          category: APPROVAL_CONFIG_KEY,
          is_critical: false
        }]).select();
        if (Array.isArray(data) && data[0]) itemsData.push(data[0]);
      }
    } catch (e) {}
  }

  if (btn) btn.disabled = false;
  playNotificationChime();
}

// Adapter untuk checkbox ganda di kartu Pengaturan Approval
async function toggleApprovalSetting(key, checked) {
  if (!isManagerRole()) return;
  localStorage.setItem(key === 'require_nurse_approval' ? 'ck_require_nurse_approval' : 'ck_require_mgmt_approval', checked ? 'true' : 'false');
  if (key === 'require_nurse_approval') {
    requireApprovalMode = !!checked;
    localStorage.setItem('ck_require_approval', checked ? 'true' : 'false');
    renderApprovalToggleCard();
    renderDashboard();
    if (navigator.onLine) {
      try {
        const valueStr = checked ? 'ON' : 'OFF';
        const existingCfg = itemsData.find(i => i.category === APPROVAL_CONFIG_KEY);
        if (existingCfg) await db.from('master_items').update({ item_name: valueStr }).eq('id', existingCfg.id);
        else await db.from('master_items').insert([{ item_name: valueStr, category: APPROVAL_CONFIG_KEY, is_critical: false }]);
      } catch (e) {}
    }
  }
}

async function ensureDefaultShiftsInDb() {
  if (!navigator.onLine || !isManagerRole()) return;
  try {
    const dbShifts = itemsData.filter(i => i.category === SHIFT_CATEGORY_KEY);
    if (dbShifts.length === 0) {
      const seedPayload = DEFAULT_SHIFTS.map(s => ({
        item_name: `${s.name}||${s.hours}`,
        category: SHIFT_CATEGORY_KEY,
        is_critical: false
      }));
      const { data, error } = await db.from('master_items').insert(seedPayload).select();
      if (!error && Array.isArray(data) && data.length > 0) {
        itemsData = itemsData.concat(data);
      }
    }
  } catch (e) {}
}

function rebuildShiftsFromItems() {
  const dbShifts = itemsData.filter(i => i.category === SHIFT_CATEGORY_KEY);
  if (dbShifts.length > 0) {
    shiftsData = dbShifts.map(r => {
      const parts = String(r.item_name || '').split('||');
      return {
        id: r.id,
        name: (parts[0] || '').trim(),
        hours: (parts[1] || '').trim(),
        isLocal: false
      };
    });
    localStorage.setItem('ck_shifts', JSON.stringify(shiftsData));
  } else if (!Array.isArray(shiftsData) || shiftsData.length === 0) {
    shiftsData = getInitialShifts();
  }
  populateShiftDropdown();
  renderMasterShifts();
}

function populateShiftDropdown() {
  const sel = document.getElementById('inspect-shift');
  if (!sel) return;
  const prevVal = sel.value;
  sel.innerHTML = shiftsData.map(s => {
    const label = s.hours ? `${s.name} (${s.hours})` : s.name;
    return `<option value="${escapeHtml(s.name)}">${escapeHtml(label)}</option>`;
  }).join('');
  if (prevVal) {
    if (!Array.from(sel.options).some(o => o.value === prevVal)) {
      const opt = document.createElement('option');
      opt.value = prevVal;
      opt.textContent = prevVal;
      sel.prepend(opt);
    }
    sel.value = prevVal;
  }
}

function renderMasterShifts() {
  const list = document.getElementById('master-shift-list');
  if (!list) return;
  if (!Array.isArray(shiftsData) || shiftsData.length === 0) {
    shiftsData = getInitialShifts();
  }
  list.innerHTML = shiftsData.map(s => `
    <div class="py-3 flex items-center justify-between gap-2">
      <div>
        <p class="text-xs font-extrabold text-slate-900">${escapeHtml(s.name)}</p>
        <p class="text-[11px] text-slate-500">${escapeHtml(s.hours || 'Jam kerja fleksibel')}</p>
      </div>
      <div class="flex items-center gap-1.5">
        <button type="button" onclick="editShift('${escapeHtml(s.id)}')" class="px-2.5 py-1.5 bg-amber-50 text-amber-700 hover:bg-amber-100 rounded-lg text-[11px] font-bold">Edit</button>
        <button type="button" onclick="deleteShift('${escapeHtml(s.id)}')" class="px-2.5 py-1.5 bg-rose-50 text-rose-600 hover:bg-rose-100 rounded-lg text-[11px] font-bold">Hapus</button>
      </div>
    </div>
  `).join('');
}

function editShift(id) {
  if (!requireManagerAction('mengubah shift kerja')) return;
  const s = shiftsData.find(item => String(item.id) === String(id));
  if (!s) return;
  document.getElementById('edit-shift-id').value = s.id;
  document.getElementById('shift-name').value = s.name;
  document.getElementById('shift-hours').value = s.hours || '';
  document.getElementById('btn-save-shift').textContent = 'Perbarui Shift';
  document.getElementById('shift-name').focus();
}

async function deleteShift(id) {
  if (!requireManagerAction('menghapus shift kerja')) return;
  if (shiftsData.length <= 1) return alert('Minimal harus ada 1 shift kerja yang terdaftar.');
  if (!confirm('Hapus shift kerja ini?')) return;

  const target = shiftsData.find(item => String(item.id) === String(id));
  shiftsData = shiftsData.filter(item => String(item.id) !== String(id));
  localStorage.setItem('ck_shifts', JSON.stringify(shiftsData));
  populateShiftDropdown();
  renderMasterShifts();

  if (target && !target.isLocal && navigator.onLine) {
    try {
      await db.from('master_items').delete().eq('id', target.id);
    } catch (e) {}
  }
}

document.getElementById('form-add-shift')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!requireManagerAction('menyimpan shift kerja')) return;
  const id = document.getElementById('edit-shift-id').value;
  const name = document.getElementById('shift-name').value.trim();
  const hours = document.getElementById('shift-hours').value.trim();
  if (!name) return;

  const btn = document.getElementById('btn-save-shift');
  btn.disabled = true;
  btn.textContent = 'Menyimpan...';

  const existing = shiftsData.find(item => String(item.id) === String(id));
  const localId = existing ? existing.id : ('loc-' + Date.now());

  if (existing) {
    shiftsData = shiftsData.map(item => String(item.id) === String(id) ? { ...item, name, hours } : item);
  } else {
    shiftsData.push({ id: localId, name, hours, isLocal: true });
  }
  localStorage.setItem('ck_shifts', JSON.stringify(shiftsData));
  populateShiftDropdown();
  renderMasterShifts();

  if (navigator.onLine) {
    try {
      const encodedName = `${name}||${hours}`;
      if (existing && !existing.isLocal) {
        await db.from('master_items').update({ item_name: encodedName }).eq('id', existing.id);
      } else {
        const { data } = await db.from('master_items').insert([{
          item_name: encodedName,
          category: SHIFT_CATEGORY_KEY,
          is_critical: false
        }]).select();
        if (Array.isArray(data) && data[0]) {
          shiftsData = shiftsData.map(item => String(item.id) === String(localId) ? { ...item, id: data[0].id, isLocal: false } : item);
          localStorage.setItem('ck_shifts', JSON.stringify(shiftsData));
          renderMasterShifts();
        }
      }
    } catch (err) {}
  }

  e.target.reset();
  document.getElementById('edit-shift-id').value = '';
  btn.disabled = false;
  btn.textContent = '+ Simpan Shift';
});

// ==================== DETEKSI ROLE & PENGUNCIAN HAK AKSES ====================
function isManagerRole() {
  return currentUser && (currentUser.role || '').toLowerCase().trim() === 'manajemen';
}

function isPerawatRole() {
  return currentUser && (currentUser.role || '').toLowerCase().trim() === 'perawat';
}

function isTeknisiRole() {
  return currentUser && (currentUser.role || '').toLowerCase().trim() === 'teknisi';
}

function isDapurRole() {
  return currentUser && (currentUser.role || '').toLowerCase().trim() === 'dapur';
}

function isSecurityRole() {
  return currentUser && (currentUser.role || '').toLowerCase().trim() === 'security';
}

function isDapurOrSecurityRole() {
  return isDapurRole() || isSecurityRole();
}

function isPetugasRole() {
  return currentUser &&
    !isManagerRole() &&
    !isPerawatRole() &&
    !isTeknisiRole() &&
    !isDapurRole() &&
    !isSecurityRole();
}

function isReviewerRole() {
  return isPerawatRole() || isManagerRole();
}

const ACCOUNT_ROLE_OPTIONS = [
  { value: 'petugas', label: 'Role: Petugas Kebersihan' },
  { value: 'teknisi', label: 'Role: Teknisi Perbaikan' },
  { value: 'perawat', label: 'Role: Perawat (Permintaan Kamar & Approve)' },
  { value: 'dapur', label: 'Role: Petugas Dapur (Jadwal Makan Pasien)' },
  { value: 'security', label: 'Role: Security (Pantau Kamar Terisi)' },
  { value: 'manajemen', label: 'Role: Manajemen' }
];

function roleLabel(role) {
  const r = (role || '').toLowerCase().trim();
  if (r === 'manajemen') return 'Manajemen';
  if (r === 'perawat') return 'Perawat';
  if (r === 'teknisi') return 'Teknisi';
  if (r === 'petugas') return 'Petugas Kebersihan';
  if (r === 'dapur') return 'Petugas Dapur';
  if (r === 'security') return 'Security';
  return role || '-';
}

function requireManagerAction(actionLabel) {
  if (isManagerRole()) return true;
  alert('Hanya akun Manajemen yang dapat ' + (actionLabel || 'menyimpan data ini') + '. Silakan masuk dengan akun Manajemen.');
  return false;
}

function ensureAccountRoleOptions() {
  const roleSel = document.getElementById('new-user-role');
  if (!roleSel) return;
  ACCOUNT_ROLE_OPTIONS.forEach(({ value, label }) => {
    if (!Array.from(roleSel.options).some(o => o.value === value)) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      roleSel.appendChild(opt);
    }
  });
}

function ensurePerawatRoleOptionInAccountForm() {
  ensureAccountRoleOptions();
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

async function forceRefreshApp() {
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      for (const r of regs) await r.unregister();
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      for (const k of keys) await caches.delete(k);
    }
  } catch (e) {}
  window.location.href = window.location.pathname + '?v=' + Date.now();
}

function openModalWithHistory(modalId) {
  if (isDapurOrSecurityRole() && modalId === 'modal-qr-scanner') return;
  const el = document.getElementById(modalId);
  if (!el) return;
  el.classList.remove('hidden');
  try { window.history.pushState({ modal: modalId, tab: activeTabName }, ''); } catch (e) {}
}

function closeActiveModal(modalId) {
  const el = document.getElementById(modalId);
  if (el) el.classList.add('hidden');
}

window.addEventListener('popstate', () => {
  const openModals = ['modal-photo-zoom', 'modal-qr-scanner', 'modal-qr-print', 'modal-wa-share', 'modal-notifications', 'modal-about', 'modal-nurse-action', 'modal-export-preview'];
  for (const id of openModals) {
    const el = document.getElementById(id);
    if (el && !el.classList.contains('hidden')) {
      if (id === 'modal-qr-scanner') closeQrScanner();
      else el.classList.add('hidden');
      return;
    }
  }
  const defaultTab = (isManagerRole() || isPerawatRole() || isDapurOrSecurityRole()) ? 'dashboard' : (isTeknisiRole() ? 'repair' : 'inspect');
  if (activeTabName !== defaultTab) switchTab(defaultTab, true);
});

function normalizeText(str) {
  return String(str || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function getLatestInspectionForUnit(unitId, unitName = '') {
  const unitObj = unitsData.find(u => String(u.id) === String(unitId));
  const targetName = normalizeText(unitName || unitObj?.unit_name || '');
  const targetCode = normalizeText(unitObj?.unit_code || '');

  return getRoomChecklistReports().find(r => {
    if (unitId && r.unit_id && String(r.unit_id) === String(unitId)) return true;
    const repName = normalizeText(r.unit_name);
    if (targetName && repName && repName === targetName) return true;
    if (targetCode && repName && repName.includes(targetCode)) return true;
    return false;
  }) || null;
}

function isInspectionOfficiallyApproved(rep) {
  if (!rep) return false;
  const meta = parseNotesMetadata(rep.notes);
  return rep.final_status === 'siap' && (meta.feedbackStatus.includes('Approved') || meta.feedbackStatus.includes('Otomatis Siap Pakai'));
}

function isNurseMarkedUnit(checkedByStr) {
  const s = String(checkedByStr || '');
  return s.startsWith('Pasien Pulang:') || s.startsWith('Siapkan Kamar:') || s.startsWith('Panggil Teknisi:') || s.startsWith('Minta Dibersihkan:');
}

function getEffectiveUnitStatus(u) {
  if (u.status === 'maintenance') return 'maintenance';

  const latestRep = getLatestInspectionForUnit(u.id, u.unit_name);
  const checkedByStr = String(u.last_checked_by || '');
  const hasApprovedStampOnUnit = checkedByStr.includes('Approved:') || checkedByStr.includes('Siap Pakai');
  const unitUpdatedAt = u.last_checked_at ? new Date(u.last_checked_at).getTime() : 0;
  const repCreatedAt = latestRep?.created_at ? new Date(latestRep.created_at).getTime() : 0;

  if (u.status === 'kosong' || checkedByStr.includes('Kosong (Selesai Dibersihkan')) {
    return 'kosong';
  }

  const isExplicitlyClearedAfterReport = (
    u.status === 'kotor' &&
    (!checkedByStr || isNurseMarkedUnit(checkedByStr)) &&
    unitUpdatedAt > (repCreatedAt + 2000)
  );
  if (isExplicitlyClearedAfterReport) return 'kosong';

  if (latestRep && !isInspectionOfficiallyApproved(latestRep)) {
    const meta = parseNotesMetadata(latestRep.notes);
    if (
      meta.feedbackStatus.includes('Perlu Perbaikan') ||
      meta.feedbackStatus.includes('Wajib Diperbaiki') ||
      meta.feedbackStatus.includes('Revisi')
    ) return 'perlu_perbaikan';
    if (meta.feedbackStatus.includes('Sedang Dibersihkan')) return 'dibersihkan';
    return 'pending_approval';
  }

  if (latestRep && isInspectionOfficiallyApproved(latestRep)) return 'siap';
  if (u.status === 'siap' && hasApprovedStampOnUnit) return 'siap';
  if (checkedByStr.includes('Perlu Perbaikan')) return 'perlu_perbaikan';
  if (checkedByStr && !isNurseMarkedUnit(checkedByStr) && !hasApprovedStampOnUnit) return 'pending_approval';

  return 'kosong';
}

function isRoomOccupiedForDapurSecurity(u) {
  if (!u) return false;
  if (u.is_occupied === true || u.status === 'terisi') return true;
  if (u.pasien_masuk_jam && String(u.pasien_masuk_jam).trim() !== '') return true;
  const siapkanRec = latestSiapkanRecordForUnit(u.id);
  if (!siapkanRec) return false;
  const pulangRec = latestPulangRecordForUnit(u.id);
  if (pulangRec && new Date(pulangRec.created_at || 0) > new Date(siapkanRec.created_at || 0)) return false;
  return true;
}

function openFirstPendingApproval() {
  if (isDapurOrSecurityRole()) return;
  const pendingUnit = unitsData.find(u => getEffectiveUnitStatus(u) === 'pending_approval');
  if (pendingUnit) {
    const rep = getLatestInspectionForUnit(pendingUnit.id, pendingUnit.unit_name);
    if (rep && !isInspectionOfficiallyApproved(rep)) {
      openReportInForm(rep.id);
      return;
    }
    quickInspect(pendingUnit.id);
    return;
  }
  const pendingRep = getRoomChecklistReports().find(r => !isInspectionOfficiallyApproved(r));
  if (pendingRep) {
    openReportInForm(pendingRep.id);
    return;
  }
  openNotificationDrawer();
}

// ==================== APPROVAL & TINJAUAN OLEH PERAWAT / MANAJEMEN ====================
async function requestRevisionByManagement(unitId, unitName, reportId = null) {
  if (!isReviewerRole()) {
    return alert('Hanya akun Perawat atau Manajemen yang dapat mengirim permintaan perbaikan ulang.');
  }

  let targetRep = reportId
    ? inspectionsData.find(r => String(r.id) === String(reportId))
    : getLatestInspectionForUnit(unitId, unitName);

  const existingDetail = targetRep ? parseNotesMetadata(targetRep.notes).feedbackDetail : '';
  const formDetail = document.getElementById('inspect-feedback-detail')?.value.trim() || '';
  const defaultComplaint = formDetail || existingDetail || '';

  const reviewerLabel = isPerawatRole() ? 'Perawat' : 'Manajemen';
  const complaintInput = prompt(
    `Catatan Perbaikan untuk "${unitName}" (dari ${reviewerLabel}):\n(Contoh: Lantai kamar mandi masih basah / Sprei belum terpasang rapi)`,
    defaultComplaint
  );
  if (complaintInput === null) return;
  const cleanComplaint = complaintInput.trim();
  if (!cleanComplaint) {
    return alert('Mohon isi keterangan bagian mana yang perlu diperbaiki agar petugas mengetahui detailnya.');
  }

  const supervisorName = `${currentUser.full_name || reviewerLabel} (${reviewerLabel})`;

  if (targetRep) {
    const meta = parseNotesMetadata(targetRep.notes);
    const executorName = meta.executor || targetRep.inspector_name || 'Petugas';
    const updatedNotes = composeNotesWithMetadata(
      executorName,
      `Perlu Perbaikan (Ditinjau oleh ${supervisorName})`,
      cleanComplaint,
      meta.cleanNotes
    );

    const { error } = await db.from('room_inspections').update({
      final_status: 'kotor',
      notes: updatedNotes,
      created_at: new Date().toISOString()
    }).eq('id', targetRep.id);

    if (error) return alert('Gagal mengirim permintaan perbaikan: ' + error.message);

    const matchedUnit = unitsData.find(u => String(u.id) === String(targetRep.unit_id) || normalizeText(u.unit_name) === normalizeText(targetRep.unit_name));
    const finalUnitId = matchedUnit ? matchedUnit.id : (unitId || targetRep.unit_id);

    if (finalUnitId) {
      await db.from('master_units').update({
        status: 'kotor',
        last_checked_by: `Perlu Perbaikan: ${cleanComplaint}`,
        last_checked_at: new Date().toISOString()
      }).eq('id', finalUnitId);
    }
  } else if (unitId) {
    await db.from('master_units').update({
      status: 'kotor',
      last_checked_by: `Perlu Perbaikan: ${cleanComplaint}`,
      last_checked_at: new Date().toISOString()
    }).eq('id', unitId);
  }

  clearBottomFormReviewBar();
  activeReviewReportId = null;
  document.getElementById('prefill-review-banner')?.classList.add('hidden');
  playNotificationChime();
  await loadAllData();
  alert(`Terkirim ke Petugas! Status ${unitName} kini ditandai PERLU PERBAIKAN.`);
}

async function requestRevisionFromActiveForm() {
  const unitId = document.getElementById('inspect-unit')?.value;
  const unit = unitsData.find(u => String(u.id) === String(unitId));
  const unitName = unit ? unit.unit_name : 'Kamar';
  await requestRevisionByManagement(unitId, unitName, activeReviewReportId);
  switchTab('dashboard');
}

async function approveReportById(reportId) {
  if (!isReviewerRole()) {
    return alert('Hanya akun Perawat atau Manajemen yang dapat menyetujui (Approve) form laporan ini.');
  }
  const rep = inspectionsData.find(r => String(r.id) === String(reportId));
  if (!rep) return alert('Data laporan form tidak ditemukan.');

  if (!confirm(`Approve form laporan "${rep.unit_name}" (Skor ${rep.readiness_score}%) menjadi SIAP PAKAI sekarang?`)) return;

  const reviewerRoleText = isPerawatRole() ? 'Perawat' : 'Manajemen';
  const approverName = `${currentUser.full_name || reviewerRoleText} (${reviewerRoleText})`;
  const meta = parseNotesMetadata(rep.notes);
  const updatedNotes = composeNotesWithMetadata(
    meta.executor || rep.inspector_name,
    `Sesuai Standar (Approved oleh ${approverName})`,
    '',
    meta.cleanNotes
  );

  const { error } = await db.from('room_inspections').update({
    final_status: 'siap',
    notes: updatedNotes
  }).eq('id', rep.id);

  if (error) return alert('Gagal approve form laporan: ' + error.message);

  const matchedUnit = unitsData.find(u => String(u.id) === String(rep.unit_id) || normalizeText(u.unit_name) === normalizeText(rep.unit_name));
  const targetUnitId = matchedUnit ? matchedUnit.id : rep.unit_id;

  if (targetUnitId) {
    await db.from('master_units').update({
      status: 'siap',
      last_checked_by: `Approved: ${approverName}`,
      last_checked_at: new Date().toISOString()
    }).eq('id', targetUnitId);
  }

  clearBottomFormReviewBar();
  activeReviewReportId = null;
  document.getElementById('prefill-review-banner')?.classList.add('hidden');
  playNotificationChime();
  await loadAllData();
  alert(`Berhasil! Form laporan ${rep.unit_name} telah di-Approve menjadi SIAP PAKAI.`);
}

async function approveUnitByManagement(unitId, unitName) {
  if (!isReviewerRole()) {
    return alert('Hanya akun Perawat atau Manajemen yang dapat menyetujui (Approve) kamar menjadi Siap Pakai.');
  }
  const latestRep = getLatestInspectionForUnit(unitId, unitName);
  if (latestRep && !isInspectionOfficiallyApproved(latestRep)) {
    return approveReportById(latestRep.id);
  }

  if (!confirm(`Approve "${unitName}" sebagai SIAP PAKAI sekarang?`)) return;
  const reviewerRoleText = isPerawatRole() ? 'Perawat' : 'Manajemen';
  const approverName = `${currentUser.full_name || reviewerRoleText} (${reviewerRoleText})`;
  const { error } = await db.from('master_units').update({
    status: 'siap',
    last_checked_by: `Approved: ${approverName}`,
    last_checked_at: new Date().toISOString()
  }).eq('id', unitId);

  if (error) return alert('Gagal melakukan approval: ' + error.message);
  playNotificationChime();
  await loadAllData();
  alert(`Berhasil! ${unitName} kini berstatus SIAP PAKAI.`);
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

// ==================== AKSI CEPAT PERAWAT ====================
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

function isSiapkanLockedForUnit(unitId) {
  const siapkanRec = latestSiapkanRecordForUnit(unitId);
  if (!siapkanRec) return false;
  const pulangRec = latestPulangRecordForUnit(unitId);
  if (pulangRec && new Date(pulangRec.created_at || 0) > new Date(siapkanRec.created_at || 0)) return false;
  return true;
}

function openNurseActionModal(unitId, unitName, actionKey) {
  if (!isManagerRole() && !isPerawatRole()) return;

  if (actionKey === 'siapkan' && isSiapkanLockedForUnit(unitId)) {
    return alert('Tombol "Siapkan Kamar" untuk kamar ini sudah diklik dan terkunci. Tombol akan aktif kembali setelah Pasien Pulang atau Pembatalan Persiapan Kamar.');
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

  if (actionKey === 'teknisi') {
    techWrap?.classList.remove('hidden');
    populateRepairCategoryDropdowns();
    titleEl.textContent = 'Panggil Teknisi Perbaikan';
    descLabel.textContent = 'Deskripsi Bagian yang Perlu Diperbaiki *';
    descInput.placeholder = 'Contoh: Keran wastafel bocor, lampu kamar mandi mati, atau AC kurang dingin...';
    hintEl.textContent = 'Tugas otomatis masuk ke akun Teknisi & memicu notifikasi suara/getar di HP Teknisi.';
    iconWrap.className = 'w-9 h-9 rounded-xl bg-purple-100 text-purple-700 flex items-center justify-center';
    iconWrap.innerHTML = '<i data-lucide="wrench" class="w-5 h-5"></i>';
    btnSubmit.className = 'py-2.5 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-sm';
    btnSubmit.innerHTML = '<i data-lucide="wrench" class="w-3.5 h-3.5"></i> Panggil Teknisi';
  } else if (actionKey === 'bersihkan') {
    techWrap?.classList.add('hidden');
    titleEl.textContent = 'Minta Dibersihkan + Deskripsi';
    descLabel.textContent = 'Deskripsi Bagian yang Perlu Dibersihkan *';
    descInput.placeholder = 'Contoh: Lantai kamar mandi licin, ganti sprei & sarung bantal, bersihkan meja pasien...';
    hintEl.textContent = 'Tuliskan detail bagian kamar yang perlu dibersihkan agar petugas langsung mengerjakannya.';
    iconWrap.className = 'w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center';
    iconWrap.innerHTML = '<i data-lucide="sparkles" class="w-5 h-5"></i>';
    btnSubmit.className = 'py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-sm';
    btnSubmit.innerHTML = '<i data-lucide="send" class="w-3.5 h-3.5"></i> Kirim Permintaan Bersihkan';
  } else {
    techWrap?.classList.add('hidden');
    titleEl.textContent = 'Siapkan Kamar + Tambahan';
    descLabel.textContent = 'Deskripsi / Permintaan Tambahan (Opsional)';
    descInput.placeholder = 'Contoh: Tolong tambahkan 1 extrabed, selimut ekstra, atau pasien masuk pukul 14.00 WIB...';
    hintEl.textContent = 'Setelah dikirim, tombol Siapkan Kamar akan terkunci sampai Pasien Pulang atau dibatalkan.';
    iconWrap.className = 'w-9 h-9 rounded-xl bg-sky-100 text-sky-700 flex items-center justify-center';
    iconWrap.innerHTML = '<i data-lucide="bed-double" class="w-5 h-5"></i>';
    btnSubmit.className = 'py-2.5 bg-sky-600 hover:bg-sky-700 text-white rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-sm';
    btnSubmit.innerHTML = '<i data-lucide="send" class="w-3.5 h-3.5"></i> Kirim ke Petugas';
  }

  const modalBody = document.getElementById('nurse-modal-desc')?.parentElement;
  if (modalBody) {
    let techChecklistBox = document.getElementById('nurse-siapkan-teknisi-box');
    if (!techChecklistBox) {
      techChecklistBox = document.createElement('div');
      techChecklistBox.id = 'nurse-siapkan-teknisi-box';
      techChecklistBox.className = 'mt-3 rounded-2xl bg-purple-50/90 border border-purple-200 p-3 space-y-2';
      modalBody.appendChild(techChecklistBox);
    }

    if (actionKey === 'siapkan') {
      const categories = getDamageCategoryList().length > 0
        ? getDamageCategoryList()
        : DEFAULT_DAMAGE_CATEGORIES.map(name => ({ name }));
      techChecklistBox.classList.remove('hidden');
      techChecklistBox.innerHTML = `
        <div class="flex items-center justify-between">
          <label class="text-[11px] font-extrabold text-purple-950 flex items-center gap-1.5">
            <span>🔧</span> Form Pengecekan Khusus Teknisi (Opsional)
          </label>
          <span class="text-[9.5px] font-bold px-2 py-0.5 rounded-full bg-purple-200 text-purple-900">Terkirim ke Teknisi</span>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
          ${categories.map(c => `
            <label class="flex items-center gap-2 bg-white px-2.5 py-1.5 rounded-xl border border-purple-100 text-[11px] font-semibold text-slate-700 cursor-pointer">
              <input type="checkbox" class="nurse-siapkan-tech-chk w-3.5 h-3.5 accent-purple-600" value="${escapeHtml(c.name)}" />
              <span class="truncate">${escapeHtml(c.name)}</span>
            </label>
          `).join('')}
        </div>
        <input type="text" id="nurse-siapkan-tech-note" placeholder="Detail spesifik yang harus dicek teknisi..."
          class="w-full px-3 py-2 rounded-xl bg-white border border-purple-200 text-[11px] text-slate-800 outline-none focus:border-purple-500" />
      `;
    } else {
      techChecklistBox.classList.add('hidden');
    }
  }

  openModalWithHistory('modal-nurse-action');
  lucide.createIcons();
  setTimeout(() => descInput?.focus(), 150);
}

async function submitNurseModalAction() {
  const unitId = document.getElementById('nurse-modal-unit-id').value;
  const unitName = document.getElementById('nurse-modal-unit-name').value;
  const actionKey = document.getElementById('nurse-modal-action-type').value;
  const descVal = document.getElementById('nurse-modal-desc').value.trim();
  const techCat = document.getElementById('nurse-tech-category')?.value || 'Lainnya';

  if (actionKey === 'teknisi' && !descVal) {
    alert('Mohon isi deskripsi kerusakan yang perlu diperbaiki agar teknisi membawa peralatan yang tepat.');
    document.getElementById('nurse-modal-desc')?.focus();
    return;
  }

  if (actionKey === 'bersihkan' && !descVal) {
    alert('Mohon isi deskripsi bagian kamar yang perlu dibersihkan terlebih dahulu.');
    document.getElementById('nurse-modal-desc')?.focus();
    return;
  }

  const checkedTechItems = Array.from(document.querySelectorAll('.nurse-siapkan-tech-chk:checked')).map(el => el.value);
  const customTechNote = document.getElementById('nurse-siapkan-tech-note')?.value.trim() || '';
  if (customTechNote) checkedTechItems.push(customTechNote);
  const combinedTechItems = checkedTechItems.join(', ');

  closeActiveModal('modal-nurse-action');
  await sendNurseRoomAction(unitId, unitName, actionKey, descVal, techCat, true, combinedTechItems);
}

async function sendNurseRoomAction(unitId, unitName, actionKey, extraDesc = '', techCategory = '', skipConfirm = false, teknisiItemsStr = '') {
  if (!isManagerRole() && !isPerawatRole()) return;
  const cfg = NURSE_REQUEST_TYPES[actionKey] || NURSE_REQUEST_TYPES.pulang;
  const loc = getUnitFloorAndRoomText(unitName, unitId);

  if (cfg.key === 'siapkan' && isSiapkanLockedForUnit(unitId)) {
    return alert('Tombol "Siapkan Kamar" untuk kamar ini masih terkunci. Tunggu petugas menindaklanjuti, atau tekan "Pasien Pulang" terlebih dahulu.');
  }

  if (!skipConfirm) {
    const ok = confirm(`Kirim permintaan "${cfg.label}" untuk ${unitName} sekarang?`);
    if (!ok) return;
  }

  const nurseName = currentUser?.full_name || 'Perawat';
  const jamReq = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });

  if (cfg.key === 'teknisi') {
    const detailDamage = extraDesc || 'Perlu pengecekan & perbaikan fasilitas kamar.';
    const composedRepairNotes = composeNotesWithMetadata(
      'Tim Teknisi',
      `Panggilan Teknisi oleh ${nurseName} (Menunggu Perbaikan)`,
      techCategory || 'Fasilitas Kamar',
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
      checklist_data: [
        { item: techCategory || 'Fasilitas Kamar', checked: false },
        { item: `Detail: ${detailDamage}`, checked: false },
        { item: 'Foto Kondisi Rusak (Awal)', checked: false },
        { item: 'Foto Sesudah Diperbaiki', checked: false }
      ],
      notes: withRepairTaskStatus(composedRepairNotes, 'menunggu'),
      photo_room_url: null,
      photo_toilet_url: null
    };

    const { data: insertedRepair, error: repErr } = await db.from('room_inspections').insert([repairPayload]).select();
    if (repErr) return alert('Gagal memanggil teknisi: ' + repErr.message);

    if (insertedRepair?.[0]) {
      lastKnownReportId = insertedRepair[0].id;
      localStorage.setItem('ck_last_seen_id', insertedRepair[0].id);
    }

    await db.from('master_units').update({
      status: 'maintenance',
      last_checked_by: `Panggil Teknisi: ${techCategory} (${nurseName})`,
      last_checked_at: new Date().toISOString()
    }).eq('id', unitId);

    const spokenText = `Perhatian teknisi, segera cek kamar ${loc.spokenLocation}. Kategori: ${techCategory}. Bagian yang harus dicek: ${detailDamage}.`;
    await dispatchWebPushToRoles(['teknisi', 'manajemen'], {
      title: `Tugas Teknisi: ${unitName}`,
      body: `Cek ${techCategory}: ${detailDamage}`,
      spokenText,
      unit_name: unitName,
      floor: loc.floorRaw,
      teknisi_items: `${techCategory} - ${detailDamage}`
    });

    playNotificationChime(true);
    speakIndonesianAlert(spokenText);
    await loadAllData();
    alert(`Terkirim ke Akun Teknisi! Tugas perbaikan "${techCategory}" untuk ${unitName} sudah masuk ke notifikasi Teknisi.`);
    return;
  }

  const prefixMap = {
    siapkan: 'Siapkan Kamar',
    bersihkan: 'Minta Dibersihkan',
    pulang: 'Pasien Pulang'
  };
  const prefixTitle = prefixMap[cfg.key] || 'Pasien Pulang';
  const unitStamp = extraDesc
    ? `${prefixTitle}: ${nurseName} (${jamReq}) • Tambahan: ${extraDesc}`
    : `${prefixTitle}: ${nurseName} (${jamReq})`;

  const unitUpdatePayload = {
    status: 'kotor',
    last_checked_by: unitStamp,
    last_checked_at: new Date().toISOString()
  };

  // Sinkronkan status keterisian kamar untuk Security & Dapur saat pasien masuk/pulang
  if (cfg.key === 'siapkan') {
    unitUpdatePayload.is_occupied = true;
  } else if (cfg.key === 'pulang') {
    unitUpdatePayload.is_occupied = false;
    unitUpdatePayload.pasien_masuk_jam = null;
    unitUpdatePayload.dapur_jadwal_saji = null;
  }

  const { error } = await db.from('master_units').update(unitUpdatePayload).eq('id', unitId);
  if (error) {
    // Fallback jika kolom opsional belum ada di skema
    delete unitUpdatePayload.is_occupied;
    delete unitUpdatePayload.pasien_masuk_jam;
    delete unitUpdatePayload.dapur_jadwal_saji;
    const retry = await db.from('master_units').update(unitUpdatePayload).eq('id', unitId);
    if (retry.error) return alert('Gagal mengirim permintaan kamar: ' + retry.error.message);
  }

  const techTagLine = teknisiItemsStr ? `\n[TEKNISI_ITEMS: ${teknisiItemsStr}]` : '';
  const spokenMessage = cfg.key === 'siapkan'
    ? `Perhatian petugas, siapkan kamar ${loc.spokenLocation}.${extraDesc ? ` Catatan perawat: ${extraDesc}.` : ''}${teknisiItemsStr ? ` Bagian yang harus dicek teknisi: ${teknisiItemsStr}.` : ''}`
    : cfg.speak(loc.spokenLocation, extraDesc);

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
      { item: cfg.label, checked: true },
      ...(extraDesc ? [{ item: `Tambahan: ${extraDesc}`, checked: true }] : []),
      ...(teknisiItemsStr ? [{ item: `Cek Teknisi: ${teknisiItemsStr}`, checked: false }] : [])
    ],
    notes: composeNotesWithMetadata(
      nurseName,
      `${cfg.label} (Dilaporkan oleh ${nurseName})`,
      extraDesc || teknisiItemsStr || spokenMessage,
      `${NURSE_REQ_TAG}\n[REQ_TYPE: ${cfg.key}]${techTagLine}\n${extraDesc || spokenMessage}`
    ),
    photo_room_url: null,
    photo_toilet_url: null
  };

  const { data: insertedRows } = await db.from('room_inspections').insert([reqPayload]).select();
  if (insertedRows?.[0]) {
    lastKnownReportId = insertedRows[0].id;
    localStorage.setItem('ck_last_seen_id', insertedRows[0].id);
  }

  if (cfg.key === 'siapkan') {
    const rincianTeknisi = teknisiItemsStr || extraDesc || 'Pengecekan kelistrikan, AC, lampu, sanitasi & kesiapan fasilitas kamar pasien baru';
    const rawTechNotes = composeNotesWithMetadata(
      'Tim Teknisi',
      `Persiapan Kamar Baru oleh ${nurseName} (Menunggu Pengecekan Teknisi)`,
      'Pengecekan Kesiapan Kamar',
      `${REPAIR_RECORD_TAG}\n[SIAPKAN_KAMAR_TECH]\nBagian yang harus dicek teknisi: ${rincianTeknisi}`
    );
    const techTicketNotes = withRepairTaskStatus(rawTechNotes, 'menunggu');

    await db.from('room_inspections').insert([{
      unit_id: unitId,
      unit_name: unitName,
      inspector_name: nurseName,
      inspector_role: currentUser?.role || 'perawat',
      shift: `Siapkan Kamar (Teknisi) • ${jamReq} WIB`,
      readiness_score: 0,
      final_status: 'kotor',
      duration_seconds: 0,
      checklist_data: [
        { item: `Cek Teknisi: ${rincianTeknisi}`, checked: false },
        { item: 'Foto Kondisi Awal', checked: false },
        { item: 'Foto Sesudah Pengecekan', checked: false }
      ],
      notes: techTicketNotes,
      photo_room_url: null,
      photo_toilet_url: null
    }]);

    await dispatchWebPushToRoles(['petugas', 'teknisi', 'security', 'manajemen'], {
      title: `Siapkan ${unitName}`,
      body: `Bagian dicek teknisi: ${rincianTeknisi}`,
      spokenText: `Perhatian petugas dan teknisi, siapkan kamar ${loc.spokenLocation}. Bagian yang harus dicek teknisi: ${rincianTeknisi}.`,
      unit_name: unitName,
      floor: loc.floorRaw,
      teknisi_items: rincianTeknisi
    });
  } else {
    await dispatchWebPushToRoles(['petugas', 'security', 'dapur', 'manajemen'], {
      title: `${cfg.label}: ${unitName}`,
      body: spokenMessage,
      spokenText: spokenMessage,
      unit_name: unitName,
      floor: loc.floorRaw
    });
  }

  playNotificationChime(true);
  speakIndonesianAlert(spokenMessage);
  await loadAllData();
  alert(`Terkirim! Permintaan "${cfg.label}" untuk ${unitName} sudah dikirim ke tim terkait.`);
}

async function confirmPatientCheckout(unitId, unitName) {
  return sendNurseRoomAction(unitId, unitName, 'pulang');
}

async function cancelAdmissionRequest(unitId, unitName) {
  if (!isPerawatRole() && !isManagerRole()) return;
  const siapkanRec = latestSiapkanRecordForUnit(unitId);
  if (!siapkanRec) {
    return alert('Tidak ada permintaan "Siapkan Kamar / Pasien Masuk" yang aktif untuk ' + unitName + '.');
  }
  const pulangRec = latestPulangRecordForUnit(unitId);
  if (pulangRec && new Date(pulangRec.created_at || 0) > new Date(siapkanRec.created_at || 0)) {
    return alert('Permintaan pasien masuk untuk ' + unitName + ' sudah ditutup dengan laporan Pasien Pulang.');
  }
  const ok = confirm(`Batalkan permintaan "Siapkan Kamar (Pasien Masuk)" untuk ${unitName}?\n\nPetugas tidak akan lagi menerima pengingat/notifikasi kamar ini, dan tombol Siapkan Kamar dibuka kembali.`);
  if (!ok) return;

  const canceler = currentUser?.full_name || 'Perawat';
  const jamReq = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  const loc = getUnitFloorAndRoomText(unitName, unitId);

  const cancelledNotes = `${siapkanRec.notes || ''}\n[Dibatalkan oleh: ${canceler} • ${jamReq} WIB]\n[REQ_CANCELLED: pasien_masuk]`;
  const { error: updErr } = await db.from('room_inspections').update({
    notes: cancelledNotes,
    shift: `Dibatalkan Pasien Masuk • ${jamReq} WIB`,
    final_status: 'kotor'
  }).eq('id', siapkanRec.id);
  if (updErr) return alert('Gagal membatalkan permintaan: ' + updErr.message);

  const { error: resetUnitErr } = await db.from('master_units').update({
    status: 'kosong',
    last_checked_by: '',
    last_checked_at: new Date().toISOString(),
    is_occupied: false,
    pasien_masuk_jam: null,
    dapur_jadwal_saji: null
  }).eq('id', unitId);

  if (resetUnitErr) {
    await db.from('master_units').update({
      status: 'kosong',
      last_checked_by: '',
      last_checked_at: new Date().toISOString()
    }).eq('id', unitId);
  }

  closeNurseNotificationForUnit(unitId);
  playNotificationChime(false);
  speakIndonesianAlert(`Permintaan pasien masuk kamar ${loc.spokenLocation} dibatalkan.`);
  if (navigator.vibrate) navigator.vibrate([180, 80, 180]);

  await loadAllData(true);
  restartNurseReminderIfNeeded();
  alert(`Permintaan Pasien Masuk untuk ${unitName} dibatalkan.\nPengingat & notifikasi dihentikan, tombol "Siapkan Kamar" dibuka kembali.`);
}

async function quickChangeUnitStatus(unitId, newMode) {
  if (!isManagerRole()) {
    alert('Hanya Manajemen yang dapat mengubah status kamar secara manual.');
    return renderDashboard();
  }
  const unit = unitsData.find(u => String(u.id) === String(unitId));
  const latestRep = getLatestInspectionForUnit(unitId, unit?.unit_name);

  if (newMode === 'siap') {
    if (latestRep && !isInspectionOfficiallyApproved(latestRep)) {
      renderDashboard();
      return approveReportById(latestRep.id);
    }
    renderDashboard();
    return approveUnitByManagement(unitId, unit ? unit.unit_name : 'Kamar');
  }

  if (newMode === 'perlu_perbaikan') {
    renderDashboard();
    return requestRevisionByManagement(unitId, unit ? unit.unit_name : 'Kamar', latestRep?.id || null);
  }

  let dbStatus = 'kotor';
  let checkedBy = null;
  if (newMode === 'pending_approval') checkedBy = 'Menunggu Approval Perawat';
  else if (newMode === 'dibersihkan') checkedBy = currentUser ? currentUser.full_name : 'Petugas';
  else if (newMode === 'maintenance') { dbStatus = 'maintenance'; checkedBy = 'Maintenance / Perbaikan'; }

  const { error } = await db.from('master_units').update({
    status: dbStatus,
    last_checked_by: checkedBy,
    last_checked_at: new Date().toISOString()
  }).eq('id', unitId);

  if (error) return alert('Gagal mengubah status: ' + error.message);
  await loadAllData();
}

async function markIssueResolvedByOfficer(reportId) {
  if (isDapurOrSecurityRole()) return;
  const report = inspectionsData.find(r => String(r.id) === String(reportId));
  if (!report) return;

  const autoApprove = isReviewerRole() || !requireApprovalMode;
  const confirmMsg = autoApprove
    ? `Konfirmasi perbaikan pada "${report.unit_name}" sudah selesai? Status kamar akan langsung menjadi SIAP PAKAI.`
    : `Konfirmasi perbaikan pada "${report.unit_name}" sudah selesai?\n\nNotifikasi akan dikirim ke bagian Perawat agar segera ditinjau & di-approve menjadi Siap Pakai.`;

  if (!confirm(confirmMsg)) return;

  const meta = parseNotesMetadata(report.notes);
  const actorName = currentUser ? currentUser.full_name : 'Petugas';

  if (isReviewerRole()) {
    await approveReportById(report.id);
  } else if (!requireApprovalMode) {
    const autoNote = composeNotesWithMetadata(
      actorName,
      `Sesuai Standar (Otomatis Siap Pakai - Selesai Perbaikan oleh ${actorName})`,
      '',
      meta.cleanNotes
    );
    const { error } = await db.from('room_inspections').update({
      final_status: 'siap',
      readiness_score: 100,
      notes: autoNote,
      created_at: new Date().toISOString()
    }).eq('id', report.id);

    if (error) return alert('Gagal memperbarui laporan: ' + error.message);

    const matchedUnit = unitsData.find(u => String(u.id) === String(report.unit_id) || normalizeText(u.unit_name) === normalizeText(report.unit_name));
    const targetUnitId = matchedUnit ? matchedUnit.id : report.unit_id;

    if (targetUnitId) {
      await db.from('master_units').update({
        status: 'siap',
        last_checked_by: `Siap Pakai (${actorName})`,
        last_checked_at: new Date().toISOString()
      }).eq('id', targetUnitId);
    }

    clearBottomFormReviewBar();
    activeReviewReportId = null;
    document.getElementById('prefill-review-banner')?.classList.add('hidden');
    playNotificationChime();
    await loadAllData();
    restartNurseReminderIfNeeded();
    alert(`Berhasil! Perbaikan pada ${report.unit_name} selesai dan kamar langsung berstatus SIAP PAKAI.`);
  } else {
    const pendingNote = composeNotesWithMetadata(
      actorName,
      `Menunggu Approval Perawat (Selesai Perbaikan oleh ${actorName})`,
      '',
      meta.cleanNotes
    );
    const { error } = await db.from('room_inspections').update({
      final_status: 'kotor',
      readiness_score: 100,
      notes: pendingNote,
      created_at: new Date().toISOString()
    }).eq('id', report.id);

    if (error) return alert('Gagal mengirim pengajuan approval: ' + error.message);

    const matchedUnit = unitsData.find(u => String(u.id) === String(report.unit_id) || normalizeText(u.unit_name) === normalizeText(report.unit_name));
    const targetUnitId = matchedUnit ? matchedUnit.id : report.unit_id;

    if (targetUnitId) {
      await db.from('master_units').update({
        status: 'kotor',
        last_checked_by: `${actorName} (Menunggu Approval Perawat)`,
        last_checked_at: new Date().toISOString()
      }).eq('id', targetUnitId);
    }

    clearBottomFormReviewBar();
    activeReviewReportId = null;
    document.getElementById('prefill-review-banner')?.classList.add('hidden');
    playNotificationChime();
    await loadAllData();
    restartNurseReminderIfNeeded();
    alert(`Terkirim ke Perawat! Perbaikan pada ${report.unit_name} sudah dilaporkan selesai dan menunggu approval Perawat.`);
  }
}

async function acknowledgeNurseTask(unitId, unitName) {
  if (isDapurOrSecurityRole()) return;
  const actorName = currentUser ? currentUser.full_name : 'Petugas';
  if (!confirm(`Tandai permintaan perawat untuk "${unitName}" sudah dikerjakan?`)) return;
  const { error } = await db.from('master_units').update({
    last_checked_by: `Ditangani: ${actorName}`,
    last_checked_at: new Date().toISOString()
  }).eq('id', unitId);
  if (error) return alert('Gagal memperbarui status: ' + error.message);
  await loadAllData();
  restartNurseReminderIfNeeded();
}

function renderOfficerRevisionBanner() {
  const inspectSection = document.getElementById('tab-inspect');
  if (!inspectSection) return;

  let container = document.getElementById('officer-revision-alert-box');
  if (!container) {
    container = document.createElement('div');
    container.id = 'officer-revision-alert-box';
    inspectSection.insertBefore(container, inspectSection.firstChild);
  }

  if (!isPetugasRole()) {
    container.innerHTML = '';
    container.classList.add('hidden');
    syncOfficerInspectLanding(false);
    return;
  }

  const revisionReports = getRoomChecklistReports().filter(r => isRevisionRequested(r));

  if (revisionReports.length === 0) {
    container.innerHTML = '';
    container.classList.add('hidden');
    return;
  }

  const resolveBtnLabel = requireApprovalMode ? 'Selesai Perbaikan & Minta Approve Perawat' : 'Selesai Perbaikan (Siap Pakai)';

  container.classList.remove('hidden');
  container.innerHTML = revisionReports.map(rep => {
    const meta = parseNotesMetadata(rep.notes);
    const waktu = rep.created_at ? new Date(rep.created_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '';
    return `
      <div class="mb-2.5 rounded-2xl bg-rose-50 border-2 border-rose-300 p-3 shadow-sm space-y-2">
        <div class="flex items-start justify-between gap-2">
          <div>
            <p class="text-xs font-extrabold text-rose-950">${escapeHtml(rep.unit_name)}</p>
            <p class="text-[11px] font-bold text-rose-700 mt-0.5">Catatan: ${escapeHtml(meta.feedbackDetail || 'Periksa kembali kelengkapan & kebersihan kamar')}</p>
          </div>
          <span class="text-[10px] text-slate-400 shrink-0">${waktu}</span>
        </div>
        <div class="grid grid-cols-2 gap-1.5">
          <button type="button" onclick="openReportInForm('${escapeHtml(rep.id)}')" class="py-2 px-2 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 font-extrabold rounded-lg text-[10.5px] flex items-center justify-center gap-1 transition">
            <i data-lucide="edit-3" class="w-3.5 h-3.5"></i> Buka & Perbaiki Form
          </button>
          <button type="button" onclick="markIssueResolvedByOfficer('${escapeHtml(rep.id)}')" class="py-2 px-2 bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-extrabold rounded-lg text-[10.5px] flex items-center justify-center gap-1 shadow-sm transition">
            <i data-lucide="check-circle-2" class="w-3.5 h-3.5"></i> ${resolveBtnLabel}
          </button>
        </div>
      </div>`;
  }).join('');
  lucide.createIcons();
  syncOfficerInspectLanding(false);
}

// ==================== MODUL NAVIGASI & FORM CEK PERBAIKAN FASILITAS (TEKNISI) ====================
function ensureRepairNavigationAndSection() {
  if (isDapurOrSecurityRole()) return;

  const navGrid = document.getElementById('bottom-nav-grid');
  if (navGrid && !document.getElementById('nav-item-repair')) {
    const repairBtn = document.createElement('button');
    repairBtn.type = 'button';
    repairBtn.id = 'nav-item-repair';
    repairBtn.dataset.tab = 'repair';
    repairBtn.className = 'nav-btn flex flex-col items-center justify-center py-2 px-1 rounded-xl text-slate-500 transition relative';
    repairBtn.onclick = () => switchTab('repair');
    repairBtn.innerHTML = `
      <i data-lucide="wrench" class="w-4 h-4 mb-0.5"></i>
      <span class="text-[10px] font-extrabold leading-tight">Perbaikan</span>
      <span id="repair-nav-badge" class="hidden absolute top-1 right-2 w-2 h-2 rounded-full bg-rose-500"></span>
    `;
    const analyticsBtn = Array.from(navGrid.querySelectorAll('.nav-btn')).find(b => b.dataset.tab === 'analytics');
    if (analyticsBtn) navGrid.insertBefore(repairBtn, analyticsBtn);
    else navGrid.appendChild(repairBtn);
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
          <h3 id="teknisi-alert-title" class="text-xs sm:text-sm font-extrabold">Ada Panggilan Perbaikan Kamar</h3>
          <p class="text-[11px] text-purple-100">Segera kerjakan perbaikan di bawah ini lalu upload foto sesudah & klik Sudah Diperbaiki.</p>
        </div>
        <i data-lucide="wrench" class="w-7 h-7 shrink-0 opacity-90"></i>
      </div>

      <div class="glass-card rounded-3xl p-4 sm:p-5 shadow-sm border border-amber-200/80 space-y-4">
        <div class="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <div class="flex items-center gap-1.5">
              <span class="w-2 h-2 rounded-full bg-amber-500"></span>
              <span class="text-[10px] font-extrabold uppercase tracking-wider text-amber-700">Form Perbaikan & Maintenance Teknisi</span>
            </div>
            <h2 class="text-base font-extrabold text-slate-900 mt-0.5">Form Cek Perbaikan Fasilitas</h2>
            <p class="text-[11px] text-slate-500">Panggilan dari perawat, penugasan teknisi, & dokumentasi selesai</p>
          </div>
          <span id="repair-mode-badge" class="shrink-0 text-[10px] font-extrabold px-2.5 py-1 rounded-full bg-amber-100 text-amber-800">Pengajuan Baru</span>
        </div>

        <div id="repair-edit-banner" class="hidden rounded-2xl bg-indigo-50 border border-indigo-300 p-3 flex items-center justify-between gap-2">
          <p id="repair-edit-desc" class="text-[11px] text-indigo-950 font-semibold"></p>
          <button type="button" onclick="resetRepairForm()" class="shrink-0 px-2.5 py-1 bg-white border border-indigo-300 rounded-lg text-[10px] font-extrabold text-indigo-900">Buat Baru</button>
        </div>

        <form id="repair-inspection-form" class="space-y-3.5">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block text-[11px] font-extrabold text-slate-700 mb-1">1. Unit Kamar / Area</label>
              <select id="repair-unit" required class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-800 outline-none focus:border-amber-500"></select>
            </div>
            <div>
              <label class="block text-[11px] font-extrabold text-slate-700 mb-1">2. Shift Kerja</label>
              <select id="repair-shift" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-800 outline-none focus:border-amber-500"></select>
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block text-[11px] font-extrabold text-slate-700 mb-1">3. Kategori Kerusakan</label>
              <select id="repair-category" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-800 outline-none focus:border-amber-500">
                <option value="Kelistrikan & Lampu">Kelistrikan & Lampu</option>
                <option value="AC & Sirkulasi Udara">AC & Sirkulasi Udara</option>
                <option value="Sanitasi, Keran & Toilet">Sanitasi, Keran & Toilet</option>
                <option value="Bed, Pintu & Furnitur">Bed, Pintu & Furnitur</option>
                <option value="Gas Medis & Nurse Call">Gas Medis & Nurse Call</option>
                <option value="Lainnya">Lainnya</option>
              </select>
            </div>
            <div>
              <label class="block text-[11px] font-extrabold text-slate-700 mb-1">4. Pelapor / Pengaju</label>
              <input type="text" id="repair-reporter-input" readonly class="w-full px-3 py-2.5 rounded-xl bg-slate-100 border border-slate-200 text-xs font-bold text-slate-700 outline-none" />
            </div>
          </div>

          <div id="repair-assignment-box" class="rounded-2xl bg-indigo-50/80 border border-indigo-200 p-3 space-y-2">
            <div class="flex items-center justify-between">
              <label class="text-[11px] font-extrabold text-indigo-950 flex items-center gap-1.5">
                <i data-lucide="user-check" class="w-3.5 h-3.5 text-indigo-600"></i>
                5. Teknisi yang Ditugaskan Memperbaiki
              </label>
              <span id="repair-assignee-lock-badge" class="text-[9.5px] font-extrabold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800">Tim Teknisi</span>
            </div>
            <select id="repair-assignee-select" class="w-full px-3 py-2.5 rounded-xl bg-white border border-indigo-200 text-xs font-bold text-slate-800 outline-none focus:border-indigo-500"></select>
            <p id="repair-assignee-hint" class="text-[10.5px] text-indigo-700">Teknisi otomatis menerima panggilan perbaikan dari perawat & manajemen.</p>
          </div>

          <div>
            <label class="block text-[11px] font-extrabold text-slate-700 mb-1">6. Detail Kerusakan / Tindakan Perbaikan</label>
            <textarea id="repair-notes" rows="2" required placeholder="Contoh: Keran wastafel bocor / lampu kamar mandi mati, sudah diganti seal karet..." class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-800 outline-none focus:border-amber-500"></textarea>
          </div>

          <div class="space-y-2">
            <label class="block text-[11px] font-extrabold text-slate-700">7. Dokumentasi Foto Perbaikan (Kamera / Album)</label>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div id="box-repair-before" class="rounded-2xl border-2 border-dashed border-slate-300 bg-gradient-to-b from-white to-slate-50 p-3 text-center space-y-2 transition">
                <div class="flex items-center justify-between">
                  <span class="text-[11px] font-extrabold text-slate-800">Foto Kondisi Rusak (Awal)</span>
                  <button type="button" id="btn-clear-repair-before" onclick="clearRepairPhoto('before')" class="hidden text-[10px] font-bold text-rose-600 hover:underline">Hapus</button>
                </div>
                <div id="preview-wrap-repair-before" class="hidden">
                  <img id="preview-repair-before" onclick="zoomPhoto(this.src)" class="w-full h-36 object-cover rounded-xl border border-slate-200 cursor-pointer shadow-sm" />
                </div>
                <div id="placeholder-repair-before" class="py-3 text-slate-400">
                  <i data-lucide="camera" class="w-6 h-6 mx-auto mb-1 opacity-60"></i>
                  <p class="text-[10px]">Foto bagian yang rusak</p>
                </div>
                <div class="grid grid-cols-2 gap-1.5 pt-1">
                  <button type="button" onclick="triggerRepairPhotoPicker('before', 'camera')" class="py-2 px-2 bg-amber-600 hover:bg-amber-700 active:scale-95 text-white rounded-xl text-[11px] font-extrabold flex items-center justify-center gap-1 shadow-sm transition">
                    <i data-lucide="camera" class="w-3.5 h-3.5"></i> Kamera
                  </button>
                  <button type="button" onclick="triggerRepairPhotoPicker('before', 'album')" class="py-2 px-2 bg-slate-800 hover:bg-slate-900 active:scale-95 text-white rounded-xl text-[11px] font-extrabold flex items-center justify-center gap-1 shadow-sm transition">
                    <i data-lucide="image" class="w-3.5 h-3.5"></i> Album
                  </button>
                </div>
                <input type="file" id="input-camera-repair-before" accept="image/*" capture="environment" class="hidden" onchange="handleRepairPhoto(event, 'before')" />
                <input type="file" id="input-album-repair-before" accept="image/*" class="hidden" onchange="handleRepairPhoto(event, 'before')" />
              </div>

              <div id="box-repair-after" class="rounded-2xl border-2 border-dashed border-slate-300 bg-gradient-to-b from-white to-slate-50 p-3 text-center space-y-2 transition">
                <div class="flex items-center justify-between">
                  <span class="text-[11px] font-extrabold text-slate-800">Foto Sesudah Diperbaiki</span>
                  <button type="button" id="btn-clear-repair-after" onclick="clearRepairPhoto('after')" class="hidden text-[10px] font-bold text-rose-600 hover:underline">Hapus</button>
                </div>
                <div id="preview-wrap-repair-after" class="hidden">
                  <img id="preview-repair-after" onclick="zoomPhoto(this.src)" class="w-full h-36 object-cover rounded-xl border border-slate-200 cursor-pointer shadow-sm" />
                </div>
                <div id="placeholder-repair-after" class="py-3 text-slate-400">
                  <i data-lucide="check-square" class="w-6 h-6 mx-auto mb-1 opacity-60"></i>
                  <p class="text-[10px]">Foto bukti setelah diperbaiki</p>
                </div>
                <div class="grid grid-cols-2 gap-1.5 pt-1">
                  <button type="button" onclick="triggerRepairPhotoPicker('after', 'camera')" class="py-2 px-2 bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white rounded-xl text-[11px] font-extrabold flex items-center justify-center gap-1 shadow-sm transition">
                    <i data-lucide="camera" class="w-3.5 h-3.5"></i> Kamera
                  </button>
                  <button type="button" onclick="triggerRepairPhotoPicker('after', 'album')" class="py-2 px-2 bg-slate-800 hover:bg-slate-900 active:scale-95 text-white rounded-xl text-[11px] font-extrabold flex items-center justify-center gap-1 shadow-sm transition">
                    <i data-lucide="image" class="w-3.5 h-3.5"></i> Album
                  </button>
                </div>
                <input type="file" id="input-camera-repair-after" accept="image/*" capture="environment" class="hidden" onchange="handleRepairPhoto(event, 'after')" />
                <input type="file" id="input-album-repair-after" accept="image/*" class="hidden" onchange="handleRepairPhoto(event, 'after')" />
              </div>
            </div>
          </div>

          <div id="repair-checklist-wrap" class="hidden space-y-2 rounded-2xl border border-amber-200 bg-amber-50/50 p-3">
            <label class="block text-[11px] font-extrabold text-slate-700">8. Ceklis Hasil Perbaikan (centang semua item sebelum menutup tiket)</label>
            <div id="repair-checklist-container" class="space-y-2"></div>
          </div>

          <div id="repair-form-actions" class="space-y-2.5 pt-2">
            <button type="button" id="btn-acknowledge-repair" onclick="acknowledgeRepairTask(activeRepairReportId)" class="hidden w-full py-3 px-4 bg-purple-600 hover:bg-purple-700 active:scale-[0.99] text-white font-extrabold rounded-2xl text-xs flex items-center justify-center gap-2 shadow-md transition">
              <i data-lucide="wrench" class="w-4 h-4"></i> Segera Dicek / Diperbaiki (hentikan notifikasi masuk)
            </button>

            <div id="repair-request-buttons" class="grid grid-cols-2 gap-2.5">
              <button type="submit" id="btn-submit-repair-request" class="py-3.5 px-3 bg-amber-600 hover:bg-amber-700 active:scale-[0.99] text-white font-extrabold rounded-2xl text-xs flex items-center justify-center gap-1.5 shadow-sm transition">
                <i data-lucide="wrench" class="w-4 h-4"></i> Ajukan Perbaikan
              </button>
              <button type="button" id="btn-submit-repair-wa" onclick="saveRepairRequestAndWa()" class="py-3.5 px-3 bg-teal-600 hover:bg-teal-700 active:scale-[0.99] text-white font-extrabold rounded-2xl text-xs flex items-center justify-center gap-1.5 shadow-sm transition">
                <i data-lucide="send" class="w-4 h-4"></i> Ajukan & WA
              </button>
            </div>

            <button type="button" id="btn-assign-repair-worker" onclick="assignRepairWorkerFromForm()" class="hidden w-full py-3.5 px-4 bg-indigo-600 hover:bg-indigo-700 active:scale-[0.99] text-white font-extrabold rounded-2xl text-xs sm:text-sm flex items-center justify-center gap-2 shadow-md transition">
              <i data-lucide="user-check" class="w-4 h-4"></i> Simpan & Tugaskan Teknisi Perbaikan
            </button>

            <button type="button" id="btn-mark-repair-done" onclick="markActiveRepairAsDone()" class="hidden w-full py-3.5 px-4 bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white font-extrabold rounded-2xl text-xs sm:text-sm flex items-center justify-center gap-2 shadow-md transition">
              <i data-lucide="check-circle-2" class="w-4 h-4"></i> Perbaikan Sudah Selesai (Tutup Tiket & Pindah ke Riwayat)
            </button>
          </div>
        </form>
      </div>

      <div class="space-y-2.5">
        <div class="flex items-center justify-between px-1">
          <h3 class="text-xs font-extrabold text-slate-800 uppercase tracking-wide">Daftar Tugas Teknisi</h3>
          <button type="button" onclick="refreshRepairListManual()" class="px-2 py-0.5 rounded-full bg-slate-100 hover:bg-slate-200 text-[10px] font-bold text-slate-700">Refresh</button>
        </div>

        <div class="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-xl">
          <button type="button" id="repair-tab-active-btn" onclick="switchRepairListTab('active')" class="subtab-btn subtab-btn-active">
            <span>Perlu / Sedang Dikerjakan</span>
            <span id="repair-active-count" class="subtab-count">0</span>
          </button>
          <button type="button" id="repair-tab-done-btn" onclick="switchRepairListTab('done')" class="subtab-btn subtab-btn-warn">
            <span>Sudah Diperbaiki (Riwayat)</span>
            <span id="repair-done-count" class="subtab-count">0</span>
          </button>
        </div>

        <div id="repair-active-list" class="space-y-3 soft-fade-in"></div>
        <div id="repair-done-list" class="space-y-3 hidden soft-fade-in"></div>
      </div>
    `;
    inspectSection.parentElement.insertBefore(repairSection, inspectSection.nextSibling);
    document.getElementById('repair-inspection-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await processRepairRequestSubmit(false);
    });
  }
  lucide.createIcons();
}

async function refreshRepairListManual() {
  await loadAllData();
}

function populateRepairFormDropdowns() {
  if (isDapurOrSecurityRole()) return;
  ensureRepairNavigationAndSection();

  const unitSel = document.getElementById('repair-unit');
  if (unitSel) {
    const prevUnit = unitSel.value;
    unitSel.innerHTML = unitsData.map(u => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.unit_code)} - ${escapeHtml(u.unit_name)}</option>`).join('');
    if (prevUnit && unitsData.some(u => String(u.id) === String(prevUnit))) unitSel.value = prevUnit;
  }

  const shiftSel = document.getElementById('repair-shift');
  if (shiftSel) {
    const prevShift = shiftSel.value;
    shiftSel.innerHTML = shiftsData.map(s => `<option value="${escapeHtml(s.name)}">${escapeHtml(s.hours ? `${s.name} (${s.hours})` : s.name)}</option>`).join('');
    if (prevShift) shiftSel.value = prevShift;
  }

  const reporterInput = document.getElementById('repair-reporter-input');
  if (reporterInput && !activeRepairReportId && currentUser) {
    reporterInput.value = currentUser.full_name;
  }

  const assigneeSel = document.getElementById('repair-assignee-select');
  const assigneeBadge = document.getElementById('repair-assignee-lock-badge');
  const assigneeHint = document.getElementById('repair-assignee-hint');
  const btnAssign = document.getElementById('btn-assign-repair-worker');

  if (assigneeSel) {
    const prevAssignee = assigneeSel.value;
    const allStaff = usersData.length > 0
      ? usersData.filter(u => ['teknisi', 'petugas', 'manajemen'].includes((u.role || '').toLowerCase()))
      : [{ full_name: currentUser?.full_name || 'Teknisi', role: 'teknisi' }];

    const optionsHtml = ['<option value="Tim Teknisi">Tim Teknisi (Semua Teknisi Aktif)</option>']
      .concat(allStaff.map(u => `<option value="${escapeHtml(u.full_name)}">${escapeHtml(u.full_name)} (${escapeHtml(roleLabel(u.role))})</option>`))
      .join('');
    assigneeSel.innerHTML = optionsHtml;

    if (prevAssignee) assigneeSel.value = prevAssignee;

    if (isTeknisiRole() && currentUser) {
      assigneeSel.innerHTML = `<option value="${escapeHtml(currentUser.full_name)}">${escapeHtml(currentUser.full_name)} (Teknisi Login)</option>`;
      assigneeSel.value = currentUser.full_name;
      assigneeSel.disabled = true;
      assigneeSel.classList.add('bg-slate-100', 'text-slate-700', 'cursor-not-allowed');
      if (assigneeBadge) {
        assigneeBadge.textContent = '🔒 Terkunci Sesuai Akun';
        assigneeBadge.className = 'text-[9.5px] font-extrabold px-2 py-0.5 rounded-full bg-slate-700 text-white';
      }
      if (assigneeHint) assigneeHint.textContent = 'Otomatis terisi dan terkunci sesuai akun teknisi yang sedang login.';
      if (btnAssign) btnAssign.classList.add('hidden');
    } else if (isManagerRole()) {
      assigneeSel.disabled = false;
      assigneeSel.classList.remove('bg-slate-100', 'text-slate-700', 'cursor-not-allowed');
      if (assigneeBadge) {
        assigneeBadge.textContent = 'Pilih Teknisi';
        assigneeBadge.className = 'text-[9.5px] font-extrabold px-2 py-0.5 rounded-full bg-indigo-600 text-white';
      }
      if (assigneeHint) assigneeHint.textContent = 'Pilih nama teknisi pelaksana yang menangani perbaikan fasilitas ini.';
      if (btnAssign) btnAssign.classList.remove('hidden');
    } else {
      assigneeSel.disabled = true;
      assigneeSel.classList.add('bg-slate-100', 'text-slate-700');
      if (assigneeBadge) {
        assigneeBadge.textContent = '🔒 Tim Teknisi';
        assigneeBadge.className = 'text-[9.5px] font-extrabold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700';
      }
      if (assigneeHint) assigneeHint.textContent = 'Tugas akan otomatis masuk ke notifikasi akun Teknisi.';
      if (btnAssign) btnAssign.classList.add('hidden');
    }
  }
}

function triggerRepairPhotoPicker(slot, source) {
  const inputId = source === 'camera' ? `input-camera-repair-${slot}` : `input-album-repair-${slot}`;
  const el = document.getElementById(inputId);
  if (el) {
    el.value = '';
    el.click();
  }
}

function updateRepairPhotoBoxUI(slot, dataUrl) {
  const wrap = document.getElementById(`preview-wrap-repair-${slot}`);
  const prev = document.getElementById(`preview-repair-${slot}`);
  const ph = document.getElementById(`placeholder-repair-${slot}`);
  const box = document.getElementById(`box-repair-${slot}`);
  const btnClear = document.getElementById(`btn-clear-repair-${slot}`);

  if (dataUrl) {
    prev.src = dataUrl;
    wrap?.classList.remove('hidden');
    ph?.classList.add('hidden');
    btnClear?.classList.remove('hidden');
    if (box) {
      box.classList.remove('border-dashed', 'border-slate-300', 'from-white', 'to-slate-50');
      box.classList.add('border-solid', 'border-amber-400', 'bg-amber-50/30');
    }
  } else {
    wrap?.classList.add('hidden');
    ph?.classList.remove('hidden');
    btnClear?.classList.add('hidden');
    if (box) {
      box.classList.add('border-dashed', 'border-slate-300', 'from-white', 'to-slate-50');
      box.classList.remove('border-solid', 'border-amber-400', 'bg-amber-50/30');
    }
  }
}

function clearRepairPhoto(slot) {
  repairPhotos[slot] = null;
  updateRepairPhotoBoxUI(slot, null);
}

function prefillRepairFromFinding(unitId, issueDesc) {
  if (isDapurOrSecurityRole()) return;
  resetRepairForm();
  const unitSel = document.getElementById('repair-unit');
  if (unitSel && unitId) unitSel.value = unitId;
  const notesEl = document.getElementById('repair-notes');
  if (notesEl) notesEl.value = `Tindak lanjut temuan ceklis petugas: ${issueDesc}`;
  notesEl?.focus();
}

function resetRepairForm() {
  activeRepairReportId = null;
  repairPhotos = { before: null, after: null };
  repairChecklistState = [];
  clearRepairPhoto('before');
  clearRepairPhoto('after');
  document.getElementById('repair-edit-banner')?.classList.add('hidden');
  const badge = document.getElementById('repair-mode-badge');
  if (badge) {
    badge.textContent = 'Pengajuan Baru';
    badge.className = 'shrink-0 text-[10px] font-extrabold px-2.5 py-1 rounded-full bg-amber-100 text-amber-800';
  }
  const notesEl = document.getElementById('repair-notes');
  if (notesEl) notesEl.value = '';
  const btnReq = document.getElementById('btn-submit-repair-request');
  if (btnReq) btnReq.innerHTML = '<i data-lucide="wrench" class="w-4 h-4"></i> Ajukan Perbaikan';
  const requestButtons = document.getElementById('repair-request-buttons');
  if (requestButtons) requestButtons.classList.remove('hidden');
  document.getElementById('btn-acknowledge-repair')?.classList.add('hidden');
  document.getElementById('btn-mark-repair-done')?.classList.add('hidden');
  document.getElementById('repair-checklist-wrap')?.classList.add('hidden');
  populateRepairFormDropdowns();
  const assigneeSel = document.getElementById('repair-assignee-select');
  if (assigneeSel) assigneeSel.value = isTeknisiRole() && currentUser ? currentUser.full_name : 'Tim Teknisi';
  lucide.createIcons();
}

function openRepairReportInForm(reportId) {
  if (isDapurOrSecurityRole()) return;
  const rep = getRepairReports().find(r => String(r.id) === String(reportId));
  if (!rep) return;
  switchTab('repair');
  populateRepairFormDropdowns();

  activeRepairReportId = rep.id;
  const meta = parseNotesMetadata(rep.notes);
  const taskStatus = getRepairTaskStatus(rep);

  const unitSel = document.getElementById('repair-unit');
  if (unitSel && rep.unit_id) unitSel.value = rep.unit_id;

  const shiftSel = document.getElementById('repair-shift');
  const cleanShift = String(rep.shift || '').replace(/^Perbaikan\s*•\s*/i, '');
  if (shiftSel && cleanShift) shiftSel.value = cleanShift;

  const catSel = document.getElementById('repair-category');
  const savedCat = Array.isArray(rep.checklist_data) && rep.checklist_data[0]?.item ? rep.checklist_data[0].item : meta.feedbackDetail;
  if (catSel && savedCat) catSel.value = savedCat;

  const reporterInput = document.getElementById('repair-reporter-input');
  if (reporterInput) reporterInput.value = rep.inspector_name || '';

  const assigneeSel = document.getElementById('repair-assignee-select');
  if (assigneeSel) {
    const assignedName = isTeknisiRole() && currentUser ? currentUser.full_name : (meta.executor || 'Tim Teknisi');
    if (assignedName && !Array.from(assigneeSel.options).some(o => o.value === assignedName)) {
      const opt = document.createElement('option');
      opt.value = assignedName;
      opt.textContent = assignedName;
      assigneeSel.appendChild(opt);
    }
    assigneeSel.value = assignedName;
  }

  const notesEl = document.getElementById('repair-notes');
  if (notesEl) notesEl.value = meta.cleanNotes.replace(REPAIR_RECORD_TAG, '').trim();

  repairPhotos = {
    before: rep.photo_room_url || null,
    after: rep.photo_toilet_url || null
  };
  updateRepairPhotoBoxUI('before', repairPhotos.before);
  updateRepairPhotoBoxUI('after', repairPhotos.after);

  const badge = document.getElementById('repair-mode-badge');
  if (badge) {
    if (taskStatus === 'selesai') {
      badge.textContent = 'SUDAH DIPERBAIKI ✅';
      badge.className = 'shrink-0 text-[10px] font-extrabold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800';
    } else if (taskStatus === 'proses') {
      badge.textContent = 'SEDANG DIKERJAKAN 🔧';
      badge.className = 'shrink-0 text-[10px] font-extrabold px-2.5 py-1 rounded-full bg-purple-100 text-purple-800';
    } else {
      badge.textContent = 'MENUNGGU RESPON ⏳';
      badge.className = 'shrink-0 text-[10px] font-extrabold px-2.5 py-1 rounded-full bg-amber-100 text-amber-800';
    }
  }

  const banner = document.getElementById('repair-edit-banner');
  const desc = document.getElementById('repair-edit-desc');
  if (banner && desc) {
    if (taskStatus === 'menunggu') {
      desc.innerHTML = `Tiket <strong>${escapeHtml(rep.unit_name)}</strong> dari <strong>${escapeHtml(rep.inspector_name)}</strong>. Klik <strong>Segera Dicek / Diperbaiki</strong> untuk menghentikan bunyi notifikasi dan memulai pengerjaan.`;
    } else if (taskStatus === 'proses') {
      desc.innerHTML = `Tiket <strong>${escapeHtml(rep.unit_name)}</strong> sedang dikerjakan. Isi <strong>Ceklis Hasil Perbaikan</strong>, unggah foto sesudah, lalu klik <strong>Perbaikan Sudah Selesai</strong>.`;
    } else {
      desc.innerHTML = `Tiket <strong>${escapeHtml(rep.unit_name)}</strong> telah ditutup dan masuk riwayat selesai.`;
    }
    banner.classList.remove('hidden');
  }

  const requestButtons = document.getElementById('repair-request-buttons');
  const btnAck = document.getElementById('btn-acknowledge-repair');
  const btnDone = document.getElementById('btn-mark-repair-done');
  const checklistWrap = document.getElementById('repair-checklist-wrap');
  const btnAssign = document.getElementById('btn-assign-repair-worker');

  const canCompleteDirect = taskStatus === 'proses' || (!requireApprovalMode && taskStatus === 'menunggu');
  if (requestButtons) requestButtons.classList.add('hidden');
  if (btnAssign) btnAssign.classList.toggle('hidden', !(isManagerRole() && taskStatus !== 'selesai'));
  if (btnAck) btnAck.classList.toggle('hidden', !(isTeknisiRole() && taskStatus === 'menunggu'));
  if (checklistWrap) checklistWrap.classList.toggle('hidden', !canCompleteDirect);
  if (btnDone) btnDone.classList.toggle('hidden', !canCompleteDirect);

  renderRepairChecklist(rep);
  lucide.createIcons();
}

function renderRepairChecklist(rep) {
  const container = document.getElementById('repair-checklist-container');
  if (!container) return;
  const items = getFixChecklistList();
  const priorChecked = new Set(
    (Array.isArray(rep?.checklist_data) ? rep.checklist_data : [])
      .filter(c => c && c.checked)
      .map(c => String(c.item))
  );
  repairChecklistState = items.map(it => ({ id: it.id, item: it.name, checked: priorChecked.has(it.name) }));

  if (items.length === 0) {
    container.innerHTML = '<p class="text-[11px] text-amber-800">Manajemen belum mengatur item ceklis perbaikan. Pastikan foto sesudah terunggah sebelum menutup tiket.</p>';
    return;
  }
  container.innerHTML = items.map(it => {
    const state = repairChecklistState.find(s => String(s.id) === String(it.id));
    const checked = state ? state.checked : false;
    return `
      <label class="flex items-start gap-2.5 p-2.5 rounded-xl bg-white border ${checked ? 'border-emerald-300' : 'border-slate-200'} cursor-pointer">
        <input type="checkbox" ${checked ? 'checked' : ''}
          onchange="toggleRepairCheckItem(${it.id}, this.checked)"
          class="mt-0.5 w-4 h-4 accent-emerald-600 shrink-0" />
        <span class="text-[11.5px] font-semibold text-slate-800 leading-snug">${escapeHtml(it.name)}</span>
      </label>`;
  }).join('');
}

function toggleRepairCheckItem(itemId, checked) {
  const row = repairChecklistState.find(s => String(s.id) === String(itemId));
  if (row) row.checked = checked;
  const container = document.getElementById('repair-checklist-container');
  if (container) {
    const label = container.querySelector(`input[onchange*="toggleRepairCheckItem(${itemId}"]`)?.closest('label');
    if (label) {
      label.classList.toggle('border-emerald-300', checked);
      label.classList.toggle('bg-emerald-50/40', checked);
      label.classList.toggle('border-slate-200', !checked);
    }
  }
}

async function acknowledgeRepairTask(reportId) {
  if (!reportId || isDapurOrSecurityRole()) return;
  const rep = getRepairReports().find(r => String(r.id) === String(reportId));
  if (!rep) return;

  stopNurseReminder();
  if (window.speechSynthesis) {
    try { window.speechSynthesis.cancel(); } catch (e) {}
  }
  closeRepairNotificationForTicket(rep.id);

  const actorName = currentUser ? currentUser.full_name : 'Teknisi';
  const meta = parseNotesMetadata(rep.notes);
  const baseNotes = meta.cleanNotes.replace(REPAIR_RECORD_TAG, '').trim();
  const composed = composeNotesWithMetadata(
    actorName,
    'Sedang Dikerjakan oleh Teknisi',
    meta.feedbackDetail,
    `${REPAIR_RECORD_TAG}\n${baseNotes}`
  );
  const newNotes = withRepairTaskStatus(composed, 'proses');

  const { error } = await db.from('room_inspections').update({
    notes: newNotes,
    created_at: new Date().toISOString()
  }).eq('id', rep.id);

  if (error) return alert('Gagal mengubah status tugas: ' + error.message);

  if (rep.unit_id) {
    await db.from('master_units').update({
      status: 'maintenance',
      last_checked_by: `Sedang Dikerjakan: ${actorName}`,
      last_checked_at: new Date().toISOString()
    }).eq('id', rep.unit_id);
  }

  await loadAllData();
  const refreshed = getRepairReports().find(r => String(r.id) === String(reportId));
  if (refreshed) openRepairReportInForm(refreshed.id);
  alert(`Notifikasi tugas dihentikan. Status ${rep.unit_name} kini: SEDANG DIKERJAKAN.`);
}

function closeRepairNotificationForTicket(reportId) {
  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker.ready) {
      navigator.serviceWorker.ready.then(reg => {
        reg.getNotifications({ tag: `repair-${reportId}` }).then(list => list.forEach(n => n.close())).catch(() => {});
      }).catch(() => {});
    }
  } catch (e) {}
}

function switchRepairListTab(tab) {
  activeRepairListTab = tab;
  const activePanel = document.getElementById('repair-active-list');
  const donePanel = document.getElementById('repair-done-list');
  const btnActive = document.getElementById('repair-tab-active-btn');
  const btnDone = document.getElementById('repair-tab-done-btn');
  if (tab === 'done') {
    activePanel?.classList.add('hidden');
    donePanel?.classList.remove('hidden');
    btnActive?.classList.remove('subtab-btn-active');
    btnDone?.classList.add('subtab-btn-active');
  } else {
    donePanel?.classList.add('hidden');
    activePanel?.classList.remove('hidden');
    btnDone?.classList.remove('subtab-btn-active');
    btnActive?.classList.add('subtab-btn-active');
  }
  renderRepairHistoryList();
}

function handleRepairPhoto(e, slot) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function(ev) {
    const img = new Image();
    img.onload = function() {
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 800 / img.width);
      canvas.width = img.width * scale;
      canvas.height = img.height * scale;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      ctx.fillStyle = 'rgba(0,0,0,0.68)';
      ctx.fillRect(0, canvas.height - 32, canvas.width, 32);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 12px sans-serif';
      const actor = currentUser ? currentUser.full_name : 'Teknisi';
      const labelSlot = slot === 'before' ? 'SEBELUM' : 'SESUDAH';
      ctx.fillText(`[${labelSlot}] ${new Date().toLocaleString('id-ID')} • ${actor}`, 10, canvas.height - 12);
      repairPhotos[slot] = canvas.toDataURL('image/jpeg', 0.75);
      updateRepairPhotoBoxUI(slot, repairPhotos[slot]);
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

async function processRepairRequestSubmit(alsoSendWa = false) {
  if (isDapurOrSecurityRole()) return;
  const unitId = document.getElementById('repair-unit')?.value;
  const unit = unitsData.find(u => String(u.id) === String(unitId));
  if (!unit) return alert('Pilih unit kamar terlebih dahulu.');

  const shiftVal = document.getElementById('repair-shift')?.value || 'Shift Pagi';
  const categoryVal = document.getElementById('repair-category')?.value || 'Lainnya';
  const reporterVal = document.getElementById('repair-reporter-input')?.value.trim() || currentUser.full_name;
  const selectedAssignee = (isTeknisiRole() && currentUser)
    ? currentUser.full_name
    : (document.getElementById('repair-assignee-select')?.value || 'Tim Teknisi');
  const detailText = document.getElementById('repair-notes')?.value.trim();

  if (!detailText) return alert('Mohon isi detail kerusakan yang diajukan.');

  const executorStr = selectedAssignee || 'Tim Teknisi';
  const statusStr = `Ditugaskan ke ${executorStr} (Menunggu Perbaikan)`;

  const composedNotes = withRepairTaskStatus(composeNotesWithMetadata(
    executorStr,
    statusStr,
    categoryVal,
    `${REPAIR_RECORD_TAG}\n${detailText}`
  ), 'menunggu');

  const payload = {
    unit_id: unit.id,
    unit_name: unit.unit_name,
    inspector_name: reporterVal,
    inspector_role: currentUser.role,
    shift: `Perbaikan • ${shiftVal}`,
    readiness_score: 0,
    final_status: 'kotor',
    duration_seconds: 0,
    checklist_data: [
      { item: categoryVal, checked: false },
      { item: 'Foto Kondisi Rusak (Awal)', checked: Boolean(repairPhotos.before) },
      { item: 'Foto Sesudah Diperbaiki', checked: Boolean(repairPhotos.after) }
    ],
    notes: composedNotes,
    photo_room_url: repairPhotos.before,
    photo_toilet_url: repairPhotos.after
  };

  const btnReq = document.getElementById('btn-submit-repair-request');
  const btnWa = document.getElementById('btn-submit-repair-wa');
  if (btnReq) btnReq.disabled = true;
  if (btnWa) btnWa.disabled = true;

  let savedOk = false;
  let savedRecord = { ...payload, created_at: new Date().toISOString() };

  if (!navigator.onLine) {
    const q = JSON.parse(localStorage.getItem('ck_offline_queue') || '[]');
    q.push(payload);
    localStorage.setItem('ck_offline_queue', JSON.stringify(q));
    savedOk = true;
  } else if (activeRepairReportId) {
    const { data: updatedRows, error } = await db.from('room_inspections')
      .update({ ...payload, created_at: new Date().toISOString() })
      .eq('id', activeRepairReportId)
      .select();
    if (error) {
      alert('Gagal memperbarui pengajuan perbaikan: ' + error.message);
    } else {
      if (updatedRows?.[0]) savedRecord = updatedRows[0];
      await db.from('master_units').update({
        status: 'maintenance',
        last_checked_by: `Perbaikan (${executorStr})`,
        last_checked_at: new Date().toISOString()
      }).eq('id', unit.id);
      savedOk = true;
    }
  } else {
    const { data: insertedRows, error } = await db.from('room_inspections').insert([payload]).select();
    if (error) {
      alert('Gagal mengajukan perbaikan ke server: ' + error.message);
    } else {
      if (insertedRows?.[0]) {
        savedRecord = insertedRows[0];
        lastKnownReportId = savedRecord.id;
        localStorage.setItem('ck_last_seen_id', savedRecord.id);
      }
      await db.from('master_units').update({
        status: 'maintenance',
        last_checked_by: `Perbaikan (${executorStr})`,
        last_checked_at: new Date().toISOString()
      }).eq('id', unit.id);
      savedOk = true;
    }
  }

  if (btnReq) btnReq.disabled = false;
  if (btnWa) btnWa.disabled = false;

  if (savedOk) {
    resetRepairForm();
    playNotificationChime();
    await loadAllData();
    if (alsoSendWa) openWaShareModal(savedRecord);
    else alert(`Pengajuan perbaikan tersimpan & notifikasi dikirim ke ${executorStr}!`);
  }
}

async function saveRepairRequestAndWa() {
  await processRepairRequestSubmit(true);
}

async function assignRepairWorkerFromForm() {
  if (!isManagerRole() && !isTeknisiRole()) return alert('Hanya Manajemen atau Teknisi yang dapat mengambil/menunjuk pelaksana perbaikan.');
  const chosenWorker = document.getElementById('repair-assignee-select')?.value || '';
  if (!chosenWorker) return alert('Silakan pilih terlebih dahulu nama teknisi yang harus memperbaiki.');

  if (!activeRepairReportId) {
    return processRepairRequestSubmit(false);
  }

  const rep = getRepairReports().find(r => String(r.id) === String(activeRepairReportId));
  if (!rep) return;

  const unitId = document.getElementById('repair-unit')?.value || rep.unit_id;
  const unit = unitsData.find(u => String(u.id) === String(unitId));
  const categoryVal = document.getElementById('repair-category')?.value || 'Lainnya';
  const detailText = document.getElementById('repair-notes')?.value.trim() || parseNotesMetadata(rep.notes).cleanNotes.replace(REPAIR_RECORD_TAG, '').trim();
  const managerName = currentUser.full_name || 'Teknisi';

  const composedNotes = withRepairTaskStatus(composeNotesWithMetadata(
    chosenWorker,
    `Ditugaskan ke ${chosenWorker} oleh ${managerName}`,
    categoryVal,
    `${REPAIR_RECORD_TAG}\n${detailText}`
  ), getRepairTaskStatus(rep) === 'proses' ? 'proses' : 'menunggu');

  const { error } = await db.from('room_inspections').update({
    unit_id: unit ? unit.id : rep.unit_id,
    unit_name: unit ? unit.unit_name : rep.unit_name,
    notes: composedNotes,
    photo_room_url: repairPhotos.before,
    photo_toilet_url: repairPhotos.after,
    created_at: new Date().toISOString()
  }).eq('id', rep.id);

  if (error) return alert('Gagal menugaskan teknisi: ' + error.message);

  if (unit) {
    await db.from('master_units').update({
      status: 'maintenance',
      last_checked_by: `Perbaikan (${chosenWorker})`,
      last_checked_at: new Date().toISOString()
    }).eq('id', unit.id);
  }

  resetRepairForm();
  playNotificationChime();
  await loadAllData();
  alert(`Berhasil! Tugas perbaikan telah ditetapkan kepada ${chosenWorker}.`);
}

async function quickAssignRepairWorker(reportId, workerName) {
  if ((!isManagerRole() && !isTeknisiRole()) || !workerName) return;
  const rep = getRepairReports().find(r => String(r.id) === String(reportId));
  if (!rep) return;

  const meta = parseNotesMetadata(rep.notes);
  const rawDetail = meta.cleanNotes.replace(REPAIR_RECORD_TAG, '').trim();
  const managerName = currentUser.full_name || 'Manajemen';

  const updatedNotes = withRepairTaskStatus(composeNotesWithMetadata(
    workerName,
    `Ditugaskan ke ${workerName} oleh ${managerName}`,
    meta.feedbackDetail,
    `${REPAIR_RECORD_TAG}\n${rawDetail}`
  ), getRepairTaskStatus(rep) === 'proses' ? 'proses' : 'menunggu');

  const { error } = await db.from('room_inspections').update({
    notes: updatedNotes,
    created_at: new Date().toISOString()
  }).eq('id', rep.id);

  if (error) return alert('Gagal menugaskan teknisi: ' + error.message);

  if (rep.unit_id) {
    await db.from('master_units').update({
      status: 'maintenance',
      last_checked_by: `Perbaikan (${workerName})`,
      last_checked_at: new Date().toISOString()
    }).eq('id', rep.unit_id);
  }

  playNotificationChime();
  await loadAllData();
}

async function markRepairCompletedById(reportId, overrideBefore = null, overrideAfter = null, overrideNotes = null, checklistOverride = null) {
  if (isDapurOrSecurityRole()) return;
  const rep = getRepairReports().find(r => String(r.id) === String(reportId));
  if (!rep) return;
  const taskStatus = getRepairTaskStatus(rep);

  if (taskStatus === 'proses' || (!requireApprovalMode && taskStatus === 'menunggu')) {
    const afterPhoto = overrideAfter !== null ? overrideAfter : rep.photo_toilet_url;
    if (!afterPhoto) {
      alert('Unggah foto bukti hasil perbaikan (foto sesudah) terlebih dahulu sebelum menutup tiket.');
      openRepairReportInForm(reportId);
      return;
    }
    const checklist = Array.isArray(checklistOverride) && checklistOverride.length > 0 ? checklistOverride : repairChecklistState;
    if (checklist.length > 0 && !checklist.every(c => c.checked)) {
      alert('Pastikan seluruh item Ceklis Hasil Perbaikan sudah dicentang sebelum menutup tiket.');
      openRepairReportInForm(reportId);
      return;
    }
    if (!confirm(`Konfirmasi "${rep.unit_name}" SUDAH SELESAI DIPERBAIKI?\n\nTiket akan ditutup, status berubah menjadi Selesai, dan data dipindahkan ke tab riwayat "Sudah Diperbaiki".`)) return;
  } else {
    if (!confirm(`Konfirmasi bahwa "${rep.unit_name}" SUDAH DIPERBAIKI?\n\nStatus kamar akan otomatis keluar dari Maintenance dan siap disiapkan/dibersihkan petugas.`)) return;
  }

  const meta = parseNotesMetadata(rep.notes);
  const finisherName = currentUser ? currentUser.full_name : (meta.executor || 'Teknisi');
  const rawDetail = overrideNotes !== null
    ? overrideNotes
    : meta.cleanNotes.replace(REPAIR_RECORD_TAG, '').trim();

  const composedNotes = composeNotesWithMetadata(
    finisherName,
    `Sudah Diperbaiki (Selesai oleh Teknisi ${finisherName})`,
    meta.feedbackDetail,
    `${REPAIR_RECORD_TAG}\n${rawDetail}`
  );
  const updatedNotes = withRepairTaskStatus(composedNotes, 'selesai');

  const finalBefore = overrideBefore !== null ? overrideBefore : rep.photo_room_url;
  const finalAfter = overrideAfter !== null ? overrideAfter : rep.photo_toilet_url;

  const checklistRows = (Array.isArray(checklistOverride) && checklistOverride.length > 0 ? checklistOverride : repairChecklistState)
    .filter(c => c && c.item)
    .map(c => ({ item: c.item, checked: Boolean(c.checked) }));

  const finalChecklistData = [
    { item: meta.feedbackDetail || 'Perbaikan Fasilitas', checked: true },
    ...checklistRows,
    { item: 'Foto Kondisi Rusak (Awal)', checked: Boolean(finalBefore) },
    { item: 'Foto Sesudah Diperbaiki', checked: Boolean(finalAfter) }
  ];

  const { error } = await db.from('room_inspections').update({
    final_status: 'siap',
    readiness_score: 100,
    checklist_data: finalChecklistData,
    notes: updatedNotes,
    photo_room_url: finalBefore,
    photo_toilet_url: finalAfter,
    created_at: new Date().toISOString()
  }).eq('id', rep.id);

  if (error) return alert('Gagal memperbarui status sudah diperbaiki: ' + error.message);

  const matchedUnit = unitsData.find(u => String(u.id) === String(rep.unit_id) || normalizeText(u.unit_name) === normalizeText(rep.unit_name));
  const targetUnitId = matchedUnit ? matchedUnit.id : rep.unit_id;

  if (targetUnitId) {
    await db.from('master_units').update({
      status: requireApprovalMode ? 'kotor' : 'siap',
      last_checked_by: `Selesai Diperbaiki: ${finisherName}`,
      last_checked_at: new Date().toISOString()
    }).eq('id', targetUnitId);
  }

  resetRepairForm();
  playNotificationChime(false);
  await loadAllData();
  activeRepairListTab = 'done';
  switchRepairListTab('done');
  alert(`Berhasil! ${rep.unit_name} ditutup sebagai SUDAH DIPERBAIKI oleh ${finisherName} dan dipindahkan ke riwayat.`);
}

async function markActiveRepairAsDone() {
  if (isDapurOrSecurityRole()) return;
  if (activeRepairReportId) {
    const detailText = document.getElementById('repair-notes')?.value.trim() || '';
    await markRepairCompletedById(activeRepairReportId, repairPhotos.before, repairPhotos.after, detailText, repairChecklistState);
    return;
  }

  const unitId = document.getElementById('repair-unit')?.value;
  const unit = unitsData.find(u => String(u.id) === String(unitId));
  if (!unit) return alert('Pilih unit kamar terlebih dahulu.');

  const shiftVal = document.getElementById('repair-shift')?.value || 'Shift Pagi';
  const categoryVal = document.getElementById('repair-category')?.value || 'Lainnya';
  const reporterVal = document.getElementById('repair-reporter-input')?.value.trim() || currentUser.full_name;
  const finisherName = currentUser ? currentUser.full_name : reporterVal;
  const detailText = document.getElementById('repair-notes')?.value.trim();

  if (!detailText) return alert('Mohon isi keterangan perbaikan yang sudah dikerjakan.');

  const composedNotes = composeNotesWithMetadata(
    finisherName,
    `Sudah Diperbaiki (Selesai oleh Teknisi ${finisherName})`,
    categoryVal,
    `${REPAIR_RECORD_TAG}\n${detailText}`
  );

  const payload = {
    unit_id: unit.id,
    unit_name: unit.unit_name,
    inspector_name: reporterVal,
    inspector_role: currentUser.role,
    shift: `Perbaikan • ${shiftVal}`,
    readiness_score: 100,
    final_status: 'siap',
    duration_seconds: 0,
    checklist_data: [
      { item: categoryVal, checked: true },
      { item: 'Foto Kondisi Rusak (Awal)', checked: Boolean(repairPhotos.before) },
      { item: 'Foto Sesudah Diperbaiki', checked: Boolean(repairPhotos.after) }
    ],
    notes: composedNotes,
    photo_room_url: repairPhotos.before,
    photo_toilet_url: repairPhotos.after
  };

  const { error } = await db.from('room_inspections').insert([payload]);
  if (error) return alert('Gagal menyimpan laporan selesai perbaikan: ' + error.message);

  await db.from('master_units').update({
    status: 'kotor',
    last_checked_by: null,
    last_checked_at: new Date().toISOString()
  }).eq('id', unit.id);

  resetRepairForm();
  playNotificationChime();
  await loadAllData();
  alert(`Berhasil! Laporan perbaikan ${unit.unit_name} langsung tersimpan sebagai SUDAH DIPERBAIKI.`);
}

function renderRepairHistoryList() {
  if (isDapurOrSecurityRole()) return;
  const activeEl = document.getElementById('repair-active-list');
  const doneEl = document.getElementById('repair-done-list');
  const navBadge = document.getElementById('repair-nav-badge');
  const tekBanner = document.getElementById('teknisi-alert-banner');
  const tekBannerTitle = document.getElementById('teknisi-alert-title');
  const activeCountEl = document.getElementById('repair-active-count');
  const doneCountEl = document.getElementById('repair-done-count');
  if (!activeEl || !doneEl) return;

  const repairs = getRepairReports();
  const activeRepairs = repairs.filter(r => getRepairTaskStatus(r) !== 'selesai');
  const doneRepairs = repairs.filter(r => getRepairTaskStatus(r) === 'selesai');
  const waitingCount = repairs.filter(r => getRepairTaskStatus(r) === 'menunggu').length;

  if (activeCountEl) activeCountEl.textContent = activeRepairs.length;
  if (doneCountEl) doneCountEl.textContent = doneRepairs.length;
  if (navBadge) navBadge.classList.toggle('hidden', waitingCount === 0);

  if (tekBanner) {
    if (isTeknisiRole() && waitingCount > 0) {
      tekBanner.classList.remove('hidden');
      if (tekBannerTitle) tekBannerTitle.textContent = `${waitingCount} Tugas Perbaikan Menunggu Respons Anda`;
    } else {
      tekBanner.classList.add('hidden');
    }
  }

  const buildStaffOptionsForAssignee = (currentAssignee) => {
    const cleanAssignee = String(currentAssignee || '').trim();
    const isTim = !cleanAssignee || cleanAssignee === 'Tim Teknisi' || cleanAssignee === 'Belum Ditugaskan';
    const baseOpt = `<option value="Tim Teknisi"${isTim ? ' selected' : ''}>Tim Teknisi</option>`;
    const candidates = usersData.filter(u => ['teknisi', 'petugas'].includes((u.role || '').toLowerCase()));
    const hasMatch = candidates.some(u => u.full_name === cleanAssignee);
    const extraOpt = (!isTim && !hasMatch)
      ? `<option value="${escapeHtml(cleanAssignee)}" selected>${escapeHtml(cleanAssignee)}</option>`
      : '';
    const userOpts = candidates.map(u => {
      const selAttr = (!isTim && u.full_name === cleanAssignee) ? ' selected' : '';
      return `<option value="${escapeHtml(u.full_name)}"${selAttr}>${escapeHtml(u.full_name)} (${escapeHtml(roleLabel(u.role))})</option>`;
    }).join('');
    return baseOpt + extraOpt + userOpts;
  };

  const cardShell = (r, inner) => {
    const status = getRepairTaskStatus(r);
    const border = status === 'selesai' ? 'border-emerald-200' : status === 'proses' ? 'border-purple-200' : 'border-amber-200';
    return `<div class="glass-card rounded-2xl p-4 shadow-sm border ${border} space-y-2.5 soft-fade-in">${inner}</div>`;
  };

  const headBlock = (r) => {
    const waktuStr = r.created_at ? new Date(r.created_at).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '-';
    const meta = parseNotesMetadata(r.notes);
    const status = getRepairTaskStatus(r);
    const badgeClass = status === 'selesai'
      ? 'bg-emerald-100 text-emerald-700'
      : status === 'proses'
        ? 'bg-purple-100 text-purple-800'
        : 'bg-amber-100 text-amber-800';
    const badgeText = repairStatusLabel(r);
    const hasAssignee = meta.executor && meta.executor !== 'Belum Ditugaskan';
    const cleanDetail = meta.cleanNotes.replace(REPAIR_RECORD_TAG, '').trim();
    return `
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <h4 class="text-xs font-extrabold text-slate-900">${escapeHtml(r.unit_name)}</h4>
          <p class="text-[11px] text-slate-500">Pelapor: <strong>${escapeHtml(r.inspector_name)}</strong> • ${waktuStr}</p>
          <div class="flex flex-wrap items-center gap-1.5 mt-1">
            ${meta.feedbackDetail ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-700">${escapeHtml(meta.feedbackDetail)}</span>` : ''}
            <span class="text-[10px] font-extrabold px-2 py-0.5 rounded ${hasAssignee ? 'bg-indigo-50 text-indigo-800 border border-indigo-200' : 'bg-amber-50 text-amber-800 border border-amber-200'}">
              Pelaksana: ${escapeHtml(hasAssignee ? meta.executor : 'Tim Teknisi')}
            </span>
          </div>
        </div>
        <span class="shrink-0 text-[9px] font-extrabold px-2.5 py-1 rounded-full ${badgeClass}">${badgeText}</span>
      </div>
      ${cleanDetail ? `<p class="text-xs text-slate-700 bg-slate-50 p-2.5 rounded-xl border border-slate-100">${escapeHtml(cleanDetail)}</p>` : ''}
    `;
  };

  const photosBlock = (r) => {
    if (!(r.photo_room_url || r.photo_toilet_url)) return '';
    return `
      <div class="grid grid-cols-2 gap-2">
        ${r.photo_room_url ? `
          <div class="space-y-1">
            <span class="text-[9.5px] font-bold text-slate-500 block">Foto Rusak (Awal)</span>
            <img src="${r.photo_room_url}" onclick="zoomPhoto(this.src)" class="w-full h-28 object-cover rounded-xl border cursor-pointer" />
          </div>` : ''}
        ${r.photo_toilet_url ? `
          <div class="space-y-1">
            <span class="text-[9.5px] font-bold text-emerald-700 block">Foto Sesudah Diperbaiki</span>
            <img src="${r.photo_toilet_url}" onclick="zoomPhoto(this.src)" class="w-full h-28 object-cover rounded-xl border cursor-pointer" />
          </div>` : ''}
      </div>`;
  };

  const officerFindings = getRoomChecklistReports().filter(r => {
    if (!Array.isArray(r.checklist_data)) return false;
    const hasUnchecked = r.checklist_data.some(c => c && c.checked === false);
    return hasUnchecked && !isInspectionOfficiallyApproved(r);
  }).slice(0, 8);

  const findingsHtml = officerFindings.map(f => {
    const failedItems = (f.checklist_data || []).filter(c => c && c.checked === false).map(c => c.item).join(', ');
    const meta = parseNotesMetadata(f.notes);
    return `
      <div class="glass-card rounded-2xl p-3.5 shadow-sm border border-rose-200 bg-rose-50/40 space-y-2 soft-fade-in">
        <div class="flex items-start justify-between gap-2">
          <div>
            <span class="text-[9.5px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-rose-100 text-rose-800">Temuan Ceklis Petugas</span>
            <h4 class="text-xs font-extrabold text-slate-900 mt-1">${escapeHtml(f.unit_name)}</h4>
            <p class="text-[11px] text-rose-800 font-semibold mt-0.5">Item belum sesuai: ${escapeHtml(failedItems)}</p>
            ${meta.cleanNotes ? `<p class="text-[10.5px] text-slate-600 mt-0.5">Catatan: ${escapeHtml(meta.cleanNotes)}</p>` : ''}
          </div>
          <button type="button" onclick="prefillRepairFromFinding('${escapeHtml(f.unit_id || '')}', '${escapeHtml(failedItems)}')" class="shrink-0 task-action-btn bg-purple-600 hover:bg-purple-700 text-white shadow-sm">
            <i data-lucide="wrench" class="w-3.5 h-3.5"></i> Buat Tiket
          </button>
        </div>
      </div>`;
  }).join('');

  if (activeRepairs.length === 0 && !findingsHtml) {
    activeEl.innerHTML = '<div class="text-center py-6 text-xs text-slate-400 bg-white/70 rounded-2xl border border-slate-200/70">Tidak ada tugas perbaikan yang berjalan saat ini.</div>';
  } else {
    activeEl.innerHTML = findingsHtml + activeRepairs.map(r => {
      const status = getRepairTaskStatus(r);
      let actionButtons = '';

      if (isTeknisiRole() && status === 'menunggu') {
        actionButtons = `
          <button type="button" onclick="acknowledgeRepairTask('${escapeHtml(r.id)}')" class="task-action-btn bg-purple-600 hover:bg-purple-700 text-white shadow-sm">
            <i data-lucide="wrench" class="w-3.5 h-3.5"></i> Segera Dicek / Diperbaiki
          </button>
          <button type="button" onclick="openRepairReportInForm('${escapeHtml(r.id)}')" class="task-action-btn bg-slate-100 hover:bg-slate-200 text-slate-700">
            <i data-lucide="eye" class="w-3.5 h-3.5"></i> Detail
          </button>`;
      } else if (isTeknisiRole() && status === 'proses') {
        actionButtons = `
          <button type="button" onclick="openRepairReportInForm('${escapeHtml(r.id)}')" class="task-action-btn bg-purple-600 hover:bg-purple-700 text-white shadow-sm">
            <i data-lucide="clipboard-check" class="w-3.5 h-3.5"></i> Ceklis Hasil Perbaikan
          </button>
          <button type="button" onclick="shareHistoryWaById('${escapeHtml(r.id)}')" class="task-action-btn bg-teal-600 hover:bg-teal-700 text-white shadow-sm">
            <i data-lucide="send" class="w-3.5 h-3.5"></i> Kirim WA
          </button>`;
      } else {
        actionButtons = `
          <button type="button" onclick="openRepairReportInForm('${escapeHtml(r.id)}')" class="task-action-btn bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200">
            <i data-lucide="eye" class="w-3.5 h-3.5"></i> Buka Form Tugas
          </button>
          <button type="button" onclick="shareHistoryWaById('${escapeHtml(r.id)}')" class="task-action-btn bg-teal-600 hover:bg-teal-700 text-white shadow-sm">
            <i data-lucide="send" class="w-3.5 h-3.5"></i> Kirim WA
          </button>`;
      }

      const assignBlock = (isManagerRole()) ? `
        <div class="bg-indigo-50/80 border border-indigo-200 rounded-xl p-2.5 space-y-1.5">
          <label class="block text-[10px] font-extrabold text-indigo-950">Pilih Teknisi yang Memperbaiki:</label>
          <select onchange="quickAssignRepairWorker('${escapeHtml(r.id)}', this.value)" class="w-full px-2.5 py-2 rounded-lg bg-white border border-indigo-200 text-xs font-bold text-slate-800 outline-none">
            ${buildStaffOptionsForAssignee(parseNotesMetadata(r.notes).executor)}
          </select>
        </div>` : '';

      return cardShell(r, `
        ${headBlock(r)}
        ${assignBlock}
        ${photosBlock(r)}
        <div class="pt-1 flex items-center justify-end gap-1.5 flex-wrap">${actionButtons}</div>
      `);
    }).join('');
  }

  if (doneRepairs.length === 0) {
    doneEl.innerHTML = '<div class="text-center py-6 text-xs text-slate-400 bg-white/70 rounded-2xl border border-slate-200/70">Belum ada riwayat perbaikan yang selesai.</div>';
  } else {
    doneEl.innerHTML = doneRepairs.map(r => cardShell(r, `
      ${headBlock(r)}
      ${photosBlock(r)}
      <div class="pt-1 flex items-center justify-end gap-1.5 flex-wrap">
        <button type="button" onclick="openRepairReportInForm('${escapeHtml(r.id)}')" class="task-action-btn bg-slate-100 hover:bg-slate-200 text-slate-700">
          <i data-lucide="eye" class="w-3.5 h-3.5"></i> Detail Dokumentasi
        </button>
        <button type="button" onclick="shareHistoryWaById('${escapeHtml(r.id)}')" class="task-action-btn bg-teal-600 hover:bg-teal-700 text-white shadow-sm">
          <i data-lucide="send" class="w-3.5 h-3.5"></i> Kirim WA
        </button>
      </div>
    `)).join('');
  }
  lucide.createIcons();
}

function getAppMainUrl() {
  const cleanPath = window.location.pathname.replace(/\/index\.html$/, '');
  const normalizedPath = cleanPath.endsWith('/') ? cleanPath : cleanPath + '/';
  return `${window.location.origin}${normalizedPath}`;
}

function sendAppInviteWa(targetRole) {
  if (!isManagerRole()) return;
  const appUrl = getAppMainUrl();
  const lines = targetRole === 'manajemen' ? [
    '*UNDANGAN AKSES MONITORING*',
    '*Aplikasi Cek Kesiapan Kamar*',
    '*RS Khusus Bedah SS Medika*',
    '--------------------------------',
    'Yth. Bapak/Ibu Tim Manajemen,',
    '',
    'Berikut tautan aplikasi resmi untuk memantau status kesiapan kamar rawat inap, menugaskan perbaikan fasilitas, serta mengunduh rekap laporan (PDF/Excel):',
    '',
    '🔗 *Link Aplikasi:*',
    appUrl,
    '',
    'Terima kasih.'
  ] : [
    '*UNDANGAN OPERASIONAL TIM*',
    '*Aplikasi Cek Kesiapan Kamar*',
    '*RS Khusus Bedah SS Medika*',
    '--------------------------------',
    'Halo Rekan-Rekan Tim (Perawat, Petugas, Teknisi, Dapur & Security),',
    '',
    'Silakan akses aplikasi di bawah ini sesuai bagian tugas masing-masing:',
    '',
    '🔗 *Link Aplikasi:*',
    appUrl,
    '',
    'Selamat bertugas!'
  ];

  closeActiveModal('modal-about');
  window.open(`https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`, '_blank');
}

async function copyAppInviteLink() {
  const appUrl = getAppMainUrl();
  const btn = document.getElementById('btn-copy-invite');
  try {
    await navigator.clipboard.writeText(appUrl);
    if (btn) {
      btn.innerHTML = '<i data-lucide="check" class="w-3 h-3"></i> Tersalin!';
      lucide.createIcons();
      setTimeout(() => {
        btn.innerHTML = '<i data-lucide="copy" class="w-3 h-3"></i> Salin Link';
        lucide.createIcons();
      }, 2000);
    }
  } catch (e) {
    prompt('Salin link aplikasi berikut:', appUrl);
  }
}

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
    if (line.startsWith('[Pelaksana: ') && line.endsWith(']')) {
      executor = line.slice(12, -1).trim();
    } else if (line.startsWith('[Tanggapan Pemeriksa: ') && line.endsWith(']')) {
      const inner = line.slice(22, -1).trim();
      const splitIdx = inner.indexOf(' — Bagian Perbaikan: ');
      if (splitIdx !== -1) {
        feedbackStatus = inner.slice(0, splitIdx).trim();
        feedbackDetail = inner.slice(splitIdx + 21).trim();
      } else {
        feedbackStatus = inner;
      }
    } else if (line.startsWith('[Status Tugas: ') && line.endsWith(']')) {
      taskStatus = line.slice(15, -1).trim();
    } else if (line.startsWith('[Mode Pembersihan: ') && line.endsWith(']')) {
      cleaningMode = line.slice(19, -1).trim();
    } else {
      cleanLines.push(line);
    }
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
    if (feedbackDetail) parts.push(`[Tanggapan Pemeriksa: ${feedbackStatus} — Bagian Perbaikan: ${feedbackDetail}]`);
    else parts.push(`[Tanggapan Pemeriksa: ${feedbackStatus}]`);
  }
  if (extraNotes) parts.push(extraNotes);
  return parts.join('\n');
}

function handleFeedbackStatusChange() {
  const st = document.getElementById('inspect-feedback-status')?.value || '';
  if (isPetugasRole() && requireApprovalMode && st.includes('Approved')) {
    document.getElementById('inspect-feedback-status').value = 'Menunggu Approval Perawat';
    return;
  }
  const detailInput = document.getElementById('inspect-feedback-detail');
  if (detailInput && (st.includes('Perlu Perbaikan') || st.includes('Wajib Diperbaiki'))) detailInput.focus();
}

function handleSecretHistoryTap() {
  if (!isManagerRole()) return;
  secretTapCount++;
  clearTimeout(secretTapTimer);
  secretTapTimer = setTimeout(() => { secretTapCount = 0; }, 2000);
  if (secretTapCount >= 5) {
    secretTapCount = 0;
    if (creatorDeleteUnlocked) {
      creatorDeleteUnlocked = false;
      document.getElementById('creator-mode-badge')?.classList.add('hidden');
      renderAnalytics();
      return;
    }
    const pinInput = prompt('Masukkan PIN Pembuat Aplikasi:');
    if (pinInput === CREATOR_PIN) {
      creatorDeleteUnlocked = true;
      document.getElementById('creator-mode-badge')?.classList.remove('hidden');
      renderAnalytics();
    } else if (pinInput !== null) {
      alert('PIN tidak sesuai.');
    }
  }
}

async function deleteHistoryRecord(id, unitName, unitId) {
  if (!creatorDeleteUnlocked || !isManagerRole()) return;
  if (!confirm(`Hapus permanen riwayat laporan "${unitName}"?`)) return;
  const { error } = await db.from('room_inspections').delete().eq('id', id);
  if (error) return alert('Gagal menghapus riwayat: ' + error.message);

  inspectionsData = inspectionsData.filter(item => String(item.id) !== String(id));
  if (lastKnownReportId === id) {
    lastKnownReportId = inspectionsData[0]?.id || null;
    if (lastKnownReportId) localStorage.setItem('ck_last_seen_id', lastKnownReportId);
    else localStorage.removeItem('ck_last_seen_id');
  }

  if (unitId) {
    const remainingForUnit = getRoomChecklistReports().filter(item => String(item.unit_id) === String(unitId));
    if (remainingForUnit.length > 0) {
      const latest = remainingForUnit[0];
      const approved = isInspectionOfficiallyApproved(latest);
      await db.from('master_units').update({
        status: approved ? 'siap' : 'kotor',
        last_checked_at: latest.created_at,
        last_checked_by: approved ? `Approved: ${latest.inspector_name}` : `${latest.inspector_name} (Menunggu Approval Perawat)`
      }).eq('id', unitId);
    } else {
      await db.from('master_units').update({ status: 'kotor', last_checked_at: null, last_checked_by: null }).eq('id', unitId);
    }
  }
  await loadAllData();
}

const BULAN_NAMA_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

function initExportPeriodInputs() {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');

  const unitEl = document.getElementById('export-filter-unit');
  const startMonthEl = document.getElementById('export-start-month');
  const startYearEl = document.getElementById('export-start-year');
  const endMonthEl = document.getElementById('export-end-month');
  const endYearEl = document.getElementById('export-end-year');

  const monthOptionsHtml = BULAN_NAMA_ID.map((nama, i) => {
    const val = String(i + 1).padStart(2, '0');
    return `<option value="${val}">${nama}</option>`;
  }).join('');

  if (startMonthEl && startMonthEl.options.length === 0) {
    startMonthEl.innerHTML = monthOptionsHtml;
    startMonthEl.value = '01';
  }
  if (endMonthEl && endMonthEl.options.length === 0) {
    endMonthEl.innerHTML = monthOptionsHtml;
    endMonthEl.value = mm;
  }

  const maxYear = Math.max(yyyy, 2026);
  const fullYears = [];
  for (let y = maxYear; y >= 2000; y--) fullYears.push(y);

  if (startYearEl && startYearEl.options.length === 0) {
    startYearEl.innerHTML = fullYears.map(y => `<option value="${y}">Tahun ${y}</option>`).join('');
    startYearEl.value = String(yyyy);
  }
  if (endYearEl && endYearEl.options.length === 0) {
    endYearEl.innerHTML = fullYears.map(y => `<option value="${y}">Tahun ${y}</option>`).join('');
    endYearEl.value = String(yyyy);
  }

  if (unitEl) {
    const prevUnit = unitEl.value || 'all';
    const unitOptions = ['<option value="all">Semua Kamar</option>'];
    unitsData.forEach(u => unitOptions.push(`<option value="${escapeHtml(u.unit_name)}">${escapeHtml(u.unit_name)}</option>`));
    unitEl.innerHTML = unitOptions.join('');
    unitEl.value = prevUnit;
  }
}

function handleExportPeriodTypeChange() {
  renderAnalytics();
}

function toggleAllExportSections() {
  const ids = ['exp-opt-room-usage', 'exp-opt-discipline', 'exp-opt-recap-table'];
  const allChecked = ids.every(id => document.getElementById(id)?.checked);
  ids.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.checked = !allChecked;
  });
}

function getLocalYmd(dateStr) {
  const d = new Date(dateStr);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getLocalYmdFromDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function toLocalDateTimeInputValue(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getFilteredExportData() {
  const selectedUnit = document.getElementById('export-filter-unit')?.value || 'all';
  const sM = document.getElementById('export-start-month')?.value || '01';
  const sY = document.getElementById('export-start-year')?.value || String(new Date().getFullYear());
  const eM = document.getElementById('export-end-month')?.value || '12';
  const eY = document.getElementById('export-end-year')?.value || String(new Date().getFullYear());

  let startYm = `${sY}-${sM}`;
  let endYm = `${eY}-${eM}`;
  if (startYm > endYm) {
    const tmp = startYm;
    startYm = endYm;
    endYm = tmp;
  }

  let rows = [...inspectionsData];
  if (selectedUnit !== 'all') rows = rows.filter(r => r.unit_name === selectedUnit);

  rows = rows.filter(r => {
    if (!r.created_at) return false;
    const d = new Date(r.created_at);
    const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    return ym >= startYm && ym <= endYm;
  });

  const sMonthName = BULAN_NAMA_ID[Number(sM) - 1] || sM;
  const eMonthName = BULAN_NAMA_ID[Number(eM) - 1] || eM;
  let periodLabel = `${sMonthName} ${sY} s/d ${eMonthName} ${eY}`;
  let fileSuffix = `${sMonthName}_${sY}_sd_${eMonthName}_${eY}`;

  if (selectedUnit !== 'all') {
    periodLabel += ` • ${selectedUnit}`;
    fileSuffix += `_${selectedUnit.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  }
  return { rows, label: periodLabel, fileSuffix };
}

let activeExportPreviewMode = 'pdf';

function buildExportPreviewHtml(mode) {
  const { rows, label } = getFilteredExportData();
  const incRoomUsage = document.getElementById('exp-opt-room-usage')?.checked ?? true;
  const incDiscipline = document.getElementById('exp-opt-discipline')?.checked ?? true;
  const incRecapTable = document.getElementById('exp-opt-recap-table')?.checked ?? true;
  const includePhotos = mode === 'pdf' && (document.getElementById('export-pdf-include-photos')?.checked ?? false);

  let html = `
    <div id="preview-printable-sheet" class="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200 shadow-sm space-y-4 text-slate-900 text-xs">
      <div class="border-b-2 border-teal-600 pb-3">
        <span class="text-[10px] font-extrabold uppercase tracking-wider text-teal-600">RS Khusus Bedah SS Medika</span>
        <h2 class="text-sm sm:text-base font-extrabold text-slate-900 mt-0.5">PRATINJAU REKAP LAPORAN KESIAPAN KAMAR (${mode.toUpperCase()})</h2>
        <p class="text-[11px] text-slate-500 mt-0.5">Periode: <strong>${escapeHtml(label)}</strong> • Total Data: <strong>${rows.length} Laporan</strong></p>
      </div>
  `;

  if (incRoomUsage) {
    const usageSummary = getRoomUsageByPeriodSummary();
    html += `
      <div class="space-y-1.5">
        <h3 class="text-xs font-extrabold text-teal-800">1. Rekap Jumlah Kamar Dipakai &amp; Kosong</h3>
        <div class="overflow-x-auto">
          <table class="w-full border-collapse text-[11px]">
            <thead>
              <tr class="bg-teal-600 text-white">
                <th class="border border-slate-300 px-2.5 py-1.5 text-left">Kurun Waktu</th>
                <th class="border border-slate-300 px-2 py-1.5 text-center">Total Kamar</th>
                <th class="border border-slate-300 px-2 py-1.5 text-center">Dipakai</th>
                <th class="border border-slate-300 px-2 py-1.5 text-center">Kosong / Siap</th>
                <th class="border border-slate-300 px-2 py-1.5 text-center">Aktivitas</th>
              </tr>
            </thead>
            <tbody>
              ${usageSummary.map(u => `
                <tr>
                  <td class="border border-slate-300 px-2.5 py-1.5 font-bold">${escapeHtml(u.periode)}</td>
                  <td class="border border-slate-300 px-2 py-1.5 text-center">${unitsData.length}</td>
                  <td class="border border-slate-300 px-2 py-1.5 text-center font-bold text-orange-700">${u.dipakai}</td>
                  <td class="border border-slate-300 px-2 py-1.5 text-center font-bold text-emerald-700">${u.kosong}</td>
                  <td class="border border-slate-300 px-2 py-1.5 text-center">${u.aktivitas}x</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  if (incDiscipline) {
    const staffStats = computeDisciplineStats(rows);
    html += `
      <div class="space-y-1.5">
        <h3 class="text-xs font-extrabold text-indigo-800">2. Tabel Kedisiplinan Petugas &amp; Teknisi</h3>
        <div class="overflow-x-auto">
          <table class="w-full border-collapse text-[11px]">
            <thead>
              <tr class="bg-indigo-600 text-white">
                <th class="border border-slate-300 px-2 py-1.5">No</th>
                <th class="border border-slate-300 px-2.5 py-1.5 text-left">Nama</th>
                <th class="border border-slate-300 px-2 py-1.5">Bagian</th>
                <th class="border border-slate-300 px-2 py-1.5">Tugas</th>
                <th class="border border-slate-300 px-2 py-1.5">Tepat Waktu</th>
                <th class="border border-slate-300 px-2 py-1.5">Ulang</th>
                <th class="border border-slate-300 px-2 py-1.5">Skor</th>
              </tr>
            </thead>
            <tbody>
              ${staffStats.length === 0
                ? '<tr><td colspan="7" class="border border-slate-300 p-3 text-center text-slate-400">Tidak ada data kedisiplinan pada periode ini.</td></tr>'
                : staffStats.map((st, i) => `
                    <tr>
                      <td class="border border-slate-300 px-2 py-1.5 text-center">${i + 1}</td>
                      <td class="border border-slate-300 px-2.5 py-1.5 font-bold">${escapeHtml(st.name)}</td>
                      <td class="border border-slate-300 px-2 py-1.5 text-center">${escapeHtml(st.role)}</td>
                      <td class="border border-slate-300 px-2 py-1.5 text-center">${st.total}</td>
                      <td class="border border-slate-300 px-2 py-1.5 text-center">${st.onTime}</td>
                      <td class="border border-slate-300 px-2 py-1.5 text-center">${st.revisions}</td>
                      <td class="border border-slate-300 px-2 py-1.5 text-center font-extrabold">${st.score}%</td>
                    </tr>
                  `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  if (incRecapTable) {
    html += `
      <div class="space-y-1.5">
        <h3 class="text-xs font-extrabold text-slate-900">3. Tabel Rekapitulasi Laporan Kesiapan Kamar</h3>
        <div class="overflow-x-auto">
          <table class="w-full border-collapse text-[10.5px]">
            <thead>
              <tr class="bg-slate-900 text-white">
                <th class="border border-slate-300 px-2 py-1.5">No</th>
                <th class="border border-slate-300 px-2 py-1.5 text-left">Waktu</th>
                <th class="border border-slate-300 px-2 py-1.5 text-left">Kamar</th>
                <th class="border border-slate-300 px-2 py-1.5 text-left">Pelaksana</th>
                <th class="border border-slate-300 px-2 py-1.5">Skor</th>
                <th class="border border-slate-300 px-2 py-1.5">Status</th>
              </tr>
            </thead>
            <tbody>
              ${rows.length === 0
                ? '<tr><td colspan="6" class="border border-slate-300 p-3 text-center text-slate-400">Tidak ada data laporan pada filter ini.</td></tr>'
                : rows.map((r, i) => {
                    const meta = parseNotesMetadata(r.notes);
                    let statusStr = isInspectionOfficiallyApproved(r) || r.final_status === 'siap' ? 'SIAP PAKAI' : 'PROSES';
                    if (isRepairRecord(r)) {
                      statusStr = getRepairTaskStatus(r) === 'selesai' ? 'SUDAH DIPERBAIKI'
                        : getRepairTaskStatus(r) === 'proses' ? 'SEDANG DIKERJAKAN' : 'MENUNGGU RESPON';
                    } else if (!isNurseRequestRecord(r)) {
                      statusStr += getCleaningRecordMode(r) === 'pulang' ? ' • Pasien Pulang' : ' • Rutin';
                    }
                    return `
                      <tr>
                        <td class="border border-slate-300 px-2 py-1 text-center">${i + 1}</td>
                        <td class="border border-slate-300 px-2 py-1">${r.created_at ? new Date(r.created_at).toLocaleString('id-ID', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-'}</td>
                        <td class="border border-slate-300 px-2 py-1 font-bold">${escapeHtml(r.unit_name)}</td>
                        <td class="border border-slate-300 px-2 py-1">${escapeHtml(meta.executor || r.inspector_name)}</td>
                        <td class="border border-slate-300 px-2 py-1 text-center">${r.readiness_score ?? 0}%</td>
                        <td class="border border-slate-300 px-2 py-1 text-center font-bold">${statusStr}</td>
                      </tr>
                    `;
                  }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  if (includePhotos) {
    const withPhotos = rows.filter(r => r.photo_room_url || r.photo_toilet_url).slice(0, 15);
    if (withPhotos.length > 0) {
      html += `<div class="space-y-2"><h3 class="text-xs font-extrabold text-slate-900">4. Lampiran Foto Dokumentasi</h3><div class="grid grid-cols-1 sm:grid-cols-2 gap-2">`;
      withPhotos.forEach(r => {
        html += `
          <div class="border border-slate-200 rounded-xl p-2 space-y-1">
            <p class="text-[10.5px] font-bold">${escapeHtml(r.unit_name)}</p>
            <div class="grid grid-cols-2 gap-1.5">
              ${r.photo_room_url ? `<img src="${r.photo_room_url}" class="w-full h-24 object-cover rounded-lg" />` : ''}
              ${r.photo_toilet_url ? `<img src="${r.photo_toilet_url}" class="w-full h-24 object-cover rounded-lg" />` : ''}
            </div>
          </div>
        `;
      });
      html += `</div></div>`;
    }
  }

  html += `</div>`;
  return html;
}

function openExportPreviewModal(mode) {
  if (isDapurOrSecurityRole() || isPerawatRole()) return;
  const incRoomUsage = document.getElementById('exp-opt-room-usage')?.checked ?? true;
  const incDiscipline = document.getElementById('exp-opt-discipline')?.checked ?? true;
  const incRecapTable = document.getElementById('exp-opt-recap-table')?.checked ?? true;

  if (!incRoomUsage && !incDiscipline && !incRecapTable) {
    return alert('Centang minimal satu pilihan data yang akan ditampilkan sebelum melihat pratinjau.');
  }

  activeExportPreviewMode = mode;
  const { label } = getFilteredExportData();
  const titleEl = document.getElementById('export-preview-title');
  const subEl = document.getElementById('export-preview-subtitle');
  const iconWrap = document.getElementById('export-preview-icon-wrap');
  const bodyEl = document.getElementById('export-preview-body');
  const btnDownload = document.getElementById('btn-confirm-export-download');
  const btnPrint = document.getElementById('btn-confirm-export-print');

  if (mode === 'pdf') {
    titleEl.textContent = 'Pratinjau Laporan PDF';
    subEl.textContent = `Periode: ${label}`;
    iconWrap.className = 'w-8 h-8 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0';
    iconWrap.innerHTML = '<i data-lucide="file-text" class="w-4 h-4"></i>';
    btnDownload.className = 'py-2.5 px-4 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-extrabold flex items-center gap-1.5 shadow-sm';
    btnDownload.innerHTML = '<i data-lucide="download" class="w-4 h-4"></i> <span>Download PDF</span>';
    btnPrint?.classList.remove('hidden');
  } else {
    titleEl.textContent = 'Pratinjau Tabel Excel (.xls)';
    subEl.textContent = `Periode: ${label}`;
    iconWrap.className = 'w-8 h-8 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0';
    iconWrap.innerHTML = '<i data-lucide="sheet" class="w-4 h-4"></i>';
    btnDownload.className = 'py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-extrabold flex items-center gap-1.5 shadow-sm';
    btnDownload.innerHTML = '<i data-lucide="download" class="w-4 h-4"></i> <span>Download Excel</span>';
    btnPrint?.classList.add('hidden');
  }

  bodyEl.innerHTML = buildExportPreviewHtml(mode);
  openModalWithHistory('modal-export-preview');
  lucide.createIcons();
}

function confirmDownloadFromPreview() {
  closeActiveModal('modal-export-preview');
  if (activeExportPreviewMode === 'pdf') exportPdf();
  else exportCsv();
}

function printPreviewDocument() {
  const sheet = document.getElementById('preview-printable-sheet');
  if (!sheet) return;
  const win = window.open('', '_blank');
  if (!win) return window.print();
  win.document.write(`<html><head><title>Cetak Laporan Kesiapan Kamar</title><script src="https://cdn.tailwindcss.com"><\/script></head><body class="p-4">${sheet.outerHTML}<script>setTimeout(()=>{window.print();window.close();},500);<\/script></body></html>`);
  win.document.close();
}

function getRoomUsageByPeriodSummary() {
  const totalRooms = unitsData.length;
  const now = new Date();
  const todayYmd = getLocalYmdFromDate(now);

  const dow = now.getDay() || 7;
  const monday = new Date(now);
  monday.setDate(now.getDate() - dow + 1);
  monday.setHours(0, 0, 0, 0);

  const curYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const curYear = String(now.getFullYear());

  const calcStats = (filterFn) => {
    const periodEvents = inspectionsData.filter(r => r.created_at && filterFn(new Date(r.created_at)));
    const usedRoomSet = new Set();
    periodEvents.forEach(r => {
      if (r.unit_id) usedRoomSet.add(String(r.unit_id));
      else if (r.unit_name) usedRoomSet.add(normalizeText(r.unit_name));
    });
    unitsData.forEach(u => {
      const eff = getEffectiveUnitStatus(u);
      if (eff !== 'siap' && eff !== 'kosong') {
        usedRoomSet.add(String(u.id));
      }
    });
    const dipakai = Math.min(totalRooms, usedRoomSet.size);
    const kosong = Math.max(0, totalRooms - dipakai);
    return { dipakai, kosong, aktivitas: periodEvents.length };
  };

  return [
    {
      periode: `Hari Ini (${now.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })})`,
      ...calcStats(d => getLocalYmdFromDate(d) === todayYmd)
    },
    {
      periode: 'Minggu Ini (Senin – Hari Ini)',
      ...calcStats(d => d >= monday && d <= now)
    },
    {
      periode: `Bulan Ini (${BULAN_NAMA_ID[now.getMonth()]} ${curYear})`,
      ...calcStats(d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` === curYm)
    },
    {
      periode: `Tahun Ini (${curYear})`,
      ...calcStats(d => String(d.getFullYear()) === curYear)
    }
  ];
}

function playNotificationChime(long = true) {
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
    const phrase1 = long ? [783.99, 987.77, 1174.66, 1567.98, 1174.66, 1567.98] : [987.77, 1318.51, 1567.98];
    phrase1.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      const t = now + idx * 0.13;
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.85, t + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.48);
      osc.connect(gain);
      gain.connect(compressor);
      osc.start(t);
      osc.stop(t + 0.5);
    });
  } catch (e) {}
}

// ====== PENGINGAT BERULANG PETUGAS & TEKNISI ======
let nurseReminderTimer = null;
const NURSE_REMINDER_INTERVAL_MS = 14000;

function latestNurseRequestForUnit(unitId) {
  return inspectionsData
    .filter(r => r && isNurseRequestRecord(r) && String(r.unit_id) === String(unitId))
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))[0] || null;
}

function getPendingNurseTaskUnits() {
  return unitsData.filter(u => {
    const stamp = String(u.last_checked_by || '');
    if (!isNurseMarkedUnit(stamp) || stamp.startsWith('Panggil Teknisi:')) return false;
    if (getEffectiveUnitStatus(u) === 'siap') return false;
    return true;
  });
}

function stopNurseReminder() {
  if (nurseReminderTimer) { clearInterval(nurseReminderTimer); nurseReminderTimer = null; }
  try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) {}
}

function triggerPersistentNurseNotification(unit) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const req = latestNurseRequestForUnit(unit.id);
  const title = 'Permintaan Perawat: ' + unit.unit_name;
  const body = req ? getSpokenTextForReport(req) : 'Ketuk untuk membuka Cek & Siapkan Kamar.';
  const options = {
    body,
    icon: './192x192.png',
    badge: './192x192.png',
    vibrate: [300, 100, 300, 100, 500],
    tag: 'nurse-req-' + unit.id,
    renotify: true,
    requireInteraction: true,
    silent: false,
    data: { url: window.location.href, unitId: String(unit.id) }
  };
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistration().then(reg => {
      if (reg && reg.showNotification) {
        reg.showNotification(title, options).catch(() => {});
        postSwAlert({ title, body, tag: options.tag, url: options.data && options.data.url });
      }
    }).catch(() => {});
  }
}

function closeNurseNotificationForUnit(unitId) {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.getRegistration().then(reg => {
    if (!reg || !reg.getNotifications) return;
    reg.getNotifications({ tag: 'nurse-req-' + unitId }).then(list => list.forEach(n => n.close())).catch(() => {});
  }).catch(() => {});
}

function startNurseReminder() {
  if (!isPetugasRole() && !isTeknisiRole()) return stopNurseReminder();
  stopNurseReminder();
  const tick = () => {
    if (isTeknisiRole()) {
      const waitingRepairs = getRepairReports().filter(r => getRepairTaskStatus(r) === 'menunggu');
      if (waitingRepairs.length === 0) return stopNurseReminder();
      const firstRep = waitingRepairs[0];
      const roomLabel = extractSpokenRoomLabel(firstRep.unit_name);
      playNotificationChime(true);
      if (!document.hidden) {
        speakIndonesianAlert(`Perhatian teknisi, ada ${waitingRepairs.length} panggilan perbaikan baru yang menunggu respons. Segera cek kamar ${roomLabel}.`);
      }
      if (navigator.vibrate) navigator.vibrate([300, 100, 300, 100, 500]);
      return;
    }

    if (!isPetugasRole()) return stopNurseReminder();
    const pending = getPendingNurseTaskUnits();
    if (pending.length === 0) return stopNurseReminder();
    pending.forEach(triggerPersistentNurseNotification);
    const first = pending[0];
    playNotificationChime(true);
    const req = latestNurseRequestForUnit(first.id);
    const roomLabel = extractSpokenRoomLabel(first.unit_name);
    const baseText = req ? getSpokenTextForReport(req) : `Perhatian petugas, tolong siapkan kamar ${roomLabel}.`;
    if (!document.hidden) {
      speakIndonesianAlert(pending.length > 1 ? `${pending.length} permintaan kamar menunggu. ${baseText}` : baseText);
    }
    if (navigator.vibrate) navigator.vibrate([300, 100, 300, 100, 500]);
  };
  tick();
  nurseReminderTimer = setInterval(tick, NURSE_REMINDER_INTERVAL_MS);
}

function restartNurseReminderIfNeeded() {
  if (isTeknisiRole()) {
    if (getRepairReports().some(r => getRepairTaskStatus(r) === 'menunggu')) startNurseReminder();
    else stopNurseReminder();
    return;
  }
  if (!isPetugasRole()) return stopNurseReminder();
  if (getPendingNurseTaskUnits().length > 0) startNurseReminder();
  else stopNurseReminder();
}

// ==================== MODE PEMBERSIHAN PETUGAS ====================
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
      ? 'Ceklis khusus setelah pasien pulang: tempat tidur dikosongkan, sprei & handuk diganti, kamar mandi/lantai disanitasi, kamar kembali berstatus KOSONG.'
      : 'Ceklis kebersihan standar rutin harian. Setelah disimpan, laporan menunggu tinjauan & approve perawat sesuai pengaturan.';
  }
  const label = document.getElementById('checklist-section-label');
  if (label) {
    label.textContent = activeCleaningMode === 'pulang'
      ? 'Pasien Pulang (Ceklis Setelah Pasien Pulang)'
      : 'Rutin / Standar (Ceklis Sudah Dibersihkan)';
  }
  renderInspectChecklistOnly();
}

function renderCleaningModeBox() {
  const box = document.getElementById('cleaning-mode-box');
  if (!box) return;
  box.classList.toggle('hidden', !isPetugasRole());
  if (isPetugasRole()) setCleaningMode(activeCleaningMode);
}

function getNurseUnitCleaningMode(unit) {
  const req = latestNurseRequestForUnit(unit.id);
  if (!req) return 'rutin';
  const reqType = getNurseRequestTypeFromString((req.notes || '') + ' ' + (req.shift || ''));
  return reqType.key === 'pulang' ? 'pulang' : 'rutin';
}

function switchOfficerTaskTab(tab) {
  activeOfficerTaskTab = tab;
  const activePanel = document.getElementById('officer-active-panel');
  const donePanel = document.getElementById('officer-done-panel');
  const btnActive = document.getElementById('officer-tab-active-btn');
  const btnDone = document.getElementById('officer-tab-done-btn');
  if (tab === 'done') {
    activePanel?.classList.add('hidden');
    donePanel?.classList.remove('hidden');
    btnActive?.classList.remove('subtab-btn-active');
    btnDone?.classList.add('subtab-btn-active');
  } else {
    donePanel?.classList.add('hidden');
    activePanel?.classList.remove('hidden');
    btnDone?.classList.remove('subtab-btn-active');
    btnActive?.classList.add('subtab-btn-active');
  }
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
    const mode = getNurseUnitCleaningMode(u);
    const safeName = escapeHtml(u.unit_name || '');
    const safeId = escapeHtml(u.id);
    const isCleanOnly = String(u.last_checked_by || '').startsWith('Minta Dibersihkan:');
    const modeChip = mode === 'pulang'
      ? '<span class="cleaning-mode-chip bg-orange-100 text-orange-700 border-orange-200">Setelah Pasien Pulang</span>'
      : '<span class="cleaning-mode-chip bg-teal-100 text-teal-700 border-teal-200">Pembersihan Rutin</span>';
    return `
      <div class="bg-white rounded-2xl p-3 border ${mode === 'pulang' ? 'border-orange-200' : 'border-teal-200'} space-y-2 soft-fade-in">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <p class="text-xs font-extrabold text-slate-900">${escapeHtml(u.unit_code)} - ${safeName}</p>
            <p class="text-[11px] font-bold text-slate-600 mt-0.5">${escapeHtml(u.last_checked_by || 'Permintaan Perawat')}</p>
            <div class="mt-1">${modeChip}</div>
          </div>
        </div>
        <div class="flex items-center gap-1.5 justify-end flex-wrap">
          ${isCleanOnly ? `
            <button type="button" onclick="acknowledgeNurseTask('${safeId}', '${safeName}')" class="task-action-btn bg-slate-100 hover:bg-slate-200 text-slate-700">
              <i data-lucide="check" class="w-3.5 h-3.5"></i> Sudah Ditangani
            </button>` : ''}
          <button type="button" onclick="quickInspect('${safeId}')" class="task-action-btn bg-teal-600 hover:bg-teal-700 text-white shadow-sm">
            <i data-lucide="sparkles" class="w-3.5 h-3.5"></i> Cek & Bersihkan
          </button>
        </div>
      </div>`;
  });

  const revisionCards = revisionReports.map(rep => {
    const meta = parseNotesMetadata(rep.notes);
    const waktu = rep.created_at ? new Date(rep.created_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '';
    return `
      <div class="bg-white rounded-2xl p-3 border border-rose-200 space-y-2 soft-fade-in">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <p class="text-xs font-extrabold text-slate-900">${escapeHtml(rep.unit_name)}</p>
            <p class="text-[11px] font-bold text-rose-700 mt-0.5">Perlu Perbaikan Ulang: ${escapeHtml(meta.feedbackDetail || 'Periksa kembali kebersihan & kelengkapan kamar')}</p>
          </div>
          <span class="text-[10px] text-slate-400 shrink-0">${waktu}</span>
        </div>
        <div class="grid grid-cols-2 gap-1.5">
          <button type="button" onclick="openReportInForm('${escapeHtml(rep.id)}')" class="task-action-btn justify-center bg-amber-50 text-amber-800 border border-amber-200">
            <i data-lucide="edit-3" class="w-3.5 h-3.5"></i> Buka & Perbaiki
          </button>
          <button type="button" onclick="markIssueResolvedByOfficer('${escapeHtml(rep.id)}')" class="task-action-btn justify-center bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm">
            <i data-lucide="check-circle-2" class="w-3.5 h-3.5"></i> Selesai & Approve Perawat
          </button>
        </div>
      </div>`;
  });

  const activeTotal = nurseCards.length + revisionCards.length;
  activePanel.innerHTML = activeTotal === 0
    ? '<div class="text-center py-6 text-xs text-slate-400 bg-white/70 rounded-2xl border border-slate-200/70">Tidak ada tugas pembersihan aktif saat ini.</div>'
    : nurseCards.join('') + revisionCards.join('');

  const doneReports = getCleaningCompletionReports()
    .filter(r => !isNurseRequestRecord(r) && !isRepairRecord(r))
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));

  const doneCards = doneReports.map(rep => {
    const mode = getCleaningRecordMode(rep);
    const meta = parseNotesMetadata(rep.notes);
    const waktu = rep.created_at ? new Date(rep.created_at).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '-';
    const approved = isInspectionOfficiallyApproved(rep) || rep.final_status === 'siap';
    const modeChip = mode === 'pulang'
      ? '<span class="cleaning-mode-chip bg-orange-100 text-orange-700 border-orange-200">Pasien Pulang</span>'
      : '<span class="cleaning-mode-chip bg-teal-100 text-teal-700 border-teal-200">Rutin Standar</span>';
    const statusChip = approved
      ? '<span class="cleaning-mode-chip bg-emerald-100 text-emerald-700 border-emerald-200">SIAP PAKAI</span>'
      : '<span class="cleaning-mode-chip bg-indigo-100 text-indigo-700 border-indigo-200">Menunggu Approve</span>';
    return `
      <div class="bg-white rounded-2xl p-3 border ${approved ? 'border-emerald-200' : 'border-indigo-200'} space-y-2 soft-fade-in">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <p class="text-xs font-extrabold text-slate-900">${escapeHtml(rep.unit_name)}</p>
            <p class="text-[11px] text-slate-500">Oleh: <strong>${escapeHtml(meta.executor || rep.inspector_name)}</strong> • Skor ${rep.readiness_score ?? 0}% • ${waktu}</p>
            <div class="flex flex-wrap gap-1 mt-1">${modeChip}${statusChip}</div>
          </div>
        </div>
        <div class="flex items-center gap-1.5 justify-end flex-wrap">
          <button type="button" onclick="openReportFullView('${escapeHtml(rep.id)}')" class="task-action-btn bg-slate-100 hover:bg-slate-200 text-slate-700">
            <i data-lucide="eye" class="w-3.5 h-3.5"></i> Detail
          </button>
          <button type="button" onclick="shareHistoryWaById('${escapeHtml(rep.id)}')" class="task-action-btn bg-teal-600 hover:bg-teal-700 text-white shadow-sm">
            <i data-lucide="send" class="w-3.5 h-3.5"></i> Kirim WA
          </button>
        </div>
      </div>`;
  });

  donePanel.innerHTML = doneCards.length === 0
    ? '<div class="text-center py-6 text-xs text-slate-400 bg-white/70 rounded-2xl border border-slate-200/70">Belum ada riwayat pembersihan selesai.</div>'
    : doneCards.join('');

  if (activeCountEl) activeCountEl.textContent = activeTotal;
  if (doneCountEl) doneCountEl.textContent = doneCards.length;
  if (summary) summary.textContent = `${activeTotal} Aktif • ${doneCards.length} Selesai`;

  if (activeOfficerTaskTab === 'done') {
    activePanel.classList.add('hidden'); donePanel.classList.remove('hidden');
  } else {
    donePanel.classList.add('hidden'); activePanel.classList.remove('hidden');
  }
  lucide.createIcons();
}

function syncOfficerInspectLanding(forceOpen) {
  const formCard = document.getElementById('inspect-form-card');
  const emptyState = document.getElementById('officer-empty-state');
  const board = document.getElementById('officer-task-board');
  if (!isPetugasRole()) {
    if (board) board.classList.add('hidden');
    if (formCard) formCard.classList.remove('hidden');
    if (emptyState) emptyState.classList.add('hidden');
    return;
  }
  if (!requireApprovalMode) {
    officerTaskOpen = true;
    if (board) board.classList.remove('hidden');
    if (formCard) formCard.classList.remove('hidden');
    if (emptyState) emptyState.classList.add('hidden');
    return;
  }
  if (board) board.classList.remove('hidden');
  const pending = getPendingNurseTaskUnits();
  const revisions = getRoomChecklistReports().filter(r => isRevisionRequested(r));
  const hasTask = pending.length > 0 || revisions.length > 0;
  if (forceOpen) officerTaskOpen = true;
  else if (!hasTask) officerTaskOpen = false;
  if (formCard) formCard.classList.toggle('hidden', !officerTaskOpen);
  if (emptyState) emptyState.classList.toggle('hidden', officerTaskOpen || hasTask);
}

function updateNotificationPermissionUI() {
  const bar = document.getElementById('notif-permission-bar');
  const label = document.getElementById('notif-status-label');
  const btnSettings = document.getElementById('btn-enable-notif-settings');
  const permDot = document.getElementById('notif-perm-dot');
  if (!('Notification' in window)) {
    if (bar) bar.classList.add('hidden');
    if (label) label.textContent = 'Browser tidak mendukung notifikasi sistem';
    if (btnSettings) btnSettings.classList.add('hidden');
    if (permDot) permDot.className = 'absolute bottom-0.5 right-0.5 w-2 h-2 rounded-full bg-slate-400 ring-1 ring-white';
    return;
  }
  if (Notification.permission === 'granted') {
    if (bar) bar.classList.add('hidden');
    if (label) label.textContent = 'Status Notifikasi HP & Luar Aplikasi: Aktif ✅';
    if (btnSettings) btnSettings.classList.add('hidden');
    if (permDot) permDot.className = 'absolute bottom-0.5 right-0.5 w-2 h-2 rounded-full bg-emerald-500 ring-1 ring-white';
  } else if (Notification.permission === 'denied') {
    if (bar) bar.classList.add('hidden');
    if (label) label.textContent = 'Status Notifikasi HP: Diblokir di Pengaturan Browser';
    if (btnSettings) btnSettings.classList.add('hidden');
    if (permDot) permDot.className = 'absolute bottom-0.5 right-0.5 w-2 h-2 rounded-full bg-rose-500 ring-1 ring-white';
  } else {
    if (bar) bar.classList.remove('hidden');
    if (label) label.textContent = 'Status Notifikasi HP: Belum Diaktifkan';
    if (btnSettings) btnSettings.classList.remove('hidden');
    if (permDot) permDot.className = 'absolute bottom-0.5 right-0.5 w-2 h-2 rounded-full bg-amber-400 ring-1 ring-white animate-ping';
  }
}

async function requestNativeNotificationPermission() {
  if (!('Notification' in window)) return alert('Perangkat atau browser ini tidak mendukung notifikasi sistem.');
  const perm = await Notification.requestPermission();
  updateNotificationPermissionUI();
  if (perm === 'granted') {
    ensurePushSubscription(true);
    testNotificationAlert();
  }
}

async function triggerNativePhoneNotification(title, body, reportId, tagPrefix = 'cek-kamar-') {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const targetUrl = (reportId && !isDapurOrSecurityRole()) ? getPublicReportUrl(reportId, true) : window.location.href;
  const options = {
    body,
    icon: './192x192.png',
    badge: './192x192.png',
    vibrate: [300, 100, 300, 100, 500],
    tag: tagPrefix + (reportId || Date.now()),
    renotify: true,
    requireInteraction: true,
    silent: false,
    data: { url: targetUrl }
  };
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && reg.showNotification) {
        await reg.showNotification(title, options);
        postSwAlert({ title, body, tag: options.tag, url: targetUrl });
        return;
      }
    }
    const n = new Notification(title, options);
    n.onclick = () => { window.focus(); if (reportId && !isDapurOrSecurityRole()) window.location.href = targetUrl; };
  } catch (e) {}
}

function postSwAlert(msg) {
  try {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.ready.then(reg => {
      if (reg.active) reg.active.postMessage(Object.assign({ type: 'SHOW_ALERT' }, msg));
    }).catch(() => {});
  } catch (e) {}
}

const VAPID_PUBLIC_KEY = 'BOiHAYDLSYy4v_TqqbA73hMPA-bGLV7KnRSf3WpYLotrqusCUg8l0-DWP9_eR_LWmXq2EeKvp0cpQ7sPmb3q0RE';
const PUSH_EDGE_FUNCTION_NAME = 'send-push-notification';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64), c => c.charCodeAt(0));
}

async function dispatchWebPushToRoles(targetRoles, payloadData) {
  if (!navigator.onLine || !db || !db.functions) return;
  try {
    await db.functions.invoke(PUSH_EDGE_FUNCTION_NAME, {
      body: {
        roles: targetRoles,
        title: payloadData.title,
        body: payloadData.body,
        spokenText: payloadData.spokenText,
        unit_name: payloadData.unit_name || '',
        floor: payloadData.floor || '',
        teknisi_items: payloadData.teknisi_items || '',
        url: payloadData.url || getAppMainUrl(),
        tag: payloadData.tag || ('cek-kamar-' + Date.now())
      }
    });
  } catch (e) {}
}

async function savePushSubscription(sub) {
  if (!sub) return false;
  const json = sub.toJSON();
  const payload = {
    endpoint: sub.endpoint,
    p256dh: json.keys?.p256dh || '',
    auth: json.keys?.auth || '',
    user_id: currentUser?.id ? String(currentUser.id) : (currentUser?.username || ''),
    user_name: currentUser?.full_name || currentUser?.username || '',
    role: (currentUser?.role || '').toLowerCase(),
    updated_at: new Date().toISOString()
  };
  try {
    let { error } = await db.from('push_subscriptions').upsert(payload, { onConflict: 'endpoint' });
    if (error && String(error.message || '').includes('user_id')) {
      delete payload.user_id;
      const retry = await db.from('push_subscriptions').upsert(payload, { onConflict: 'endpoint' });
      error = retry.error;
    }
    return !error;
  } catch (e) {
    return false;
  }
}

async function ensurePushSubscription(showStatus = false) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !VAPID_PUBLIC_KEY) return null;
  if (Notification.permission !== 'granted') return null;
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
      });
    }
    const saved = await savePushSubscription(sub);
    const label = document.getElementById('push-status-label');
    if (label && showStatus) {
      label.classList.remove('hidden');
      label.textContent = saved
        ? 'Notifikasi latar belakang AKTIF ✅ — notifikasi tetap masuk walau keluar dari aplikasi.'
        : 'Terdaftar di perangkat. Pastikan izin notifikasi & latar belakang browser diizinkan.';
    }
    return sub;
  } catch (e) {
    return null;
  }
}

async function enableBackgroundPush() {
  if (!('PushManager' in window)) {
    return alert('Browser HP ini tidak mendukung Web Push. Gunakan Chrome/Edge Android dan pasang aplikasi sebagai PWA.');
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    return alert('Izin notifikasi ditolak. Buka pengaturan situs browser → Notifikasi → Izinkan, lalu coba lagi.');
  }
  const sub = await ensurePushSubscription(true);
  const label = document.getElementById('push-status-label');
  if (sub) {
    if (label) label.classList.remove('hidden');
    testNotificationAlert();
  } else if (label) {
    label.classList.remove('hidden');
    label.textContent = 'Notifikasi sistem aktif untuk latar belakang.';
  }
}

function showInAppBanner(report) {
  latestNotifReport = report;
  const banner = document.getElementById('live-toast-banner');
  const isNurseReq = isNurseRequestRecord(report);
  const isRepair = isRepairRecord(report);
  const isApproved = isInspectionOfficiallyApproved(report);
  const isRev = isRevisionRequested(report);
  const meta = parseNotesMetadata(report.notes);
  const actorName = meta.executor || report.inspector_name;

  let statusLabel = 'MENUNGGU APPROVE PERAWAT ⏳';
  let badgeLabel = 'Butuh Tinjauan Perawat • Baru Saja';
  let bodyLabel = `Oleh ${actorName} • Klik untuk cek form & approve`;

  if (isDapurOrSecurityRole()) {
    statusLabel = isNurseReq
      ? getNurseRequestTypeFromString((report.notes || '') + ' ' + (report.shift || '')).shortTag
      : 'UPDATE STATUS KAMAR';
    badgeLabel = isDapurRole() ? 'Info Unit Dapur • Baru Saja' : 'Pantauan Security • Baru Saja';
    bodyLabel = getSpokenTextForReport(report);
  } else if (isNurseReq) {
    const reqType = getNurseRequestTypeFromString((report.notes || '') + ' ' + (report.shift || ''));
    statusLabel = reqType.toastTitle;
    badgeLabel = `Permintaan Perawat (${actorName})`;
    bodyLabel = getSpokenTextForReport(report);
  } else if (isRepair) {
    statusLabel = report.final_status === 'siap' ? 'SUDAH DIPERBAIKI ✅' : 'PANGGILAN TEKNISI 🔧';
    badgeLabel = 'Tugas Perbaikan Fasilitas • Baru Saja';
    bodyLabel = `Pelaksana: ${actorName} • ${meta.feedbackDetail || 'Perbaikan Kamar'}`;
  } else if (isApproved) {
    statusLabel = 'SIAP PAKAI ✅';
    badgeLabel = 'Sudah Di-Approve Perawat • Baru Saja';
    bodyLabel = `Oleh ${actorName} • Skor ${report.readiness_score}%`;
  } else if (isRev) {
    statusLabel = 'PERLU PERBAIKAN ⚠️';
    badgeLabel = 'Tinjauan Perawat • Baru Saja';
    bodyLabel = `Catatan: ${meta.feedbackDetail || 'Segera perbaiki kamar ini'}`;
  }

  document.getElementById('toast-banner-badge').textContent = badgeLabel;
  document.getElementById('toast-banner-title').textContent = `${report.unit_name} • ${statusLabel}`;
  document.getElementById('toast-banner-body').textContent = bodyLabel;
  document.getElementById('toast-banner-time').textContent = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  banner.classList.remove('hidden', 'banner-slide-in');
  void banner.offsetWidth;
  banner.classList.add('banner-slide-in');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(hideToastBanner, 9000);
}

function hideToastBanner() { document.getElementById('live-toast-banner')?.classList.add('hidden'); }

function openLatestNotifFromBanner() {
  hideToastBanner();
  if (isDapurOrSecurityRole()) {
    switchTab('dashboard');
    return;
  }
  if (latestNotifReport && isNurseRequestRecord(latestNotifReport)) {
    if (isPetugasRole() && latestNotifReport.unit_id) quickInspect(latestNotifReport.unit_id);
    else switchTab('dashboard');
  } else if (latestNotifReport && isRepairRecord(latestNotifReport)) {
    openRepairReportInForm(latestNotifReport.id);
  } else if (latestNotifReport && latestNotifReport.id && !isInspectionOfficiallyApproved(latestNotifReport)) {
    openReportInForm(latestNotifReport.id);
  } else if (isReviewerRole()) {
    openNotificationDrawer();
  } else if (latestNotifReport && latestNotifReport.id) {
    openReportFullView(latestNotifReport.id);
  } else if (!isPerawatRole()) {
    switchTab('analytics');
  }
}

function openReportFullView(reportId) {
  if (isDapurOrSecurityRole()) return;
  window.location.href = getPublicReportUrl(reportId, true);
}

function handleIncomingNewReport(report) {
  if (!report || !report.id) return;
  try {
    const ackList = JSON.parse(localStorage.getItem('ck_ack_notif_ids') || '[]');
    if (ackList.includes(report.id)) {
      loadAllData();
      return;
    }
  } catch (e) {}
  const isUpdate = lastKnownReportId === report.id;
  lastKnownReportId = report.id;
  localStorage.setItem('ck_last_seen_id', report.id);

  if (isCancelledNurseRecord(report)) { loadAllData(); return; }

  const isNurseReq = isNurseRequestRecord(report);
  const isRepair = isRepairRecord(report);
  const isApproved = isInspectionOfficiallyApproved(report);
  const isRev = isRevisionRequested(report);

  // Role Dapur & Security hanya merespons perubahan status masuk/pulang pasien (keterisian kamar)
  if (isDapurOrSecurityRole()) {
    if (isNurseReq) {
      const reqType = getNurseRequestTypeFromString((report.notes || '') + ' ' + (report.shift || ''));
      if (reqType.key === 'siapkan' || reqType.key === 'pulang') {
        unreadNotifCount++;
        const badge = document.getElementById('notif-unread-badge');
        if (badge) { badge.textContent = unreadNotifCount > 9 ? '9+' : String(unreadNotifCount); badge.classList.remove('hidden'); }
        const spokenText = reqType.key === 'siapkan'
          ? `Info ${isDapurRole() ? 'bagian dapur' : 'pos security'}, ada jadwal pasien masuk di ${report.unit_name}.`
          : `Info ${isDapurRole() ? 'bagian dapur' : 'pos security'}, pasien di ${report.unit_name} sudah pulang.`;
        playNotificationChime(true);
        if (!document.hidden) speakIndonesianAlert(spokenText);
        showInAppBanner(report);
        triggerNativePhoneNotification(`${reqType.label}: ${report.unit_name}`, spokenText, null, 'kamar-info-');
      }
    }
    loadAllData();
    return;
  }

  if (isRepair && getRepairTaskStatus(report) !== 'menunggu') {
    loadAllData();
    return;
  }

  if (!isUpdate || !isApproved) {
    unreadNotifCount++;
    const badge = document.getElementById('notif-unread-badge');
    const bell = document.getElementById('notif-bell-icon');
    if (badge) { badge.textContent = unreadNotifCount > 9 ? '9+' : String(unreadNotifCount); badge.classList.remove('hidden'); }
    if (bell) { bell.classList.remove('bell-animate'); void bell.offsetWidth; bell.classList.add('bell-animate'); }

    const spokenText = getSpokenTextForReport(report);
    playNotificationChime(true);
    if (!document.hidden) {
      speakIndonesianAlert(spokenText);
    }
    if (navigator.vibrate) navigator.vibrate([300, 100, 300, 100, 500]);
    showInAppBanner(report);

    const meta = parseNotesMetadata(report.notes);
    const actorName = meta.executor || report.inspector_name;

    let notifTitle = `Approval Perawat Dibutuhkan: ${report.unit_name}`;
    let notifBody = `Petugas ${actorName} selesai cek (${report.readiness_score}%). Mohon perawat tinjau & approve.`;

    if (isNurseReq) {
      const reqType = getNurseRequestTypeFromString((report.notes || '') + ' ' + (report.shift || ''));
      notifTitle = `${reqType.label}: ${report.unit_name}`;
      notifBody = spokenText;
    } else if (isRepair) {
      notifTitle = report.final_status === 'siap' ? `Sudah Diperbaiki: ${report.unit_name}` : `Tugas Teknisi: ${report.unit_name}`;
      notifBody = `Pelaksana: ${actorName} • ${meta.feedbackDetail || meta.feedbackStatus}`;
    } else if (isApproved) {
      notifTitle = `Kamar Siap Pakai: ${report.unit_name}`;
      notifBody = `Sudah di-approve (${report.readiness_score}%).`;
    } else if (isRev) {
      notifTitle = `Perlu Perbaikan Ulang: ${report.unit_name}`;
      notifBody = `Catatan Perawat: ${meta.feedbackDetail || 'Segera lakukan perbaikan kamar.'}`;
    }

    triggerNativePhoneNotification(notifTitle, notifBody, report.id, isRepair ? 'repair-' : 'cek-kamar-');
  }
  loadAllData();
}

function testNotificationAlert() {
  const sample = inspectionsData[0] || {
    id: null,
    unit_name: 'Kamar 201 - SVIP',
    inspector_name: currentUser ? currentUser.full_name : 'Perawat',
    shift: 'Siapkan Kamar • 08:00 WIB',
    readiness_score: 0,
    final_status: 'kotor',
    notes: '[JENIS_LAPORAN: PERMINTAAN_PERAWAT]\n[REQ_TYPE: siapkan]'
  };
  playNotificationChime(true);
  speakIndonesianAlert('Tes notifikasi suara lantang aktif.');
  if (navigator.vibrate) navigator.vibrate([300, 100, 300]);
  showInAppBanner(sample);
  triggerNativePhoneNotification('Tes Notifikasi Suara Cek Kamar', 'Notifikasi suara bahasa Indonesia aktif & siap berbunyi di luar aplikasi!', isDapurOrSecurityRole() ? null : sample.id);
}

function openNotificationDrawer() {
  unreadNotifCount = 0;
  document.getElementById('notif-unread-badge')?.classList.add('hidden');
  const listEl = document.getElementById('notif-drawer-list');

  // Filter notifikasi khusus Dapur & Security hanya terkait kamar terisi/pasien masuk/pulang (tanpa akses buka laporan/form)
  const sourceList = isDapurOrSecurityRole()
    ? inspectionsData.filter(r => {
        if (!isNurseRequestRecord(r)) return false;
        const t = getNurseRequestTypeFromString((r.notes || '') + ' ' + (r.shift || '')).key;
        return t === 'siapkan' || t === 'pulang';
      })
    : inspectionsData;

  if (!sourceList.length) {
    listEl.innerHTML = '<p class="text-xs text-slate-400 text-center py-6">Belum ada riwayat info masuk.</p>';
  } else if (isDapurOrSecurityRole()) {
    listEl.innerHTML = sourceList.slice(0, 20).map(r => {
      const reqType = getNurseRequestTypeFromString((r.notes || '') + ' ' + (r.shift || ''));
      const isCancelled = isCancelledNurseRecord(r);
      const waktu = r.created_at ? new Date(r.created_at).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
      return `
        <div class="p-3 rounded-2xl ${isCancelled ? 'bg-slate-50 border-slate-200' : 'bg-amber-50/70 border-amber-200'} border space-y-1">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-extrabold text-slate-900 truncate">${escapeHtml(r.unit_name)}</span>
            <span class="shrink-0 text-[9px] font-extrabold px-2 py-0.5 rounded-full ${isCancelled ? 'bg-slate-200 text-slate-600' : reqType.badgeClass}">
              ${isCancelled ? 'DIBATALKAN' : (reqType.key === 'siapkan' ? 'PASIEN MASUK' : 'PASIEN PULANG')}
            </span>
          </div>
          <p class="text-[11px] text-slate-600">Dilaporkan oleh Perawat <strong>${escapeHtml(r.inspector_name)}</strong> • ${waktu}</p>
        </div>
      `;
    }).join('');
  } else {
    const resolveBtnLabel = requireApprovalMode ? 'Selesai Perbaikan & Minta Approve Perawat' : 'Selesai Perbaikan (Siap Pakai)';
    listEl.innerHTML = sourceList.slice(0, 25).map(r => {
      const isNurseReq = isNurseRequestRecord(r);
      const isRepair = isRepairRecord(r);
      const isApproved = isInspectionOfficiallyApproved(r);
      const isRev = isRevisionRequested(r);
      const meta = parseNotesMetadata(r.notes);
      const actorName = meta.executor || r.inspector_name;
      const waktu = r.created_at ? new Date(r.created_at).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
      const reqType = isNurseReq ? getNurseRequestTypeFromString((r.notes || '') + ' ' + (r.shift || '')) : null;
      const isCancelled = isCancelledNurseRecord(r);

      const cardStyle = isCancelled
        ? 'bg-slate-50/80 border-slate-200'
        : isNurseReq
        ? 'bg-orange-50/80 border-orange-200'
        : isRepair
          ? 'bg-purple-50/80 border-purple-200'
          : isApproved
            ? 'bg-slate-50 border-slate-200/80'
            : isRev
              ? 'bg-rose-50/80 border-rose-200'
              : 'bg-indigo-50/70 border-indigo-200';
      const badgeStyle = isCancelled
        ? 'bg-slate-200 text-slate-500'
        : isNurseReq
        ? reqType.badgeClass
        : isRepair
          ? (r.final_status === 'siap' ? 'bg-emerald-100 text-emerald-700' : 'bg-purple-100 text-purple-800')
          : isApproved
            ? 'bg-emerald-100 text-emerald-700'
            : isRev
              ? 'bg-rose-100 text-rose-800'
              : 'bg-indigo-100 text-indigo-800';
      const badgeLabel = isCancelled
        ? 'DIBATALKAN'
        : isNurseReq
        ? reqType.shortTag
        : isRepair
          ? (r.final_status === 'siap' ? 'SUDAH DIPERBAIKI' : getRepairTaskStatus(r) === 'proses' ? 'SEDANG DIKERJAKAN' : 'MENUNGGU RESPON')
          : isApproved ? 'SIAP PAKAI' : isRev ? 'PERLU PERBAIKAN' : 'MENUNGGU APPROVE PERAWAT';

      return `
        <div class="p-3 rounded-2xl ${cardStyle} border transition space-y-2">
          <div onclick="${(r.id && !isPerawatRole()) ? `openReportFullView('${escapeHtml(r.id)}')` : ''}" class="cursor-pointer space-y-1">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-extrabold text-slate-900 truncate">${escapeHtml(r.unit_name)}</span>
              <span class="shrink-0 text-[9px] font-extrabold px-2 py-0.5 rounded-full ${badgeStyle}">${badgeLabel}</span>
            </div>
            <div class="flex items-center justify-between text-[11px] text-slate-500">
              <span class="truncate">Oleh: <strong>${escapeHtml(actorName)}</strong></span>
              <span class="shrink-0 text-[10px]">${waktu}</span>
            </div>
            ${isRev && meta.feedbackDetail ? `<p class="text-[11px] font-bold text-rose-700">Catatan: ${escapeHtml(meta.feedbackDetail)}</p>` : ''}
            ${isNurseReq ? `<p class="text-[11px] font-semibold text-orange-900">${escapeHtml(getSpokenTextForReport(r))}</p>` : ''}
            ${isRepair ? `<p class="text-[11px] font-semibold text-purple-900">${escapeHtml(meta.feedbackDetail || 'Perbaikan Fasilitas')}</p>` : ''}
          </div>
          ${(isPetugasRole() && isNurseReq && !isCancelled && r.unit_id) ? `
            <button type="button" onclick="closeActiveModal('modal-notifications'); quickInspect('${escapeHtml(r.unit_id)}');" class="w-full py-2.5 bg-teal-600 hover:bg-teal-700 active:scale-95 text-white font-extrabold rounded-xl text-[11px] flex items-center justify-center gap-1.5 shadow-sm transition">
              <i data-lucide="sparkles" class="w-3.5 h-3.5"></i> Cek & Siapkan Kamar Ini
            </button>
          ` : ''}
          ${isCancelled ? `<p class="text-[10.5px] font-bold text-slate-500">Permintaan ini sudah dibatalkan perawat.</p>` : ''}
          ${(isReviewerRole() && !isApproved && !isRepair && !isNurseReq && r.id) ? `
            <div class="grid grid-cols-2 gap-1.5">
              <button type="button" onclick="closeActiveModal('modal-notifications'); openReportInForm('${escapeHtml(r.id)}');" class="py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold rounded-xl text-[10.5px] flex items-center justify-center gap-1">
                <i data-lucide="file-check-2" class="w-3.5 h-3.5"></i> Tinjau Form
              </button>
              <button type="button" onclick="closeActiveModal('modal-notifications'); approveReportById('${escapeHtml(r.id)}');" class="py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold rounded-xl text-[10.5px] flex items-center justify-center gap-1">
                <i data-lucide="check-circle-2" class="w-3.5 h-3.5"></i> Approve
              </button>
            </div>
          ` : ''}
          ${(isRepair && r.id && !isPerawatRole()) ? (() => {
            const st = getRepairTaskStatus(r);
            if (st === 'selesai') return '';
            if (st === 'menunggu' && isTeknisiRole()) {
              return `<button type="button" onclick="closeActiveModal('modal-notifications'); acknowledgeRepairTask('${escapeHtml(r.id)}');" class="w-full py-2.5 bg-purple-600 hover:bg-purple-700 active:scale-95 text-white font-extrabold rounded-xl text-[11px] flex items-center justify-center gap-1.5 shadow-sm transition">
                <i data-lucide="wrench" class="w-3.5 h-3.5"></i> Segera Dicek / Diperbaiki
              </button>`;
            }
            if (st === 'proses' && isTeknisiRole()) {
              return `<button type="button" onclick="closeActiveModal('modal-notifications'); openRepairReportInForm('${escapeHtml(r.id)}');" class="w-full py-2.5 bg-purple-600 hover:bg-purple-700 active:scale-95 text-white font-extrabold rounded-xl text-[11px] flex items-center justify-center gap-1.5 shadow-sm transition">
                <i data-lucide="clipboard-check" class="w-3.5 h-3.5"></i> Ceklis Hasil Perbaikan
              </button>`;
            }
            return `<button type="button" onclick="closeActiveModal('modal-notifications'); openRepairReportInForm('${escapeHtml(r.id)}');" class="w-full py-2.5 bg-purple-600 hover:bg-purple-700 active:scale-95 text-white font-extrabold rounded-xl text-[11px] flex items-center justify-center gap-1.5 shadow-sm transition">
              <i data-lucide="wrench" class="w-3.5 h-3.5"></i> Buka Tugas Teknisi
            </button>`;
          })() : ''}
          ${(isPetugasRole() && isRev && !isRepair && !isNurseReq && r.id) ? `
            <button type="button" onclick="closeActiveModal('modal-notifications'); markIssueResolvedByOfficer('${escapeHtml(r.id)}');" class="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-extrabold rounded-xl text-[11px] flex items-center justify-center gap-1.5 shadow-sm transition">
              <i data-lucide="check-circle-2" class="w-3.5 h-3.5"></i> ${resolveBtnLabel}
            </button>
          ` : ''}
        </div>
      `;
    }).join('');
  }
  openModalWithHistory('modal-notifications');
  lucide.createIcons();
}

function startRealtimeReportListener() {
  if (realtimeChannel) db.removeChannel(realtimeChannel);
  realtimeChannel = db.channel('room-inspections-live')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'room_inspections' }, (payload) => { if (payload?.new) handleIncomingNewReport(payload.new); })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'room_inspections' }, (payload) => {
      if (payload?.new && !isInspectionOfficiallyApproved(payload.new)) handleIncomingNewReport(payload.new);
      else loadAllData();
    })
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'room_inspections' }, () => { loadAllData(); })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'master_units' }, () => { loadAllData(); })
    .subscribe();

  clearInterval(pollingInterval);
  pollingInterval = setInterval(async () => {
    if (!navigator.onLine) return;
    const { data } = await db.from('room_inspections').select('*').order('created_at', { ascending: false }).limit(1);
    if (data && data[0]) {
      if (!lastKnownReportId) { lastKnownReportId = data[0].id; localStorage.setItem('ck_last_seen_id', data[0].id); }
      else if (data[0].id !== lastKnownReportId) handleIncomingNewReport(data[0]);
    }
    if (isDapurOrSecurityRole()) {
      await loadAllData(true);
    }
  }, 6000);
}

function getPublicReportUrl(reportId, withProtocol = true) {
  const cleanPath = window.location.pathname.replace(/\/index\.html$/, '').replace(/\/$/, '');
  const hostAndPath = window.location.host + cleanPath;
  const prefix = withProtocol ? window.location.protocol + '//' : '';
  if (!reportId) return prefix + hostAndPath;
  return `${prefix}${hostAndPath}?l=${encodeURIComponent(String(reportId).slice(0, 8))}`;
}

async function loadPublicReport(codeParam) {
  const container = document.getElementById('public-report-container');
  try {
    let matched = null;
    if (codeParam.length >= 32) {
      const { data } = await db.from('room_inspections').select('*').eq('id', codeParam).single();
      matched = data;
    } else {
      const { data } = await db.from('room_inspections').select('*').order('created_at', { ascending: false }).limit(100);
      if (Array.isArray(data)) matched = data.find(item => String(item.id).toLowerCase().startsWith(codeParam.toLowerCase()));
    }
    if (!matched) throw new Error('Data laporan tidak ditemukan atau sudah dihapus.');
    currentPublicReport = matched;
    renderPublicReportView(matched);
  } catch (err) {
    container.innerHTML = `<div class="bg-white rounded-3xl p-6 text-center shadow-sm space-y-2 border border-rose-200"><p class="text-sm font-extrabold text-rose-600">Laporan Tidak Ditemukan</p><p class="text-xs text-slate-500">${escapeHtml(err.message)}</p></div>`;
  }
}

function renderPublicReportView(r) {
  const container = document.getElementById('public-report-container');
  const isNurseReq = isNurseRequestRecord(r);
  const isRepair = isRepairRecord(r);
  const isApproved = isInspectionOfficiallyApproved(r);
  const isRev = isRevisionRequested(r);
  const waktu = r.created_at ? new Date(r.created_at).toLocaleString('id-ID') : '-';
  const meta = parseNotesMetadata(r.notes);
  const cleanNotesText = meta.cleanNotes
    .replace(REPAIR_RECORD_TAG, '')
    .replace(CHECKOUT_RECORD_TAG, '')
    .replace(NURSE_REQ_TAG, '')
    .replace(/\[REQ_TYPE:\s*[a-z]+\]/gi, '')
    .trim();
  const reqType = isNurseReq ? getNurseRequestTypeFromString((r.notes || '') + ' ' + (r.shift || '')) : null;

  const checklistHtml = Array.isArray(r.checklist_data) && r.checklist_data.length > 0
    ? r.checklist_data.map(c => `<div class="flex items-center justify-between py-2 px-3 rounded-xl ${c.checked ? 'bg-emerald-50/70 text-slate-800' : 'bg-rose-50/70 text-rose-800'}"><span class="text-xs font-bold">${escapeHtml(c.item)}</span><span class="text-xs font-extrabold">${c.checked ? '✅ Sesuai' : '❌ Belum'}</span></div>`).join('')
    : '<p class="text-xs text-slate-400">Tidak ada rincian checklist.</p>';

  const badgeClass = isNurseReq
    ? reqType.badgeClass
    : isRepair
      ? (r.final_status === 'siap' ? 'bg-emerald-100 text-emerald-700' : 'bg-purple-100 text-purple-800')
      : isApproved
        ? 'bg-emerald-100 text-emerald-700'
        : isRev
          ? 'bg-rose-100 text-rose-800'
          : 'bg-indigo-100 text-indigo-800';
  const badgeText = isNurseReq
    ? reqType.shortTag
    : isRepair
      ? (getRepairTaskStatus(r) === 'selesai' ? 'SUDAH DIPERBAIKI ✅' : getRepairTaskStatus(r) === 'proses' ? 'SEDANG DIKERJAKAN 🔧' : 'MENUNGGU RESPON ⏳')
      : isApproved
        ? 'SIAP PAKAI ✅'
        : isRev
          ? 'PERLU PERBAIKAN ⚠️'
          : 'MENUNGGU APPROVE PERAWAT ⏳';

  const cleaningMode = (!isRepair && !isNurseReq) ? getCleaningRecordMode(r) : null;
  const repairStatusText = isRepair ? repairStatusLabel(r) : '';
  const modeBadgeBlock = (cleaningMode || repairStatusText) ? `
    <div class="flex flex-wrap gap-1.5">
      ${cleaningMode === 'pulang'
        ? '<span class="cleaning-mode-chip bg-orange-100 text-orange-700 border-orange-200">Pembersihan Setelah Pasien Pulang</span>'
        : cleaningMode ? '<span class="cleaning-mode-chip bg-teal-100 text-teal-700 border-teal-200">Pembersihan Rutin / Standar</span>' : ''}
      ${repairStatusText ? `<span class="cleaning-mode-chip bg-purple-100 text-purple-800 border-purple-200">${repairStatusText}</span>` : ''}
    </div>` : '';

  const photo1Label = isRepair ? 'Foto Rusak (Awal)' : 'Area Kamar';
  const photo2Label = isRepair ? 'Foto Sesudah Diperbaiki' : 'Kamar Mandi';

  container.innerHTML = `
    <div id="public-pdf-area" class="bg-white rounded-3xl p-5 shadow-sm border border-slate-200 space-y-4">
      <div class="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
        <div>
          <span class="text-[10px] font-extrabold uppercase tracking-wider text-teal-600">RS Khusus Bedah SS Medika</span>
          <h2 class="text-lg font-extrabold text-slate-900 mt-0.5">${escapeHtml(r.unit_name)}</h2>
          <p class="text-xs text-slate-500 mt-0.5">Waktu Laporan: <strong>${waktu}</strong></p>
        </div>
        <div class="text-right shrink-0">
          <span class="inline-block text-xs font-extrabold px-3 py-1 rounded-full ${badgeClass}">${badgeText}</span>
          ${(!isRepair && !isNurseReq) ? `<p class="text-lg font-extrabold text-teal-700 mt-1">Skor: ${r.readiness_score}%</p>` : ''}
        </div>
      </div>
      <div class="grid grid-cols-2 gap-2.5 bg-slate-50 p-3.5 rounded-2xl border border-slate-100 text-xs">
        <div><span class="text-[10px] text-slate-400 font-bold block">${isNurseReq ? 'PERAWAT PELAPOR' : isRepair ? 'PELAPOR' : 'PENINJAU'}</span><span class="font-extrabold text-slate-800">${escapeHtml(r.inspector_name)}</span></div>
        <div><span class="text-[10px] text-slate-400 font-bold block">WAKTU / SHIFT</span><span class="font-extrabold text-slate-800">${escapeHtml(r.shift)}</span></div>
        ${meta.executor ? `<div class="col-span-2 pt-1 border-t border-slate-200/70"><span class="text-[10px] text-indigo-600 font-bold block">${isNurseReq ? 'PERAWAT BERTUGAS' : isRepair ? 'TEKNISI PELAKSANA' : 'PETUGAS PELAKSANA'}</span><span class="font-extrabold text-slate-800">${escapeHtml(meta.executor)}</span></div>` : ''}
      </div>
      ${modeBadgeBlock}
      ${meta.feedbackStatus ? `<div class="${isApproved || r.final_status === 'siap' ? 'bg-emerald-50/80 border-emerald-200' : isRev ? 'bg-rose-50/80 border-rose-200' : 'bg-amber-50/80 border-amber-200'} border rounded-2xl p-3 space-y-1"><span class="text-[10px] font-extrabold uppercase ${isApproved || r.final_status === 'siap' ? 'text-emerald-800' : isRev ? 'text-rose-800' : 'text-amber-800'} block">Status & Tanggapan</span><p class="text-xs font-extrabold text-slate-800">${escapeHtml(meta.feedbackStatus)}</p>${meta.feedbackDetail ? `<p class="text-xs text-rose-700 font-semibold">${isNurseReq ? 'Tambahan / Instruksi' : isRepair ? 'Kategori' : 'Bagian Ditandai Perbaikan'}: ${escapeHtml(meta.feedbackDetail)}</p>` : ''}</div>` : ''}
      ${(r.photo_room_url || r.photo_toilet_url) ? `<div class="space-y-2"><h3 class="text-xs font-extrabold text-slate-800">Dokumentasi Foto</h3><div class="grid grid-cols-1 sm:grid-cols-2 gap-3">${r.photo_room_url ? `<div class="space-y-1"><span class="text-[10px] font-bold text-slate-500">${photo1Label}</span><img src="${r.photo_room_url}" onclick="zoomPhoto(this.src)" class="w-full h-48 object-cover rounded-2xl border border-slate-200 cursor-pointer shadow-sm" /></div>` : ''}${r.photo_toilet_url ? `<div class="space-y-1"><span class="text-[10px] font-bold text-slate-500">${photo2Label}</span><img src="${r.photo_toilet_url}" onclick="zoomPhoto(this.src)" class="w-full h-48 object-cover rounded-2xl border border-slate-200 cursor-pointer shadow-sm" /></div>` : ''}</div></div>` : ''}
      <div class="space-y-2"><h3 class="text-xs font-extrabold text-slate-800">Rincian</h3><div class="space-y-1.5">${checklistHtml}</div></div>
      ${cleanNotesText ? `<div class="bg-amber-50/70 border border-amber-200 rounded-2xl p-3"><span class="text-[10px] font-extrabold uppercase text-amber-800 block">Catatan</span><p class="text-xs text-slate-700 mt-0.5">${escapeHtml(cleanNotesText)}</p></div>` : ''}
    </div>
  `;
  lucide.createIcons();
}

function sharePublicReportWa() {
  if (!currentPublicReport) return;
  window.open(`https://wa.me/?text=${encodeURIComponent(buildWaMessage(currentPublicReport, true, true))}`, '_blank');
}

function zoomPhoto(src) {
  document.getElementById('zoom-photo-img').src = src;
  openModalWithHistory('modal-photo-zoom');
}

function downloadPublicReportPdf() {
  if (!currentPublicReport) return;
  const btn = document.getElementById('btn-public-pdf');
  btn.disabled = true; btn.textContent = '...';
  const el = document.getElementById('public-pdf-area');
  const safeName = (currentPublicReport.unit_name || 'Kamar').replace(/[^a-zA-Z0-9_-]/g, '_');
  html2pdf().set({ margin: 10, filename: `Laporan_${safeName}_${new Date().toISOString().slice(0, 10)}.pdf`, image: { type: 'jpeg', quality: 0.98 }, html2canvas: { scale: 2 }, jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' } }).from(el).save().then(() => {
    btn.disabled = false; btn.innerHTML = '<i data-lucide="download" class="w-3.5 h-3.5"></i> PDF'; lucide.createIcons();
  });
}

function exitPublicReportMode() {
  window.location.href = window.location.origin + window.location.pathname;
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  ['btn-install-login', 'btn-install-modal'].forEach(id => document.getElementById(id)?.classList.remove('hidden'));
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  ['btn-install-login', 'btn-install-modal'].forEach(id => document.getElementById(id)?.classList.add('hidden'));
});

async function triggerPwaInstall() {
  if (!deferredInstallPrompt) return alert('Ketuk menu titik tiga (⋮) di pojok kanan atas browser Chrome lalu pilih "Tambahkan ke Layar utama" atau "Install aplikasi".');
  deferredInstallPrompt.prompt();
  const { outcome } = await deferredInstallPrompt.userChoice;
  if (outcome === 'accepted') deferredInstallPrompt = null;
}

// ==================== INISIALISASI SESI & LOGIN ====================
window.addEventListener('DOMContentLoaded', async () => {
  ensurePerawatRoleOptionInAccountForm();
  renderMasterShifts();
  populateShiftDropdown();
  const params = new URLSearchParams(window.location.search);
  const reportCode = params.get('l') || params.get('laporan');
  if (reportCode) { loadPublicReport(reportCode); return; }
  updateNetworkStatus();
  window.addEventListener('online', () => { updateNetworkStatus(); syncOfflineQueue(); });
  window.addEventListener('offline', updateNetworkStatus);

  db.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT' || !session) {
      currentUser = null;
      localStorage.removeItem('ck_user');
      localStorage.removeItem('ck_session_ts');
      document.documentElement.classList.remove('has-session');
      document.getElementById('main-app')?.classList.add('hidden');
      document.getElementById('login-screen')?.classList.remove('hidden');
    }
  });

  try {
    const { data: { session } } = await db.auth.getSession();
    if (session && session.user) {
      const { data: profile } = await db
        .from('app_users')
        .select('id, auth_user_id, username, full_name, role, is_active')
        .eq('auth_user_id', session.user.id)
        .single();

      if (profile && profile.is_active !== false) {
        currentUser = profile;
        localStorage.setItem('ck_user', JSON.stringify(profile));
        localStorage.setItem('ck_session_ts', String(Date.now()));
        document.documentElement.classList.add('has-session');
        await enterApp();
        return;
      }
    }
  } catch (e) {}

  await db.auth.signOut().catch(() => {});
  localStorage.removeItem('ck_user');
  localStorage.removeItem('ck_session_ts');
  currentUser = null;
  document.documentElement.classList.remove('has-session');
  document.getElementById('main-app')?.classList.add('hidden');
  document.getElementById('login-screen')?.classList.remove('hidden');
});

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = document.getElementById('login-username').value.trim().toLowerCase().slice(0, 40);
  const password = document.getElementById('login-password').value.trim().slice(0, 64);
  const errBox = document.getElementById('login-error');
  const btn = document.getElementById('btn-login');
  errBox.classList.add('hidden');
  btn.disabled = true;
  btn.innerHTML = '<span>Memverifikasi...</span>';

  try {
    checkLoginRateLimit();
    if (!username || !password) throw new Error('Username dan password wajib diisi.');

    const email = username.includes('@') ? username : `${username}${AUTH_EMAIL_DOMAIN}`;
    const { data: authData, error: authError } = await db.auth.signInWithPassword({
      email,
      password
    });

    if (authError || !authData?.user) {
      recordLoginFailure();
      throw new Error('Username atau password salah!');
    }

    const { data: profile, error: profError } = await db
      .from('app_users')
      .select('id, auth_user_id, username, full_name, role, is_active')
      .eq('auth_user_id', authData.user.id)
      .single();

    if (profError || !profile || profile.is_active === false) {
      await db.auth.signOut();
      throw new Error('Profil pengguna tidak ditemukan atau akun telah dinonaktifkan.');
    }

    currentUser = profile;
    clearLoginFailures();
    localStorage.setItem('ck_user', JSON.stringify(currentUser));
    localStorage.setItem('ck_session_ts', String(Date.now()));
    document.getElementById('login-password').value = '';
    document.documentElement.classList.add('has-session');
    await enterApp();
  } catch (err) {
    errBox.textContent = err.message || 'Gagal terhubung ke server';
    errBox.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.innerHTML = 'Masuk Aplikasi';
  }
});

function populateOfficerDropdown() {
  if (isDapurOrSecurityRole()) return;
  const sel = document.getElementById('inspect-officer-select');
  const execSel = document.getElementById('inspect-executor-select');
  const execBadge = document.getElementById('executor-lock-badge');
  const fbSel = document.getElementById('inspect-feedback-status');
  const optApproved = document.getElementById('opt-feedback-approved');
  const list = [...usersData];

  let reviewerList = list.filter(u => {
    const role = (u.role || '').toLowerCase();
    return role === 'perawat' || role === 'manajemen';
  });

  if (currentUser && isReviewerRole() && !reviewerList.some(u => u.full_name === currentUser.full_name)) {
    reviewerList.unshift({ full_name: currentUser.full_name, role: currentUser.role });
  }
  if (reviewerList.length === 0) {
    reviewerList = [{ full_name: 'Perawat Nurse Station', role: 'perawat' }];
  }

  if (sel) {
    const prevReviewer = sel.value;
    sel.innerHTML = reviewerList.map(u => `<option value="${escapeHtml(u.full_name)}">${escapeHtml(u.full_name)} (${escapeHtml(roleLabel(u.role))})</option>`).join('');
    if (prevReviewer && reviewerList.some(u => u.full_name === prevReviewer)) sel.value = prevReviewer;
    else if (isReviewerRole() && currentUser?.full_name) sel.value = currentUser.full_name;
    else sel.value = reviewerList[0].full_name;
  }

  if (execSel) {
    if ((isPetugasRole() || isTeknisiRole()) && currentUser) {
      execSel.innerHTML = `<option value="${escapeHtml(currentUser.full_name)}">${escapeHtml(currentUser.full_name)}</option>`;
      execSel.value = currentUser.full_name;
      execSel.disabled = true;
      if (execBadge) execBadge.textContent = '🔒 Terkunci';
    } else {
      const prevExec = execSel.value;
      const petugasOnly = list.filter(u => ['petugas', 'teknisi'].includes((u.role || '').toLowerCase()));
      const finalPetugasList = petugasOnly.length > 0 ? petugasOnly : [{ full_name: 'Petugas Kebersihan', role: 'petugas' }];
      execSel.innerHTML = finalPetugasList.map(u => `<option value="${escapeHtml(u.full_name)}">${escapeHtml(u.full_name)}</option>`).join('');
      if (prevExec && finalPetugasList.some(u => u.full_name === prevExec)) execSel.value = prevExec;
      execSel.disabled = false;
      if (execBadge) execBadge.textContent = '';
    }
  }

  if (optApproved) {
    const lockApprovedOption = (isPetugasRole() || isTeknisiRole()) && requireApprovalMode;
    optApproved.disabled = lockApprovedOption;
    optApproved.hidden = lockApprovedOption;
  }
  if (fbSel && !activeReviewReportId) {
    if (isReviewerRole() || !requireApprovalMode) {
      fbSel.value = 'Sesuai Standar (Approved)';
    } else {
      fbSel.value = 'Menunggu Approval Perawat';
    }
  }

  const btnSubmit = document.getElementById('btn-submit-inspect');
  if (btnSubmit && !activeReviewReportId) {
    btnSubmit.textContent = ((isPetugasRole() || isTeknisiRole()) && requireApprovalMode)
      ? 'Simpan & Minta Approve Perawat'
      : 'Simpan & Selesai Dibersihkan / Siap';
  }
}

function triggerPhotoPicker(type, source) {
  const inputId = source === 'camera' ? `input-camera-${type}` : `input-album-${type}`;
  const el = document.getElementById(inputId);
  if (el) {
    el.value = '';
    el.click();
  }
}

function updatePhotoBoxUI(type, dataUrl) {
  const wrap = document.getElementById('preview-wrap-' + type);
  const prev = document.getElementById('preview-' + type);
  const ph = document.getElementById('placeholder-' + type);
  const box = document.getElementById('box-upload-' + type);
  const btnClear = document.getElementById('btn-clear-' + type);

  if (dataUrl) {
    prev.src = dataUrl;
    wrap.classList.remove('hidden');
    ph.classList.add('hidden');
    btnClear?.classList.remove('hidden');
    if (box) {
      box.classList.remove('border-dashed', 'border-slate-300', 'from-white', 'to-slate-50');
      box.classList.add('border-solid', 'border-teal-400', 'bg-teal-50/30');
    }
  } else {
    wrap.classList.add('hidden');
    ph.classList.remove('hidden');
    btnClear?.classList.add('hidden');
    if (box) {
      box.classList.add('border-dashed', 'border-slate-300', 'from-white', 'to-slate-50');
      box.classList.remove('border-solid', 'border-teal-400', 'bg-teal-50/30');
    }
  }
}

function clearPhoto(type) {
  watermarkedPhotos[type] = null;
  updatePhotoBoxUI(type, null);
}

// ==================== KONFIGURASI TAMPILAN & KUNCI MENU BERDASARKAN ROLE ====================
function applyRoleVisibility() {
  const isMgr = isManagerRole();
  const isNurse = isPerawatRole();
  const isTech = isTeknisiRole();
  const isDapur = isDapurRole();
  const isSec = isSecurityRole();
  const isRestrictedRole = isDapur || isSec;

  const badge = document.getElementById('user-role-badge');
  badge.textContent = roleLabel(currentUser.role).toUpperCase();

  // Warna badge sesuai role
  badge.className = 'text-[9.5px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full ' + (
    isMgr ? 'bg-indigo-100 text-indigo-800'
    : isNurse ? 'bg-sky-100 text-sky-800'
    : isTech ? 'bg-purple-100 text-purple-800'
    : isDapur ? 'bg-amber-100 text-amber-800'
    : isSec ? 'bg-slate-200 text-slate-800'
    : 'bg-teal-100 text-teal-800'
  );

  // Kunci tab-tab terlarang bagi Dapur & Security
  if (isRestrictedRole) {
    ['tab-inspect', 'tab-repair', 'tab-analytics', 'tab-master'].forEach(tabId => {
      document.getElementById(tabId)?.classList.add('hidden');
    });
  } else {
    document.getElementById('nav-item-master')?.classList.toggle('hidden', !isMgr);
    document.getElementById('nav-item-analytics')?.classList.toggle('hidden', isNurse);
  }

  // Sembunyikan tombol QR & tombol tes notifikasi pada role terbatas / non-relevan
  document.getElementById('btn-open-qr')?.classList.toggle('hidden', isNurse || isRestrictedRole);
  document.getElementById('btn-test-notif')?.classList.toggle('hidden', isRestrictedRole);

  // Sembunyikan kartu statistik & filter status umum jika login sebagai Dapur / Security
  const statsContainer = document.getElementById('stat-total')?.closest('.grid');
  if (statsContainer) statsContainer.classList.toggle('hidden', isRestrictedRole);
  const filterBar = document.getElementById('filter-status')?.parentElement;
  if (filterBar) filterBar.classList.toggle('hidden', isRestrictedRole);

  if (isMgr || isNurse) {
    document.getElementById('about-invite-section')?.classList.toggle('hidden', !isMgr);
    document.getElementById('btn-invite-management')?.classList.toggle('hidden', !isMgr);
    document.getElementById('export-panel-box')?.classList.toggle('hidden', !isMgr);
    document.getElementById('creator-secret-trigger')?.classList.toggle('hidden', !isMgr);
    document.getElementById('btn-cancel-review')?.classList.add('hidden');
    document.getElementById('prefill-review-banner')?.classList.add('hidden');
    document.getElementById('officer-revision-alert-box')?.classList.add('hidden');
  } else {
    document.getElementById('about-invite-section')?.classList.add('hidden');
    document.getElementById('export-panel-box')?.classList.add('hidden');
    document.getElementById('creator-secret-trigger')?.classList.add('hidden');
  }

  if (!isRestrictedRole) {
    ensureRepairNavigationAndSection();
  }

  const navGrid = document.getElementById('bottom-nav-grid');
  if (navGrid) {
    navGrid.querySelectorAll('.nav-btn').forEach(btn => {
      const t = btn.dataset.tab;
      if (isRestrictedRole) {
        // Dapur & Security HANYA boleh melihat Dasbor
        btn.classList.toggle('hidden', t !== 'dashboard');
      } else if (t === 'master') {
        btn.classList.toggle('hidden', !isMgr);
      } else if (t === 'analytics') {
        btn.classList.toggle('hidden', isNurse);
      } else if (t === 'repair') {
        btn.classList.toggle('hidden', !(isTech || isMgr));
      } else if (t === 'inspect') {
        btn.classList.toggle('hidden', isTech);
      } else {
        btn.classList.remove('hidden');
      }
    });

    const visibleBtns = Array.from(navGrid.querySelectorAll('.nav-btn')).filter(b => !b.classList.contains('hidden'));
    const cols = Math.max(1, visibleBtns.length);
    navGrid.className = navGrid.className.replace(/grid-cols-\d+/g, '').trim() + ` grid-cols-${cols}`;
  }
}

async function enterApp() {
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('main-app').classList.remove('hidden');
  document.getElementById('user-greeting').textContent = `Halo, ${currentUser.full_name}`;
  applyRoleVisibility();
  updateNotificationPermissionUI();
  ensurePushSubscription(false);

  const defaultStartTab = (isManagerRole() || isPerawatRole() || isDapurOrSecurityRole())
    ? 'dashboard'
    : (isTeknisiRole() ? 'repair' : 'inspect');

  switchTab(defaultStartTab, true);
  await loadAllData();
  syncOfflineQueue();
  startRealtimeReportListener();
  restartNurseReminderIfNeeded();
}

function logout() {
  if (!confirm('Keluar dari aplikasi?')) return;
  stopNurseReminder();
  if (realtimeChannel) db.removeChannel(realtimeChannel);
  clearInterval(pollingInterval);
  localStorage.removeItem('ck_user');
  localStorage.removeItem('ck_session_ts');
  document.documentElement.classList.remove('has-session');
  currentUser = null;
  clearBottomFormReviewBar();
  activeReviewReportId = null;
  document.getElementById('main-app').classList.add('hidden');
  document.getElementById('login-screen').classList.remove('hidden');
  db.auth.signOut().catch(() => {});
}

// ==================== PENGUNCIAN PERPINDAHAN TAB ====================
function switchTab(tab, skipHistory = false) {
  // Kunci mutlak untuk role Dapur & Security: hanya boleh berada di 'dashboard'
  if (isDapurOrSecurityRole() && tab !== 'dashboard') {
    tab = 'dashboard';
  }
  if (tab === 'master' && !isManagerRole()) {
    tab = isPerawatRole() ? 'dashboard' : (isTeknisiRole() ? 'repair' : 'inspect');
  }
  if (tab === 'analytics' && isPerawatRole()) {
    tab = 'dashboard';
  }
  if (tab === 'repair' && !(isTeknisiRole() || isManagerRole())) {
    tab = isPerawatRole() ? 'dashboard' : 'inspect';
  }
  if (tab === 'inspect' && isTeknisiRole()) {
    tab = 'repair';
  }

  activeTabName = tab;
  document.querySelectorAll('.page-section').forEach(el => el.classList.add('hidden'));
  document.querySelectorAll('.nav-btn').forEach(el => { el.classList.remove('nav-active', 'text-teal-600'); el.classList.add('text-slate-500'); });

  const targetSection = document.getElementById('tab-' + tab);
  if (targetSection) targetSection.classList.remove('hidden');

  const activeNav = document.querySelector(`.nav-btn[data-tab="${tab}"]`);
  if (activeNav) { activeNav.classList.add('nav-active', 'text-teal-600'); activeNav.classList.remove('text-slate-500'); }

  if (!skipHistory) { try { window.history.pushState({ tab }, ''); } catch (e) {} }
  if (tab === 'inspect' && !isDapurOrSecurityRole()) {
    if (!timerInterval) startTimer();
    populateOfficerDropdown();
    renderCleaningModeBox();
    renderOfficerRevisionBanner();
    syncOfficerInspectLanding(false);
  }
  if (tab === 'repair' && !isDapurOrSecurityRole()) {
    populateRepairFormDropdowns();
    renderRepairHistoryList();
  }
  if (tab === 'analytics' && !isPerawatRole() && !isDapurOrSecurityRole()) {
    initExportPeriodInputs();
    renderAnalytics();
  }
  if (tab === 'master' && isManagerRole()) {
    renderApprovalToggleCard();
    renderMasterShifts();
    renderMasterDamageCategories();
    renderMasterFixChecklist();
    renderMasterUnits();
    renderMasterItems();
    renderMasterUsers();
  }
  if (tab === 'dashboard') {
    renderDashboard();
  }
}

let isLoadingAllData = false;
let pendingLoadAllData = false;
let pendingLightOnlyFlag = false;

async function loadAllData(lightOnly = false) {
  if (isLoadingAllData) {
    pendingLoadAllData = true;
    pendingLightOnlyFlag = pendingLightOnlyFlag && lightOnly;
    return;
  }
  isLoadingAllData = true;
  try {
    if (!navigator.onLine) {
      unitsData = JSON.parse(localStorage.getItem('ck_units') || '[]');
      itemsData = JSON.parse(localStorage.getItem('ck_items') || '[]');
      inspectionsData = JSON.parse(localStorage.getItem('ck_inspections') || '[]');
      usersData = JSON.parse(localStorage.getItem('ck_users') || '[]');
      syncApprovalConfigFromItems();
      rebuildShiftsFromItems();
      updateNetworkStatus();
      renderAll();
      return;
    }

    if (lightOnly) {
      const uRes = await db.from('master_units').select('*').order('unit_code');
      if (uRes.data) {
        unitsData = uRes.data;
        localStorage.setItem('ck_units', JSON.stringify(unitsData));
      }
      renderAll();
      return;
    }

    const [uRes, iRes, rRes, usrRes] = await Promise.all([
      db.from('master_units').select('*').order('unit_code'),
      db.from('master_items').select('*').order('category'),
      db.from('room_inspections').select('*').order('created_at', { ascending: false }).limit(60),
      db.from('app_users').select('id, username, full_name, role, is_active').eq('is_active', true).order('full_name')
    ]);
    if (uRes.data) { unitsData = uRes.data; localStorage.setItem('ck_units', JSON.stringify(unitsData)); }
    if (iRes.data) {
      itemsData = iRes.data;
      if (isManagerRole()) {
        await ensureDefaultShiftsInDb();
        await ensureDefaultChecklistItemsInDb();
        await ensureDefaultRepairMasterInDb();
      }
      localStorage.setItem('ck_items', JSON.stringify(itemsData));
    }
    if (rRes.data) {
      inspectionsData = rRes.data;
      localStorage.setItem('ck_inspections', JSON.stringify(inspectionsData));
      if (inspectionsData[0] && !lastKnownReportId) { lastKnownReportId = inspectionsData[0].id; localStorage.setItem('ck_last_seen_id', inspectionsData[0].id); }
    }
    if (usrRes.data) { usersData = usrRes.data; localStorage.setItem('ck_users', JSON.stringify(usersData)); }
    const firstError = uRes.error || iRes.error || rRes.error || usrRes.error;
    const pill = document.getElementById('network-status');
    if (pill) {
      if (firstError) {
        pill.textContent = 'GAGAL MUAT DATA';
        pill.className = 'text-[10px] font-bold px-2.5 py-1 rounded-full bg-rose-50 text-rose-700 border border-rose-200 whitespace-nowrap';
      } else {
        updateNetworkStatus();
      }
    }
    syncApprovalConfigFromItems();
    rebuildShiftsFromItems();
    renderAll();
  } finally {
    isLoadingAllData = false;
    if (pendingLoadAllData) {
      const nextLight = pendingLightOnlyFlag;
      pendingLoadAllData = false;
      pendingLightOnlyFlag = false;
      setTimeout(() => { loadAllData(nextLight); }, 350);
    }
  }
}

function renderAll() {
  if (!isDapurOrSecurityRole()) {
    populateOfficerDropdown();
    populateRepairFormDropdowns();
    populateRepairCategoryDropdowns();
    renderCleaningModeBox();
    renderInspectFormOptions();
    renderOfficerRevisionBanner();
    renderRepairHistoryList();
    renderAnalytics();
    if (isManagerRole()) {
      renderApprovalToggleCard();
      renderMasterShifts();
      renderMasterDamageCategories();
      renderMasterFixChecklist();
      renderMasterUnits();
      renderMasterItems();
      renderMasterUsers();
    }
  }
  renderDashboard();
}

// ==================== DASHBOARD & BOARD KHUSUS DAPUR / SECURITY ====================
function renderDashboard() {
  const grid = document.getElementById('dashboard-unit-grid') || document.getElementById('room-grid');
  if (!grid) return;

  // Render papan khusus untuk Dapur & Security dan hentikan render grid kamar umum
  if (isDapurOrSecurityRole()) {
    grid.innerHTML = '';
    grid.classList.add('hidden');
    renderDapurAndSecurityBoards();
    lucide.createIcons();
    return;
  }

  // Untuk role lain: pastikan board dapur/security disembunyikan dan grid kamar tampil
  document.getElementById('role-dapur-board')?.classList.add('hidden');
  document.getElementById('role-security-board')?.classList.add('hidden');
  grid.classList.remove('hidden');

  const filter = document.getElementById('filter-status')?.value || 'all';
  const isMgr = isManagerRole();
  const isNurse = isPerawatRole();

  let counts = { siap: 0, pending_approval: 0, perlu_perbaikan: 0, dibersihkan: 0, kosong: 0, maintenance: 0 };
  unitsData.forEach(u => {
    const eff = getEffectiveUnitStatus(u);
    if (counts[eff] !== undefined) counts[eff]++;
  });

  const statTotalEl = document.getElementById('stat-total');
  const statSiapEl = document.getElementById('stat-siap');
  const statPendingEl = document.getElementById('stat-pending');
  const statKotorEl = document.getElementById('stat-kotor');
  if (statTotalEl) statTotalEl.textContent = unitsData.length;
  if (statSiapEl) statSiapEl.textContent = counts.siap;
  if (statPendingEl) statPendingEl.textContent = counts.pending_approval;
  if (statKotorEl) statKotorEl.textContent = counts.perlu_perbaikan + counts.dibersihkan + counts.kosong;
  const statMaintEl = document.getElementById('stat-maint');
  if (statMaintEl) statMaintEl.textContent = counts.maintenance;

  const nurseAlertBox = document.getElementById('nurse-pending-alert-box');
  if (nurseAlertBox) {
    const pendingUnits = unitsData.filter(u => getEffectiveUnitStatus(u) === 'pending_approval');
    if (isNurse && pendingUnits.length > 0) {
      nurseAlertBox.classList.remove('hidden');
      const nurseTitleEl = document.getElementById('nurse-pending-title');
      const nurseDescEl = document.getElementById('nurse-pending-desc');
      if (nurseTitleEl) nurseTitleEl.textContent = `${pendingUnits.length} Kamar Menunggu Approve Perawat`;
      if (nurseDescEl) nurseDescEl.textContent = pendingUnits.map(u => u.unit_name).join(', ') + ' sudah selesai dicek petugas dan menunggu tinjauan form perawat.';
    } else {
      nurseAlertBox.classList.add('hidden');
    }
  }

  const filtered = filter === 'all'
    ? unitsData
    : unitsData.filter(u => {
        const eff = getEffectiveUnitStatus(u);
        if (filter === 'kotor') return eff === 'kosong' || eff === 'dibersihkan' || eff === 'perlu_perbaikan';
        return eff === filter;
      });

  if (filtered.length === 0) {
    grid.innerHTML = `<div class="col-span-2 text-center py-8 text-xs text-slate-400">Tidak ada unit pada filter ini.</div>`;
    return;
  }

  const statusConfig = {
    siap: { label: 'SIAP PAKAI', badge: 'bg-emerald-100 text-emerald-700', border: 'border-emerald-300', dot: 'bg-emerald-500' },
    pending_approval: { label: 'MENUNGGU APPROVE PERAWAT', badge: 'bg-indigo-100 text-indigo-800', border: 'border-indigo-300', dot: 'bg-indigo-500' },
    perlu_perbaikan: { label: 'PERLU PERBAIKAN', badge: 'bg-rose-100 text-rose-800', border: 'border-rose-300', dot: 'bg-rose-500' },
    dibersihkan: { label: 'SEDANG DIBERSIHKAN', badge: 'bg-amber-100 text-amber-800', border: 'border-amber-300', dot: 'bg-amber-500' },
    kosong: { label: 'KOSONG / BELUM DICEK', badge: 'bg-slate-200 text-slate-700', border: 'border-slate-300', dot: 'bg-slate-500' },
    maintenance: { label: 'MAINTENANCE', badge: 'bg-purple-100 text-purple-800', border: 'border-purple-300', dot: 'bg-purple-500' }
  };

  grid.innerHTML = filtered.map(u => {
    const effStatus = getEffectiveUnitStatus(u);
    const cfg = statusConfig[effStatus] || statusConfig.kosong;
    const latestRep = getLatestInspectionForUnit(u.id, u.unit_name);
    const safeName = escapeHtml(u.unit_name || '');
    const safeId = escapeHtml(u.id);
    const lastTime = u.last_checked_at ? new Date(u.last_checked_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '-';
    const lastOfficerText = escapeHtml(u.last_checked_by || 'Belum ada riwayat cek');
    const isNurseMarked = isNurseMarkedUnit(u.last_checked_by);
    const isSiapkanLocked = isSiapkanLockedForUnit(u.id);

    const statusControlHtml = isMgr
      ? `<select onchange="quickChangeUnitStatus('${safeId}', this.value)" class="text-[10px] font-extrabold px-2 py-1 rounded-lg ${cfg.badge} border border-current/20 outline-none cursor-pointer">
           <option value="kosong" ${effStatus === 'kosong' ? 'selected' : ''}>KOSONG</option>
           <option value="dibersihkan" ${effStatus === 'dibersihkan' ? 'selected' : ''}>DIBERSIHKAN</option>
           <option value="pending_approval" ${effStatus === 'pending_approval' ? 'selected' : ''}>MENUNGGU APPROVE</option>
           <option value="perlu_perbaikan" ${effStatus === 'perlu_perbaikan' ? 'selected' : ''}>PERLU PERBAIKAN</option>
           <option value="siap" ${effStatus === 'siap' ? 'selected' : ''}>SIAP PAKAI</option>
           <option value="maintenance" ${effStatus === 'maintenance' ? 'selected' : ''}>MAINTENANCE</option>
         </select>`
      : `<span class="text-[9.5px] font-extrabold px-2 py-0.5 rounded-full ${cfg.badge}">${cfg.label}</span>`;

    let actionButtonsHtml = '';

    if (isNurse) {
      const reviewBtns = (effStatus === 'pending_approval' || effStatus === 'perlu_perbaikan' || (latestRep && !isInspectionOfficiallyApproved(latestRep)))
        ? `<div class="grid grid-cols-2 gap-1.5">
             <button type="button" onclick="${latestRep ? `openReportInForm('${escapeHtml(latestRep.id)}')` : `quickInspect('${safeId}')`}" class="py-1.5 px-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 shadow-sm transition">
               <i data-lucide="file-check-2" class="w-3 h-3"></i> Tinjau Form
             </button>
             <button type="button" onclick="approveUnitByManagement('${safeId}', '${safeName}')" class="py-1.5 px-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 shadow-sm transition">
               <i data-lucide="check-circle-2" class="w-3 h-3"></i> Approve Siap
             </button>
           </div>`
        : '';

      const cancelAdmissionBtnHtml = isSiapkanLocked
        ? `<button type="button" onclick="cancelAdmissionRequest('${safeId}', '${safeName}')" class="w-full py-1.5 px-2 bg-rose-600 hover:bg-rose-700 active:scale-95 text-white rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 shadow-sm transition">
             <i data-lucide="x-circle" class="w-3 h-3"></i> Batal Pasien Masuk (Buka Kunci)
           </button>`
        : '';

      actionButtonsHtml = `
        <div class="pt-1 space-y-1.5">
          ${reviewBtns}
          <div class="grid grid-cols-2 gap-1.5">
            <button type="button" ${isSiapkanLocked ? 'disabled' : ''} onclick="openNurseActionModal('${safeId}', '${safeName}', 'siapkan')"
              class="py-1.5 px-2 ${isSiapkanLocked ? 'bg-slate-200 text-slate-500 border border-slate-300 cursor-not-allowed' : 'bg-sky-600 hover:bg-sky-700 active:scale-95 text-white shadow-sm'} rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 transition">
              <i data-lucide="${isSiapkanLocked ? 'lock' : 'bed-double'}" class="w-3 h-3"></i> ${isSiapkanLocked ? 'Terkunci' : 'Siapkan Kamar'}
            </button>
            <button type="button" onclick="openNurseActionModal('${safeId}', '${safeName}', 'teknisi')" class="py-1.5 px-2 bg-purple-600 hover:bg-purple-700 active:scale-95 text-white rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 shadow-sm transition">
              <i data-lucide="wrench" class="w-3 h-3"></i> Panggil Teknisi
            </button>
            <button type="button" onclick="openNurseActionModal('${safeId}', '${safeName}', 'bersihkan')" class="py-1.5 px-2 bg-amber-600 hover:bg-amber-700 active:scale-95 text-white rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 shadow-sm transition">
              <i data-lucide="sparkles" class="w-3 h-3"></i> Minta Bersih
            </button>
            <button type="button" onclick="sendNurseRoomAction('${safeId}', '${safeName}', 'pulang')" class="py-1.5 px-2 bg-orange-600 hover:bg-orange-700 active:scale-95 text-white rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 shadow-sm transition">
              <i data-lucide="log-out" class="w-3 h-3"></i> Pasien Pulang
            </button>
          </div>
          ${cancelAdmissionBtnHtml}
        </div>`;
    } else if (isMgr) {
      if (effStatus === 'pending_approval' || effStatus === 'perlu_perbaikan' || (latestRep && !isInspectionOfficiallyApproved(latestRep))) {
        actionButtonsHtml = `
          <div class="pt-1 space-y-1.5">
            <div class="grid grid-cols-2 gap-1.5">
              <button type="button" onclick="${latestRep ? `openReportInForm('${escapeHtml(latestRep.id)}')` : `quickInspect('${safeId}')`}" class="py-1.5 px-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 shadow-sm transition">
                <i data-lucide="file-check-2" class="w-3 h-3"></i> Tinjau Form
              </button>
              <button type="button" onclick="approveUnitByManagement('${safeId}', '${safeName}')" class="py-1.5 px-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 shadow-sm transition">
                <i data-lucide="check-circle-2" class="w-3 h-3"></i> Approve Siap
              </button>
            </div>
            <button type="button" onclick="requestRevisionByManagement('${safeId}', '${safeName}', '${escapeHtml(latestRep?.id || '')}')" class="w-full py-1.5 px-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 transition">
              <i data-lucide="alert-triangle" class="w-3 h-3"></i> Minta Perbaikan Ulang
            </button>
          </div>`;
      } else {
        actionButtonsHtml = `
          <div class="pt-1 grid grid-cols-2 gap-1.5">
            <button type="button" onclick="quickInspect('${safeId}')" class="py-1.5 px-2 bg-slate-900 hover:bg-teal-600 text-white rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 transition">
              <i data-lucide="clipboard-check" class="w-3 h-3"></i> Cek / Form
            </button>
            <button type="button" onclick="sendNurseRoomAction('${safeId}', '${safeName}', 'pulang')" class="py-1.5 px-2 bg-orange-50 hover:bg-orange-100 text-orange-800 border border-orange-200 rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 transition">
              <i data-lucide="log-out" class="w-3 h-3"></i> Pasien Pulang
            </button>
          </div>`;
      }
    } else if (isTeknisiRole()) {
      const openRepair = getRepairReports().find(r => getRepairTaskStatus(r) !== 'selesai' && (String(r.unit_id) === String(u.id) || normalizeText(r.unit_name) === normalizeText(u.unit_name)));
      actionButtonsHtml = openRepair
        ? `<div class="pt-1"><button type="button" onclick="openRepairReportInForm('${escapeHtml(openRepair.id)}')" class="w-full py-1.5 px-2 bg-purple-600 hover:bg-purple-700 text-white rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 shadow-sm transition"><i data-lucide="wrench" class="w-3 h-3"></i> Buka Tugas Perbaikan</button></div>`
        : `<div class="pt-1"><button type="button" onclick="prefillRepairFromFinding('${safeId}', ''); switchTab('repair');" class="w-full py-1.5 px-2 bg-slate-100 hover:bg-purple-50 text-slate-700 hover:text-purple-800 rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 transition"><i data-lucide="wrench" class="w-3 h-3"></i> Lapor Perbaikan</button></div>`;
    } else {
      if (effStatus === 'perlu_perbaikan' && latestRep) {
        const resolveBtnText = requireApprovalMode ? 'Selesai & Minta Approve Perawat' : 'Selesai Perbaikan (Siap Pakai)';
        actionButtonsHtml = `
          <div class="pt-1 space-y-1.5">
            <button type="button" onclick="markIssueResolvedByOfficer('${escapeHtml(latestRep.id)}')" class="w-full py-1.5 px-2 bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 shadow-sm transition">
              <i data-lucide="check-circle-2" class="w-3 h-3"></i> ${resolveBtnText}
            </button>
            <button type="button" onclick="openReportInForm('${escapeHtml(latestRep.id)}')" class="w-full py-1.5 px-2 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 transition">
              <i data-lucide="edit-3" class="w-3 h-3"></i> Buka & Perbaiki Form
            </button>
          </div>`;
      } else if (effStatus === 'pending_approval') {
        actionButtonsHtml = `
          <div class="pt-1">
            <button type="button" onclick="quickInspect('${safeId}')" class="w-full py-1.5 px-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 transition">
              <i data-lucide="clock" class="w-3 h-3"></i> Menunggu Approve Perawat (Edit)
            </button>
          </div>`;
      } else {
        actionButtonsHtml = `
          <div class="pt-1">
            <button type="button" onclick="quickInspect('${safeId}')" class="w-full py-1.5 px-2 bg-slate-900 hover:bg-teal-600 text-white rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 transition">
              <i data-lucide="clipboard-check" class="w-3 h-3"></i> Cek & Siapkan Kamar
            </button>
          </div>`;
      }
    }

    return `
      <div class="glass-card rounded-2xl p-3.5 shadow-sm border-l-4 ${cfg.border} flex flex-col justify-between space-y-2.5">
        <div>
          <div class="flex items-start justify-between gap-1.5">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="w-2 h-2 rounded-full ${cfg.dot} shrink-0"></span>
              <span class="text-[11px] font-extrabold text-slate-400 truncate">${escapeHtml(u.unit_code)} • ${escapeHtml(u.floor || '-')}</span>
            </div>
            ${statusControlHtml}
          </div>
          <h3 class="text-sm font-extrabold text-slate-900 mt-1 leading-snug">${safeName}</h3>
          <p class="text-[10.5px] font-semibold text-slate-500 mt-0.5">${escapeHtml(u.room_class || 'Reguler')}</p>
        </div>
        <div class="border-t border-slate-100 pt-2 space-y-1.5">
          <div class="flex items-start justify-between gap-2 text-[10px] text-slate-500">
            <span class="line-clamp-2 ${isNurseMarked ? 'font-extrabold text-orange-800' : (effStatus === 'perlu_perbaikan' ? 'font-bold text-rose-700' : '')}">${lastOfficerText}</span>
            <span class="shrink-0 font-bold text-slate-400">${lastTime}</span>
          </div>
          ${actionButtonsHtml}
        </div>
      </div>`;
  }).join('');
  lucide.createIcons();
}

function quickInspect(unitId) {
  if (isDapurOrSecurityRole()) return;
  const targetUnit = unitsData.find(u => String(u.id) === String(unitId));
  if (targetUnit && isPetugasRole()) {
    const req = latestNurseRequestForUnit(targetUnit.id);
    const isCheckout = req
      ? getNurseRequestTypeFromString((req.notes || '') + ' ' + (req.shift || '')).key === 'pulang'
      : String(targetUnit.last_checked_by || '').startsWith('Pasien Pulang:');
    activeCleaningMode = isCheckout ? 'pulang' : 'rutin';
  }
  switchTab('inspect');
  syncOfficerInspectLanding(true);
  const sel = document.getElementById('inspect-unit');
  if (sel) sel.value = unitId;
  if (targetUnit && isReviewerRole()) {
    const latestRep = getLatestInspectionForUnit(targetUnit.id, targetUnit.unit_name);
    if (latestRep && !isInspectionOfficiallyApproved(latestRep)) {
      openReportInForm(latestRep.id);
    }
  }
}

function setBottomFormReviewBar(rep) {
  const submitBtn = document.getElementById('btn-submit-inspect');
  const btnGroup = submitBtn?.parentElement;
  if (!btnGroup) return;

  let reviewBar = document.getElementById('form-bottom-review-actions');
  if (!reviewBar) {
    reviewBar = document.createElement('div');
    reviewBar.id = 'form-bottom-review-actions';
    btnGroup.parentElement.insertBefore(reviewBar, btnGroup);
  }

  if (!rep || !isReviewerRole()) {
    reviewBar.innerHTML = '';
    reviewBar.classList.add('hidden');
    btnGroup.classList.remove('hidden');
    return;
  }

  btnGroup.classList.add('hidden');
  reviewBar.classList.remove('hidden');
  reviewBar.innerHTML = `
    <div class="rounded-2xl bg-slate-900 text-white p-3.5 space-y-2.5 shadow-lg">
      <div class="flex items-center justify-between gap-2">
        <span class="text-[10px] font-extrabold uppercase tracking-wider text-amber-300">Keputusan Tinjauan Perawat</span>
        <span class="text-[10px] text-slate-300">${escapeHtml(rep.unit_name)}</span>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <button type="button" onclick="approveActiveFormReport()" class="py-3 px-3 bg-emerald-500 hover:bg-emerald-600 active:scale-[0.99] text-white font-extrabold rounded-xl text-xs flex items-center justify-center gap-1.5 shadow-md transition">
          <i data-lucide="check-circle-2" class="w-4 h-4"></i> Approve / Setujui Siap Pakai
        </button>
        <button type="button" onclick="requestRevisionFromActiveForm()" class="py-3 px-3 bg-rose-600 hover:bg-rose-700 active:scale-[0.99] text-white font-extrabold rounded-xl text-xs flex items-center justify-center gap-1.5 shadow-md transition">
          <i data-lucide="alert-triangle" class="w-4 h-4"></i> Tidak Setuju / Minta Perbaikan
        </button>
      </div>
      <button type="button" onclick="cancelReviewMode()" class="w-full py-1.5 text-[10.5px] font-bold text-slate-300 hover:text-white underline text-center">
        Tutup Tinjauan &amp; Kembali ke Form Kosong
      </button>
    </div>
  `;
  lucide.createIcons();
}

function clearBottomFormReviewBar() {
  const reviewBar = document.getElementById('form-bottom-review-actions');
  if (reviewBar) {
    reviewBar.innerHTML = '';
    reviewBar.classList.add('hidden');
  }
  const submitBtn = document.getElementById('btn-submit-inspect');
  submitBtn?.parentElement?.classList.remove('hidden');
}

function openReportInForm(reportId) {
  if (isDapurOrSecurityRole()) return;
  const rep = inspectionsData.find(r => String(r.id) === String(reportId));
  if (!rep) return alert('Data laporan tidak ditemukan.');
  if (isRepairRecord(rep)) {
    openRepairReportInForm(reportId);
    return;
  }

  switchTab('inspect');
  syncOfficerInspectLanding(true);
  populateOfficerDropdown();
  activeReviewReportId = rep.id;

  const unitSel = document.getElementById('inspect-unit');
  if (unitSel && rep.unit_id) unitSel.value = rep.unit_id;

  const shiftSel = document.getElementById('inspect-shift');
  if (shiftSel && rep.shift) {
    if (!Array.from(shiftSel.options).some(o => o.value === rep.shift)) {
      const opt = document.createElement('option');
      opt.value = rep.shift;
      opt.textContent = rep.shift;
      shiftSel.prepend(opt);
    }
    shiftSel.value = rep.shift;
  }

  const meta = parseNotesMetadata(rep.notes);
  const execSel = document.getElementById('inspect-executor-select');
  const executorName = meta.executor || rep.inspector_name;
  if (execSel && executorName) {
    if (!Array.from(execSel.options).some(o => o.value === executorName)) {
      const opt = document.createElement('option');
      opt.value = executorName;
      opt.textContent = executorName;
      execSel.prepend(opt);
    }
    execSel.value = executorName;
  }

  const fbStatusEl = document.getElementById('inspect-feedback-status');
  const fbDetailEl = document.getElementById('inspect-feedback-detail');
  if (fbStatusEl) {
    if (isReviewerRole()) {
      fbStatusEl.value = meta.feedbackStatus.includes('Perlu Perbaikan') ? 'Perlu Perbaikan' : 'Sesuai Standar (Approved)';
    } else {
      fbStatusEl.value = 'Menunggu Approval Perawat';
    }
  }
  if (fbDetailEl) fbDetailEl.value = meta.feedbackDetail || '';

  const notesEl = document.getElementById('inspect-notes');
  if (notesEl) notesEl.value = meta.cleanNotes;

  if (Array.isArray(rep.checklist_data)) {
    const checkedSet = new Set(rep.checklist_data.filter(c => c.checked).map(c => c.item));
    document.querySelectorAll('.inspect-chk').forEach(chk => {
      chk.checked = checkedSet.has(chk.dataset.name);
    });
  }

  watermarkedPhotos = {
    room: rep.photo_room_url || null,
    toilet: rep.photo_toilet_url || null
  };
  updatePhotoBoxUI('room', watermarkedPhotos.room);
  updatePhotoBoxUI('toilet', watermarkedPhotos.toilet);
  recalcScore();

  const banner = document.getElementById('prefill-review-banner');
  const desc = document.getElementById('prefill-review-desc');
  if (banner && desc) {
    if (isReviewerRole()) {
      desc.innerHTML = `Meninjau laporan <strong>${escapeHtml(rep.unit_name)}</strong> oleh petugas <strong>${escapeHtml(executorName)}</strong> (${rep.readiness_score}%). Periksa foto &amp; ceklis di bawah, lalu pilih <strong>Approve</strong> atau <strong>Minta Perbaikan</strong>.`;
    } else {
      desc.innerHTML = `Memperbaiki laporan <strong>${escapeHtml(rep.unit_name)}</strong>. Setelah selesai diperbaiki, tekan tombol hijau di bawah untuk mengajukan ulang approval ke Perawat.`;
    }
    banner.classList.remove('hidden');
  }

  const btnSubmit = document.getElementById('btn-submit-inspect');
  if (isReviewerRole()) {
    setBottomFormReviewBar(rep);
  } else {
    clearBottomFormReviewBar();
    if (btnSubmit) btnSubmit.textContent = requireApprovalMode ? 'Simpan Perbaikan & Minta Approve Perawat' : 'Simpan Perbaikan (Siap Pakai)';
  }
}

function cancelReviewMode() {
  activeReviewReportId = null;
  clearBottomFormReviewBar();
  document.getElementById('prefill-review-banner')?.classList.add('hidden');
  document.getElementById('inspection-form')?.reset();
  watermarkedPhotos = { room: null, toilet: null };
  updatePhotoBoxUI('room', null);
  updatePhotoBoxUI('toilet', null);
  populateOfficerDropdown();
  renderInspectChecklistOnly();
}

function renderInspectFormOptions() {
  if (isDapurOrSecurityRole()) return;
  const unitSel = document.getElementById('inspect-unit');
  if (unitSel) {
    const prevUnit = unitSel.value;
    unitSel.innerHTML = unitsData.map(u => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.unit_code)} - ${escapeHtml(u.unit_name)}</option>`).join('');
    if (prevUnit && unitsData.some(u => String(u.id) === String(prevUnit))) unitSel.value = prevUnit;
  }
  renderInspectChecklistOnly();
}

function renderInspectChecklistOnly() {
  if (isDapurOrSecurityRole()) return;
  const chkContainer = document.getElementById('checklist-container');
  if (!chkContainer) return;

  const targetProcess = isPetugasRole() ? activeCleaningMode : 'all';
  const relevantItems = itemsData.filter(i => {
    if (isSystemMetaCategory(i.category)) return false;
    if (targetProcess === 'all') return true;
    return parseItemCategoryMeta(i.category).processType === targetProcess;
  });

  const grouped = {};
  relevantItems.forEach(i => {
    const areaLabel = parseItemCategoryMeta(i.category).areaLabel;
    if (!grouped[areaLabel]) grouped[areaLabel] = [];
    grouped[areaLabel].push(i);
  });

  if (Object.keys(grouped).length === 0) {
    chkContainer.innerHTML = '<p class="text-xs text-slate-400 text-center py-4">Belum ada item checklist untuk proses ini. Tambahkan melalui menu Pengaturan.</p>';
    recalcScore();
    return;
  }

  chkContainer.innerHTML = Object.keys(grouped).map(cat => `
    <div class="bg-slate-50/80 rounded-2xl p-3 border border-slate-100 space-y-2">
      <span class="text-[10px] font-extrabold uppercase tracking-wider text-teal-700">${escapeHtml(cat)}</span>
      ${grouped[cat].map(item => `
        <label class="flex items-center justify-between gap-2 py-1.5 px-2 bg-white rounded-xl border border-slate-100 cursor-pointer hover:border-teal-300 transition">
          <div class="flex items-center gap-2"><span class="text-xs font-semibold text-slate-800">${escapeHtml(item.item_name)}</span>${item.is_critical ? '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-rose-100 text-rose-700">KRITIS</span>' : ''}</div>
          <input type="checkbox" class="inspect-chk w-4 h-4 accent-teal-600 rounded" data-id="${escapeHtml(item.id)}" data-name="${escapeHtml(item.item_name)}" data-critical="${item.is_critical}" onchange="recalcScore()" checked />
        </label>`).join('')}
    </div>`).join('');
  recalcScore();
}

function recalcScore() {
  const chks = Array.from(document.querySelectorAll('.inspect-chk'));
  if (chks.length === 0) return;
  const checked = chks.filter(c => c.checked).length;
  const pct = Math.round((checked / chks.length) * 100);
  const badge = document.getElementById('live-score-badge');
  if (badge) badge.textContent = `Skor: ${pct}%`;
  const hasUnchecked = chks.some(c => !c.checked);
  const hint = document.getElementById('photo-required-hint');
  if (hint) {
    if (hasUnchecked) hint.innerHTML = '⚠️ <strong>Foto Wajib:</strong> Terdapat item checklist yang tidak sesuai.';
    else hint.textContent = '📸 Upload foto area kamar & toilet sebagai bukti dokumentasi kepada Perawat.';
  }
}

function startTimer() {
  clearInterval(timerInterval); secondsElapsed = 0;
  timerInterval = setInterval(() => {
    secondsElapsed++;
    const m = String(Math.floor(secondsElapsed / 60)).padStart(2, '0');
    const s = String(secondsElapsed % 60).padStart(2, '0');
    const el = document.getElementById('inspect-timer');
    if (el) el.textContent = `${m}:${s}`;
  }, 1000);
}

function handlePhoto(e, type) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function(ev) {
    const img = new Image();
    img.onload = function() {
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 800 / img.width);
      canvas.width = img.width * scale; canvas.height = img.height * scale;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      ctx.fillStyle = 'rgba(0,0,0,0.65)'; ctx.fillRect(0, canvas.height - 32, canvas.width, 32);
      ctx.fillStyle = '#fff'; ctx.font = 'bold 12px sans-serif';
      const activeExecutor = (isPetugasRole() || isTeknisiRole()) ? currentUser.full_name : (document.getElementById('inspect-executor-select')?.value || currentUser.full_name);
      ctx.fillText(`${new Date().toLocaleString('id-ID')} • Pelaksana: ${activeExecutor}`, 10, canvas.height - 12);
      watermarkedPhotos[type] = canvas.toDataURL('image/jpeg', 0.75);
      updatePhotoBoxUI(type, watermarkedPhotos[type]);
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

function buildWaMessage(data, includePhotoNotice = false, includePublicLink = true) {
  const isNurseReq = isNurseRequestRecord(data);
  const isRepair = isRepairRecord(data);
  const isApproved = isInspectionOfficiallyApproved(data);
  const meta = parseNotesMetadata(data.notes);
  const cleanNotesText = meta.cleanNotes
    .replace(REPAIR_RECORD_TAG, '')
    .replace(CHECKOUT_RECORD_TAG, '')
    .replace(NURSE_REQ_TAG, '')
    .replace(/\[REQ_TYPE:\s*[a-z]+\]/gi, '')
    .trim();

  if (isNurseReq) {
    const reqType = getNurseRequestTypeFromString((data.notes || '') + ' ' + (data.shift || ''));
    const waktuStr = data.created_at ? new Date(data.created_at).toLocaleString('id-ID') : new Date().toLocaleString('id-ID');
    return [
      `*PEMBERITAHUAN PERAWAT (${reqType.shortTag})*`,
      '*RS Khusus Bedah SS Medika*',
      '--------------------------------',
      `🛏️ *Unit Kamar:* ${data.unit_name}`,
      `👩‍⚕️ *Perawat:* ${data.inspector_name}`,
      `🕒 *Waktu:* ${waktuStr}`,
      cleanNotesText ? `📝 *Detail:* ${cleanNotesText}` : '',
      '--------------------------------',
      `📌 *Instruksi:* ${getSpokenTextForReport(data)}`
    ].filter(Boolean).join('\n');
  }

  if (isRepair) {
    const statusText = data.final_status === 'siap' ? 'SUDAH DIPERBAIKI ✅' : 'PERLU PERBAIKAN 🔧';
    const waktuStr = data.created_at ? new Date(data.created_at).toLocaleString('id-ID') : new Date().toLocaleString('id-ID');
    const lines = [
      '*LAPORAN CEK PERBAIKAN FASILITAS*',
      '*RS Khusus Bedah SS Medika*',
      '--------------------------------',
      `🛏️ *Unit Kamar:* ${data.unit_name}`,
      `🔧 *Kategori:* ${meta.feedbackDetail || 'Fasilitas Kamar'}`,
      `📌 *Status:* ${statusText}`,
      `👷 *Teknisi Pelaksana:* ${meta.executor || data.inspector_name}`,
      `📝 *Pelapor:* ${data.inspector_name}`,
      `🕒 *Waktu:* ${waktuStr}`,
      cleanNotesText ? `📋 *Detail:* ${cleanNotesText}` : ''
    ];
    if (includePublicLink && data.id) {
      lines.push('--------------------------------', '🔗 *Detail & Foto Perbaikan:*', getPublicReportUrl(data.id, true));
    }
    return lines.filter(Boolean).join('\n');
  }

  const statusText = isApproved
    ? 'SIAP PAKAI (APPROVED PERAWAT) ✅'
    : meta.feedbackStatus.includes('Perlu Perbaikan')
      ? 'PERLU PERBAIKAN ⚠️'
      : 'MENUNGGU APPROVE PERAWAT ⏳';
  const waktuStr = data.created_at ? new Date(data.created_at).toLocaleString('id-ID') : new Date().toLocaleString('id-ID');
  const failedItems = Array.isArray(data.checklist_data) ? data.checklist_data.filter(c => !c.checked).map(c => c.item) : [];
  const executorDisplay = meta.executor || data.inspector_name;

  const lines = [
    '*LAPORAN CEK KESIAPAN KAMAR*',
    '*RS Khusus Bedah SS Medika*',
    '--------------------------------',
    `🛏️ *Unit Kamar:* ${data.unit_name}`,
    `📊 *Skor Kesiapan:* ${data.readiness_score}%`,
    `📌 *Status Kamar:* ${statusText}`,
    `🧹 *Petugas Pelaksana:* ${executorDisplay}`,
    `👩‍⚕️ *Perawat Peninjau:* ${data.inspector_name}`,
    `🕒 *Shift / Waktu:* ${data.shift} (${waktuStr})`
  ];
  if (meta.feedbackStatus) lines.push(`📋 *Status Tinjauan:* ${meta.feedbackStatus}`);
  if (meta.feedbackDetail) lines.push(`⚠️ *Bagian Perbaikan:* ${meta.feedbackDetail}`);
  if (failedItems.length > 0) lines.push(`❌ *Item Belum Sesuai:* ${failedItems.join(', ')}`);
  if (cleanNotesText) lines.push(`📝 *Catatan:* ${cleanNotesText}`);
  if (includePhotoNotice && (data.photo_room_url || data.photo_toilet_url)) lines.push('📸 *Foto:* Terlampir pada link di bawah.');
  if (includePublicLink) {
    lines.push('--------------------------------');
    if (data.id) lines.push('🔗 *Link Laporan & Foto (Klik Buka):*', getPublicReportUrl(data.id, true));
    else lines.push('🔗 *Link Aplikasi:*', getPublicReportUrl(null, true));
  }
  return lines.join('\n');
}

function shareHistoryWaById(reportId) {
  const report = inspectionsData.find(r => String(r.id) === String(reportId));
  if (!report) return;
  openWaShareModal(report);
}

function openWaShareModal(reportData) {
  activeWaPayload = reportData;
  refreshWaPreview();
  openModalWithHistory('modal-wa-share');
}

function refreshWaPreview() {
  const ta = document.getElementById('wa-message-preview');
  if (!ta || !activeWaPayload) return;
  const includeChecklist = document.getElementById('wa-include-checklist')?.checked !== false;
  const includeLink = document.getElementById('wa-include-link')?.checked !== false;
  ta.value = buildWaMessage(activeWaPayload, includeChecklist, includeLink);
}

function waTargetNumber() {
  return (document.getElementById('wa-target-phone')?.value || '').replace(/[^0-9]/g, '');
}

function executeWhatsAppSend(withPhotos) {
  if (!activeWaPayload) return;
  refreshWaPreview();
  const text = document.getElementById('wa-message-preview')?.value || buildWaMessage(activeWaPayload, true, true);
  if (withPhotos && navigator.canShare) {
    const files = [];
    const dataUrlToFile = (dataUrl, filename) => {
      const arr = String(dataUrl).split(',');
      if (!arr[1]) return null;
      const mime = (arr[0].match(/:(.*?);/) || [])[1] || 'image/jpeg';
      const bstr = atob(arr[1]);
      const u8 = new Uint8Array(bstr.length);
      for (let i = 0; i < bstr.length; i++) u8[i] = bstr.charCodeAt(i);
      return new File([u8], filename, { type: mime });
    };
    if (activeWaPayload.photo_room_url) files.push(dataUrlToFile(activeWaPayload.photo_room_url, 'Foto_1.jpg'));
    if (activeWaPayload.photo_toilet_url) files.push(dataUrlToFile(activeWaPayload.photo_toilet_url, 'Foto_2.jpg'));
    const usable = files.filter(Boolean);
    if (usable.length && navigator.canShare({ files: usable })) {
      navigator.share({ files: usable, text }).catch(() => {});
      closeActiveModal('modal-wa-share');
      return;
    }
  }
  const num = waTargetNumber();
  window.open(`https://wa.me/${num ? `${num}?text=` : '?text='}${encodeURIComponent(text)}`, '_blank');
  closeActiveModal('modal-wa-share');
}

function previewFullReportFromModal() {
  if (activeWaPayload && activeWaPayload.id) openReportFullView(activeWaPayload.id);
}

// Alias kompatibilitas fungsi lama
function sendWaTextOnly() { executeWhatsAppSend(false); }
async function sendWaWithPhotos() { executeWhatsAppSend(true); }

async function processInspectionSubmit(alsoSendWa = false) {
  if (isDapurOrSecurityRole()) return;
  const unitId = document.getElementById('inspect-unit').value;
  const unit = unitsData.find(u => String(u.id) === String(unitId));
  if (!unit) return alert('Pilih unit kamar terlebih dahulu!');

  const chks = Array.from(document.querySelectorAll('.inspect-chk'));
  if (!chks.length) {
    return alert('Daftar ceklis kamar belum termuat. Silakan muat ulang halaman.');
  }
  const checklistData = chks.map(c => ({ item: c.dataset.name, checked: c.checked, critical: c.dataset.critical === 'true' }));
  const checkedCount = checklistData.filter(c => c.checked).length;
  const score = checklistData.length ? Math.round((checkedCount / checklistData.length) * 100) : 100;
  const hasUnchecked = checklistData.some(c => !c.checked);
  if (hasUnchecked && !watermarkedPhotos.room && !watermarkedPhotos.toilet) return alert('Terdapat item tidak sesuai! Wajib melampirkan foto bukti sebelum menyimpan.');

  const reviewerName = document.getElementById('inspect-officer-select')?.value || 'Perawat';
  const executorName = (isPetugasRole() || isTeknisiRole())
    ? currentUser.full_name
    : (document.getElementById('inspect-executor-select')?.value || currentUser.full_name);

  const isReviewer = isReviewerRole();
  const autoApproveDirect = isReviewer || !requireApprovalMode;
  let feedbackStatus = document.getElementById('inspect-feedback-status')?.value || (autoApproveDirect ? 'Sesuai Standar (Approved)' : 'Menunggu Approval Perawat');
  const feedbackDetail = document.getElementById('inspect-feedback-detail')?.value.trim() || '';
  const rawExtraNotes = document.getElementById('inspect-notes').value.trim();

  if (!autoApproveDirect) {
    feedbackStatus = 'Menunggu Approval Perawat';
  } else if (!isReviewer && !requireApprovalMode) {
    feedbackStatus = `Sesuai Standar (Otomatis Siap Pakai - ${executorName})`;
  } else if (feedbackStatus.includes('Approved')) {
    const reviewerRoleLabel = isPerawatRole() ? 'Perawat' : 'Manajemen';
    feedbackStatus = `Sesuai Standar (Approved oleh ${currentUser.full_name} - ${reviewerRoleLabel})`;
  } else if (feedbackStatus.includes('Perlu Perbaikan') && !feedbackDetail) {
    document.getElementById('inspect-feedback-detail')?.focus();
    return alert('Isi kolom "Keterangan Bagian yang Perlu Diperbaiki" agar petugas mengetahui detailnya.');
  }

  const isApprovedNow = autoApproveDirect && feedbackStatus.includes('Approved');
  const cleaningModeValue = isPetugasRole() ? activeCleaningMode : 'rutin';
  const cleaningModeTag = cleaningModeValue === 'pulang' ? CLEANING_PULANG_TAG : CLEANING_ROUTINE_TAG;
  const extraWithMode = `[Mode Pembersihan: ${cleaningModeValue}]\n${cleaningModeTag}${rawExtraNotes ? `\n${rawExtraNotes}` : ''}`;
  const composedNotes = composeNotesWithMetadata(executorName, feedbackStatus, feedbackDetail, extraWithMode);

  const payload = {
    unit_id: unit.id,
    unit_name: unit.unit_name,
    inspector_name: isReviewer ? currentUser.full_name : reviewerName,
    inspector_role: currentUser.role,
    shift: document.getElementById('inspect-shift').value,
    readiness_score: score,
    final_status: isApprovedNow ? 'siap' : 'kotor',
    duration_seconds: secondsElapsed,
    checklist_data: checklistData,
    notes: composedNotes,
    photo_room_url: watermarkedPhotos.room,
    photo_toilet_url: watermarkedPhotos.toilet
  };

  const btn = document.getElementById('btn-submit-inspect');
  const btnWa = document.getElementById('btn-submit-wa');
  btn.disabled = true; btnWa.disabled = true; btn.textContent = 'Menyimpan...';

  let savedOk = false;
  let savedRecord = { ...payload, created_at: new Date().toISOString() };

  if (!navigator.onLine) {
    const q = JSON.parse(localStorage.getItem('ck_offline_queue') || '[]');
    q.push(payload); localStorage.setItem('ck_offline_queue', JSON.stringify(q));
    savedOk = true;
    alert('Perangkat offline: Laporan disimpan lokal & akan tersinkron otomatis.');
  } else if (activeReviewReportId) {
    const { data: updatedRows, error } = await db.from('room_inspections')
      .update({ ...payload, created_at: new Date().toISOString() })
      .eq('id', activeReviewReportId)
      .select();

    if (error) {
      alert('Gagal memperbarui laporan: ' + error.message);
    } else {
      if (updatedRows?.[0]) savedRecord = updatedRows[0];
      const unitStatus = isApprovedNow ? 'siap' : 'kotor';
      const unitChecker = isApprovedNow
        ? `Approved: ${currentUser.full_name}`
        : feedbackStatus.includes('Perlu Perbaikan')
          ? `Perlu Perbaikan: ${feedbackDetail}`
          : `${executorName} (Menunggu Approval Perawat)`;

      await db.from('master_units').update({
        status: unitStatus,
        last_checked_at: new Date().toISOString(),
        last_checked_by: unitChecker
      }).eq('id', unit.id);
      savedOk = true;
    }
  } else {
    const { data: insertedRows, error } = await db.from('room_inspections').insert([payload]).select();
    if (error) {
      alert('Gagal menyimpan ke server: ' + error.message);
    } else {
      if (insertedRows?.[0]) { savedRecord = insertedRows[0]; lastKnownReportId = savedRecord.id; localStorage.setItem('ck_last_seen_id', savedRecord.id); }

      const isPostCheckout = cleaningModeValue === 'pulang' && isPetugasRole() && !isApprovedNow && !feedbackStatus.includes('Perlu Perbaikan');
      const unitStatus = isApprovedNow ? 'siap' : (isPostCheckout ? 'kosong' : 'kotor');
      const unitChecker = isApprovedNow
        ? (isReviewer ? `Approved: ${currentUser.full_name}` : `Siap Pakai (${executorName})`)
        : feedbackStatus.includes('Perlu Perbaikan')
          ? `Perlu Perbaikan: ${feedbackDetail}`
          : isPostCheckout
            ? `Kosong (Selesai Dibersihkan • ${executorName})`
            : `${executorName} (Menunggu Approval Perawat)`;

      await db.from('master_units').update({
        status: unitStatus,
        last_checked_at: new Date().toISOString(),
        last_checked_by: unitChecker
      }).eq('id', unit.id);
      savedOk = true;
    }
  }

  btn.disabled = false; btnWa.disabled = false;

  if (savedOk) {
    clearBottomFormReviewBar();
    activeReviewReportId = null;
    document.getElementById('prefill-review-banner')?.classList.add('hidden');
    document.getElementById('inspection-form').reset();
    watermarkedPhotos = { room: null, toilet: null };
    updatePhotoBoxUI('room', null);
    updatePhotoBoxUI('toilet', null);
    populateOfficerDropdown();
    renderInspectChecklistOnly();
    startTimer();
    playNotificationChime();
    await loadAllData();
    restartNurseReminderIfNeeded();
    if (alsoSendWa) openWaShareModal(savedRecord);
    else {
      if (isApprovedNow) {
        alert(isReviewer ? 'Laporan di-Approve! Status kamar kini SIAP PAKAI.' : 'Laporan tersimpan! Status kamar langsung SIAP PAKAI.');
      } else if (cleaningModeValue === 'pulang' && isPetugasRole()) {
        alert('Pembersihan Pasien Pulang selesai! Status kamar kembali KOSONG dan informasi dikirim ke Perawat.');
      } else {
        alert('Laporan terkirim ke Perawat! Status kamar menunggu tinjauan & approve Perawat.');
      }
      switchTab('dashboard');
    }
  }
}

document.getElementById('inspection-form').addEventListener('submit', async (e) => { e.preventDefault(); await processInspectionSubmit(false); });
async function saveAndShareWa() { await processInspectionSubmit(true); }

async function syncOfflineQueue() {
  if (!navigator.onLine) return;
  const q = JSON.parse(localStorage.getItem('ck_offline_queue') || '[]');
  if (q.length === 0) return;
  const { error } = await db.from('room_inspections').insert(q);
  if (!error) { localStorage.removeItem('ck_offline_queue'); await loadAllData(); }
}

function updateNetworkStatus() {
  const pill = document.getElementById('network-status');
  if (!pill) return;
  if (navigator.onLine) { pill.textContent = 'ONLINE'; pill.className = 'text-[10px] font-bold px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200'; }
  else { pill.textContent = 'OFFLINE'; pill.className = 'text-[10px] font-bold px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200'; }
}

// ==================== ANALITIK & EKSPOR (NON-DAPUR/SECURITY) ====================
function computeDisciplineStats(rows) {
  const map = new Map();
  const addEntry = (rawName, roleHint, isOnTime, isRevision, durationSec) => {
    const cleanName = String(rawName || '').trim();
    if (!cleanName || ['Tim Teknisi', 'Perawat Nurse Station', 'Belum Ditugaskan'].includes(cleanName)) return;
    if (!map.has(cleanName)) {
      const matchedUser = usersData.find(u => normalizeText(u.full_name) === normalizeText(cleanName));
      map.set(cleanName, {
        name: cleanName,
        role: matchedUser ? roleLabel(matchedUser.role) : roleHint,
        total: 0,
        onTime: 0,
        revisions: 0,
        totalDurationSec: 0,
        durationSamples: 0
      });
    }
    const rec = map.get(cleanName);
    rec.total += 1;
    if (isOnTime) rec.onTime += 1;
    if (isRevision) rec.revisions += 1;
    if (durationSec > 0) {
      rec.totalDurationSec += durationSec;
      rec.durationSamples += 1;
    }
  };

  rows.forEach(r => {
    if (isNurseRequestRecord(r)) return;
    const meta = parseNotesMetadata(r.notes);
    if (isRepairRecord(r)) {
      const worker = meta.executor || r.inspector_name;
      const isDone = r.final_status === 'siap';
      addEntry(worker, 'Teknisi', isDone, !isDone, 0);
    } else {
      const executor = meta.executor || r.inspector_name;
      const isRev = isRevisionRequested(r);
      const isOk = isInspectionOfficiallyApproved(r) || r.final_status === 'siap' || (!isRev && (r.readiness_score ?? 0) >= 80);
      addEntry(executor, 'Petugas Kebersihan', isOk && !isRev, isRev, Number(r.duration_seconds || 0));
    }
  });

  return Array.from(map.values())
    .map(st => {
      const rawScore = st.total > 0 ? Math.round(((st.onTime - st.revisions * 0.5) / st.total) * 100) : 0;
      const score = Math.max(0, Math.min(100, rawScore));
      const avgMin = st.durationSamples > 0 ? Math.round((st.totalDurationSec / st.durationSamples) / 60) : 0;
      return { ...st, score, avgMin };
    })
    .sort((a, b) => b.score - a.score || b.total - a.total);
}

function renderAnalytics() {
  if (isDapurOrSecurityRole()) return;
  const ctx = document.getElementById('chart-status');
  if (!ctx) return;
  if (typeof Chart === 'undefined') return;
  let counts = { siap: 0, pending_approval: 0, perlu_perbaikan: 0, dibersihkan: 0, kosong: 0, maintenance: 0 };
  unitsData.forEach(u => {
    const eff = getEffectiveUnitStatus(u);
    if (counts[eff] !== undefined) counts[eff]++;
  });
  if (statusChart) statusChart.destroy();
  statusChart = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: ['Siap Pakai', 'Menunggu Approve', 'Perlu Perbaikan', 'Dibersihkan / Kosong', 'Maintenance'],
      datasets: [{ data: [counts.siap, counts.pending_approval, counts.perlu_perbaikan, counts.dibersihkan + counts.kosong, counts.maintenance], backgroundColor: ['#10b981', '#6366f1', '#f43f5e', '#f59e0b', '#a855f7'], borderWidth: 0 }]
    },
    options: { cutout: '68%', plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11, weight: 'bold' } } } } }
  });

  const periodSummaryEl = document.getElementById('room-usage-period-summary');
  if (periodSummaryEl) {
    const usageSummary = getRoomUsageByPeriodSummary();
    periodSummaryEl.innerHTML = usageSummary.map(item => `
      <div class="rounded-2xl bg-slate-50 border border-slate-200/80 p-2.5 flex items-center justify-between gap-2">
        <div class="min-w-0">
          <p class="text-[11px] font-extrabold text-slate-900 truncate">${escapeHtml(item.periode)}</p>
          <p class="text-[10px] text-slate-500">Total ${unitsData.length} kamar • ${item.aktivitas}x aktivitas</p>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <span class="text-[10px] font-extrabold px-2 py-0.5 rounded-lg bg-orange-100 text-orange-800 border border-orange-200">Dipakai: ${item.dipakai}</span>
          <span class="text-[10px] font-extrabold px-2 py-0.5 rounded-lg bg-emerald-100 text-emerald-800 border border-emerald-200">Kosong: ${item.kosong}</span>
        </div>
      </div>
    `).join('');
  }

  const disciplineEl = document.getElementById('discipline-recap-list');
  if (disciplineEl) {
    const { rows: filteredRows } = getFilteredExportData();
    const staffStats = computeDisciplineStats(filteredRows.length > 0 ? filteredRows : inspectionsData);
    if (staffStats.length === 0) {
      disciplineEl.innerHTML = '<p class="text-xs text-slate-400 text-center py-4">Belum ada data evaluasi kedisiplinan petugas/teknisi.</p>';
    } else {
      disciplineEl.innerHTML = staffStats.map((st, idx) => {
        const badgeColor = st.score >= 85
          ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
          : st.score >= 65
            ? 'bg-amber-100 text-amber-800 border-amber-200'
            : 'bg-rose-100 text-rose-800 border-rose-200';
        const predikat = st.score >= 85 ? 'Sangat Disiplin' : st.score >= 65 ? 'Cukup Baik' : 'Perlu Pembinaan';
        return `
          <div class="rounded-2xl bg-white border border-slate-200/80 p-3 flex items-center justify-between gap-2.5">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">#${idx + 1}</span>
                <p class="text-xs font-extrabold text-slate-900 truncate">${escapeHtml(st.name)}</p>
              </div>
              <p class="text-[10.5px] text-slate-500 mt-0.5">${escapeHtml(st.role)} • <strong>${st.total}</strong> tugas (${st.onTime} sesuai, ${st.revisions} ulang)${st.avgMin > 0 ? ` • Rata-rata ${st.avgMin} mnt` : ''}</p>
            </div>
            <div class="text-right shrink-0">
              <span class="inline-block text-[10px] font-extrabold px-2 py-0.5 rounded-full border ${badgeColor}">${st.score}%</span>
              <p class="text-[9.5px] font-bold text-slate-500 mt-0.5">${predikat}</p>
            </div>
          </div>
        `;
      }).join('');
    }
  }

  const list = document.getElementById('history-list');
  const canDelete = creatorDeleteUnlocked && isManagerRole();
  const canReview = isReviewerRole();
  const resolveBtnLabel = requireApprovalMode ? 'Selesai Perbaikan & Minta Approve Perawat' : 'Selesai Perbaikan (Siap Pakai)';

  const visibleReports = inspectionsData.filter(r => !isNurseRequestRecord(r));

  if (visibleReports.length === 0) {
    list.innerHTML = `<div class="text-center py-6 text-xs text-slate-400">Belum ada riwayat laporan.</div>`;
    return;
  }

  list.innerHTML = visibleReports.map(r => {
    const isRepair = isRepairRecord(r);
    const waktuStr = r.created_at ? new Date(r.created_at).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '-';
    const isApproved = isInspectionOfficiallyApproved(r);
    const isRev = isRevisionRequested(r);
    const meta = parseNotesMetadata(r.notes);
    const cleanNotesText = meta.cleanNotes
      .replace(REPAIR_RECORD_TAG, '')
      .replace(CHECKOUT_RECORD_TAG, '')
      .replace(NURSE_REQ_TAG, '')
      .replace(/\[REQ_TYPE:\s*[a-z]+\]/gi, '')
      .trim();
    const executorDisplay = meta.executor || r.inspector_name;

    const badgeClass = isRepair
      ? (r.final_status === 'siap' ? 'bg-emerald-100 text-emerald-700' : 'bg-purple-100 text-purple-800')
      : isApproved
        ? 'bg-emerald-100 text-emerald-700'
        : isRev
          ? 'bg-rose-100 text-rose-800'
          : 'bg-indigo-100 text-indigo-800';
    const badgeLabel = isRepair
      ? (r.final_status === 'siap' ? 'SUDAH DIPERBAIKI' : 'PERLU PERBAIKAN')
      : isApproved
        ? 'SIAP PAKAI'
        : isRev
          ? 'PERLU PERBAIKAN'
          : 'MENUNGGU APPROVE PERAWAT';

    return `
      <div class="glass-card rounded-2xl p-4 shadow-sm space-y-2.5 border ${isRepair ? 'border-purple-200' : isApproved ? 'border-emerald-200/70' : isRev ? 'border-rose-200' : 'border-indigo-200'}">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <h4 class="text-xs font-extrabold text-slate-900 truncate">${escapeHtml(r.unit_name)}</h4>
            <p class="text-[11px] text-slate-500">${isRepair ? 'Teknisi' : 'Pelaksana'}: <strong>${escapeHtml(executorDisplay)}</strong></p>
            <p class="text-[10.5px] text-slate-400">${isRepair ? 'Pelapor' : 'Perawat'}: ${escapeHtml(r.inspector_name)} • ${waktuStr}</p>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <span class="text-[9px] font-extrabold px-2 py-0.5 rounded-full ${badgeClass}">${badgeLabel}</span>
            ${canDelete ? `<button type="button" onclick="deleteHistoryRecord('${escapeHtml(r.id)}', '${escapeHtml(r.unit_name)}', '${escapeHtml(r.unit_id || '')}')" class="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 transition" title="Hapus Riwayat"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>` : ''}
          </div>
        </div>
        ${meta.feedbackStatus ? `<div class="rounded-xl px-2.5 py-2 ${isApproved || (isRepair && r.final_status === 'siap') ? 'bg-emerald-50/80 border border-emerald-200' : isRev || isRepair ? 'bg-rose-50/80 border border-rose-200' : 'bg-indigo-50/70 border border-indigo-200'} space-y-0.5"><p class="text-[10.5px] font-extrabold ${isApproved || (isRepair && r.final_status === 'siap') ? 'text-emerald-800' : isRev || isRepair ? 'text-rose-800' : 'text-indigo-800'}">Status: ${escapeHtml(meta.feedbackStatus)}</p>${meta.feedbackDetail ? `<p class="text-[11px] font-semibold text-rose-700">${isRepair ? 'Kategori' : 'Bagian Perbaikan'}: ${escapeHtml(meta.feedbackDetail)}</p>` : ''}</div>` : ''}
        ${cleanNotesText ? `<p class="text-xs text-slate-600 bg-slate-50 p-2.5 rounded-xl border border-slate-100">${escapeHtml(cleanNotesText)}</p>` : ''}
        <div class="grid grid-cols-2 gap-2">
          ${r.photo_room_url ? `<img src="${r.photo_room_url}" onclick="zoomPhoto(this.src)" class="w-full h-32 object-cover rounded-xl border cursor-pointer" />` : ''}
          ${r.photo_toilet_url ? `<img src="${r.photo_toilet_url}" onclick="zoomPhoto(this.src)" class="w-full h-32 object-cover rounded-xl border cursor-pointer" />` : ''}
        </div>
        ${(canReview && !isApproved && !isRepair && r.id) ? `
          <div class="grid grid-cols-2 gap-1.5 pt-1">
            <button type="button" onclick="openReportInForm('${escapeHtml(r.id)}')" class="py-2 px-2 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold rounded-xl text-[10.5px] flex items-center justify-center gap-1 shadow-sm transition">
              <i data-lucide="file-check-2" class="w-3.5 h-3.5"></i> Tinjau Form
            </button>
            <button type="button" onclick="approveReportById('${escapeHtml(r.id)}')" class="py-2 px-2 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold rounded-xl text-[10.5px] flex items-center justify-center gap-1 shadow-sm transition">
              <i data-lucide="check-circle-2" class="w-3.5 h-3.5"></i> Approve Siap Pakai
            </button>
          </div>
        ` : ''}
        ${(isRepair && r.final_status !== 'siap' && r.id) ? `
          <button type="button" onclick="openRepairReportInForm('${escapeHtml(r.id)}')" class="w-full py-2 px-3 bg-purple-600 hover:bg-purple-700 active:scale-[0.99] text-white font-extrabold rounded-xl text-[11px] flex items-center justify-center gap-1.5 shadow-sm transition">
            <i data-lucide="wrench" class="w-3.5 h-3.5"></i> Buka &amp; Selesaikan Perbaikan
          </button>
        ` : ''}
        ${(isPetugasRole() && isRev && !isRepair && r.id) ? `
          <div class="grid grid-cols-2 gap-1.5">
            <button type="button" onclick="openReportInForm('${escapeHtml(r.id)}')" class="py-2 px-2 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 font-extrabold rounded-xl text-[10.5px] flex items-center justify-center gap-1 transition">
              <i data-lucide="edit-3" class="w-3.5 h-3.5"></i> Perbaiki Form
            </button>
            <button type="button" onclick="markIssueResolvedByOfficer('${escapeHtml(r.id)}')" class="py-2 px-2 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold rounded-xl text-[10.5px] flex items-center justify-center gap-1 shadow-sm transition">
              <i data-lucide="check-circle-2" class="w-3.5 h-3.5"></i> ${resolveBtnLabel}
            </button>
          </div>
        ` : ''}
        <div class="pt-1 flex justify-end gap-1.5">
          ${r.id ? `<button type="button" onclick="openReportFullView('${escapeHtml(r.id)}')" class="py-1.5 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-[11px] font-extrabold flex items-center gap-1 transition"><i data-lucide="external-link" class="w-3.5 h-3.5"></i> Buka</button>` : ''}
          <button type="button" onclick="shareHistoryWaById('${escapeHtml(r.id)}')" class="py-1.5 px-3 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-[11px] font-extrabold flex items-center gap-1 shadow-sm transition"><i data-lucide="send" class="w-3.5 h-3.5"></i> Kirim WA</button>
        </div>
      </div>`;
  }).join('');
  lucide.createIcons();
}

function exportCsv() {
  if (!isManagerRole()) return alert('Hanya Manajemen yang dapat mengunduh rekap Excel.');
  const { rows, label, fileSuffix } = getFilteredExportData();
  const incRoomUsage = document.getElementById('exp-opt-room-usage')?.checked ?? true;
  const incDiscipline = document.getElementById('exp-opt-discipline')?.checked ?? true;
  const incRecapTable = document.getElementById('exp-opt-recap-table')?.checked ?? true;

  if (!incRoomUsage && !incDiscipline && !incRecapTable) {
    return alert('Centang minimal satu pilihan data yang akan diekspor.');
  }

  let html = `
    <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
    <head><meta charset="utf-8" /></head>
    <body>
      <h2 style="font-family:Arial;margin-bottom:4px;">REKAPITULASI LAPORAN KESIAPAN KAMAR - RS KHUSUS BEDAH SS MEDIKA</h2>
      <p style="font-family:Arial;font-size:12px;color:#475569;margin-top:0;">Periode: <b>${escapeHtml(label)}</b> | Total Data Laporan: <b>${rows.length}</b></p>
  `;

  if (incRoomUsage) {
    const usageSummary = getRoomUsageByPeriodSummary();
    html += `
      <h3 style="font-family:Arial;margin-top:16px;">1. Rekap Jumlah Kamar Dipakai & Kosong</h3>
      <table border="1" cellspacing="0" cellpadding="6" style="border-collapse:collapse;font-family:Arial;font-size:12px;">
        <tr style="background:#0f766e;color:#ffffff;font-weight:bold;">
          <th>Kurun Waktu</th>
          <th>Total Kamar</th>
          <th>Kamar Dipakai</th>
          <th>Kamar Kosong / Siap</th>
          <th>Total Aktivitas</th>
        </tr>
        ${usageSummary.map(u => `
          <tr>
            <td>${escapeHtml(u.periode)}</td>
            <td align="center">${unitsData.length}</td>
            <td align="center">${u.dipakai}</td>
            <td align="center">${u.kosong}</td>
            <td align="center">${u.aktivitas}x</td>
          </tr>
        `).join('')}
      </table>
    `;
  }

  if (incDiscipline) {
    const staffStats = computeDisciplineStats(rows);
    html += `
      <h3 style="font-family:Arial;margin-top:18px;">2. Tabel Kedisiplinan Petugas Kebersihan & Teknisi</h3>
      <table border="1" cellspacing="0" cellpadding="6" style="border-collapse:collapse;font-family:Arial;font-size:12px;">
        <tr style="background:#3730a3;color:#ffffff;font-weight:bold;">
          <th>No</th>
          <th>Nama Petugas / Teknisi</th>
          <th>Bagian</th>
          <th>Total Tugas</th>
          <th>Tepat Standar</th>
          <th>Perbaikan Ulang</th>
          <th>Rata-rata Durasi</th>
          <th>Skor Kedisiplinan</th>
          <th>Predikat</th>
        </tr>
        ${staffStats.length === 0
          ? '<tr><td colspan="9" align="center">Tidak ada data kedisiplinan pada periode ini.</td></tr>'
          : staffStats.map((st, idx) => {
              const predikat = st.score >= 85 ? 'Sangat Disiplin' : st.score >= 65 ? 'Cukup Baik' : 'Perlu Pembinaan';
              return `
                <tr>
                  <td align="center">${idx + 1}</td>
                  <td>${escapeHtml(st.name)}</td>
                  <td>${escapeHtml(st.role)}</td>
                  <td align="center">${st.total}</td>
                  <td align="center">${st.onTime}</td>
                  <td align="center">${st.revisions}</td>
                  <td align="center">${st.avgMin > 0 ? st.avgMin + ' menit' : '-'}</td>
                  <td align="center"><b>${st.score}%</b></td>
                  <td>${predikat}</td>
                </tr>
              `;
            }).join('')}
      </table>
    `;
  }

  if (incRecapTable) {
    html += `
      <h3 style="font-family:Arial;margin-top:18px;">3. Tabel Rekapitulasi Laporan Kesiapan Kamar</h3>
      <table border="1" cellspacing="0" cellpadding="6" style="border-collapse:collapse;font-family:Arial;font-size:12px;">
        <tr style="background:#0f172a;color:#ffffff;font-weight:bold;">
          <th>No</th>
          <th>Waktu</th>
          <th>Kamar</th>
          <th>Jenis Laporan</th>
          <th>Pelaksana</th>
          <th>Pelapor / Perawat</th>
          <th>Shift</th>
          <th>Skor</th>
          <th>Status</th>
          <th>Catatan</th>
        </tr>
        ${rows.length === 0
          ? '<tr><td colspan="10" align="center">Tidak ada data laporan pada filter ini.</td></tr>'
          : rows.map((r, i) => {
              const meta = parseNotesMetadata(r.notes);
              const jenis = isNurseRequestRecord(r)
                ? getNurseRequestTypeFromString((r.notes || '') + ' ' + (r.shift || '')).label
                : isRepairRecord(r)
                  ? 'Perbaikan Fasilitas'
                  : 'Cek Kesiapan Kamar';
              const statusStr = isRepairRecord(r)
                ? (r.final_status === 'siap' ? 'SUDAH DIPERBAIKI' : 'PERLU PERBAIKAN')
                : isInspectionOfficiallyApproved(r)
                  ? 'SIAP PAKAI (APPROVED)'
                  : 'MENUNGGU APPROVE';
              const cleanNote = meta.cleanNotes
                .replace(REPAIR_RECORD_TAG, '')
                .replace(CHECKOUT_RECORD_TAG, '')
                .replace(NURSE_REQ_TAG, '')
                .replace(/\[REQ_TYPE:\s*[a-z]+\]/gi, '')
                .trim();
              return `
                <tr>
                  <td align="center">${i + 1}</td>
                  <td>${r.created_at ? new Date(r.created_at).toLocaleString('id-ID') : '-'}</td>
                  <td>${escapeHtml(r.unit_name)}</td>
                  <td>${escapeHtml(jenis)}</td>
                  <td>${escapeHtml(meta.executor || r.inspector_name)}</td>
                  <td>${escapeHtml(r.inspector_name)}</td>
                  <td>${escapeHtml(r.shift || '-')}</td>
                  <td align="center">${r.readiness_score ?? 0}%</td>
                  <td><b>${statusStr}</b></td>
                  <td>${escapeHtml(cleanNote || '-')}</td>
                </tr>
              `;
            }).join('')}
      </table>
    `;
  }

  html += '</body></html>';

  const blob = new Blob(['\uFEFF' + html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `Rekap_Kesiapan_Kamar_${fileSuffix}.xls`;
  a.click();
}

function exportPdf() {
  if (!isManagerRole()) return alert('Hanya Manajemen yang dapat mengunduh rekap PDF.');
  const { rows, label, fileSuffix } = getFilteredExportData();
  const incRoomUsage = document.getElementById('exp-opt-room-usage')?.checked ?? true;
  const incDiscipline = document.getElementById('exp-opt-discipline')?.checked ?? true;
  const incRecapTable = document.getElementById('exp-opt-recap-table')?.checked ?? true;
  const includePhotos = document.getElementById('export-pdf-include-photos')?.checked ?? false;

  if (!incRoomUsage && !incDiscipline && !incRecapTable) {
    return alert('Centang minimal satu pilihan data yang akan diekspor.');
  }

  const btn = document.getElementById('btn-export-pdf');
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span>Menyiapkan PDF...</span>'; }

  let bodySections = `
    <div style="border-bottom:2px solid #0d9488;padding-bottom:10px;margin-bottom:14px;">
      <div style="font-size:10px;font-weight:800;color:#0d9488;text-transform:uppercase;">RS Khusus Bedah SS Medika</div>
      <div style="font-size:16px;font-weight:800;color:#0f172a;margin-top:2px;">REKAPITULASI LAPORAN KESIAPAN KAMAR</div>
      <div style="font-size:11px;color:#475569;margin-top:2px;">Periode: <strong>${escapeHtml(label)}</strong> • Total Data: <strong>${rows.length} Laporan</strong></div>
    </div>
  `;

  if (incRoomUsage) {
    const usageSummary = getRoomUsageByPeriodSummary();
    bodySections += `
      <div style="margin-bottom:16px;">
        <div style="font-size:12px;font-weight:800;color:#0f766e;margin-bottom:6px;">1. Rekap Jumlah Kamar Dipakai & Kosong</div>
        <table style="width:100%;border-collapse:collapse;font-size:10px;">
          <thead>
            <tr style="background:#0f766e;color:#fff;">
              <th style="padding:6px;border:1px solid #cbd5e1;text-align:left;">Kurun Waktu</th>
              <th style="padding:6px;border:1px solid #cbd5e1;text-align:center;">Total Kamar</th>
              <th style="padding:6px;border:1px solid #cbd5e1;text-align:center;">Kamar Dipakai</th>
              <th style="padding:6px;border:1px solid #cbd5e1;text-align:center;">Kamar Kosong / Siap</th>
              <th style="padding:6px;border:1px solid #cbd5e1;text-align:center;">Total Aktivitas</th>
            </tr>
          </thead>
          <tbody>
            ${usageSummary.map(u => `
              <tr>
                <td style="padding:6px;border:1px solid #cbd5e1;font-weight:700;">${escapeHtml(u.periode)}</td>
                <td style="padding:6px;border:1px solid #cbd5e1;text-align:center;">${unitsData.length}</td>
                <td style="padding:6px;border:1px solid #cbd5e1;text-align:center;color:#c2410c;font-weight:700;">${u.dipakai}</td>
                <td style="padding:6px;border:1px solid #cbd5e1;text-align:center;color:#047857;font-weight:700;">${u.kosong}</td>
                <td style="padding:6px;border:1px solid #cbd5e1;text-align:center;">${u.aktivitas}x</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  if (incDiscipline) {
    const staffStats = computeDisciplineStats(rows);
    bodySections += `
      <div style="margin-bottom:16px;">
        <div style="font-size:12px;font-weight:800;color:#3730a3;margin-bottom:6px;">2. Tabel Kedisiplinan Petugas Kebersihan & Teknisi</div>
        <table style="width:100%;border-collapse:collapse;font-size:10px;">
          <thead>
            <tr style="background:#3730a3;color:#fff;">
              <th style="padding:6px;border:1px solid #cbd5e1;">No</th>
              <th style="padding:6px;border:1px solid #cbd5e1;text-align:left;">Nama</th>
              <th style="padding:6px;border:1px solid #cbd5e1;">Bagian</th>
              <th style="padding:6px;border:1px solid #cbd5e1;">Total Tugas</th>
              <th style="padding:6px;border:1px solid #cbd5e1;">Tepat Standar</th>
              <th style="padding:6px;border:1px solid #cbd5e1;">Perbaikan Ulang</th>
              <th style="padding:6px;border:1px solid #cbd5e1;">Skor</th>
              <th style="padding:6px;border:1px solid #cbd5e1;">Predikat</th>
            </tr>
          </thead>
          <tbody>
            ${staffStats.length === 0
              ? '<tr><td colspan="8" style="padding:8px;text-align:center;border:1px solid #cbd5e1;">Tidak ada data kedisiplinan pada periode ini.</td></tr>'
              : staffStats.map((st, idx) => {
                  const predikat = st.score >= 85 ? 'Sangat Disiplin' : st.score >= 65 ? 'Cukup Baik' : 'Perlu Pembinaan';
                  return `
                    <tr>
                      <td style="padding:5px;border:1px solid #cbd5e1;text-align:center;">${idx + 1}</td>
                      <td style="padding:5px;border:1px solid #cbd5e1;font-weight:700;">${escapeHtml(st.name)}</td>
                      <td style="padding:5px;border:1px solid #cbd5e1;text-align:center;">${escapeHtml(st.role)}</td>
                      <td style="padding:5px;border:1px solid #cbd5e1;text-align:center;">${st.total}</td>
                      <td style="padding:5px;border:1px solid #cbd5e1;text-align:center;">${st.onTime}</td>
                      <td style="padding:5px;border:1px solid #cbd5e1;text-align:center;">${st.revisions}</td>
                      <td style="padding:5px;border:1px solid #cbd5e1;text-align:center;font-weight:800;">${st.score}%</td>
                      <td style="padding:5px;border:1px solid #cbd5e1;text-align:center;">${predikat}</td>
                    </tr>
                  `;
                }).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  if (incRecapTable) {
    bodySections += `
      <div style="margin-bottom:16px;">
        <div style="font-size:12px;font-weight:800;color:#0f172a;margin-bottom:6px;">3. Tabel Rekapitulasi Laporan Kesiapan Kamar</div>
        <table style="width:100%;border-collapse:collapse;font-size:9.5px;">
          <thead>
            <tr style="background:#0f172a;color:#fff;">
              <th style="padding:5px;border:1px solid #cbd5e1;">No</th>
              <th style="padding:5px;border:1px solid #cbd5e1;text-align:left;">Waktu</th>
              <th style="padding:5px;border:1px solid #cbd5e1;text-align:left;">Unit Kamar</th>
              <th style="padding:5px;border:1px solid #cbd5e1;text-align:left;">Pelaksana</th>
              <th style="padding:5px;border:1px solid #cbd5e1;text-align:left;">Perawat / Pelapor</th>
              <th style="padding:5px;border:1px solid #cbd5e1;">Skor</th>
              <th style="padding:5px;border:1px solid #cbd5e1;">Status</th>
            </tr>
          </thead>
          <tbody>
            ${rows.length === 0
              ? '<tr><td colspan="7" style="padding:8px;text-align:center;border:1px solid #cbd5e1;">Tidak ada data laporan pada filter ini.</td></tr>'
              : rows.map((r, i) => {
                  const meta = parseNotesMetadata(r.notes);
                  const statusStr = isRepairRecord(r)
                    ? (r.final_status === 'siap' ? 'SUDAH DIPERBAIKI' : 'PERLU PERBAIKAN')
                    : isInspectionOfficiallyApproved(r)
                      ? 'SIAP PAKAI'
                      : 'PROSES';
                  return `
                    <tr>
                      <td style="padding:5px;border:1px solid #cbd5e1;text-align:center;">${i + 1}</td>
                      <td style="padding:5px;border:1px solid #cbd5e1;">${r.created_at ? new Date(r.created_at).toLocaleString('id-ID', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-'}</td>
                      <td style="padding:5px;border:1px solid #cbd5e1;font-weight:700;">${escapeHtml(r.unit_name)}</td>
                      <td style="padding:5px;border:1px solid #cbd5e1;">${escapeHtml(meta.executor || r.inspector_name)}</td>
                      <td style="padding:5px;border:1px solid #cbd5e1;">${escapeHtml(r.inspector_name)}</td>
                      <td style="padding:5px;border:1px solid #cbd5e1;text-align:center;">${r.readiness_score ?? 0}%</td>
                      <td style="padding:5px;border:1px solid #cbd5e1;text-align:center;font-weight:700;">${statusStr}</td>
                    </tr>
                  `;
                }).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  if (includePhotos) {
    const withPhotos = rows.filter(r => r.photo_room_url || r.photo_toilet_url).slice(0, 20);
    if (withPhotos.length > 0) {
      bodySections += `<div style="margin-top:14px;"><div style="font-size:12px;font-weight:800;color:#0f172a;margin-bottom:6px;">4. Lampiran Foto Dokumentasi</div>`;
      withPhotos.forEach(r => {
        const waktuStr = r.created_at ? new Date(r.created_at).toLocaleString('id-ID') : '-';
        bodySections += `
          <div style="border:1px solid #cbd5e1;border-radius:8px;padding:8px;margin-bottom:8px;page-break-inside:avoid;">
            <div style="font-size:10px;font-weight:800;margin-bottom:4px;">${escapeHtml(r.unit_name)} • ${waktuStr}</div>
            <div style="display:flex;gap:8px;">
              ${r.photo_room_url ? `<img src="${r.photo_room_url}" style="width:48%;height:120px;object-fit:cover;border-radius:6px;" />` : ''}
              ${r.photo_toilet_url ? `<img src="${r.photo_toilet_url}" style="width:48%;height:120px;object-fit:cover;border-radius:6px;" />` : ''}
            </div>
          </div>
        `;
      });
      bodySections += `</div>`;
    }
  }

  const wrapper = document.createElement('div');
  wrapper.style.padding = '16px';
  wrapper.style.fontFamily = 'Arial, sans-serif';
  wrapper.style.color = '#0f172a';
  wrapper.innerHTML = bodySections;

  html2pdf().set({
    margin: 8,
    filename: `Rekap_Kesiapan_Kamar_${fileSuffix}.pdf`,
    image: { type: 'jpeg', quality: 0.96 },
    html2canvas: { scale: 2 },
    jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
  }).from(wrapper).save().then(() => {
    if (btn) { btn.disabled = false; btn.innerHTML = origHtml; lucide.createIcons(); }
  }).catch(() => {
    if (btn) { btn.disabled = false; btn.innerHTML = origHtml; lucide.createIcons(); }
  });
}

// ==================== MASTER DATA & PENGATURAN (KHUSUS MANAJEMEN) ====================
function renderMasterUnits() {
  const list = document.getElementById('master-unit-list');
  if (!list) return;
  list.innerHTML = unitsData.map(u => {
    const safeName = escapeHtml(u.unit_name || '');
    return `
      <div class="py-3 flex items-center justify-between gap-2">
        <div><p class="text-xs font-extrabold text-slate-900">${escapeHtml(u.unit_code)} - ${safeName}</p><p class="text-[11px] text-slate-500">${escapeHtml(u.floor || '-')} • ${escapeHtml(u.room_class || '-')}</p></div>
        <div class="flex items-center gap-1.5">
          <button type="button" onclick="openQrPrintModal('${escapeHtml(u.unit_code)}', '${safeName}')" class="px-2.5 py-1.5 bg-teal-50 text-teal-700 hover:bg-teal-100 rounded-lg text-[11px] font-extrabold flex items-center gap-1"><i data-lucide="qr-code" class="w-3.5 h-3.5"></i> QR</button>
          <button type="button" onclick="editUnit('${escapeHtml(u.id)}')" class="px-2.5 py-1.5 bg-amber-50 text-amber-700 hover:bg-amber-100 rounded-lg text-[11px] font-bold">Edit</button>
          <button type="button" onclick="deleteUnit('${escapeHtml(u.id)}')" class="px-2.5 py-1.5 bg-rose-50 text-rose-600 hover:bg-rose-100 rounded-lg text-[11px] font-bold">Hapus</button>
        </div>
      </div>`;
  }).join('');
  lucide.createIcons();
}

function editUnit(id) {
  if (!requireManagerAction('mengubah data kamar')) return;
  const u = unitsData.find(x => String(x.id) === String(id));
  if (!u) return;
  document.getElementById('edit-unit-id').value = u.id;
  document.getElementById('unit-code').value = u.unit_code;
  document.getElementById('unit-name').value = u.unit_name;
  document.getElementById('unit-floor').value = u.floor || '';
  const classEl = document.getElementById('unit-class');
  if (classEl) classEl.value = u.room_class || '';
  document.getElementById('btn-save-unit').textContent = 'Perbarui Unit';
}

async function deleteUnit(id) {
  if (!requireManagerAction('menghapus unit kamar')) return;
  if (!confirm('Hapus unit kamar ini?')) return;
  await db.from('master_units').delete().eq('id', id);
  await loadAllData();
}

document.getElementById('form-add-unit').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!requireManagerAction('menyimpan unit kamar')) return;
  const id = document.getElementById('edit-unit-id').value;
  const payload = { unit_code: document.getElementById('unit-code').value.trim(), unit_name: document.getElementById('unit-name').value.trim(), floor: document.getElementById('unit-floor').value.trim(), room_class: (document.getElementById('unit-class')?.value || '').trim() };
  if (id) await db.from('master_units').update(payload).eq('id', id);
  else await db.from('master_units').insert([payload]);
  e.target.reset(); document.getElementById('edit-unit-id').value = ''; document.getElementById('btn-save-unit').textContent = '+ Simpan Unit';
  await loadAllData();
});

function renderMasterItems() {
  const list = document.getElementById('master-item-list');
  if (!list) return;
  const visibleItems = itemsData.filter(i => {
    if (isSystemMetaCategory(i.category)) return false;
    if (activeMasterItemFilter === 'all') return true;
    return parseItemCategoryMeta(i.category).processType === activeMasterItemFilter;
  });

  if (visibleItems.length === 0) {
    list.innerHTML = '<div class="py-4 text-center text-xs text-slate-400">Belum ada item ceklis pada kategori filter ini.</div>';
    return;
  }

  list.innerHTML = visibleItems.map(i => {
    const meta = parseItemCategoryMeta(i.category);
    const procBadge = meta.processType === 'pulang'
      ? '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-orange-100 text-orange-800 border border-orange-200">Pasien Pulang</span>'
      : '<span class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-teal-100 text-teal-800 border border-teal-200">Rutin / Standar</span>';
    return `
      <div class="py-2.5 flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 flex-wrap">
            ${procBadge}
            <p class="text-xs font-extrabold text-slate-900">${escapeHtml(i.item_name)}</p>
          </div>
          <p class="text-[11px] text-slate-500 mt-0.5">Area: ${escapeHtml(meta.areaLabel)} • ${i.is_critical ? '<span class="text-rose-600 font-bold">Kritis</span>' : 'Standar'}</p>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button type="button" onclick="editMasterItem('${escapeHtml(i.id)}')" class="px-2.5 py-1 bg-amber-50 text-amber-700 hover:bg-amber-100 rounded-lg text-[11px] font-bold">Edit</button>
          <button type="button" onclick="deleteItem('${escapeHtml(i.id)}')" class="px-2.5 py-1 bg-rose-50 text-rose-600 hover:bg-rose-100 rounded-lg text-[11px] font-bold">Hapus</button>
        </div>
      </div>`;
  }).join('');
}

function editMasterItem(id) {
  if (!requireManagerAction('mengubah item checklist')) return;
  const item = itemsData.find(x => String(x.id) === String(id));
  if (!item) return;
  const meta = parseItemCategoryMeta(item.category);
  const editIdEl = document.getElementById('edit-item-id');
  const procEl = document.getElementById('item-process-type');
  if (editIdEl) editIdEl.value = item.id;
  if (procEl) procEl.value = meta.processType;
  document.getElementById('item-name').value = item.item_name;
  document.getElementById('item-category').value = meta.areaLabel;
  document.getElementById('item-critical').checked = !!item.is_critical;
  const btn = document.getElementById('btn-save-item');
  if (btn) btn.textContent = 'Perbarui Item';
  document.getElementById('item-name')?.focus();
}

async function deleteItem(id) {
  if (!requireManagerAction('menghapus item checklist')) return;
  await db.from('master_items').delete().eq('id', id);
  await loadAllData();
}

document.getElementById('form-add-item').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!requireManagerAction('menyimpan item checklist')) return;
  const editId = document.getElementById('edit-item-id')?.value || '';
  const processType = document.getElementById('item-process-type')?.value || 'rutin';
  const areaLabel = document.getElementById('item-category').value;
  const payload = {
    item_name: document.getElementById('item-name').value.trim(),
    category: encodeItemCategoryMeta(processType, areaLabel),
    is_critical: document.getElementById('item-critical').checked
  };
  if (editId) {
    await db.from('master_items').update(payload).eq('id', editId);
  } else {
    await db.from('master_items').insert([payload]);
  }
  e.target.reset();
  if (document.getElementById('edit-item-id')) document.getElementById('edit-item-id').value = '';
  const btn = document.getElementById('btn-save-item');
  if (btn) btn.textContent = '+ Tambah Item';
  await loadAllData();
});

// ==================== KELOLA KATEGORI KERUSAKAN & CEKLIS PERBAIKAN TEKNISI ====================
async function ensureDefaultRepairMasterInDb() {
  if (!navigator.onLine || !isManagerRole()) return;
  try {
    const hasDamageCat = itemsData.some(i => i.category === DAMAGE_CATEGORY_KEY);
    const hasFixChk = itemsData.some(i => i.category === FIX_CHECKLIST_KEY);
    const toInsert = [];
    if (!hasDamageCat) {
      DEFAULT_DAMAGE_CATEGORIES.forEach(name => toInsert.push({ item_name: name, category: DAMAGE_CATEGORY_KEY, is_critical: false }));
    }
    if (!hasFixChk) {
      DEFAULT_FIX_CHECKLIST_ITEMS.forEach(name => toInsert.push({ item_name: name, category: FIX_CHECKLIST_KEY, is_critical: true }));
    }
    if (toInsert.length > 0) {
      const { data, error } = await db.from('master_items').insert(toInsert).select();
      if (!error && Array.isArray(data) && data.length > 0) {
        itemsData = itemsData.concat(data);
      }
    }
  } catch (e) {}
}

function populateRepairCategoryDropdowns() {
  const cats = getDamageCategoryList();
  const optionsHtml = cats.length > 0
    ? cats.map(c => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`).join('')
    : DEFAULT_DAMAGE_CATEGORIES.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');

  ['repair-category', 'nurse-tech-category'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    const prev = el.value;
    el.innerHTML = optionsHtml;
    if (prev && Array.from(el.options).some(o => o.value === prev)) el.value = prev;
  });
}

function renderMasterDamageCategories() {
  const list = document.getElementById('master-damage-cat-list');
  if (!list) return;
  const cats = getDamageCategoryList();
  if (cats.length === 0) {
    list.innerHTML = '<div class="py-3 text-center text-xs text-slate-400">Belum ada kategori kerusakan.</div>';
    return;
  }
  list.innerHTML = cats.map(c => `
    <div class="py-2 flex items-center justify-between gap-2">
      <p class="text-xs font-extrabold text-slate-900">${escapeHtml(c.name)}</p>
      <div class="flex items-center gap-1.5 shrink-0">
        <button type="button" onclick="editDamageCategory('${escapeHtml(c.id)}')" class="px-2.5 py-1 bg-amber-50 text-amber-700 hover:bg-amber-100 rounded-lg text-[11px] font-bold">Edit</button>
        <button type="button" onclick="deleteDamageCategory('${escapeHtml(c.id)}')" class="px-2.5 py-1 bg-rose-50 text-rose-600 hover:bg-rose-100 rounded-lg text-[11px] font-bold">Hapus</button>
      </div>
    </div>`).join('');
}

function editDamageCategory(id) {
  if (!requireManagerAction('mengubah kategori kerusakan')) return;
  const item = itemsData.find(x => String(x.id) === String(id));
  if (!item) return;
  const editIdEl = document.getElementById('edit-damage-cat-id');
  const nameEl = document.getElementById('damage-cat-name');
  const btnEl = document.getElementById('btn-save-damage-cat');
  if (editIdEl) editIdEl.value = item.id;
  if (nameEl) { nameEl.value = item.item_name; nameEl.focus(); }
  if (btnEl) btnEl.textContent = 'Perbarui Kategori';
}

async function deleteDamageCategory(id) {
  if (!requireManagerAction('menghapus kategori kerusakan')) return;
  await db.from('master_items').delete().eq('id', id);
  await loadAllData();
}

document.getElementById('form-add-damage-cat')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!requireManagerAction('menyimpan kategori kerusakan')) return;
  const editId = document.getElementById('edit-damage-cat-id')?.value || '';
  const name = (document.getElementById('damage-cat-name')?.value || '').trim();
  if (!name) return;
  const payload = { item_name: name, category: DAMAGE_CATEGORY_KEY, is_critical: false };
  if (editId) await db.from('master_items').update(payload).eq('id', editId);
  else await db.from('master_items').insert([payload]);
  e.target.reset();
  const editIdEl2 = document.getElementById('edit-damage-cat-id');
  const btnEl2 = document.getElementById('btn-save-damage-cat');
  if (editIdEl2) editIdEl2.value = '';
  if (btnEl2) btnEl2.textContent = '+ Tambah Kategori';
  await loadAllData();
});

function renderMasterFixChecklist() {
  const list = document.getElementById('master-fix-cat-list');
  if (!list) return;
  const items = getFixChecklistList();
  if (items.length === 0) {
    list.innerHTML = '<div class="py-3 text-center text-xs text-slate-400">Belum ada item ceklis hasil perbaikan.</div>';
    return;
  }
  list.innerHTML = items.map(it => `
    <div class="py-2 flex items-center justify-between gap-2">
      <p class="text-xs font-extrabold text-slate-900">${escapeHtml(it.name)}</p>
      <div class="flex items-center gap-1.5 shrink-0">
        <button type="button" onclick="editFixChecklistItem('${escapeHtml(it.id)}')" class="px-2.5 py-1 bg-amber-50 text-amber-700 hover:bg-amber-100 rounded-lg text-[11px] font-bold">Edit</button>
        <button type="button" onclick="deleteFixChecklistItem('${escapeHtml(it.id)}')" class="px-2.5 py-1 bg-rose-50 text-rose-600 hover:bg-rose-100 rounded-lg text-[11px] font-bold">Hapus</button>
      </div>
    </div>`).join('');
}

function editFixChecklistItem(id) {
  if (!requireManagerAction('mengubah item ceklis perbaikan')) return;
  const item = itemsData.find(x => String(x.id) === String(id));
  if (!item) return;
  const editIdEl = document.getElementById('edit-fix-cat-id');
  const nameEl = document.getElementById('fix-cat-name');
  const btnEl = document.getElementById('btn-save-fix-cat');
  if (editIdEl) editIdEl.value = item.id;
  if (nameEl) { nameEl.value = item.item_name; nameEl.focus(); }
  if (btnEl) btnEl.textContent = 'Perbarui Ceklis';
}

async function deleteFixChecklistItem(id) {
  if (!requireManagerAction('menghapus item ceklis perbaikan')) return;
  await db.from('master_items').delete().eq('id', id);
  await loadAllData();
}

document.getElementById('form-add-fix-cat')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!requireManagerAction('menyimpan item ceklis perbaikan')) return;
  const editId = document.getElementById('edit-fix-cat-id')?.value || '';
  const name = (document.getElementById('fix-cat-name')?.value || '').trim();
  if (!name) return;
  const payload = { item_name: name, category: FIX_CHECKLIST_KEY, is_critical: true };
  if (editId) await db.from('master_items').update(payload).eq('id', editId);
  else await db.from('master_items').insert([payload]);
  e.target.reset();
  const editIdEl2 = document.getElementById('edit-fix-cat-id');
  const btnEl2 = document.getElementById('btn-save-fix-cat');
  if (editIdEl2) editIdEl2.value = '';
  if (btnEl2) btnEl2.textContent = '+ Tambah Item Ceklis';
  await loadAllData();
});

function renderMasterUsers() {
  ensureAccountRoleOptions();
  const list = document.getElementById('master-user-list');
  if (!list) return;
  list.innerHTML = usersData.map(usr => `
    <div class="py-2.5 flex items-center justify-between gap-2">
      <div><p class="text-xs font-extrabold text-slate-900">${escapeHtml(usr.full_name)}</p><p class="text-[11px] text-slate-500">Username: <strong>${escapeHtml(usr.username)}</strong> • Role: <span class="uppercase font-bold text-teal-700">${escapeHtml(roleLabel(usr.role))}</span></p></div>
      <div class="flex items-center gap-1.5">
        <button type="button" onclick="editUserAccount('${escapeHtml(usr.id)}')" class="px-2.5 py-1 bg-amber-50 text-amber-700 hover:bg-amber-100 rounded-lg text-[11px] font-bold">Edit</button>
        ${usr.username !== 'admin' ? `<button type="button" onclick="deleteUser('${escapeHtml(usr.id)}', '${escapeHtml(usr.full_name)}')" class="px-2.5 py-1 bg-rose-50 text-rose-600 hover:bg-rose-100 rounded-lg text-[11px] font-bold">Hapus</button>` : '<span class="text-[10px] font-bold text-slate-400">Utama</span>'}
      </div>
    </div>`).join('');
}

function editUserAccount(id) {
  if (!requireManagerAction('mengubah akun pengguna')) return;
  ensureAccountRoleOptions();
  const usr = usersData.find(x => String(x.id) === String(id));
  if (!usr) return;
  document.getElementById('edit-user-id').value = usr.id;
  document.getElementById('new-user-fullname').value = usr.full_name;
  document.getElementById('new-user-username').value = usr.username;
  document.getElementById('new-user-password').value = '';
  document.getElementById('new-user-password').placeholder = 'Kosongkan jika tidak ubah password';
  document.getElementById('new-user-role').value = usr.role;
  document.getElementById('btn-save-user').textContent = 'Perbarui Akun';
}

async function deleteUser(id, name) {
  if (!requireManagerAction('menghapus akun pengguna')) return;
  if (!confirm(`Nonaktifkan akun "${name}"?`)) return;
  await db.from('app_users').update({ is_active: false }).eq('id', id);
  await loadAllData();
}

document.getElementById('form-add-user').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!requireManagerAction('menyimpan akun pengguna')) return;
  const editId = document.getElementById('edit-user-id').value;
  const fullName = document.getElementById('new-user-fullname').value.trim().slice(0, 80);
  const username = document.getElementById('new-user-username').value.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40);
  const password = document.getElementById('new-user-password').value.trim().slice(0, 64);
  const role = document.getElementById('new-user-role').value;
  if (!username || !fullName) return alert('Nama lengkap dan username wajib diisi.');
  if (!editId && password.length < 6) return alert('Password akun baru minimal 6 karakter demi keamanan.');

  const btn = document.getElementById('btn-save-user');
  btn.disabled = true; btn.textContent = 'Menyimpan...';

  try {
    if (editId) {
      const targetUser = usersData.find(u => String(u.id) === String(editId));
      const { error } = await db.from('app_users').update({ full_name: fullName, username, role }).eq('id', editId);
      if (error) throw new Error(error.message);
      if (password && targetUser?.auth_user_id) {
        const { error: fnErr } = await db.functions.invoke('admin-manage-user', {
          body: { action: 'update_password', auth_user_id: targetUser.auth_user_id, password }
        });
        if (fnErr) alert('Profil diperbarui. Untuk mengganti password akun lain, pastikan Edge Function admin-manage-user sudah aktif.');
      }
    } else {
      const email = username.includes('@') ? username : `${username}${AUTH_EMAIL_DOMAIN}`;
      const tempClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false }
      });
      const { data: signUpData, error: signUpErr } = await tempClient.auth.signUp({ email, password });
      if (signUpErr || !signUpData?.user) throw new Error(signUpErr?.message || 'Gagal mendaftarkan kredensial akun.');

      const { error: profErr } = await db.from('app_users').insert([{
        auth_user_id: signUpData.user.id,
        full_name: fullName,
        username,
        role,
        is_active: true
      }]);
      if (profErr) throw new Error(profErr.message);
    }
    e.target.reset();
    document.getElementById('edit-user-id').value = '';
    document.getElementById('new-user-password').placeholder = 'Password (min 6 karakter)';
    await loadAllData();
  } catch (err) {
    alert('Gagal menyimpan akun: ' + err.message);
  } finally {
    btn.disabled = false; btn.textContent = '+ Simpan Akun';
  }
});

// ==================== QR SCANNER & PRINT ====================
function openQrScanner() {
  if (isDapurOrSecurityRole()) return;
  openModalWithHistory('modal-qr-scanner');
  qrScannerInstance = new Html5Qrcode('qr-reader');
  qrScannerInstance.start({ facingMode: 'environment' }, { fps: 10, qrbox: { width: 220, height: 220 } }, (decodedText) => {
    closeQrScanner();
    const matched = unitsData.find(u => decodedText.includes(u.unit_code) || decodedText === u.id);
    if (matched) quickInspect(matched.id);
    else alert('QR Code tidak dikenali dalam Master Unit: ' + decodedText);
  }).catch(() => {});
}

function closeQrScanner() {
  if (qrScannerInstance) { qrScannerInstance.stop().then(() => { qrScannerInstance.clear(); qrScannerInstance = null; }).catch(() => {}); }
  closeActiveModal('modal-qr-scanner');
}

function openQrPrintModal(code, name) {
  if (isDapurOrSecurityRole()) return;
  activeQrMeta = { code, name };
  const titleEl = document.getElementById('qr-print-title');
  if (titleEl) titleEl.textContent = name;
  const codeEl = document.getElementById('qr-print-code');
  if (codeEl) codeEl.textContent = `Kode Unit: ${code}`;
  const box = document.getElementById('qr-code-box');
  if (box) {
    box.innerHTML = '';
    if (typeof QRCode !== 'undefined') {
      new QRCode(box, { text: `${window.location.origin}${window.location.pathname}?unit=${code}`, width: 170, height: 170, colorDark: '#0f172a', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.H });
    }
  }
  openModalWithHistory('modal-qr-print');
}

function downloadQrImage() {
  const canvas = document.querySelector('#qr-code-box canvas');
  if (!canvas) return alert('QR belum tersedia.');
  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/png');
  a.download = `QR_${String(activeQrMeta?.code || 'unit').replace(/[^a-zA-Z0-9_-]/g, '_')}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function printQrSticker() {
  const area = document.getElementById('qr-printable-area');
  if (!area) return downloadQrImage();
  const win = window.open('', '_blank');
  win.document.write(`<html><head><title>Cetak QR ${escapeHtml(activeQrMeta.code)}</title><script src="https://cdn.tailwindcss.com"><\/script></head><body class="flex items-center justify-center min-h-screen">${area}<script>setTimeout(()=>{window.print();window.close();},400);<\/script></body></html>`);
  win.document.close();
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js?v=' + APP_VERSION).then((reg) => {
      reg.update();
      ensurePushSubscription(false);
    }).catch(() => {});
  });
}

// ==================== KOMPATIBILITAS TOMBOL FORM PETUGAS (V9.5) ====================
function clearSinglePhoto(type) {
  watermarkedPhotos[type] = null;
  updatePhotoBoxUI(type, null);
}

function handleInspectUnitChange() {
  const unitId = document.getElementById('inspect-unit')?.value;
  if (!unitId) return;
  const latest = getLatestInspectionForUnit(unitId, '');
  watermarkedPhotos.room = latest?.photo_room_url || null;
  watermarkedPhotos.toilet = latest?.photo_toilet_url || null;
  updatePhotoBoxUI('room', watermarkedPhotos.room);
  updatePhotoBoxUI('toilet', watermarkedPhotos.toilet);
  renderInspectChecklistOnly();
}

function togglePrefillChecklistDetail() {
  document.getElementById('prefill-checklist-summary-box')?.classList.toggle('hidden');
}

async function confirmRoomCleanedToNurse() {
  const chks = Array.from(document.querySelectorAll('.inspect-chk'));
  const missingCritical = chks.filter(c => c.dataset.critical === 'true' && !c.checked);
  if (missingCritical.length > 0) {
    return alert(`Masih ada ${missingCritical.length} item wajib yang belum dicentang (${missingCritical[0].dataset.name}). Silakan lengkapi ceklis kebersihan terlebih dahulu.`);
  }
  await processInspectionSubmit(false);
}

async function saveAndSendWhatsApp() {
  await processInspectionSubmit(true);
}

// ==================== PENCATATAN JADWAL MAKAN (DAPUR) ====================
async function saveDapurSchedule(unitId) {
  if (!isDapurRole() && !isManagerRole()) return;
  const inp = document.getElementById('dapur-jam-' + unitId);
  const val = inp ? inp.value.trim() : '';
  if (!val) return alert('Pilih jam masuk pasien terlebih dahulu.');

  const dt = new Date(val);
  const jamMakan = new Date(dt.getTime() + 60 * 60 * 1000);
  const hh = String(jamMakan.getHours()).padStart(2, '0');
  const mm = String(jamMakan.getMinutes()).padStart(2, '0');
  const jadwalStr = `Jadwal Saji Makan: Pukul ${hh}:${mm} WIB (1 jam setelah masuk)`;

  const { error } = await db.from('master_units').update({
    pasien_masuk_jam: dt.toISOString(),
    dapur_jadwal_saji: jadwalStr,
    is_occupied: true
  }).eq('id', unitId);

  if (error) return alert('Gagal menyimpan jadwal dapur: ' + error.message);
  const u = unitsData.find(x => String(x.id) === String(unitId));
  if (u) {
    u.pasien_masuk_jam = dt.toISOString();
    u.dapur_jadwal_saji = jadwalStr;
    u.is_occupied = true;
  }
  playNotificationChime(true);
  speakIndonesianAlert(`Jadwal makan ${u ? u.unit_name : 'kamar'} dicatat pukul ${hh} lewat ${mm}.`);
  renderDapurAndSecurityBoards();
}

async function markDapurMealServed(unitId) {
  if (!isDapurRole() && !isManagerRole()) return;
  const u = unitsData.find(x => String(x.id) === String(unitId));
  if (!u) return;
  const nowStr = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  const dapurStaff = currentUser?.full_name || 'Petugas Dapur';
  const statusStr = `Makanan Sudah Disajikan (${nowStr} WIB • ${dapurStaff})`;

  const { error } = await db.from('master_units').update({
    dapur_jadwal_saji: statusStr
  }).eq('id', unitId);

  if (error) return alert('Gagal memperbarui status penyajian: ' + error.message);
  u.dapur_jadwal_saji = statusStr;
  playNotificationChime(false);
  renderDapurAndSecurityBoards();
}

function getDapurFoodScheduleInfo(u) {
  if (u.dapur_jadwal_saji && String(u.dapur_jadwal_saji).includes('Sudah Disajikan')) {
    return {
      text: u.dapur_jadwal_saji,
      isDue: false,
      isServed: true
    };
  }
  if (!u.pasien_masuk_jam) {
    return {
      text: u.dapur_jadwal_saji || 'Belum dicatat jam masuk pasien',
      isDue: false,
      isServed: false
    };
  }
  const masuk = new Date(u.pasien_masuk_jam);
  if (isNaN(masuk.getTime())) {
    return { text: u.dapur_jadwal_saji || '-', isDue: false, isServed: false };
  }
  const saji = new Date(masuk.getTime() + 60 * 60 * 1000);
  const hh = String(saji.getHours()).padStart(2, '0');
  const mm = String(saji.getMinutes()).padStart(2, '0');
  const diffMin = Math.round((saji.getTime() - Date.now()) / 60000);
  if (diffMin <= 0) {
    return {
      text: `Waktunya Saji Makan! (Jadwal ${hh}:${mm} WIB)`,
      isDue: true,
      isServed: false
    };
  }
  return {
    text: `Jadwal Saji Makan: ${hh}:${mm} WIB (${diffMin} menit lagi)`,
    isDue: diffMin <= 15,
    isServed: false
  };
}

// ==================== BOARD KHUSUS ROLE DAPUR & SECURITY ====================
function renderDapurAndSecurityBoards() {
  const dashSection = document.getElementById('tab-dashboard');
  if (!dashSection) return;

  let dapurBoard = document.getElementById('role-dapur-board');
  let secBoard = document.getElementById('role-security-board');

  if (!dapurBoard) {
    dapurBoard = document.createElement('div');
    dapurBoard.id = 'role-dapur-board';
    dapurBoard.className = 'hidden space-y-3 mb-4';
    dashSection.insertBefore(dapurBoard, dashSection.firstChild);
  }
  if (!secBoard) {
    secBoard = document.createElement('div');
    secBoard.id = 'role-security-board';
    secBoard.className = 'hidden space-y-3 mb-4';
    dashSection.insertBefore(secBoard, dashSection.firstChild);
  }

  const isDapur = isDapurRole();
  const isSec = isSecurityRole();

  dapurBoard.classList.toggle('hidden', !isDapur);
  secBoard.classList.toggle('hidden', !isSec);

  if (isDapur) {
    const occupied = unitsData.filter(u => isRoomOccupiedForDapurSecurity(u));
    const dueCount = occupied.filter(u => getDapurFoodScheduleInfo(u).isDue).length;

    dapurBoard.innerHTML = `
      <div class="glass-card rounded-3xl p-4 sm:p-5 border border-amber-200 bg-amber-50/40 space-y-3">
        <div class="flex items-start justify-between gap-2">
          <div>
            <span class="text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-amber-600 text-white">Unit Dapur &amp; Gizi</span>
            <h2 class="text-sm sm:text-base font-extrabold text-slate-900 mt-1">Jadwal Makan Kamar Terisi</h2>
            <p class="text-[11px] text-slate-600">Catat jam pasien masuk untuk pengingat otomatis penyajian makanan 1 jam kemudian.</p>
          </div>
          <div class="text-right shrink-0">
            <span class="text-xs font-extrabold px-2.5 py-1 rounded-xl bg-amber-100 text-amber-900 block">${occupied.length} Terisi</span>
            ${dueCount > 0 ? `<span class="text-[10px] font-extrabold text-rose-700 mt-1 block animate-pulse">${dueCount} Waktunya Saji!</span>` : ''}
          </div>
        </div>

        ${occupied.length === 0 ? `
          <div class="bg-white rounded-2xl p-6 text-center border border-slate-200 text-xs text-slate-400">
            Saat ini belum ada kamar terisi pasien.
          </div>
        ` : `
          <div class="space-y-2.5">
            ${occupied.map(u => {
              const masukVal = toLocalDateTimeInputValue(u.pasien_masuk_jam);
              const masukDisplay = u.pasien_masuk_jam
                ? new Date(u.pasien_masuk_jam).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) + ' WIB'
                : 'Belum dicatat';
              const sched = getDapurFoodScheduleInfo(u);
              return `
                <div class="bg-white rounded-2xl p-3.5 border ${sched.isDue ? 'border-rose-400 bg-rose-50/30' : sched.isServed ? 'border-emerald-200' : 'border-amber-200'} space-y-2.5 shadow-sm">
                  <div class="flex items-start justify-between gap-2">
                    <div>
                      <span class="text-[10px] font-extrabold text-slate-400">${escapeHtml(u.unit_code)} • ${escapeHtml(u.floor || '-')} • ${escapeHtml(u.room_class || 'Reguler')}</span>
                      <h3 class="text-sm font-extrabold text-slate-900">${escapeHtml(u.unit_name)}</h3>
                      <p class="text-[11px] font-bold text-slate-600 mt-0.5">Jam Masuk Pasien: <strong>${masukDisplay}</strong></p>
                      <p class="text-[11px] font-extrabold ${sched.isDue ? 'text-rose-700' : sched.isServed ? 'text-emerald-700' : 'text-amber-800'} mt-0.5">${escapeHtml(sched.text)}</p>
                    </div>
                    <span class="shrink-0 text-[9.5px] font-extrabold px-2.5 py-1 rounded-full ${sched.isServed ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}">
                      ${sched.isServed ? 'SUDAH DISAJIKAN' : 'TERISI PASIEN'}
                    </span>
                  </div>

                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 border-t border-slate-100">
                    <div class="flex items-center gap-1.5">
                      <input type="datetime-local" id="dapur-jam-${escapeHtml(u.id)}" value="${masukVal}" class="w-full px-2.5 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-800 outline-none focus:border-amber-500" />
                      <button type="button" onclick="saveDapurSchedule('${escapeHtml(u.id)}')" class="shrink-0 px-3 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-[11px] font-extrabold shadow-sm">
                        Simpan Jam
                      </button>
                    </div>
                    <button type="button" onclick="markDapurMealServed('${escapeHtml(u.id)}')" class="w-full py-2 px-3 ${sched.isServed ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'} rounded-xl text-[11px] font-extrabold flex items-center justify-center gap-1.5 transition">
                      <i data-lucide="check-circle-2" class="w-3.5 h-3.5"></i> ${sched.isServed ? 'Tandai Ulang Sudah Disajikan' : 'Tandai Makanan Sudah Disajikan'}
                    </button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>
    `;
  }

  if (isSec) {
    const occupiedCount = unitsData.filter(u => isRoomOccupiedForDapurSecurity(u)).length;
    const emptyCount = Math.max(0, unitsData.length - occupiedCount);

    secBoard.innerHTML = `
      <div class="glass-card rounded-3xl p-4 sm:p-5 border border-slate-300 bg-slate-50/70 space-y-3">
        <div class="flex items-start justify-between gap-2">
          <div>
            <span class="text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-slate-800 text-white">Pos Security • Read Only</span>
            <h2 class="text-sm sm:text-base font-extrabold text-slate-900 mt-1">Pantauan Status Keterisian Kamar</h2>
            <p class="text-[11px] text-slate-600">Informasi kamar terisi pasien dan kamar kosong untuk koordinasi tamu &amp; keamanan.</p>
          </div>
        </div>

        <div class="grid grid-cols-3 gap-2">
          <div class="bg-white rounded-2xl p-3 border border-slate-200 text-center">
            <span class="text-[10px] font-bold text-slate-400 block">TOTAL KAMAR</span>
            <span class="text-lg font-extrabold text-slate-900">${unitsData.length}</span>
          </div>
          <div class="bg-orange-50 rounded-2xl p-3 border border-orange-200 text-center">
            <span class="text-[10px] font-bold text-orange-700 block">TERISI PASIEN</span>
            <span class="text-lg font-extrabold text-orange-800">${occupiedCount}</span>
          </div>
          <div class="bg-emerald-50 rounded-2xl p-3 border border-emerald-200 text-center">
            <span class="text-[10px] font-bold text-emerald-700 block">KOSONG</span>
            <span class="text-lg font-extrabold text-emerald-800">${emptyCount}</span>
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          ${unitsData.map(u => {
            const occupied = isRoomOccupiedForDapurSecurity(u);
            return `
              <div class="bg-white rounded-2xl p-3.5 border-l-4 ${occupied ? 'border-orange-500' : 'border-emerald-500'} shadow-sm flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <span class="text-[10px] font-extrabold text-slate-400 block">${escapeHtml(u.unit_code)} • ${escapeHtml(u.floor || '-')}</span>
                  <h3 class="text-sm font-extrabold text-slate-900 truncate">${escapeHtml(u.unit_name)}</h3>
                  <span class="text-[10.5px] font-semibold text-slate-500">${escapeHtml(u.room_class || 'Reguler')}</span>
                </div>
                <span class="shrink-0 text-[10px] font-extrabold px-2.5 py-1 rounded-full ${occupied ? 'bg-orange-100 text-orange-800 border border-orange-200' : 'bg-emerald-100 text-emerald-800 border border-emerald-200'}">
                  ${occupied ? 'TERISI PASIEN' : 'KOSONG'}
                </span>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }
}
