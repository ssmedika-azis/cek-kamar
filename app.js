/**
 * Sistem Cek Kesiapan Kamar - RS Khusus Bedah SS Medika
 * Autentikasi: Supabase Auth (username@ssmedika.local via signInWithPassword) + Profil public.app_users
 * Keamanan: Zero hardcoded credentials, RLS terkunci pada app_users, & Server-Side RPC (auth.uid())
 */

// ============================================================================
// 1. KONFIGURASI SUPABASE (URL & ANON KEY SAJA — TANPA PASSWORD / SERVICE ROLE)
// ============================================================================
const DEFAULT_SUPABASE_URL = "";
const DEFAULT_SUPABASE_ANON_KEY = "";
const INTERNAL_AUTH_DOMAIN = "ssmedika.local";

const STORAGE_KEYS = {
  SB_URL: "ssmedika_sb_url",
  SB_KEY: "ssmedika_sb_key",
  SHIFT_NAME: "ssmedika_shift_name",
  TTS_ENABLED: "ssmedika_tts_enabled"
};

// State Aplikasi
let supabaseClient = null;
let currentUser = null;
let roomsData = [];
let auditLogsData = [];
let usersData = [];
let appSettings = {
  require_nurse_approval: true,
  require_mgmt_approval: false
};
let selectedStatusFilter = "ALL";
let selectedFloorFilter = "ALL";
let searchQuery = "";
let auditSearchQuery = "";
let ttsEnabled = localStorage.getItem(STORAGE_KEYS.TTS_ENABLED) !== "false";
let realtimeChannel = null;
let statusChartInstance = null;
let roleChartInstance = null;

