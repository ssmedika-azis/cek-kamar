(function() {
// ==================== PEMBARUAN V8.9: ANTI-BENTROK, AUTO-RESUBSCRIBE PUSH, & TTS ====================
const PUSH_EDGE_FUNCTION_NAME = 'send-push-notification';
let audioUnlockedByUser = false;
let cachedIndoVoice = null;

// 1. Muat daftar voice Bahasa Indonesia (id-ID)
function loadIndonesianVoice() {
  if (!('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  cachedIndoVoice =
    voices.find(v => v.lang && v.lang.toLowerCase().includes('id-id')) ||
    voices.find(v => v.lang && v.lang.toLowerCase().startsWith('id')) ||
    voices.find(v => v.name && v.name.toLowerCase().includes('indonesia')) ||
    null;
  return cachedIndoVoice;
}

if ('speechSynthesis' in window) {
  loadIndonesianVoice();
  window.speechSynthesis.onvoiceschanged = loadIndonesianVoice;
}

// 2. Fungsi bicara TTS Bahasa Indonesia yang aman dari macet
window.speakIndonesianAlert = function(text) {
  if (!text || !('speechSynthesis' in window)) return;
  try {
    const synth = window.speechSynthesis;
    if (synth.paused) synth.resume();
    synth.cancel();

    const voice = cachedIndoVoice || loadIndonesianVoice();
    const utter = new SpeechSynthesisUtterance(String(text));
    utter.lang = 'id-ID';
    if (voice) utter.voice = voice;
    utter.rate = 0.92;
    utter.pitch = 1.0;
    utter.volume = 1.0;

    let keepAlive = setInterval(() => {
      if (!synth.speaking) {
        clearInterval(keepAlive);
      } else if (synth.paused) {
        synth.resume();
      }
    }, 3000);

    utter.onend = () => clearInterval(keepAlive);
    utter.onerror = () => clearInterval(keepAlive);

    setTimeout(() => synth.speak(utter), 80);
  } catch (e) {
    console.warn('TTS error:', e);
  }
};

// 3. Pembuka kunci audio & sinkronisasi ulang Push Subscription ke Supabase
function unlockSpeechAudio(withVoiceTest = false) {
  audioUnlockedByUser = true;
  localStorage.setItem('ck_audio_unlocked', 'true');
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    }
    if (withVoiceTest) {
      window.speakIndonesianAlert('Suara notifikasi Bahasa Indonesia sudah aktif dan siap digunakan.');
      if (typeof syncPushSubscriptionToSupabase === 'function') {
        syncPushSubscriptionToSupabase(true).catch(() => {});
      }
    }
  } catch (e) {}

  const btn = document.getElementById('btn-unlock-voice-floating');
  if (btn && withVoiceTest) {
    btn.innerHTML = '<span>✅</span><span>Suara & Push Aktif</span>';
    btn.classList.remove('animate-bounce', 'bg-indigo-600');
    btn.classList.add('bg-emerald-600');
  }
}

function ensureFloatingVoiceButton() {
  if (document.getElementById('btn-unlock-voice-floating')) return;
  const btn = document.createElement('button');
  btn.id = 'btn-unlock-voice-floating';
  btn.type = 'button';
  btn.onclick = () => unlockSpeechAudio(true);
  btn.className = 'fixed bottom-20 right-3 z-50 px-3.5 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white text-[11px] font-extrabold shadow-xl flex items-center gap-1.5 border-2 border-white animate-bounce';
  btn.innerHTML = '<span>🔊</span><span>Aktifkan & Tes Suara</span>';
  document.body.appendChild(btn);
}

['click', 'touchstart'].forEach((evt) => {
  window.addEventListener(evt, () => {
    if (!audioUnlockedByUser) unlockSpeechAudio(false);
  }, { once: true, passive: true });
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (event) => {
    const data = event.data || {};
    if (data.type === 'SPEAK_NOTIFICATION' && data.text) {
      if (typeof playNotificationChime === 'function') playNotificationChime(true);
      window.speakIndonesianAlert(data.text);
    }
  });
}

// 4. Helper Nomor Kamar & Lantai
function getUnitFloorAndRoomText(unitOrName, unitId = null) {
  const list = typeof unitsData !== 'undefined' ? unitsData : [];
  const norm = typeof normalizeText === 'function' ? normalizeText : (s) => String(s || '').trim().toLowerCase();
  const unitObj = list.find(u =>
    (unitId && String(u.id) === String(unitId)) ||
    norm(u.unit_name) === norm(unitOrName)
  );
  const rawName = unitObj?.unit_name || String(unitOrName || '');
  const floorRaw = String(unitObj?.floor || '').trim();
  const roomClean = rawName.replace(/^kamar\s*/i, '').trim();
  const floorClean = floorRaw.replace(/^lantai\s*/i, '').trim();
  const spokenLocation = floorClean ? `kamar ${roomClean} lantai ${floorClean}` : `kamar ${roomClean}`;

  return { unitObj, rawName, roomClean, floorRaw, floorClean, spokenLocation };
}

window.getSpokenTextForReport = function(report) {
  if (!report) return '';
  const loc = getUnitFloorAndRoomText(report.unit_name, report.unit_id);
  const notesStr = String(report.notes || '');
  const shiftStr = String(report.shift || '');
  const meta = typeof parseNotesMetadata === 'function'
    ? parseNotesMetadata(notesStr)
    : { cleanNotes: notesStr, feedbackStatus: '', feedbackDetail: '' };

  const cleanExtra = meta.cleanNotes
    .replace(typeof REPAIR_RECORD_TAG !== 'undefined' ? REPAIR_RECORD_TAG : '[JENIS_LAPORAN: CEK_PERBAIKAN]', '')
    .replace(typeof CHECKOUT_RECORD_TAG !== 'undefined' ? CHECKOUT_RECORD_TAG : '[JENIS_LAPORAN: PASIEN_PULANG]', '')
    .replace(typeof NURSE_REQ_TAG !== 'undefined' ? NURSE_REQ_TAG : '[JENIS_LAPORAN: PERMINTAAN_PERAWAT]', '')
    .replace(/\[REQ_TYPE:\s*[a-z]+\]/gi, '')
    .replace(/\[TEKNISI_ITEMS:[^\]]*\]/gi, '')
    .replace(/\[SIAPKAN_KAMAR_TECH\]/gi, '')
    .trim();

  const techItemsMatch = notesStr.match(/\[TEKNISI_ITEMS:\s*([^\]]+)\]/i);
  const techItemsText = techItemsMatch ? techItemsMatch[1].trim() : '';

  if (notesStr.includes('[REQ_TYPE: siapkan]') || shiftStr.startsWith('Siapkan Kamar')) {
    let kalimat = `Perhatian, siapkan ${loc.spokenLocation}.`;
    if (cleanExtra) kalimat += ` Catatan perawat: ${cleanExtra}.`;
    if (techItemsText) kalimat += ` Tugas teknisi: ${techItemsText}.`;
    return kalimat;
  }
  if (notesStr.includes('[REQ_TYPE: teknisi]') || shiftStr.startsWith('Panggil Teknisi')) {
    return `Perhatian teknisi, ada panggilan perbaikan di ${loc.spokenLocation}. Tugas teknisi: ${cleanExtra || meta.feedbackDetail || 'pengecekan fasilitas kamar'}.`;
  }
  if (notesStr.includes('[REQ_TYPE: bersihkan]') || shiftStr.startsWith('Minta Dibersihkan')) {
    return `Perhatian petugas kebersihan, ${loc.spokenLocation} minta dibersihkan. ${cleanExtra || meta.feedbackDetail || ''}`;
  }
  if (notesStr.includes('[REQ_TYPE: pulang]') || (typeof CHECKOUT_RECORD_TAG !== 'undefined' && notesStr.includes(CHECKOUT_RECORD_TAG)) || shiftStr.startsWith('Pasien Pulang')) {
    return `Perhatian petugas kebersihan, pasien ${loc.spokenLocation} sudah pulang. Segera bersihkan kamar agar kembali berstatus kosong.`;
  }
  if (typeof isRepairRecord === 'function' && isRepairRecord(report)) {
    const detail = cleanExtra || meta.feedbackDetail || 'pengecekan fasilitas';
    return report.final_status === 'siap'
      ? `Perhatian, tugas teknisi di ${loc.spokenLocation} sudah selesai dikerjakan.`
      : `Perhatian, siapkan ${loc.spokenLocation}. Tugas teknisi: ${detail}.`;
  }
  if (String(report.last_checked_by || notesStr).includes('Kosong')) {
    return `${loc.spokenLocation} sudah selesai dibersihkan dan kini berstatus kosong.`;
  }
  if (typeof isInspectionOfficiallyApproved === 'function' && isInspectionOfficiallyApproved(report)) {
    return `${loc.spokenLocation} sudah dikonfirmasi dan berstatus siap pakai.`;
  }
  if (typeof isRevisionRequested === 'function' && isRevisionRequested(report)) {
    return `Perhatian petugas, ${loc.spokenLocation} diminta perbaikan ulang oleh perawat.`;
  }
  return `Perhatian, ${loc.spokenLocation} sudah selesai disiapkan dan menunggu konfirmasi siap pakai.`;
};

