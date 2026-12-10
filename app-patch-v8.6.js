// ============================================================================
// PEMBARUAN SISTEM V9.0 — CEK KESIAPAN KAMAR (RS KHUSUS BEDAH SS MEDIKA)
// Tempelkan menggantikan blok PEMBARUAN V8.5/V8.6 di bagian paling bawah app.js
// ============================================================================

(function () {
  'use strict';

  // 1. KEAMANAN: Paksa HTTPS & Sanitasi Input Anti-XSS
  if (location.protocol === 'http:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    location.replace('https:' + location.href.substring(location.protocol.length));
  }

  function sanitizeInput(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
      .trim();
  }
  window.sanitizeInput = sanitizeInput;

  // 2. ANTI-SPAM SUARA (1x SAJA PER EVENT) & FILTER KETAT BERDASARKAN ROLE
  const spokenEventIds = new Set();

  function getCurrentUserRole() {
    const raw = (
      window.currentUser?.role ||
      localStorage.getItem('user_role') ||
      sessionStorage.getItem('user_role') ||
      ''
    ).toLowerCase().trim();

    if (raw.includes('perawat') || raw.includes('nurse')) return 'perawat';
    if (raw.includes('kebersihan') || raw.includes('cs') || raw.includes('cleaning')) return 'kebersihan';
    if (raw.includes('teknisi') || raw.includes('tech')) return 'teknisi';
    if (raw.includes('dapur') || raw.includes('gizi') || raw.includes('kitchen')) return 'dapur';
    if (raw.includes('security') || raw.includes('keamanan') || raw.includes('satpam')) return 'security';
    if (raw.includes('manajemen') || raw.includes('admin') || raw.includes('spv')) return 'manajemen';
    return raw;
  }

  function shouldPlaySoundForRole(category, targetRoles) {
    const myRole = getCurrentUserRole();
    if (!myRole || myRole === 'security') return false;

    if (Array.isArray(targetRoles) && targetRoles.length > 0) {
      return targetRoles.map((r) => r.toLowerCase()).includes(myRole);
    }

    // Pemetaan wajib sesuai spesifikasi alur RS SS Medika
    const roleMap = {
      siapkan_kamar: ['kebersihan'],
      pasien_pulang: ['kebersihan'],
      panggil_teknisi: ['teknisi'],
      info_dapur: ['dapur'],
      laporan_selesai: ['perawat', 'manajemen'],
      minta_approval: ['perawat', 'manajemen']
    };
    const allowed = roleMap[category] || [];
    return allowed.includes(myRole);
  }

  function formatRoomAndFloorSpeech(roomNumber, floorNumber) {
    const r = String(roomNumber || '').replace(/[^0-9a-zA-Z]/g, '');
    const f = String(floorNumber || '').replace(/[^0-9]/g, '');
    return f ? `kamar ${r} lantai ${f}` : `kamar ${r}`;
  }

  function speakOnceForRole(eventId, text, category, targetRoles) {
    const uid = String(eventId || `${category}_${text}`);
    if (spokenEventIds.has(uid)) return; // Blokir pengulangan suara
    if (!shouldPlaySoundForRole(category, targetRoles)) return;

    spokenEventIds.add(uid);
    if (spokenEventIds.size > 150) {
      const first = spokenEventIds.values().next().value;
      spokenEventIds.delete(first);
    }

    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'id-ID';
      utter.rate = 0.96;
      window.speechSynthesis.speak(utter);
    }
  }
  window.speakOnceForRole = speakOnceForRole;

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data && event.data.type === 'SPEAK_NOTIFICATION') {
        const p = event.data.payload || {};
        speakOnceForRole(p.event_id, p.speak_text || p.body, p.category, p.target_roles);
      }
    });
  }

  // 3. STATE SAKELAR APPROVAL GANDA MANAJEMEN & VISIBILITAS FORM PETUGAS
  window.approvalSettings = {
    require_nurse_approval: true,
    require_mgmt_approval: true
  };

  async function loadApprovalSettings() {
    if (!window.supabaseClient) return;
    const { data } = await window.supabaseClient.from('app_settings').select('*');
    if (Array.isArray(data)) {
      data.forEach((row) => {
        window.approvalSettings[row.setting_key] = Boolean(row.setting_value);
      });
    }
    applyFormVisibilityByApproval();
  }

  function applyFormVisibilityByApproval() {
    const role = getCurrentUserRole();
    const anyApprovalOn =
      window.approvalSettings.require_nurse_approval || window.approvalSettings.require_mgmt_approval;

    // Sembunyikan form manual Cek Kamar (Kebersihan) & Perbaikan (Teknisi) jika Approval ON
    const manualForms = document.querySelectorAll(
      '#form-cek-kamar-manual, #form-perbaikan-manual, .manual-input-section'
    );
    manualForms.forEach((el) => {
      if (role === 'kebersihan' || role === 'teknisi') {
        el.style.display = anyApprovalOn ? 'none' : 'block';
      }
    });
  }

  // 4. ITEM CEKLIS KHUSUS TEKNISI (TERPISAH DARI CEKLIS KEBERSIHAN)
  window.TECHNICIAN_CHECKLIST_ITEMS = [
    { id: 'tech_ac', label: 'AC & Sirkulasi Udara (Suhu normal, tidak bocor/berisik)' },
    { id: 'tech_listrik', label: 'Kelistrikan, Stop Kontak & Lampu Ruangan / Kamar Mandi' },
    { id: 'tech_air', label: 'Aliran Air Bersih, Keran, Shower & Sanitasi / Pembuangan' },
    { id: 'tech_bed', label: 'Bed Pasien (Engkol / Elektrik, Roda, & Pengaman Samping)' },
    { id: 'tech_nurse_call', label: 'Bel Perawat (Nurse Call) & Intercom Berfungsi Normal' },
    { id: 'tech_pintu', label: 'Kunci Pintu Kamar, Pintu Kamar Mandi & Engsel Jendela' },
    { id: 'tech_dokumentasi', label: 'Dokumentasi Foto & Catatan Hasil Perbaikan' }
  ];

  // 5. EKSEKUSI PERINTAH KAMAR TERVALIDASI TOKEN SESI (RPC SUPABASE)
  async function sendValidatedCommand(roomNumber, command, payload = {}) {
    const token = localStorage.getItem('session_token') || sessionStorage.getItem('session_token');
    if (window.supabaseClient && token) {
      const { data, error } = await window.supabaseClient.rpc('execute_room_command', {
        p_token: token,
        p_room_number: String(roomNumber),
        p_command: command,
        p_payload: payload
      });
      if (error || (data && data.success === false)) {
        alert((data && data.message) || error.message || 'Gagal memproses perintah.');
        return false;
      }
      return true;
    }
    return false;
  }

  // Aksi Tombol Perawat: Siapkan Kamar (Langsung Disable + Ceklis Rutin)
  window.handleSiapkanKamar = async function (roomNumber, floorNumber, btnEl) {
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.classList.add('opacity-50', 'cursor-not-allowed');
    }
    const ok = await sendValidatedCommand(roomNumber, 'SIAPKAN_KAMAR', {
      checklist_type: 'rutin'
    });
    if (!ok && btnEl) {
      btnEl.disabled = false;
      btnEl.classList.remove('opacity-50', 'cursor-not-allowed');
      return;
    }
    const lokasi = formatRoomAndFloorSpeech(roomNumber, floorNumber);
    speakOnceForRole(
      `siapkan_${roomNumber}_${Date.now()}`,
      `Perhatian petugas kebersihan, mohon siapkan ${lokasi} menggunakan ceklis pembersihan rutin.`,
      'siapkan_kamar',
      ['kebersihan']
    );
    if (typeof window.refreshRoomList === 'function') window.refreshRoomList();
  };

  // Aksi Tombol Perawat: Batalkan Kamar
  window.handleBatalkanKamar = async function (roomNumber) {
    if (!confirm(`Batalkan persiapan untuk Kamar ${sanitizeInput(roomNumber)}?`)) return;
    const ok = await sendValidatedCommand(roomNumber, 'BATALKAN_KAMAR', {});
    if (ok && typeof window.refreshRoomList === 'function') window.refreshRoomList();
  };

  // Aksi Tombol Perawat: Pasien Pulang (Status -> KOSONG + Ceklis Pasien Pulang)
  window.handlePasienPulang = async function (roomNumber, floorNumber) {
    if (!confirm(`Konfirmasi pasien pulang dari Kamar ${sanitizeInput(roomNumber)}? Status akan menjadi KOSONG.`)) return;
    const ok = await sendValidatedCommand(roomNumber, 'PASIEN_PULANG', {
      checklist_type: 'pasien_pulang'
    });
    if (ok) {
      const lokasi = formatRoomAndFloorSpeech(roomNumber, floorNumber);
      speakOnceForRole(
        `pulang_${roomNumber}_${Date.now()}`,
        `Pasien pulang dari ${lokasi}. Petugas kebersihan silakan lakukan ceklis setelah pasien pulang.`,
        'pasien_pulang',
        ['kebersihan']
      );
      if (typeof window.refreshRoomList === 'function') window.refreshRoomList();
    }
  };

  // Aksi Tombol Perawat: Pemberitahuan Dapur (Jam Pasien Mulai Masuk)
  window.handleInfoDapur = async function (roomNumber, floorNumber) {
    const rawJam = prompt(`Masukkan jam rencana pasien mulai masuk Kamar ${sanitizeInput(roomNumber)} (contoh: 14:30):`);
    if (!rawJam) return;
    const jamClean = sanitizeInput(rawJam);
    const ok = await sendValidatedCommand(roomNumber, 'INFO_DAPUR_MASUK', { jam: jamClean });
    if (ok) {
      const lokasi = formatRoomAndFloorSpeech(roomNumber, floorNumber);
      speakOnceForRole(
        `dapur_${roomNumber}_${Date.now()}`,
        `Info bagian dapur, pasien masuk ${lokasi} pukul ${jamClean}.`,
        'info_dapur',
        ['dapur']
      );
      alert(`Info jam masuk (${jamClean}) untuk Kamar ${roomNumber} berhasil dikirim ke Dapur.`);
      if (typeof window.refreshRoomList === 'function') window.refreshRoomList();
    }
  };

  // Aksi Role Dapur: Catat Jam Penyajian Makanan
  window.handleDapurCatatSaji = async function (roomNumber) {
    const rawSaji = prompt(`Catat jadwal/jam penyajian makanan untuk Kamar ${sanitizeInput(roomNumber)} (contoh: 18:00 - Makan Malam):`);
    if (!rawSaji) return;
    const sajiClean = sanitizeInput(rawSaji);
    const ok = await sendValidatedCommand(roomNumber, 'DAPUR_UPDATE_SAJI', {
      jam: sajiClean,
      dapur_status: 'terjadwal'
    });
    if (ok && typeof window.refreshRoomList === 'function') window.refreshRoomList();
  };

  // 6. RENDER TAMPILAN KHUSUS ROLE DAPUR & SECURITY
  window.renderRoleSpecificBoard = function (rooms, containerEl) {
    const role = getCurrentUserRole();
    if (!containerEl || !Array.isArray(rooms)) return false;

    if (role === 'dapur') {
      const activeRooms = rooms.filter(
        (r) => r.is_occupied || String(r.status).toLowerCase() === 'terisi' || r.pasien_masuk_jam
      );
      containerEl.innerHTML = `
        <div class="p-3 bg-amber-50 border border-amber-200 rounded-xl mb-3">
          <h3 class="font-bold text-amber-900 text-base">Daftar Kamar Terisi & Jadwal Penyajian Makanan</h3>
          <p class="text-xs text-amber-700">Menampilkan kamar yang terisi atau terjadwal pasien masuk dari Perawat.</p>
        </div>
        <div class="space-y-2">
          ${activeRooms.length === 0 ? '<p class="text-sm text-gray-500 p-4 text-center">Belum ada kamar terisi atau jadwal pasien masuk.</p>' : activeRooms.map((r) => `
            <div class="p-3 bg-white border rounded-xl shadow-sm flex flex-col gap-2">
              <div class="flex justify-between items-center">
                <span class="font-bold text-gray-900">Kamar ${sanitizeInput(r.room_number)} (Lantai ${sanitizeInput(r.floor || '-')})</span>
                <span class="px-2 py-0.5 text-xs font-semibold rounded-full bg-emerald-100 text-emerald-800">TERISI</span>
              </div>
              <div class="text-xs text-gray-700">
                <div><strong>Jam Pasien Masuk (Info Perawat):</strong> ${sanitizeInput(r.pasien_masuk_jam || 'Belum diinput')}</div>
                <div><strong>Jadwal Penyajian Makanan:</strong> ${sanitizeInput(r.dapur_jadwal_saji || 'Belum dicatat')}</div>
              </div>
              <button onclick="handleDapurCatatSaji('${sanitizeInput(r.room_number)}')"
                class="mt-1 px-3 py-1.5 bg-amber-600 text-white text-xs font-semibold rounded-lg self-start">
                Catat / Ubah Jam Penyajian
              </button>
            </div>
          `).join('')}
        </div>
      `;
      return true;
    }

    if (role === 'security') {
      containerEl.innerHTML = `
        <div class="p-3 bg-slate-100 border border-slate-300 rounded-xl mb-3">
          <h3 class="font-bold text-slate-900 text-base">Pantauan Status Kamar — Pos Security</h3>
          <p class="text-xs text-slate-600">Mode pantau ringkas status ketersediaan seluruh kamar.</p>
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-3 gap-2">
          ${rooms.map((r) => {
            const terisi = r.is_occupied || String(r.status).toLowerCase() === 'terisi';
            return `
              <div class="p-3 rounded-xl border ${terisi ? 'bg-rose-50 border-rose-200' : 'bg-emerald-50 border-emerald-200'}">
                <div class="font-bold text-sm text-gray-900">Kamar ${sanitizeInput(r.room_number)}</div>
                <div class="text-xs text-gray-500 mb-1">Lantai ${sanitizeInput(r.floor || '-')}</div>
                <span class="inline-block px-2 py-0.5 text-xs font-bold rounded ${terisi ? 'bg-rose-600 text-white' : 'bg-emerald-600 text-white'}">
                  ${terisi ? 'TERISI' : 'KOSONG'}
                </span>
              </div>
            `;
          }).join('')}
        </div>
      `;
      return true;
    }

    return false;
  };

  // 7. MODAL "TENTANG APLIKASI" (IKON INFO i)
  window.showAboutAppModal = function () {
    let modal = document.getElementById('modal-tentang-aplikasi');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'modal-tentang-aplikasi';
      modal.className = 'fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4';
      document.body.appendChild(modal);
    }
    modal.innerHTML = `
      <div class="bg-white rounded-2xl max-w-lg w-full p-5 shadow-2xl max-h-[85vh] overflow-y-auto">
        <div class="flex justify-between items-center border-b pb-3 mb-3">
          <h2 class="text-lg font-bold text-slate-900">Tentang Aplikasi — Cek Kesiapan Kamar</h2>
          <button onclick="document.getElementById('modal-tentang-aplikasi').remove()" class="text-slate-500 hover:text-slate-800 font-bold text-xl">&times;</button>
        </div>
        <div class="space-y-3 text-sm text-slate-700 leading-relaxed">
          <p><strong>Cek Kesiapan Kamar (v9.0)</strong> adalah sistem koordinasi operasional ruang rawat inap real-time untuk <strong>RS Khusus Bedah SS Medika</strong> yang menghubungkan Perawat, Petugas Kebersihan, Teknisi, Bagian Dapur/Gizi, Security, dan Manajemen.</p>
          <div>
            <h3 class="font-bold text-slate-900 mb-1">Keunggulan Sistem:</h3>
            <ul class="list-disc pl-5 space-y-1 text-xs">
              <li><strong>Sinkronisasi Real-Time & Notifikasi Suara Terarah:</strong> Perintah kerja langsung terkirim ke unit terkait dengan pengumuman suara 1x anti-spam sesuai role.</li>
              <li><strong>Pemisahan SOP Ceklis Otomatis:</strong> Membedakan secara otomatis ceklis pembersihan rutin, ceklis pasca pasien pulang, dan ceklis kelayakan teknis sarana prasarana.</li>
              <li><strong>Kendali Approval Ganda Manajemen:</strong> Fleksibilitas verifikasi kesiapan kamar oleh Perawat maupun Manajemen sebelum kamar dinyatakan siap pakai.</li>
              <li><strong>Keamanan Berlapis & Log Audit Permanen:</strong> Dilengkapi token sesi acak per shift, validasi hak akses server (RLS/RPC), enkripsi password, sanitasi anti-XSS, serta jejak audit waktu server asli.</li>
            </ul>
          </div>
          <div>
            <h3 class="font-bold text-slate-900 mb-1">Manfaat Operasional Rumah Sakit:</h3>
            <p class="text-xs">Mempercepat waktu tunggu alih kamar (<em>room turnover time</em>), mencegah miskomunikasi jadwal masuk pasien ke bagian gizi/dapur, memberikan visibilitas akurat bagi pos keamanan, serta menjamin standar pencegahan dan pengendalian infeksi (PPI) sebelum pasien menempati kamar.</p>
          </div>
        </div>
        <div class="mt-4 pt-3 border-t text-right">
          <button onclick="document.getElementById('modal-tentang-aplikasi').remove()" class="px-4 py-2 bg-slate-900 text-white text-xs font-semibold rounded-lg">Tutup</button>
        </div>
      </div>
    `;
  };

  document.addEventListener('DOMContentLoaded', () => {
    loadApprovalSettings();
  });
})();