// ============================================================================
// 2. UTILITAS KEAMANAN (XSS SANITIZATION) & FORMATTER
// ============================================================================
function escapeHTML(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatDateTime(isoString) {
  if (!isoString) return "-";
  try {
    const d = new Date(isoString);
    return d.toLocaleString("id-ID", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return isoString;
  }
}

function toInternalAuthEmail(usernameInput) {
  const clean = String(usernameInput || "").trim().toLowerCase();
  if (!clean) return "";
  return clean.includes("@") ? clean : `${clean}@${INTERNAL_AUTH_DOMAIN}`;
}

function showToast(message, type = "info") {
  const container = document.getElementById("toast-container");
  if (!container) return;

  const colors = {
    success: "bg-emerald-800 text-white border-emerald-600",
    error: "bg-rose-800 text-white border-rose-600",
    warning: "bg-amber-800 text-white border-amber-600",
    info: "bg-slate-800 text-white border-slate-600"
  };

  const toast = document.createElement("div");
  toast.className = `pointer-events-auto px-4 py-3 rounded-xl shadow-lg border text-xs font-medium flex items-center justify-between gap-3 transition-all duration-300 ${colors[type] || colors.info}`;
  toast.innerHTML = `<span>${escapeHTML(message)}</span>`;

  container.appendChild(toast);
  setTimeout(() => {
    toast.classList.add("opacity-0", "translate-y-2");
    setTimeout(() => toast.remove(), 300);
  }, 3800);
}

// ============================================================================
// 3. TEXT-TO-SPEECH (TTS) BAHASA INDONESIA
// ============================================================================
function updateTTSButtonUI() {
  const icon = document.getElementById("tts-icon");
  const label = document.getElementById("tts-label");
  if (icon) icon.textContent = ttsEnabled ? "🔊" : "🔇";
  if (label) label.textContent = ttsEnabled ? "Suara Aktif" : "Suara Mati";
}

function speakIndonesian(text) {
  if (!ttsEnabled || !("speechSynthesis" in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "id-ID";
    utterance.rate = 0.98;
    utterance.pitch = 1.0;

    const voices = window.speechSynthesis.getVoices();
    const idVoice = voices.find((v) => v.lang && v.lang.toLowerCase().includes("id"));
    if (idVoice) utterance.voice = idVoice;

    window.speechSynthesis.speak(utterance);
  } catch (err) {
    console.warn("TTS tidak tersedia:", err);
  }
}

// ============================================================================
// 4. INISIALISASI SUPABASE & SERVICE WORKER
// ============================================================================
function getSupabaseCredentials() {
  const url = (localStorage.getItem(STORAGE_KEYS.SB_URL) || DEFAULT_SUPABASE_URL || "").trim();
  const key = (localStorage.getItem(STORAGE_KEYS.SB_KEY) || DEFAULT_SUPABASE_ANON_KEY || "").trim();
  return { url, key };
}

function initSupabaseClient() {
  const { url, key } = getSupabaseCredentials();
  const statusLabel = document.getElementById("supabase-conn-label");

  if (!url || !key || !window.supabase) {
    supabaseClient = null;
    if (statusLabel) {
      statusLabel.innerHTML = `<span class="w-2 h-2 rounded-full bg-rose-500"></span> Database belum dikonfigurasi`;
    }
    return false;
  }

  try {
    supabaseClient = window.supabase.createClient(url, key);
    if (statusLabel) {
      statusLabel.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500"></span> Terhubung ke Supabase Auth`;
    }
    return true;
  } catch (err) {
    console.error("Gagal init Supabase:", err);
    if (statusLabel) {
      statusLabel.innerHTML = `<span class="w-2 h-2 rounded-full bg-rose-500"></span> URL/Key tidak valid`;
    }
    return false;
  }
}

async function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    try {
      await navigator.serviceWorker.register("./sw.js");
    } catch (err) {
      console.warn("Registrasi Service Worker dilewati:", err);
    }
  }
}

// ============================================================================
// 5. AUTENTIKASI SUPABASE AUTH (signInWithPassword) & VALIDASI PROFIL
// ============================================================================
async function fetchAuthenticatedStaffProfile(shiftName = null, logLoginEvent = false) {
  if (!supabaseClient) return null;

  const { data, error } = await supabaseClient.rpc("get_my_staff_profile", {
    p_shift: shiftName,
    p_log_login: logLoginEvent
  });

  if (error || !data || !data.success || !data.user) {
    return { error: (data && data.message) || (error && error.message) || "Profil petugas tidak ditemukan atau nonaktif." };
  }

  return { user: data.user };
}

async function restoreExistingSession() {
  if (!supabaseClient) return false;

  const { data: sessionRes } = await supabaseClient.auth.getSession();
  if (!sessionRes || !sessionRes.session) return false;

  const savedShift = localStorage.getItem(STORAGE_KEYS.SHIFT_NAME) || "Shift Pagi (07:00 - 14:00)";
  const profileRes = await fetchAuthenticatedStaffProfile(savedShift, false);

  if (!profileRes || profileRes.error) {
    await supabaseClient.auth.signOut();
    return false;
  }

  currentUser = {
    ...profileRes.user,
    shift_name: savedShift
  };
  enterAuthenticatedApp();
  return true;
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  const errorBox = document.getElementById("login-error");
  errorBox.classList.add("hidden");

  if (!supabaseClient) {
    errorBox.textContent = "Harap atur Supabase Project URL dan Anon Key terlebih dahulu.";
    errorBox.classList.remove("hidden");
    return;
  }

  const usernameRaw = document.getElementById("login-username").value.trim();
  const password = document.getElementById("login-password").value;
  const shift = document.getElementById("login-shift").value;
  const email = toInternalAuthEmail(usernameRaw);
  const btn = document.getElementById("btn-login");

  btn.disabled = true;
  btn.textContent = "Memverifikasi Akun...";

  try {
    // 1. Login langsung menggunakan akun yang sudah ada di Supabase Auth
    const { data: authData, error: authError } = await supabaseClient.auth.signInWithPassword({
      email,
      password
    });

    if (authError || !authData || !authData.user) {
      throw new Error("Username atau kata sandi salah.");
    }

    // 2. Ambil profil & role petugas dari public.app_users melalui RPC tervalidasi auth.uid()
    const profileRes = await fetchAuthenticatedStaffProfile(shift, true);
    if (!profileRes || profileRes.error) {
      await supabaseClient.auth.signOut();
      throw new Error(profileRes.error || "Akun tidak terdaftar atau dinonaktifkan.");
    }

    localStorage.setItem(STORAGE_KEYS.SHIFT_NAME, shift);
    currentUser = {
      ...profileRes.user,
      shift_name: shift
    };

    document.getElementById("login-password").value = "";
    enterAuthenticatedApp();
    showToast(`Selamat bertugas, ${currentUser.full_name}`, "success");
    speakIndonesian(`Selamat datang ${currentUser.full_name}, Anda masuk sebagai ${currentUser.role}.`);
  } catch (err) {
    errorBox.textContent = err.message || "Gagal masuk ke sistem.";
    errorBox.classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.textContent = "Masuk ke Sistem";
  }
}

async function handleLogout() {
  if (realtimeChannel && supabaseClient) {
    supabaseClient.removeChannel(realtimeChannel);
    realtimeChannel = null;
  }
  if (supabaseClient) {
    await supabaseClient.auth.signOut();
  }
  currentUser = null;
  localStorage.removeItem(STORAGE_KEYS.SHIFT_NAME);

  document.getElementById("app-section").classList.add("hidden");
  document.getElementById("login-section").classList.remove("hidden");
  showToast("Sesi Anda telah berakhir.", "info");
}

function enterAuthenticatedApp() {
  document.getElementById("login-section").classList.add("hidden");
  document.getElementById("app-section").classList.remove("hidden");

  document.getElementById("user-fullname").textContent = currentUser.full_name;
  document.getElementById("user-role-badge").textContent = currentUser.role;
  document.getElementById("user-shift-label").textContent = currentUser.shift_name || "";

  const adminTab = document.getElementById("nav-tab-admin");
  if (currentUser.role === "Manajemen") {
    adminTab.classList.remove("hidden");
  } else {
    adminTab.classList.add("hidden");
  }

  updateTTSButtonUI();
  loadAllData();
  setupRealtimeSubscription();
}

// ============================================================================
// 6. PENGAMBILAN DATA & REALTIME SUBSCRIPTION
// ============================================================================
async function loadAllData() {
  if (!supabaseClient) return;

  await Promise.all([
    fetchSettings(),
    fetchRooms(),
    fetchAuditLogs(),
    currentUser && currentUser.role === "Manajemen" ? fetchUsersList() : Promise.resolve()
  ]);

  renderKPISummary();
  populateFloorDropdown();
  renderRoomsGrid();
  renderAuditTable();
  renderAnalyticsSection();
}

async function fetchSettings() {
  const { data, error } = await supabaseClient.from("app_settings").select("*");
  if (!error && Array.isArray(data)) {
    data.forEach((item) => {
      appSettings[item.key] = Boolean(item.value);
    });
  }
  updateApprovalBannerAndSwitches();
}

async function fetchRooms() {
  const { data, error } = await supabaseClient
    .from("rooms")
    .select("*")
    .order("room_number", { ascending: true });

  if (error) {
    showToast("Gagal memuat daftar kamar: " + error.message, "error");
    return;
  }
  roomsData = data || [];
}

async function fetchAuditLogs() {
  const { data, error } = await supabaseClient
    .from("audit_logs")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(200);

  if (!error && data) {
    auditLogsData = data;
  }
}

async function fetchUsersList() {
  const { data, error } = await supabaseClient.rpc("admin_manage_users", {
    p_action: "LIST"
  });
  if (!error && data && data.success) {
    usersData = data.users || [];
    renderUsersTable();
  }
}

function setupRealtimeSubscription() {
  if (!supabaseClient) return;
  if (realtimeChannel) {
    supabaseClient.removeChannel(realtimeChannel);
  }

  const badge = document.getElementById("realtime-badge");

  realtimeChannel = supabaseClient
    .channel("ssmedika-room-sync")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "rooms" },
      (payload) => {
        const newRoom = payload.new;
        const oldRoom = payload.old;
        fetchRooms().then(() => {
          renderKPISummary();
          populateFloorDropdown();
          renderRoomsGrid();
          renderAnalyticsSection();
        });

        if (newRoom && oldRoom && newRoom.status !== oldRoom.status) {
          if (newRoom.status === "Siap") {
            speakIndonesian(`Perhatian, Kamar ${newRoom.room_number} ${newRoom.room_name} telah berstatus Siap digunakan.`);
            showToast(`Kamar ${newRoom.room_number} telah SIAP!`, "success");
          } else if (newRoom.status === "Kotor") {
            speakIndonesian(`Perhatian unit terkait, Kamar ${newRoom.room_number} memerlukan pembersihan dan pengecekan.`);
          } else if (newRoom.status === "Menunggu Approval") {
            speakIndonesian(`Kamar ${newRoom.room_number} selesai dicek dan menunggu approval.`);
          }
        }
      }
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "app_settings" },
      () => {
        fetchSettings().then(() => {
          fetchRooms().then(() => {
            renderKPISummary();
            renderRoomsGrid();
          });
        });
      }
    )
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "audit_logs" },
      () => {
        fetchAuditLogs().then(() => {
          renderAuditTable();
          renderAnalyticsSection();
        });
      }
    )
    .subscribe((status) => {
      if (!badge) return;
      if (status === "SUBSCRIBED") {
        badge.className = "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/20 text-emerald-200 border border-emerald-400/30";
        badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span> Live`;
      } else {
        badge.className = "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/20 text-amber-200 border border-amber-400/30";
        badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-amber-400"></span> Sinkronisasi`;
      }
    });
}