async function dispatchWebPushToRoles(targetRoles, payloadData) {
  if (!navigator.onLine || typeof db === 'undefined' || !db.functions) return;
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
        url: payloadData.url || (typeof getAppMainUrl === 'function' ? getAppMainUrl() : './'),
        tag: payloadData.tag || ('cek-kamar-' + Date.now())
      }
    });
  } catch (e) {
    console.warn('Gagal memanggil Edge Function Web Push:', e);
  }
}

// 5. Status Kamar 3 Tahap
window.getEffectiveUnitStatus = function(u) {
  if (u.status === 'maintenance') return 'maintenance';

  const latestRep = typeof getLatestInspectionForUnit === 'function' ? getLatestInspectionForUnit(u.id, u.unit_name) : null;
  const checkedByStr = String(u.last_checked_by || '');
  const hasApprovedStampOnUnit = checkedByStr.includes('Approved:') || checkedByStr.includes('Siap Pakai');

  if (u.status === 'kosong' || checkedByStr.includes('Kosong (Selesai Dibersihkan')) {
    return 'kosong';
  }

  if (u.status === 'proses_disiapkan' || checkedByStr.startsWith('Siapkan Kamar:')) {
    if (latestRep && !isNurseRequestRecord(latestRep) && !isRepairRecord(latestRep)) {
      if (typeof isInspectionOfficiallyApproved === 'function' && isInspectionOfficiallyApproved(latestRep)) {
        return 'siap';
      }
      return 'pending_approval';
    }
    return 'proses_disiapkan';
  }

  if (checkedByStr.startsWith('Pasien Pulang:') || checkedByStr.startsWith('Minta Dibersihkan:')) {
    return 'dibersihkan';
  }

  if (latestRep && !isNurseRequestRecord(latestRep) && !isRepairRecord(latestRep)) {
    if (typeof isInspectionOfficiallyApproved === 'function' && !isInspectionOfficiallyApproved(latestRep)) {
      const meta = parseNotesMetadata(latestRep.notes);
      if (
        meta.feedbackStatus.includes('Perlu Perbaikan') ||
        meta.feedbackStatus.includes('Wajib Diperbaiki') ||
        meta.feedbackStatus.includes('Revisi')
      ) return 'perlu_perbaikan';
      return 'pending_approval';
    }
    if (typeof isInspectionOfficiallyApproved === 'function' && isInspectionOfficiallyApproved(latestRep)) {
      return 'siap';
    }
  }

  if (u.status === 'siap' && hasApprovedStampOnUnit) return 'siap';
  if (checkedByStr.includes('Perlu Perbaikan')) return 'perlu_perbaikan';
  if (checkedByStr && !isNurseMarkedUnit(checkedByStr) && !hasApprovedStampOnUnit) return 'pending_approval';

  return 'kosong';
};