// ============================================================================
// 7. RENDER UI: KPI, APPROVAL BANNER, DAN KARTU KAMAR
// ============================================================================
function updateApprovalBannerAndSwitches() {
  const nurseReq = Boolean(appSettings.require_nurse_approval);
  const mgmtReq = Boolean(appSettings.require_mgmt_approval);

  const swNurse = document.getElementById("switch-nurse-approval");
  const swMgmt = document.getElementById("switch-mgmt-approval");
  if (swNurse) swNurse.checked = nurseReq;
  if (swMgmt) swMgmt.checked = mgmtReq;

  const summary = document.getElementById("policy-summary-text");
  if (summary) {
    const steps = ["4 Unit Operasional"];
    if (nurseReq) steps.push("Approval Perawat");
    if (mgmtReq) steps.push("Approval Manajemen");
    steps.push("Siap Pakai");
    summary.textContent = steps.join(" → ");
  }
}

function renderKPISummary() {
  const total = roomsData.length;
  const ready = roomsData.filter((r) => r.status === "Siap").length;
  const progress = roomsData.filter((r) => r.status === "Proses").length;
  const approval = roomsData.filter((r) => r.status === "Menunggu Approval").length;
  const dirty = roomsData.filter((r) => ["Kotor", "Terisi", "Maintenance"].includes(r.status)).length;

  document.getElementById("stat-total").textContent = total;
  document.getElementById("stat-ready").textContent = ready;
  document.getElementById("stat-progress").textContent = progress;
  document.getElementById("stat-approval").textContent = approval;
  document.getElementById("stat-dirty").textContent = dirty;
}

function populateFloorDropdown() {
  const select = document.getElementById("filter-floor");
  if (!select) return;
  const floors = [...new Set(roomsData.map((r) => r.unit_floor).filter(Boolean))];
  const currentVal = select.value;

  select.innerHTML = `<option value="ALL">Semua Lantai / Unit</option>` +
    floors.map((f) => `<option value="${escapeHTML(f)}">${escapeHTML(f)}</option>`).join("");

  if (floors.includes(currentVal)) {
    select.value = currentVal;
  }
}

function getStatusBadgeClass(status) {
  switch (status) {
    case "Siap":
      return "bg-emerald-100 text-emerald-800 border-emerald-300";
    case "Proses":
      return "bg-amber-100 text-amber-800 border-amber-300";
    case "Menunggu Approval":
      return "bg-indigo-100 text-indigo-800 border-indigo-300";
    case "Kotor":
      return "bg-rose-100 text-rose-800 border-rose-300";
    case "Terisi":
      return "bg-sky-100 text-sky-800 border-sky-300";
    case "Maintenance":
      return "bg-slate-200 text-slate-800 border-slate-400";
    default:
      return "bg-slate-100 text-slate-700 border-slate-300";
  }
}

function renderCheckPill(label, isDone) {
  if (isDone) {
    return `<span class="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">✅ ${escapeHTML(label)}</span>`;
  }
  return `<span class="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-slate-100 text-slate-500 border border-slate-200">⏳ ${escapeHTML(label)}</span>`;
}