if (typeof renderDashboard === 'function') {
  const _origRenderDashboardV85 = renderDashboard;
  window.renderDashboard = function() {
    _origRenderDashboardV85();

    const siapCount = unitsData.filter(u => getEffectiveUnitStatus(u) === 'siap').length;
    const prosesOrKosongCount = unitsData.filter(u => ['kosong', 'proses_disiapkan', 'dibersihkan', 'pending_approval', 'perlu_perbaikan'].includes(getEffectiveUnitStatus(u))).length;
    const maintCount = unitsData.filter(u => getEffectiveUnitStatus(u) === 'maintenance').length;

    const elSiap = document.getElementById('stat-siap');
    const elKotor = document.getElementById('stat-kotor');
    const elMaint = document.getElementById('stat-maint');
    if (elSiap) elSiap.textContent = siapCount;
    if (elKotor) elKotor.textContent = prosesOrKosongCount;
    if (elMaint) elMaint.textContent = maintCount;

    const grid = document.getElementById('dashboard-unit-grid');
    if (!grid) return;

    unitsData.forEach((u, idx) => {
      const card = grid.children[idx];
      if (!card) return;
      const eff = getEffectiveUnitStatus(u);
      const badgeEl = card.querySelector('span.rounded-full, select');
      if (!badgeEl) return;

      if (eff === 'proses_disiapkan') {
        card.classList.remove('border-slate-300', 'border-emerald-200', 'border-orange-300');
        card.classList.add('border-sky-300');
        if (badgeEl.tagName === 'SPAN') {
          badgeEl.className = 'shrink-0 badge-pulse text-[9px] font-extrabold px-2.5 py-1 rounded-full bg-sky-100 text-sky-800';
          badgeEl.textContent = 'PROSES DISIAPKAN';
        }
      } else if (eff === 'dibersihkan') {
        card.classList.remove('border-slate-300', 'border-emerald-200', 'border-sky-300');
        card.classList.add('border-amber-300');
        if (badgeEl.tagName === 'SPAN') {
          badgeEl.className = 'shrink-0 badge-pulse text-[9px] font-extrabold px-2.5 py-1 rounded-full bg-amber-100 text-amber-800';
          badgeEl.textContent = 'MENUNGGU DIBERSIHKAN';
        }
      } else if (eff === 'kosong') {
        card.classList.remove('border-emerald-200', 'border-sky-300', 'border-orange-300');
        card.classList.add('border-slate-300');
        if (badgeEl.tagName === 'SPAN') {
          badgeEl.className = 'shrink-0 text-[9px] font-extrabold px-2.5 py-1 rounded-full bg-slate-200 text-slate-700';
          badgeEl.textContent = 'KOSONG';
        }
      }
    });
  };
}

// 6. Form Item Pengecekan Khusus Teknisi di Modal "Siapkan Kamar"
if (typeof openNurseActionModal === 'function') {
  const _origOpenNurseActionModal = openNurseActionModal;
  window.openNurseActionModal = function(unitId, unitName, actionKey) {
    _origOpenNurseActionModal(unitId, unitName, actionKey);

    const modalBody = document.getElementById('nurse-modal-desc')?.parentElement;
    if (!modalBody) return;

    let techChecklistBox = document.getElementById('nurse-siapkan-teknisi-box');
    if (!techChecklistBox) {
      techChecklistBox = document.createElement('div');
      techChecklistBox.id = 'nurse-siapkan-teknisi-box';
      techChecklistBox.className = 'mt-3 rounded-2xl bg-purple-50/95 border border-purple-200 p-3 space-y-2';
      modalBody.appendChild(techChecklistBox);
    }

    if (actionKey === 'siapkan') {
      const categories = typeof getDamageCategoryList === 'function' && getDamageCategoryList().length > 0
        ? getDamageCategoryList()
        : [
            { name: 'AC & Sirkulasi Udara' },
            { name: 'Kelistrikan & Lampu' },
            { name: 'Air, Keran & Sanitasi Toilet' },
            { name: 'TV & Remote' },
            { name: 'Bed Pasien & Nurse Call' }
          ];
      techChecklistBox.classList.remove('hidden');
      techChecklistBox.innerHTML = `
        <div class="flex items-center justify-between">
          <label class="text-[11px] font-extrabold text-purple-950 flex items-center gap-1.5">
            <span>🔧</span> Item Pengecekan Khusus Teknisi
          </label>
          <span class="text-[9.5px] font-bold px-2 py-0.5 rounded-full bg-purple-200 text-purple-900">Push & Suara ke Teknisi</span>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
          ${categories.map(c => `
            <label class="flex items-center gap-2 bg-white px-2.5 py-1.5 rounded-xl border border-purple-100 text-[11px] font-semibold text-slate-700 cursor-pointer">
              <input type="checkbox" class="nurse-siapkan-tech-chk w-3.5 h-3.5 accent-purple-600" value="${escapeHtml(c.name)}" />
              <span class="truncate">${escapeHtml(c.name)}</span>
            </label>
          `).join('')}
        </div>
        <input type="text" id="nurse-siapkan-tech-note" placeholder="Catatan khusus teknisi (misal: Cek suhu AC, lampu kamar mandi & nurse call)..."
          class="w-full px-3 py-2 rounded-xl bg-white border border-purple-200 text-[11px] text-slate-800 outline-none focus:border-purple-500" />
      `;
    } else {
      techChecklistBox.classList.add('hidden');
    }
  };
}

window.submitNurseModalAction = async function() {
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

  if (typeof closeActiveModal === 'function') closeActiveModal('modal-nurse-action');
  await window.sendNurseRoomAction(unitId, unitName, actionKey, descVal, techCat, true, combinedTechItems);
};