function buildRoleActionButtons(room) {
  if (!currentUser) return "";
  const role = currentUser.role;
  const id = escapeHTML(room.id);
  const allOpsDone = room.cleaning_done && room.tech_done && room.kitchen_done && room.security_done;
  const buttons = [];

  if (role === "Petugas Kebersihan" || role === "Manajemen") {
    if (!["Terisi", "Maintenance"].includes(room.status)) {
      buttons.push(`
        <button type="button" onclick="handleRoomAction('${id}', 'TOGGLE_CLEANING')"
          class="px-3 py-2 rounded-xl text-xs font-semibold transition ${room.cleaning_done ? "bg-slate-200 text-slate-700 hover:bg-slate-300" : "bg-teal-700 text-white hover:bg-teal-800"}">
          ${room.cleaning_done ? "Batal Kebersihan" : "✓ Selesai Kebersihan"}
        </button>
      `);
    }
  }

  if (role === "Teknisi" || role === "Manajemen") {
    if (!["Terisi", "Maintenance"].includes(room.status)) {
      buttons.push(`
        <button type="button" onclick="handleRoomAction('${id}', 'TOGGLE_TECH')"
          class="px-3 py-2 rounded-xl text-xs font-semibold transition ${room.tech_done ? "bg-slate-200 text-slate-700 hover:bg-slate-300" : "bg-amber-600 text-white hover:bg-amber-700"}">
          ${room.tech_done ? "Batal Teknisi" : "✓ Selesai Teknisi"}
        </button>
      `);
    }
    buttons.push(`
      <button type="button" onclick="handleRoomAction('${id}', 'MARK_MAINTENANCE')"
        class="px-3 py-2 rounded-xl text-xs font-semibold bg-slate-700 text-white hover:bg-slate-800 transition">
        🛠️ Set Maintenance
      </button>
    `);
  }

  if (role === "Dapur" || role === "Manajemen") {
    if (!["Terisi", "Maintenance"].includes(room.status)) {
      buttons.push(`
        <button type="button" onclick="handleRoomAction('${id}', 'TOGGLE_KITCHEN')"
          class="px-3 py-2 rounded-xl text-xs font-semibold transition ${room.kitchen_done ? "bg-slate-200 text-slate-700 hover:bg-slate-300" : "bg-orange-600 text-white hover:bg-orange-700"}">
          ${room.kitchen_done ? "Batal Dapur" : "✓ Selesai Dapur"}
        </button>
      `);
    }
  }

  if (role === "Security" || role === "Manajemen") {
    if (!["Terisi", "Maintenance"].includes(room.status)) {
      buttons.push(`
        <button type="button" onclick="handleRoomAction('${id}', 'TOGGLE_SECURITY')"
          class="px-3 py-2 rounded-xl text-xs font-semibold transition ${room.security_done ? "bg-slate-200 text-slate-700 hover:bg-slate-300" : "bg-cyan-700 text-white hover:bg-cyan-800"}">
          ${room.security_done ? "Batal Security" : "✓ Selesai Security"}
        </button>
      `);
    }
  }

  if (role === "Perawat" || role === "Manajemen") {
    if (appSettings.require_nurse_approval && allOpsDone && !room.nurse_approved && !["Terisi", "Maintenance"].includes(room.status)) {
      buttons.push(`
        <button type="button" onclick="handleRoomAction('${id}', 'APPROVE_NURSE')"
          class="px-3 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition">
          🩺 Approval Perawat
        </button>
      `);
    }

    if (room.status === "Siap") {
      buttons.push(`
        <button type="button" onclick="handleRoomAction('${id}', 'MARK_OCCUPIED')"
          class="px-3 py-2 rounded-xl text-xs font-semibold bg-sky-700 hover:bg-sky-800 text-white transition">
          🛏️ Pasien Masuk (Terisi)
        </button>
      `);
    }

    buttons.push(`
      <button type="button" onclick="handleRoomAction('${id}', 'MARK_DIRTY')"
        class="px-3 py-2 rounded-xl text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white transition">
        🧹 Order Pembersihan (Kotor)
      </button>
    `);
  }

  if (role === "Manajemen") {
    const nurseGateOk = !appSettings.require_nurse_approval || room.nurse_approved;
    if (appSettings.require_mgmt_approval && allOpsDone && nurseGateOk && !room.mgmt_approved && !["Terisi", "Maintenance"].includes(room.status)) {
      buttons.push(`
        <button type="button" onclick="handleRoomAction('${id}', 'APPROVE_MGMT')"
          class="px-3 py-2 rounded-xl text-xs font-bold bg-emerald-700 hover:bg-emerald-800 text-white shadow-xs transition">
          👑 Approval Manajemen
        </button>
      `);
    }
  }

  return buttons.join("");
}

function renderRoomsGrid() {
  const grid = document.getElementById("rooms-grid");
  if (!grid) return;

  const filtered = roomsData.filter((room) => {
    const matchStatus = selectedStatusFilter === "ALL" || room.status === selectedStatusFilter;
    const matchFloor = selectedFloorFilter === "ALL" || room.unit_floor === selectedFloorFilter;
    const q = searchQuery.toLowerCase();
    const matchQuery =
      !q ||
      (room.room_number && room.room_number.toLowerCase().includes(q)) ||
      (room.room_name && room.room_name.toLowerCase().includes(q)) ||
      (room.room_class && room.room_class.toLowerCase().includes(q));
    return matchStatus && matchFloor && matchQuery;
  });

  if (filtered.length === 0) {
    grid.innerHTML = `<div class="col-span-full bg-white rounded-xl border border-slate-200 p-8 text-center text-slate-400 text-sm">Tidak ada kamar yang sesuai dengan filter.</div>`;
    return;
  }

  grid.innerHTML = filtered
    .map((room) => {
      const badgeClass = getStatusBadgeClass(room.status);
      const approvalBadges = [];
      if (appSettings.require_nurse_approval) {
        approvalBadges.push(renderCheckPill("Approval Perawat", room.nurse_approved));
      }
      if (appSettings.require_mgmt_approval) {
        approvalBadges.push(renderCheckPill("Approval Manajemen", room.mgmt_approved));
      }

      return `
        <article class="bg-white rounded-2xl border border-slate-200 shadow-sm hover:shadow-md transition flex flex-col justify-between overflow-hidden">
          <div class="p-4 space-y-3">
            <div class="flex items-start justify-between gap-2">
              <div>
                <div class="flex items-center gap-2">
                  <span class="text-base font-extrabold text-slate-900">Kamar ${escapeHTML(room.room_number)}</span>
                  <span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[11px] font-semibold">${escapeHTML(room.room_class)}</span>
                </div>
                <p class="text-xs font-medium text-slate-600 mt-0.5">${escapeHTML(room.room_name)} &bull; ${escapeHTML(room.unit_floor)}</p>
              </div>
              <span class="px-2.5 py-1 rounded-full text-[11px] font-bold border ${badgeClass} shrink-0">
                ${escapeHTML(room.status)}
              </span>
            </div>

            <div class="space-y-1.5">
              <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Checklist Kesiapan Unit</p>
              <div class="flex flex-wrap gap-1.5">
                ${renderCheckPill("Kebersihan", room.cleaning_done)}
                ${renderCheckPill("Teknisi", room.tech_done)}
                ${renderCheckPill("Dapur", room.kitchen_done)}
                ${renderCheckPill("Security", room.security_done)}
              </div>
            </div>

            ${approvalBadges.length > 0 ? `
              <div class="space-y-1.5 pt-1 border-t border-slate-100">
                <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Validasi Approval</p>
                <div class="flex flex-wrap gap-1.5">
                  ${approvalBadges.join("")}
                </div>
              </div>
            ` : ""}

            <div class="bg-slate-50 rounded-xl p-2.5 border border-slate-100 flex items-center justify-between gap-2">
              <p class="text-xs text-slate-600 truncate">
                <span class="font-semibold text-slate-700">Catatan:</span> ${room.notes ? escapeHTML(room.notes) : "<span class='italic text-slate-400'>Tidak ada catatan</span>"}
              </p>
              <button type="button" onclick="promptUpdateRoomNotes('${escapeHTML(room.id)}')"
                class="text-[11px] font-semibold text-teal-700 hover:underline shrink-0">
                Edit
              </button>
            </div>
          </div>

          <div class="px-4 py-3 bg-slate-50 border-t border-slate-200 space-y-2">
            <div class="flex flex-wrap gap-1.5">
              ${buildRoleActionButtons(room)}
            </div>
            <div class="flex items-center justify-between text-[10px] text-slate-400 pt-1">
              <span>Oleh: ${escapeHTML(room.last_updated_by || "-")}</span>
              <span>${formatDateTime(room.updated_at)}</span>
            </div>
          </div>
        </article>
      `;
    })
    .join("");
}

// ============================================================================
// 8. EKSEKUSI PERINTAH RPC SERVER-SIDE (TERVALIDASI auth.uid())
// ============================================================================
async function handleRoomAction(roomId, command, notes = null) {
  if (!supabaseClient || !currentUser) return;

  try {
    const { data, error } = await supabaseClient.rpc("execute_room_command", {
      p_room_id: roomId,
      p_command: command,
      p_notes: notes
    });

    if (error) throw new Error(error.message);
    if (!data || !data.success) {
      throw new Error((data && data.message) || "Perintah ditolak oleh server.");
    }

    showToast(data.message || "Status kamar berhasil diperbarui.", "success");
    await Promise.all([fetchRooms(), fetchAuditLogs()]);
    renderKPISummary();
    renderRoomsGrid();
    renderAuditTable();
    renderAnalyticsSection();
  } catch (err) {
    showToast(err.message || "Gagal memperbarui kamar.", "error");
  }
}

function promptUpdateRoomNotes(roomId) {
  const room = roomsData.find((r) => r.id === roomId);
  const currentNote = room ? room.notes || "" : "";
  const newNote = window.prompt(`Masukkan catatan untuk Kamar ${room ? room.room_number : ""}:`, currentNote);
  if (newNote !== null) {
    handleRoomAction(roomId, "UPDATE_NOTES", newNote.trim());
  }
}