window.sendNurseRoomAction = async function(unitId, unitName, actionKey, extraDesc = '', techCategory = '', skipConfirm = false, teknisiItemsStr = '') {
  if (typeof isManagerRole === 'function' && typeof isPerawatRole === 'function' && !isManagerRole() && !isPerawatRole()) return;
  const cfg = (typeof NURSE_REQUEST_TYPES !== 'undefined' && NURSE_REQUEST_TYPES[actionKey]) || { key: actionKey, label: actionKey, speak: (loc) => `Permintaan kamar ${loc}` };
  const loc = getUnitFloorAndRoomText(unitName, unitId);

  if (cfg.key === 'siapkan' && typeof isSiapkanLockedForUnit === 'function' && isSiapkanLockedForUnit(unitId)) {
    return alert('Tombol "Siapkan Kamar" untuk kamar ini masih terkunci. Tunggu persiapan selesai atau tekan "Pasien Pulang" terlebih dahulu.');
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
      notes: typeof withRepairTaskStatus === 'function' ? withRepairTaskStatus(composedRepairNotes, 'menunggu') : composedRepairNotes,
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

    const spokenText = `Perhatian teknisi, segera cek ${loc.spokenLocation}. Tugas teknisi: ${techCategory}, ${detailDamage}.`;
    await dispatchWebPushToRoles(['teknisi', 'manajemen'], {
      title: `Tugas Teknisi: ${unitName}${loc.floorClean ? ` (Lantai ${loc.floorClean})` : ''}`,
      body: `Tugas teknisi: ${techCategory} - ${detailDamage}`,
      spokenText,
      unit_name: unitName,
      floor: loc.floorClean,
      teknisi_items: `${techCategory} - ${detailDamage}`
    });

    if (typeof playNotificationChime === 'function') playNotificationChime(true);
    window.speakIndonesianAlert(spokenText);
    if (typeof loadAllData === 'function') await loadAllData();
    alert(`Terkirim ke Akun Teknisi! Tugas perbaikan "${techCategory}" untuk ${unitName} sudah masuk ke notifikasi Teknisi.`);
    return;
  }

  const prefixMap = {
    siapkan: 'Siapkan Kamar',
    bersihkan: 'Minta Dibersihkan',
    pulang: 'Pasien Pulang'
  };
  const prefixTitle = prefixMap[cfg.key] || 'Pasien Pulang';
  const targetDbUnitStatus = cfg.key === 'siapkan' ? 'proses_disiapkan' : 'kotor';
  const unitStamp = extraDesc
    ? `${prefixTitle}: ${nurseName} (${jamReq}) • Tambahan: ${extraDesc}`
    : `${prefixTitle}: ${nurseName} (${jamReq})`;

  const { error } = await db.from('master_units').update({
    status: targetDbUnitStatus,
    last_checked_by: unitStamp,
    last_checked_at: new Date().toISOString()
  }).eq('id', unitId);

  if (error) return alert('Gagal mengirim permintaan kamar: ' + error.message);

  const rincianTeknisi = teknisiItemsStr || extraDesc || 'Pengecekan kelistrikan, AC, lampu, sanitasi & kesiapan fasilitas kamar';
  const techTagLine = cfg.key === 'siapkan' ? `\n[TEKNISI_ITEMS: ${rincianTeknisi}]` : '';
  const spokenMessage = cfg.key === 'siapkan'
    ? `Perhatian, siapkan ${loc.spokenLocation}.${extraDesc ? ` Catatan perawat: ${extraDesc}.` : ''} Tugas teknisi: ${rincianTeknisi}.`
    : cfg.key === 'pulang'
      ? `Perhatian petugas kebersihan, pasien ${loc.spokenLocation} sudah pulang. Segera bersihkan kamar agar kembali berstatus kosong.`
      : `Perhatian petugas kebersihan, ${loc.spokenLocation} minta dibersihkan. ${extraDesc || ''}`;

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
      ...(cfg.key === 'siapkan' ? [{ item: `Tugas Teknisi: ${rincianTeknisi}`, checked: false }] : [])
    ],
    notes: composeNotesWithMetadata(
      nurseName,
      `${cfg.label} (Dilaporkan oleh ${nurseName})`,
      cfg.key === 'siapkan' ? rincianTeknisi : (extraDesc || spokenMessage),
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
    const rawTechNotes = composeNotesWithMetadata(
      'Tim Teknisi',
      `Siapkan Kamar oleh ${nurseName} (Menunggu Pengecekan Teknisi)`,
      'Persiapan Kamar Baru',
      `${REPAIR_RECORD_TAG}\n[SIAPKAN_KAMAR_TECH]\nTugas teknisi: ${rincianTeknisi}`
    );
    const techTicketNotes = typeof withRepairTaskStatus === 'function' ? withRepairTaskStatus(rawTechNotes, 'menunggu') : rawTechNotes;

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
        { item: `Tugas Teknisi: ${rincianTeknisi}`, checked: false },
        { item: 'Foto Kondisi Awal', checked: false },
        { item: 'Foto Sesudah Pengecekan', checked: false }
      ],
      notes: techTicketNotes,
      photo_room_url: null,
      photo_toilet_url: null
    }]);

    await dispatchWebPushToRoles(['teknisi', 'petugas', 'manajemen'], {
      title: `Siapkan ${unitName}${loc.floorClean ? ` (Lantai ${loc.floorClean})` : ''}`,
      body: `Perhatian, siapkan ${loc.spokenLocation}. Tugas teknisi: ${rincianTeknisi}.`,
      spokenText: `Perhatian, siapkan ${loc.spokenLocation}. Tugas teknisi: ${rincianTeknisi}.`,
      unit_name: unitName,
      floor: loc.floorClean,
      teknisi_items: rincianTeknisi
    });
  } else {
    await dispatchWebPushToRoles(['petugas', 'manajemen'], {
      title: `${cfg.label}: ${unitName}${loc.floorClean ? ` (Lantai ${loc.floorClean})` : ''}`,
      body: spokenMessage,
      spokenText: spokenMessage,
      unit_name: unitName,
      floor: loc.floorClean
    });
  }

  if (typeof playNotificationChime === 'function') playNotificationChime(true);
  window.speakIndonesianAlert(spokenMessage);
  if (typeof loadAllData === 'function') await loadAllData();
  alert(`Terkirim! Permintaan "${cfg.label}" untuk ${unitName} sudah dikirim beserta notifikasi suara & rincian tugas ke petugas terkait.`);
};