// ============================================================================
// 9. TAB LOG AUDIT PERMANEN
// ============================================================================
function renderAuditTable() {
  const tbody = document.getElementById("audit-table-body");
  if (!tbody) return;

  const q = auditSearchQuery.toLowerCase();
  const filtered = auditLogsData.filter((log) => {
    if (!q) return true;
    return (
      (log.room_number && log.room_number.toLowerCase().includes(q)) ||
      (log.actor_name && log.actor_name.toLowerCase().includes(q)) ||
      (log.actor_role && log.actor_role.toLowerCase().includes(q)) ||
      (log.action && log.action.toLowerCase().includes(q)) ||
      (log.details && log.details.toLowerCase().includes(q))
    );
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="py-8 text-center text-slate-400">Tidak ada catatan audit yang cocok.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((log) => {
      const transition = log.old_status && log.new_status && log.old_status !== log.new_status
        ? `<span class="text-slate-500">${escapeHTML(log.old_status)}</span> &rarr; <strong class="text-teal-700">${escapeHTML(log.new_status)}</strong>`
        : `<span class="text-slate-600">${escapeHTML(log.new_status || "-")}</span>`;

      return `
        <tr class="hover:bg-slate-50">
          <td class="py-2.5 px-3.5 whitespace-nowrap text-slate-500">${formatDateTime(log.created_at)}</td>
          <td class="py-2.5 px-3.5 font-bold text-slate-800 whitespace-nowrap">${escapeHTML(log.room_number || "-")}</td>
          <td class="py-2.5 px-3.5">
            <div class="font-semibold text-slate-800">${escapeHTML(log.actor_name)}</div>
            <div class="text-[10px] text-slate-500">${escapeHTML(log.actor_role)}</div>
          </td>
          <td class="py-2.5 px-3.5">
            <div class="font-semibold text-slate-700">${escapeHTML(log.action)}</div>
            <div class="text-[11px]">${transition}</div>
          </td>
          <td class="py-2.5 px-3.5 text-slate-600">${escapeHTML(log.details || "-")}</td>
        </tr>
      `;
    })
    .join("");
}

// ============================================================================
// 10. TAB ANALITIK & EKSPOR LAPORAN (PDF & CSV)
// ============================================================================
function renderAnalyticsSection() {
  const statusCanvas = document.getElementById("chart-room-status");
  if (statusCanvas && window.Chart) {
    const labels = ["Siap", "Proses", "Menunggu Approval", "Kotor", "Terisi", "Maintenance"];
    const counts = labels.map((st) => roomsData.filter((r) => r.status === st).length);

    if (statusChartInstance) statusChartInstance.destroy();
    statusChartInstance = new Chart(statusCanvas, {
      type: "doughnut",
      data: {
        labels,
        datasets: [{
          data: counts,
          backgroundColor: ["#10b981", "#f59e0b", "#6366f1", "#f43f5e", "#0ea5e9", "#64748b"]
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: "bottom", labels: { boxWidth: 12, font: { size: 11 } } }
        }
      }
    });
  }

  const roleCanvas = document.getElementById("chart-role-performance");
  if (roleCanvas && window.Chart) {
    const roles = ["Perawat", "Petugas Kebersihan", "Teknisi", "Dapur", "Security", "Manajemen"];
    const roleCounts = roles.map((rl) => auditLogsData.filter((a) => a.actor_role === rl && a.action !== "LOGIN").length);

    if (roleChartInstance) roleChartInstance.destroy();
    roleChartInstance = new Chart(roleCanvas, {
      type: "bar",
      data: {
        labels: roles,
        datasets: [{
          label: "Jumlah Aksi Validasi",
          data: roleCounts,
          backgroundColor: "#0f766e",
          borderRadius: 6
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          y: { beginAtZero: true, ticks: { precision: 0, font: { size: 11 } } },
          x: { ticks: { font: { size: 10 } } }
        }
      }
    });
  }

  const tbody = document.getElementById("analytics-table-body");
  if (tbody) {
    const summaryMap = {};
    auditLogsData.forEach((log) => {
      if (log.action === "LOGIN") return;
      const key = `${log.actor_name}__${log.actor_role}`;
      if (!summaryMap[key]) {
        summaryMap[key] = {
          name: log.actor_name,
          role: log.actor_role,
          count: 0,
          lastActive: log.created_at
        };
      }
      summaryMap[key].count += 1;
    });

    const rows = Object.values(summaryMap).sort((a, b) => b.count - a.count);
    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" class="py-6 text-center text-slate-400">Belum ada data aktivitas operasional.</td></tr>`;
    } else {
      tbody.innerHTML = rows
        .map((r) => `
          <tr>
            <td class="py-2.5 px-4 font-semibold text-slate-800">${escapeHTML(r.name)}</td>
            <td class="py-2.5 px-4 text-slate-600">${escapeHTML(r.role)}</td>
            <td class="py-2.5 px-4 font-bold text-teal-700">${r.count} aksi</td>
            <td class="py-2.5 px-4 text-slate-500">${formatDateTime(r.lastActive)}</td>
          </tr>
        `)
        .join("");
    }
  }
}

function downloadCSVFile(filename, headers, rows) {
  const escapeCell = (val) => `"${String(val ?? "").replace(/"/g, '""')}"`;
  const csvContent = "﻿" + [
    headers.map(escapeCell).join(","),
    ...rows.map((row) => row.map(escapeCell).join(","))
  ].join("
");

  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function exportRoomsToCSV() {
  const headers = [
    "No Kamar", "Nama Kamar", "Lantai/Unit", "Kelas", "Status",
    "Kebersihan", "Teknisi", "Dapur", "Security",
    "Approval Perawat", "Approval Manajemen", "Catatan", "Update Terakhir", "Waktu Update"
  ];
  const rows = roomsData.map((r) => [
    r.room_number,
    r.room_name,
    r.unit_floor,
    r.room_class,
    r.status,
    r.cleaning_done ? "Selesai" : "Belum",
    r.tech_done ? "Selesai" : "Belum",
    r.kitchen_done ? "Selesai" : "Belum",
    r.security_done ? "Selesai" : "Belum",
    r.nurse_approved ? "Disetujui" : "Belum",
    r.mgmt_approved ? "Disetujui" : "Belum",
    r.notes || "",
    r.last_updated_by || "-",
    formatDateTime(r.updated_at)
  ]);

  const dateStamp = new Date().toISOString().slice(0, 10);
  downloadCSVFile(`Laporan_Kesiapan_Kamar_SSMedika_${dateStamp}.csv`, headers, rows);
  showToast("File CSV Kesiapan Kamar berhasil diunduh.", "success");
}

function exportAuditToCSV() {
  const headers = ["Waktu", "Kamar", "Petugas", "Role", "Aksi", "Status Lama", "Status Baru", "Keterangan"];
  const rows = auditLogsData.map((a) => [
    formatDateTime(a.created_at),
    a.room_number || "-",
    a.actor_name,
    a.actor_role,
    a.action,
    a.old_status || "-",
    a.new_status || "-",
    a.details || "-"
  ]);
  const dateStamp = new Date().toISOString().slice(0, 10);
  downloadCSVFile(`Log_Audit_Kamar_SSMedika_${dateStamp}.csv`, headers, rows);
  showToast("File CSV Log Audit berhasil diunduh.", "success");
}

function exportRoomsToPDF() {
  if (!window.jspdf || !window.jspdf.jsPDF) {
    showToast("Library PDF sedang dimuat, silakan coba sebentar lagi.", "warning");
    return;
  }

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });

  doc.setFontSize(14);
  doc.setFont("helvetica", "bold");
  doc.text("RS KHUSUS BEDAH SS MEDIKA", 14, 15);

  doc.setFontSize(9);
  doc.setFont("helvetica", "normal");
  doc.text("Jl. Salemba I No. 11, Salemba, Jakarta Pusat | Laporan Monitoring Kesiapan Kamar", 14, 20);
  doc.text(`Dicetak pada: ${new Date().toLocaleString("id-ID")} | Oleh: ${currentUser ? currentUser.full_name : "-"} (${currentUser ? currentUser.role : "-"})`, 14, 25);

  doc.setDrawColor(15, 118, 110);
  doc.setLineWidth(0.6);
  doc.line(14, 28, 283, 28);

  const tableBody = roomsData.map((r) => [
    r.room_number,
    `${r.room_name} (${r.unit_floor})`,
    r.room_class,
    r.status,
    r.cleaning_done ? "Ya" : "Belum",
    r.tech_done ? "Ya" : "Belum",
    r.kitchen_done ? "Ya" : "Belum",
    r.security_done ? "Ya" : "Belum",
    r.nurse_approved ? "Ya" : "-",
    r.mgmt_approved ? "Ya" : "-",
    r.last_updated_by || "-"
  ]);

  doc.autoTable({
    startY: 32,
    head: [[
      "No", "Nama Kamar & Unit", "Kelas", "Status",
      "Bersih", "Teknisi", "Dapur", "Security", "App. Perawat", "App. Mgmt", "Petugas"
    ]],
    body: tableBody,
    theme: "grid",
    headStyles: { fillColor: [15, 118, 110], textColor: 255, fontSize: 8 },
    bodyStyles: { fontSize: 8 },
    alternateRowStyles: { fillColor: [248, 250, 252] }
  });

  const dateStamp = new Date().toISOString().slice(0, 10);
  doc.save(`Laporan_Kesiapan_Kamar_SSMedika_${dateStamp}.pdf`);
  showToast("Laporan PDF berhasil diunduh.", "success");
}

// ============================================================================
// 11. TAB MANAJEMEN: SAKELAR APPROVAL, MASTER KAMAR, & AKUN SUPABASE AUTH
// ============================================================================
async function handleToggleApprovalSetting(settingKey, newValue) {
  if (!supabaseClient || !currentUser) return;
  const { data, error } = await supabaseClient.rpc("toggle_app_setting", {
    p_key: settingKey,
    p_value: newValue
  });

  if (error || !data || !data.success) {
    showToast((data && data.message) || (error && error.message) || "Gagal mengubah pengaturan.", "error");
    await fetchSettings();
    return;
  }

  showToast("Pengaturan sakelar approval diperbarui.", "success");
  await Promise.all([fetchSettings(), fetchRooms(), fetchAuditLogs()]);
  renderKPISummary();
  renderRoomsGrid();
  renderAuditTable();
}

async function handleAddRoomSubmit(e) {
  e.preventDefault();
  if (!supabaseClient || !currentUser) return;

  const roomNumber = document.getElementById("new-room-number").value.trim();
  const roomName = document.getElementById("new-room-name").value.trim();
  const unitFloor = document.getElementById("new-room-floor").value.trim();
  const roomClass = document.getElementById("new-room-class").value.trim();

  const { data, error } = await supabaseClient.rpc("manage_room_master", {
    p_action: "CREATE",
    p_room_number: roomNumber,
    p_room_name: roomName,
    p_unit_floor: unitFloor,
    p_room_class: roomClass
  });

  if (error || !data || !data.success) {
    showToast((data && data.message) || (error && error.message) || "Gagal menambah kamar.", "error");
    return;
  }

  e.target.reset();
  showToast(`Kamar ${roomNumber} berhasil ditambahkan.`, "success");
  await fetchRooms();
  renderKPISummary();
  populateFloorDropdown();
  renderRoomsGrid();
}

async function handleCreateUserSubmit(e) {
  e.preventDefault();
  if (!supabaseClient || !currentUser) return;

  const username = document.getElementById("new-user-username").value.trim();
  const fullName = document.getElementById("new-user-fullname").value.trim();
  const role = document.getElementById("new-user-role").value;
  const password = document.getElementById("new-user-password").value;

  const { data, error } = await supabaseClient.rpc("admin_manage_users", {
    p_action: "CREATE",
    p_username: username,
    p_full_name: fullName,
    p_role: role,
    p_password: password
  });

  if (error || !data || !data.success) {
    showToast((data && data.message) || (error && error.message) || "Gagal membuat akun.", "error");
    return;
  }

  e.target.reset();
  showToast(`Akun ${username} (${role}) berhasil dibuat di Supabase Auth.`, "success");
  await fetchUsersList();
}

function renderUsersTable() {
  const tbody = document.getElementById("users-table-body");
  if (!tbody) return;

  tbody.innerHTML = usersData
    .map((u) => `
      <tr class="hover:bg-slate-50">
        <td class="py-2.5 px-3 font-bold text-slate-800">${escapeHTML(u.username)}</td>
        <td class="py-2.5 px-3 text-slate-700">${escapeHTML(u.full_name)}</td>
        <td class="py-2.5 px-3"><span class="px-2 py-0.5 rounded-md bg-teal-50 text-teal-800 font-semibold">${escapeHTML(u.role)}</span></td>
        <td class="py-2.5 px-3">
          ${u.is_active
            ? `<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-semibold">Aktif</span>`
            : `<span class="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 font-semibold">Nonaktif</span>`}
        </td>
        <td class="py-2.5 px-3 text-right space-x-1.5 whitespace-nowrap">
          <button type="button" onclick="openResetPasswordModal('${escapeHTML(u.id)}', '${escapeHTML(u.username)}')"
            class="px-2.5 py-1 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-800 font-semibold">
            Reset Sandi
          </button>
          <button type="button" onclick="toggleUserActiveStatus('${escapeHTML(u.id)}', ${!u.is_active})"
            class="px-2.5 py-1 rounded-lg ${u.is_active ? "bg-rose-100 text-rose-700 hover:bg-rose-200" : "bg-emerald-100 text-emerald-700 hover:bg-emerald-200"} font-semibold">
            ${u.is_active ? "Nonaktifkan" : "Aktifkan"}
          </button>
        </td>
      </tr>
    `)
    .join("");
}

function openResetPasswordModal(userId, username) {
  document.getElementById("reset-target-user-id").value = userId;
  document.getElementById("reset-target-username").textContent = username;
  document.getElementById("reset-new-password").value = "";
  document.getElementById("reset-pwd-modal").classList.remove("hidden");
}

async function handleResetPasswordSubmit(e) {
  e.preventDefault();
  const targetId = document.getElementById("reset-target-user-id").value;
  const newPassword = document.getElementById("reset-new-password").value;

  const { data, error } = await supabaseClient.rpc("admin_manage_users", {
    p_action: "RESET_PASSWORD",
    p_target_user_id: targetId,
    p_password: newPassword
  });

  if (error || !data || !data.success) {
    showToast((data && data.message) || (error && error.message) || "Gagal mereset kata sandi.", "error");
    return;
  }

  document.getElementById("reset-pwd-modal").classList.add("hidden");
  showToast("Kata sandi petugas di Supabase Auth berhasil direset.", "success");
}

async function toggleUserActiveStatus(userId, newActiveState) {
  const { data, error } = await supabaseClient.rpc("admin_manage_users", {
    p_action: "TOGGLE_ACTIVE",
    p_target_user_id: userId,
    p_is_active: newActiveState
  });

  if (error || !data || !data.success) {
    showToast((data && data.message) || (error && error.message) || "Gagal mengubah status akun.", "error");
    return;
  }

  showToast("Status akun petugas diperbarui.", "success");
  await fetchUsersList();
}

// ============================================================================
// 12. EVENT LISTENERS & BOOTSTRAP APLIKASI
// ============================================================================
document.addEventListener("DOMContentLoaded", async () => {
  await registerServiceWorker();
  initSupabaseClient();

  await restoreExistingSession();

  document.getElementById("btn-toggle-pwd")?.addEventListener("click", () => {
    const pwdInput = document.getElementById("login-password");
    pwdInput.type = pwdInput.type === "password" ? "text" : "password";
  });

  document.getElementById("login-form")?.addEventListener("submit", handleLoginSubmit);
  document.getElementById("btn-logout")?.addEventListener("click", handleLogout);
  document.getElementById("btn-refresh")?.addEventListener("click", async () => {
    await loadAllData();
    showToast("Data kamar diperbarui.", "info");
  });

  document.getElementById("btn-toggle-tts")?.addEventListener("click", () => {
    ttsEnabled = !ttsEnabled;
    localStorage.setItem(STORAGE_KEYS.TTS_ENABLED, String(ttsEnabled));
    updateTTSButtonUI();
    showToast(ttsEnabled ? "Pengumuman suara diaktifkan." : "Pengumuman suara dimatikan.", "info");
  });

  document.getElementById("btn-test-tts")?.addEventListener("click", () => {
    speakIndonesian("Tes sistem suara Rumah Sakit Khusus Bedah SS Medika berjalan normal.");
  });

  const configModal = document.getElementById("config-modal");
  document.getElementById("btn-open-config")?.addEventListener("click", () => {
    const { url, key } = getSupabaseCredentials();
    document.getElementById("cfg-supabase-url").value = url;
    document.getElementById("cfg-supabase-key").value = key;
    configModal.classList.remove("hidden");
  });
  document.getElementById("btn-close-config")?.addEventListener("click", () => configModal.classList.add("hidden"));
  document.getElementById("btn-cancel-config")?.addEventListener("click", () => configModal.classList.add("hidden"));
  document.getElementById("config-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const url = document.getElementById("cfg-supabase-url").value.trim();
    const key = document.getElementById("cfg-supabase-key").value.trim();
    localStorage.setItem(STORAGE_KEYS.SB_URL, url);
    localStorage.setItem(STORAGE_KEYS.SB_KEY, key);
    configModal.classList.add("hidden");
    if (initSupabaseClient()) {
      showToast("Konfigurasi Supabase berhasil disimpan.", "success");
    }
  });

  document.querySelectorAll(".nav-tab").forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => {
      const target = tabBtn.getAttribute("data-tab");
      document.querySelectorAll(".nav-tab").forEach((b) => {
        b.classList.remove("bg-teal-700", "text-white");
        b.classList.add("bg-white", "text-slate-600");
      });
      tabBtn.classList.remove("bg-white", "text-slate-600");
      tabBtn.classList.add("bg-teal-700", "text-white");

      document.querySelectorAll(".tab-panel").forEach((panel) => panel.classList.add("hidden"));
      document.getElementById(`panel-${target}`)?.classList.remove("hidden");

      if (target === "analytics") renderAnalyticsSection();
    });
  });

  document.getElementById("search-room")?.addEventListener("input", (e) => {
    searchQuery = e.target.value;
    renderRoomsGrid();
  });
  document.getElementById("filter-floor")?.addEventListener("change", (e) => {
    selectedFloorFilter = e.target.value;
    renderRoomsGrid();
  });
  document.querySelectorAll(".status-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      selectedStatusFilter = pill.getAttribute("data-status");
      document.querySelectorAll(".status-pill").forEach((p) => p.classList.remove("ring-2", "ring-slate-800"));
      pill.classList.add("ring-2", "ring-slate-800");
      renderRoomsGrid();
    });
  });
  document.getElementById("search-audit")?.addEventListener("input", (e) => {
    auditSearchQuery = e.target.value;
    renderAuditTable();
  });

  document.getElementById("btn-export-pdf")?.addEventListener("click", exportRoomsToPDF);
  document.getElementById("btn-export-csv")?.addEventListener("click", exportRoomsToCSV);
  document.getElementById("btn-export-audit-csv")?.addEventListener("click", exportAuditToCSV);

  document.getElementById("switch-nurse-approval")?.addEventListener("change", (e) => {
    handleToggleApprovalSetting("require_nurse_approval", e.target.checked);
  });
  document.getElementById("switch-mgmt-approval")?.addEventListener("change", (e) => {
    handleToggleApprovalSetting("require_mgmt_approval", e.target.checked);
  });
  document.getElementById("form-add-room")?.addEventListener("submit", handleAddRoomSubmit);
  document.getElementById("form-create-user")?.addEventListener("submit", handleCreateUserSubmit);

  const resetModal = document.getElementById("reset-pwd-modal");
  document.getElementById("btn-close-reset-modal")?.addEventListener("click", () => resetModal.classList.add("hidden"));
  document.getElementById("btn-cancel-reset-modal")?.addEventListener("click", () => resetModal.classList.add("hidden"));
  document.getElementById("reset-pwd-form")?.addEventListener("submit", handleResetPasswordSubmit);
});