window.processInspectionSubmit = async function(alsoSendWa = false) {
  const unitId = document.getElementById('inspect-unit')?.value;
  const unit = unitsData.find(u => String(u.id) === String(unitId));
  if (!unit) return alert('Pilih unit kamar terlebih dahulu.');

  const shiftVal = document.getElementById('inspect-shift')?.value || 'Shift Pagi';
  const reviewerName = document.getElementById('inspect-officer-select')?.value || 'Perawat Nurse Station';
  const executorName = ((typeof isPetugasRole === 'function' && isPetugasRole()) || (typeof isTeknisiRole === 'function' && isTeknisiRole()))
    ? currentUser.full_name
    : (document.getElementById('inspect-executor-select')?.value || currentUser.full_name);

  const chks = Array.from(document.querySelectorAll('.inspect-chk'));
  const checklistData = chks.map(c => ({
    item: c.dataset.name,
    checked: c.checked,
    critical: c.dataset.critical === 'true'
  }));
  const checkedCount = checklistData.filter(c => c.checked).length;
  const score = chks.length > 0 ? Math.round((checkedCount / chks.length) * 100) : 100;

  let fbStatus = document.getElementById('inspect-feedback-status')?.value || 'Menunggu Approval Perawat';
  const fbDetail = document.getElementById('inspect-feedback-detail')?.value.trim() || '';
  const extraNotes = document.getElementById('inspect-notes')?.value.trim() || '';

  const unitStampBefore = String(unit.last_checked_by || '');
  const isPostCheckoutCleaning = (typeof isPetugasRole === 'function' && isPetugasRole()) && (
    activeCleaningMode === 'pulang' || unitStampBefore.startsWith('Pasien Pulang:')
  );
  const isPreparingRoomFlow = unit.status === 'proses_disiapkan' || unitStampBefore.startsWith('Siapkan Kamar:');

  let finalStatus = 'kotor';
  let dbUnitStatus = 'kotor';
  let unitStamp = `${executorName} (Menunggu Konfirmasi Siap Pakai)`;

  if (typeof isReviewerRole === 'function' && isReviewerRole()) {
    if (fbStatus.includes('Approved')) {
      finalStatus = 'siap';
      dbUnitStatus = 'siap';
      fbStatus = `Sesuai Standar (Approved oleh ${currentUser.full_name})`;
      unitStamp = `Approved: ${currentUser.full_name}`;
    } else {
      finalStatus = 'kotor';
      dbUnitStatus = 'kotor';
      unitStamp = `Perlu Perbaikan: ${fbDetail || 'Ditinjau Perawat'}`;
    }
  } else if (isPostCheckoutCleaning) {
    finalStatus = 'siap';
    dbUnitStatus = 'kosong';
    fbStatus = `Sesuai Standar (Kamar Kosong Bersih oleh ${executorName})`;
    unitStamp = `Kosong (Selesai Dibersihkan oleh ${executorName})`;
  } else if (!requireApprovalMode) {
    finalStatus = 'siap';
    dbUnitStatus = 'siap';
    fbStatus = `Selesai Disiapkan / Siap Pakai (${executorName})`;
    unitStamp = `Siap Pakai (${executorName})`;
  } else {
    finalStatus = 'kotor';
    dbUnitStatus = isPreparingRoomFlow ? 'proses_disiapkan' : 'kotor';
    fbStatus = `Menunggu Approval Perawat (Selesai Disiapkan oleh ${executorName})`;
    unitStamp = `${executorName} (Menunggu Approval Perawat)`;
  }

  const composedNotes = composeNotesWithMetadata(executorName, fbStatus, fbDetail, extraNotes);
  let finalNotes = composedNotes;
  let modeMarkerItem = null;
  if (typeof isPetugasRole === 'function' && isPetugasRole()) {
    const modeTag = isPostCheckoutCleaning ? CLEANING_PULANG_TAG : CLEANING_ROUTINE_TAG;
    finalNotes = `${modeTag}\n[Mode Pembersihan: ${isPostCheckoutCleaning ? 'pulang' : 'rutin'}]\n${composedNotes}`;
    modeMarkerItem = {
      item: isPostCheckoutCleaning ? 'Pembersihan Pasien Pulang -> Status Kosong' : 'Persiapan Kamar Selesai Disiapkan',
      checked: true,
      critical: false
    };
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
    checklist_data: modeMarkerItem ? [modeMarkerItem, ...checklistData] : checklistData,
    notes: finalNotes,
    photo_room_url: watermarkedPhotos.room,
    photo_toilet_url: watermarkedPhotos.toilet
  };

  const btnSubmit = document.getElementById('btn-submit-inspect');
  const btnWa = document.getElementById('btn-submit-wa');
  if (btnSubmit) btnSubmit.disabled = true;
  if (btnWa) btnWa.disabled = true;

  let savedRecord = { ...payload, created_at: new Date().toISOString() };
  let savedOk = false;

  if (!navigator.onLine) {
    const q = JSON.parse(localStorage.getItem('ck_offline_queue') || '[]');
    q.push(payload);
    localStorage.setItem('ck_offline_queue', JSON.stringify(q));
    savedOk = true;
  } else if (activeReviewReportId) {
    const { data: updatedRows, error } = await db.from('room_inspections')
      .update({ ...payload, created_at: new Date().toISOString() })
      .eq('id', activeReviewReportId)
      .select();
    if (error) {
      alert('Gagal memperbarui laporan: ' + error.message);
    } else {
      if (updatedRows?.[0]) savedRecord = updatedRows[0];
      await db.from('master_units').update({
        status: dbUnitStatus,
        last_checked_by: unitStamp,
        last_checked_at: new Date().toISOString()
      }).eq('id', unit.id);
      savedOk = true;
    }
  } else {
    const { data: insertedRows, error } = await db.from('room_inspections').insert([payload]).select();
    if (error) {
      alert('Gagal menyimpan laporan: ' + error.message);
    } else {
      if (insertedRows?.[0]) {
        savedRecord = insertedRows[0];
        lastKnownReportId = savedRecord.id;
        localStorage.setItem('ck_last_seen_id', savedRecord.id);
      }
      await db.from('master_units').update({
        status: dbUnitStatus,
        last_checked_by: unitStamp,
        last_checked_at: new Date().toISOString()
      }).eq('id', unit.id);
      savedOk = true;
    }
  }

  if (btnSubmit) btnSubmit.disabled = false;
  if (btnWa) btnWa.disabled = false;

  if (savedOk) {
    const loc = getUnitFloorAndRoomText(unit.unit_name, unit.id);
    if (typeof clearPrefillFormState === 'function') clearPrefillFormState();
    if (typeof playNotificationChime === 'function') playNotificationChime(true);
    if (typeof loadAllData === 'function') await loadAllData();
    if (typeof restartNurseReminderIfNeeded === 'function') restartNurseReminderIfNeeded();

    if (isPostCheckoutCleaning) {
      if (typeof closeNurseNotificationForUnit === 'function') closeNurseNotificationForUnit(unit.id);
      const msgKosong = `${loc.spokenLocation} sudah selesai dibersihkan pasca pasien pulang dan kini berstatus Kosong.`;
      window.speakIndonesianAlert(msgKosong);
      await dispatchWebPushToRoles(['perawat', 'manajemen'], {
        title: `Kamar Kosong: ${unit.unit_name}`,
        body: msgKosong,
        spokenText: msgKosong,
        unit_name: unit.unit_name,
        floor: loc.floorClean
      });
    } else if (dbUnitStatus !== 'siap') {
      const msgReadyReview = `Perhatian perawat, ${loc.spokenLocation} sudah selesai disiapkan oleh ${executorName}. Mohon konfirmasi agar berstatus siap pakai.`;
      window.speakIndonesianAlert(msgReadyReview);
      await dispatchWebPushToRoles(['perawat', 'manajemen'], {
        title: `Konfirmasi Siap Pakai: ${unit.unit_name}`,
        body: msgReadyReview,
        spokenText: msgReadyReview,
        unit_name: unit.unit_name,
        floor: loc.floorClean
      });
    }

    if (alsoSendWa && typeof openWaShareModal === 'function') {
      openWaShareModal(savedRecord);
    } else if (isPostCheckoutCleaning) {
      alert(`Selesai! ${unit.unit_name} sudah bersih dan statusnya berubah menjadi KOSONG (siap dipesan perawat lewat tombol Siapkan Kamar).`);
    } else {
      alert(dbUnitStatus === 'siap'
        ? `Laporan tersimpan! ${unit.unit_name} berstatus SIAP PAKAI.`
        : `Laporan tersimpan & terkirim ke Perawat untuk dikonfirmasi menjadi SIAP PAKAI!`);
    }
  }
};

if (typeof markRepairCompletedById === 'function') {
  const _origMarkRepairCompletedById = markRepairCompletedById;
  window.markRepairCompletedById = async function(reportId, overrideBefore = null, overrideAfter = null, overrideNotes = null, checklistOverride = null) {
    const rep = typeof getRepairReports === 'function'
      ? getRepairReports().find(r => String(r.id) === String(reportId))
      : null;
    const isPrepTicket = rep && String(rep.notes || '').includes('[SIAPKAN_KAMAR_TECH]');

    await _origMarkRepairCompletedById(reportId, overrideBefore, overrideAfter, overrideNotes, checklistOverride);

    if (rep && isPrepTicket && rep.unit_id) {
      const loc = getUnitFloorAndRoomText(rep.unit_name, rep.unit_id);
      const finisherName = currentUser ? currentUser.full_name : 'Teknisi';
      const nextStatus = requireApprovalMode ? 'proses_disiapkan' : 'siap';

      await db.from('master_units').update({
        status: nextStatus,
        last_checked_by: requireApprovalMode
          ? `Teknisi Selesai (${finisherName}) - Menunggu Konfirmasi Siap Pakai`
          : `Siap Pakai (Selesai Teknisi ${finisherName})`,
        last_checked_at: new Date().toISOString()
      }).eq('id', rep.unit_id);

      const msgTechDone = requireApprovalMode
        ? `Perhatian perawat, pengecekan teknisi untuk ${loc.spokenLocation} sudah selesai. Kamar siap dikonfirmasi menjadi siap pakai.`
        : `${loc.spokenLocation} sudah selesai dicek teknisi dan berstatus siap pakai.`;

      await dispatchWebPushToRoles(['perawat', 'manajemen'], {
        title: `Teknisi Selesai: ${rep.unit_name}`,
        body: msgTechDone,
        spokenText: msgTechDone,
        unit_name: rep.unit_name,
        floor: loc.floorClean
      });

      if (typeof loadAllData === 'function') await loadAllData();
    }
  };
}

// 7. Inisialisasi tombol suara, baca parameter ?speak=, & sinkronisasi Push Subscription otomatis
window.addEventListener('DOMContentLoaded', () => {
  setTimeout(ensureFloatingVoiceButton, 500);

  const params = new URLSearchParams(window.location.search);
  const speakParam = params.get('speak');
  if (speakParam) {
    setTimeout(() => {
      if (typeof playNotificationChime === 'function') playNotificationChime(true);
      window.speakIndonesianAlert(speakParam);
    }, 900);
    window.history.replaceState({}, document.title, window.location.pathname);
  }

  // Otomatis perbarui token Push Subscription ke Supabase setelah login agar notifikasi selalu masuk
  setTimeout(() => {
    if (typeof syncPushSubscriptionToSupabase === 'function' && Notification.permission === 'granted') {
      syncPushSubscriptionToSupabase(false).catch(() => {});
    }
  }, 2500);
});
})();
