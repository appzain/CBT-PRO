/**
 * ============================================================================
 * CBT TKA PRO - BACKEND API (Google Apps Script)
 * Arsitektur: Decoupled REST-like JSON API via doPost(e)
 * Database: Google Sheets | Storage: Google Drive
 * Optimasi 100+ Concurrent Users: CacheService + LockService + Batch JSON
 * ============================================================================
 */

const CACHE_TTL_SEC = 1800; // 30 menit
const LOCK_TIMEOUT_MS = 15000;

const SHEETS = {
  USERS: 'Users',
  BANK_SOAL: 'Bank_Soal',
  SESI_UJIAN: 'Sesi_Ujian',
  JAWABAN_SISWA: 'Jawaban_Siswa',
  LOG_CAPTURE: 'Log_Capture',
  CONFIG: 'Config'
};

const HEADERS = {
  Users: ['ID', 'Username', 'Password', 'Nama', 'Role', 'Kelas', 'Status_Login', 'Session_Token'],
  Bank_Soal: ['ID_Soal', 'ID_Sesi', 'Nomor', 'Tipe_Soal', 'Pertanyaan_HTML', 'URL_Gambar', 'Opsi_JSON', 'Kunci_Jawaban_JSON', 'Bobot'],
  Sesi_Ujian: ['ID_Sesi', 'Nama_Ujian', 'Mapel', 'Token', 'Durasi_Menit', 'Waktu_Mulai', 'Waktu_Selesai', 'Status', 'Interval_Capture_Detik', 'Acak_Soal', 'Acak_Opsi', 'Pembuat_Guru'],
  Jawaban_Siswa: ['ID_Log', 'ID_Sesi', 'Username', 'Nama_Siswa', 'Jawaban_JSON', 'Nilai_Otomatis', 'Status_Ujian', 'Waktu_Mulai', 'Waktu_Selesai', 'Sisa_Waktu'],
  Log_Capture: ['Timestamp', 'ID_Sesi', 'Username', 'Nama_Siswa', 'URL_Foto_Drive'],
  Config: ['Key', 'Value']
};

/**
 * Cek status API (GET)
 */
function doGet(e) {
  return jsonResponse({
    status: 'ok',
    message: 'CBT TKA API is running',
    timestamp: new Date().toISOString()
  });
}

/**
 * Endpoint utama (POST) - Anti-CORS menggunakan text/plain dari frontend
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ status: 'error', message: 'Empty request body' });
    }

    const req = JSON.parse(e.postData.contents);
    const action = req.action;
    const data = req.data || {};

    switch (action) {
      // --- SYSTEM & SETUP ---
      case 'ping':
        return jsonResponse({ status: 'ok', message: 'pong', time: new Date().toISOString() });
      case 'setupDatabase':
        return jsonResponse(withLock(() => setupDatabase()));
      case 'clearCache':
        return jsonResponse(clearAllCache());
      case 'getPublicConfig':
        return jsonResponse({ status: 'ok', data: getConfigMap() });

      // --- AUTHENTICATION ---
      case 'loginSiswa':
        return jsonResponse(withLock(() => loginSiswa(data)));
      case 'loginStaff':
        return jsonResponse(loginStaff(data));

      // --- SISWA EXAM ---
      case 'getSoalSiswa':
        return jsonResponse(getSoalSiswa(data));
      case 'syncJawaban':
        return jsonResponse(withLock(() => syncJawaban(data, false)));
      case 'submitUjian':
        return jsonResponse(withLock(() => syncJawaban(data, true)));
      case 'uploadCapture':
        return jsonResponse(withLock(() => uploadCapture(data)));

      // --- GURU: SESI UJIAN ---
      case 'getSesiList':
        return jsonResponse({ status: 'ok', data: getAllSesiCached() });
      case 'saveSesi':
        return jsonResponse(withLock(() => saveSesi(data)));
      case 'deleteSesi':
        return jsonResponse(withLock(() => deleteSesi(data)));

      // --- GURU: BANK SOAL ---
      case 'getBankSoal':
        return jsonResponse({ status: 'ok', data: getSoalBySesiCached(data.id_sesi) });
      case 'saveSoal':
        return jsonResponse(withLock(() => saveSoal(data)));
      case 'deleteSoal':
        return jsonResponse(withLock(() => deleteSoal(data)));
      case 'uploadGambarSoal':
        return jsonResponse(uploadGambarSoal(data));

      // --- GURU: MONITORING & NILAI ---
      case 'getMonitoring':
        return jsonResponse(getMonitoring(data));
      case 'getCaptures':
        return jsonResponse(getCaptures(data));
      case 'saveManualGrade':
        return jsonResponse(withLock(() => saveManualGrade(data)));

      // --- ADMIN: USERS & CONFIG ---
      case 'getUsers':
        return jsonResponse({ status: 'ok', data: getUsersList() });
      case 'saveUser':
        return jsonResponse(withLock(() => saveUser(data)));
      case 'deleteUser':
        return jsonResponse(withLock(() => deleteUser(data)));
      case 'importUsers':
        return jsonResponse(withLock(() => importUsers(data)));
      case 'resetLoginSiswa':
        return jsonResponse(withLock(() => resetLoginSiswa(data)));
      case 'saveConfig':
        return jsonResponse(withLock(() => saveConfig(data)));

      default:
        return jsonResponse({ status: 'error', message: 'Unknown action: ' + action });
    }
  } catch (err) {
    return jsonResponse({
      status: 'error',
      message: err.message || 'Internal Server Error'
    });
  }
}

// ============================================================================
// CORE HELPERS (RESPONSE, LOCK, CACHE, SHEET)
// ============================================================================

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function withLock(fn) {
  const lock = LockService.getScriptLock();
  let acquired = false;
  for (let i = 0; i < 3; i++) {
    if (lock.tryLock(LOCK_TIMEOUT_MS)) {
      acquired = true;
      break;
    }
    Utilities.sleep(250 + Math.floor(Math.random() * 450));
  }
  if (!acquired) {
    throw new Error('Server sedang padat (antrean penuh). Silakan coba lagi.');
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function getSS() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function getSheet(name) {
  const sheet = getSS().getSheetByName(name);
  if (!sheet) {
    throw new Error('Sheet "' + name + '" belum dibuat. Jalankan setupDatabase() terlebih dahulu.');
  }
  return sheet;
}

function sheetToObjects(sheet) {
  const data = sheet.getDataRange().getValues();
  if (data.length < 2) return [];
  const headers = data[0];
  const rows = [];
  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    if (row.join('') === '') continue;
    const obj = { _rowIndex: i + 1 };
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = row[j];
    }
    rows.push(obj);
  }
  return rows;
}

function generateId(prefix) {
  return prefix + '_' + Utilities.getUuid().slice(0, 8).toUpperCase();
}

// ============================================================================
// DATABASE SETUP & CACHE MANAGEMENT
// ============================================================================

function setupDatabase() {
  const ss = getSS();
  const created = [];

  Object.keys(HEADERS).forEach(sheetName => {
    let sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
      sheet.appendRow(HEADERS[sheetName]);
      sheet.getRange(1, 1, 1, HEADERS[sheetName].length).setFontWeight('bold').setBackground('#e2e8f0');
      sheet.setFrozenRows(1);
      created.push(sheetName);
    }
  });

  // Seed default admin jika sheet Users kosong
  const usersSheet = ss.getSheetByName(SHEETS.USERS);
  if (usersSheet.getLastRow() < 2) {
    usersSheet.appendRow(['USR_ADMIN', 'admin', 'admin123', 'Administrator Utama', 'admin', '-', 'LOGOUT', '']);
    usersSheet.appendRow(['USR_GURU1', 'guru1', 'guru123', 'Budi Santoso, S.Pd', 'guru', '-', 'LOGOUT', '']);
    usersSheet.appendRow(['USR_SISWA1', 'siswa1', 'siswa123', 'Ahmad Fauzi', 'siswa', 'XII-IPA-1', 'LOGOUT', '']);
  }

  // Seed default Config jika kosong
  const configSheet = ss.getSheetByName(SHEETS.CONFIG);
  if (configSheet.getLastRow() < 2) {
    configSheet.appendRow(['DRIVE_FOLDER_SOAL_ID', '1PyJe36QKyxtn_1CkiXtSpA8TDtIWmoME']);
    configSheet.appendRow(['DRIVE_FOLDER_CAPTURE_ID', '17JnCDGJ4pa1GSMocuA9H28SueCOijPv3']);
    configSheet.appendRow(['NAMA_SEKOLAH', 'SMA NEGERI UNGGULAN - CBT TKA']);
  }

  clearAllCache();
  return {
    status: 'ok',
    message: 'Database berhasil diinisialisasi. Tab baru: ' + (created.length ? created.join(', ') : 'Semua sudah ada')
  };
}

function clearAllCache() {
  const cache = CacheService.getScriptCache();
  const keysToRemove = ['CACHE_SESI_ALL', 'CACHE_CONFIG'];
  try {
    const sesiList = sheetToObjects(getSheet(SHEETS.SESI_UJIAN));
    sesiList.forEach(s => {
      keysToRemove.push('CACHE_SOAL_' + s.ID_Sesi);
    });
  } catch (e) {
    // ignore if sheet not ready
  }
  cache.removeAll(keysToRemove);
  return { status: 'ok', message: 'Server cache berhasil dibersihkan (' + keysToRemove.length + ' keys).' };
}

function putCacheSafe(key, valueObj) {
  try {
    const str = JSON.stringify(valueObj);
    if (str.length < 95000) {
      CacheService.getScriptCache().put(key, str, CACHE_TTL_SEC);
    }
  } catch (e) {
    // Ignore cache limit errors gracefully
  }
}

function getConfigMap() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('CACHE_CONFIG');
  if (cached) return JSON.parse(cached);

  const rows = sheetToObjects(getSheet(SHEETS.CONFIG));
  const map = {};
  rows.forEach(r => {
    map[r.Key] = r.Value;
  });
  putCacheSafe('CACHE_CONFIG', map);
  return map;
}

function getAllSesiCached() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('CACHE_SESI_ALL');
  if (cached) return JSON.parse(cached);

  const rows = sheetToObjects(getSheet(SHEETS.SESI_UJIAN));
  putCacheSafe('CACHE_SESI_ALL', rows);
  return rows;
}

function getSoalBySesiCached(idSesi) {
  if (!idSesi) return [];
  const cacheKey = 'CACHE_SOAL_' + idSesi;
  const cache = CacheService.getScriptCache();
  const cached = cache.get(cacheKey);
  if (cached) return JSON.parse(cached);

  const allSoal = sheetToObjects(getSheet(SHEETS.BANK_SOAL));
  const filtered = allSoal
    .filter(s => String(s.ID_Sesi) === String(idSesi))
    .sort((a, b) => Number(a.Nomor) - Number(b.Nomor));

  putCacheSafe(cacheKey, filtered);
  return filtered;
}

// ============================================================================
// AUTHENTICATION (SISWA & STAFF)
// ============================================================================

function loginStaff(data) {
  const username = String(data.username || '').trim();
  const password = String(data.password || '').trim();
  const allowedRoles = data.role === 'admin' ? ['admin'] : ['guru', 'admin'];

  const users = sheetToObjects(getSheet(SHEETS.USERS));
  const user = users.find(u =>
    String(u.Username) === username &&
    String(u.Password) === password &&
    allowedRoles.includes(String(u.Role).toLowerCase())
  );

  if (!user) {
    return { status: 'error', message: 'Username, password, atau hak akses tidak valid.' };
  }

  return {
    status: 'ok',
    data: {
      id: user.ID,
      username: user.Username,
      nama: user.Nama,
      role: user.Role,
      config: getConfigMap()
    }
  };
}

function loginSiswa(data) {
  const username = String(data.username || '').trim();
  const password = String(data.password || '').trim();
  const token = String(data.token || '').trim().toUpperCase();
  const clientSessionToken = String(data.session_token || '').trim();

  if (!username || !password || !token) {
    return { status: 'error', message: 'Username, Password, dan Token Ujian wajib diisi.' };
  }

  // 1. Cek Token & Sesi Aktif dari Cache
  const sesiList = getAllSesiCached();
  const sesi = sesiList.find(s =>
    String(s.Token).trim().toUpperCase() === token &&
    String(s.Status) === 'Aktif'
  );

  if (!sesi) {
    return { status: 'error', message: 'Token ujian tidak valid atau sesi sedang tidak aktif.' };
  }

  // 2. Cek User Siswa
  const usersSheet = getSheet(SHEETS.USERS);
  const users = sheetToObjects(usersSheet);
  const user = users.find(u =>
    String(u.Username) === username &&
    String(u.Password) === password &&
    String(u.Role).toLowerCase() === 'siswa'
  );

  if (!user) {
    return { status: 'error', message: 'Username atau Password siswa salah.' };
  }

  // 3. Cek Status Login (Anti double-login)
  let sessionToken = user.Session_Token;
  if (String(user.Status_Login) === 'LOGIN' && sessionToken && sessionToken !== clientSessionToken) {
    return {
      status: 'error',
      message: 'Akun Anda sedang login di perangkat lain. Hubungi Admin/Proktor untuk Reset Login.'
    };
  }

  if (!sessionToken || String(user.Status_Login) !== 'LOGIN') {
    sessionToken = Utilities.getUuid();
    usersSheet.getRange(user._rowIndex, 7).setValue('LOGIN');
    usersSheet.getRange(user._rowIndex, 8).setValue(sessionToken);
  }

  // 4. Cek / Buat record Jawaban_Siswa
  const jawSheet = getSheet(SHEETS.JAWABAN_SISWA);
  const jawRows = sheetToObjects(jawSheet);
  let jaw = jawRows.find(j => String(j.ID_Sesi) === String(sesi.ID_Sesi) && String(j.Username) === username);

  if (jaw && String(jaw.Status_Ujian) === 'Selesai') {
    return { status: 'error', message: 'Anda sudah menyelesaikan ujian ini.' };
  }

  const nowIso = new Date().toISOString();
  const defaultDurationSec = Number(sesi.Durasi_Menit || 60) * 60;

  if (!jaw) {
    const newIdLog = generateId('LOG');
    const initJson = JSON.stringify({ answers: {}, ragu: {}, manual_scores: {}, tab_switches: 0 });
    jawSheet.appendRow([
      newIdLog,
      sesi.ID_Sesi,
      username,
      user.Nama,
      initJson,
      0,
      'Mengerjakan',
      nowIso,
      '',
      defaultDurationSec
    ]);
    jaw = {
      ID_Log: newIdLog,
      Jawaban_JSON: initJson,
      Sisa_Waktu: defaultDurationSec,
      Status_Ujian: 'Mengerjakan'
    };
  }

  return {
    status: 'ok',
    data: {
      user: {
        username: user.Username,
        nama: user.Nama,
        kelas: user.Kelas,
        session_token: sessionToken
      },
      sesi: {
        id_sesi: sesi.ID_Sesi,
        nama_ujian: sesi.Nama_Ujian,
        mapel: sesi.Mapel,
        durasi_menit: Number(sesi.Durasi_Menit),
        interval_capture: Number(sesi.Interval_Capture_Detik || 60),
        acak_soal: sesi.Acak_Soal === true || String(sesi.Acak_Soal).toUpperCase() === 'TRUE',
        acak_opsi: sesi.Acak_Opsi === true || String(sesi.Acak_Opsi).toUpperCase() === 'TRUE'
      },
      progress: {
        id_log: jaw.ID_Log,
        jawaban_json: safeJsonParse(jaw.Jawaban_JSON, { answers: {}, ragu: {}, tab_switches: 0 }),
        sisa_waktu: Number(jaw.Sisa_Waktu || defaultDurationSec)
      },
      config: getConfigMap()
    }
  };
}

// ============================================================================
// SISWA EXAM: GET SOAL, SYNC JAWABAN, SUBMIT, UPLOAD CAPTURE
// ============================================================================

function getSoalSiswa(data) {
  const idSesi = data.id_sesi;
  const soalList = getSoalBySesiCached(idSesi);

  // Strip kunci jawaban agar aman
  const safeSoal = soalList.map(s => ({
    id_soal: s.ID_Soal,
    nomor: Number(s.Nomor),
    tipe_soal: s.Tipe_Soal,
    pertanyaan_html: s.Pertanyaan_HTML,
    url_gambar: s.URL_Gambar || '',
    opsi: safeJsonParse(s.Opsi_JSON, []),
    bobot: Number(s.Bobot || 1)
  }));

  return { status: 'ok', data: safeSoal };
}

function syncJawaban(data, isFinish) {
  const idSesi = String(data.id_sesi || '');
  const username = String(data.username || '');
  const clientPayload = data.jawaban_data || { answers: {}, ragu: {}, tab_switches: 0 };
  const sisaWaktu = Number(data.sisa_waktu || 0);

  if (!idSesi || !username) {
    return { status: 'error', message: 'Data sesi atau username tidak valid.' };
  }

  const jawSheet = getSheet(SHEETS.JAWABAN_SISWA);
  const jawRows = sheetToObjects(jawSheet);
  const row = jawRows.find(j => String(j.ID_Sesi) === idSesi && String(j.Username) === username);

  if (!row) {
    return { status: 'error', message: 'Record ujian siswa tidak ditemukan.' };
  }

  if (String(row.Status_Ujian) === 'Selesai') {
    return { status: 'ok', message: 'Ujian sudah berstatus Selesai.', already_finished: true };
  }

  const existingJson = safeJsonParse(row.Jawaban_JSON, {});
  const mergedJson = {
    answers: clientPayload.answers || {},
    ragu: clientPayload.ragu || {},
    tab_switches: Number(clientPayload.tab_switches || 0),
    manual_scores: existingJson.manual_scores || {}
  };

  const soalList = getSoalBySesiCached(idSesi);
  const nilai = hitungNilaiOtomatis(soalList, mergedJson);

  const rowIdx = row._rowIndex;
  jawSheet.getRange(rowIdx, 5).setValue(JSON.stringify(mergedJson)); // Jawaban_JSON
  jawSheet.getRange(rowIdx, 6).setValue(nilai); // Nilai_Otomatis
  jawSheet.getRange(rowIdx, 10).setValue(Math.max(0, sisaWaktu)); // Sisa_Waktu

  if (isFinish) {
    jawSheet.getRange(rowIdx, 7).setValue('Selesai'); // Status_Ujian
    jawSheet.getRange(rowIdx, 9).setValue(new Date().toISOString()); // Waktu_Selesai

    // Set user status to LOGOUT so they don't stay locked
    const usersSheet = getSheet(SHEETS.USERS);
    const users = sheetToObjects(usersSheet);
    const u = users.find(x => String(x.Username) === username);
    if (u) {
      usersSheet.getRange(u._rowIndex, 7).setValue('LOGOUT');
      usersSheet.getRange(u._rowIndex, 8).setValue('');
    }
  }

  return {
    status: 'ok',
    message: isFinish ? 'Ujian berhasil dikumpulkan.' : 'Tersimpan',
    nilai: nilai,
    timestamp: new Date().toISOString()
  };
}

function hitungNilaiOtomatis(soalList, jawabanObj) {
  if (!soalList || soalList.length === 0) return 0;
  const answers = jawabanObj.answers || {};
  const manualScores = jawabanObj.manual_scores || {};

  let totalBobot = 0;
  let totalEarned = 0;

  soalList.forEach(s => {
    const bobot = Number(s.Bobot || 1);
    totalBobot += bobot;

    const id = s.ID_Soal;
    const tipe = String(s.Tipe_Soal || '').toUpperCase();
    const kunci = safeJsonParse(s.Kunci_Jawaban_JSON, null);
    const jwb = answers[id];

    if (jwb === undefined || jwb === null || jwb === '') {
      // Cek jika ada nilai manual untuk uraian
      if (tipe === 'URAIAN' && manualScores[id] !== undefined) {
        totalEarned += Math.min(bobot, Math.max(0, Number(manualScores[id])));
      }
      return;
    }

    if (tipe === 'PG') {
      if (String(jwb).trim().toUpperCase() === String(kunci).trim().toUpperCase()) {
        totalEarned += bobot;
      }
    } else if (tipe === 'PGK') {
      const kArr = (Array.isArray(kunci) ? kunci : []).map(x => String(x).trim().toUpperCase()).sort();
      const jArr = (Array.isArray(jwb) ? jwb : []).map(x => String(x).trim().toUpperCase()).sort();
      if (kArr.length > 0 && kArr.length === jArr.length && kArr.every((v, i) => v === jArr[i])) {
        totalEarned += bobot;
      }
    } else if (tipe === 'BS') {
      // kunci: { "0": "B", "1": "S" } atau array ["B", "S"]
      const kObj = kunci || {};
      const keys = Object.keys(kObj);
      if (keys.length > 0) {
        let benarCount = 0;
        keys.forEach(k => {
          if (String((jwb || {})[k] || '').toUpperCase() === String(kObj[k]).toUpperCase()) {
            benarCount++;
          }
        });
        totalEarned += (benarCount / keys.length) * bobot;
      }
    } else if (tipe === 'MATCH') {
      // kunci: { "K1": "P2", "K2": "P1" }
      const kObj = kunci || {};
      const keys = Object.keys(kObj);
      if (keys.length > 0) {
        let benarCount = 0;
        keys.forEach(k => {
          if (String((jwb || {})[k] || '') === String(kObj[k])) {
            benarCount++;
          }
        });
        totalEarned += (benarCount / keys.length) * bobot;
      }
    } else if (tipe === 'ISIAN') {
      const jStr = String(jwb).trim().toLowerCase();
      const validAnswers = Array.isArray(kunci)
        ? kunci.map(x => String(x).trim().toLowerCase())
        : String(kunci || '').split('|').map(x => x.trim().toLowerCase()).filter(Boolean);
      if (validAnswers.includes(jStr)) {
        totalEarned += bobot;
      }
    } else if (tipe === 'URAIAN') {
      if (manualScores[id] !== undefined) {
        totalEarned += Math.min(bobot, Math.max(0, Number(manualScores[id])));
      }
    }
  });

  if (totalBobot <= 0) return 0;
  return Math.round((totalEarned / totalBobot) * 10000) / 100; // Skala 0 - 100 (2 desimal)
}

function uploadCapture(data) {
  const idSesi = data.id_sesi;
  const username = data.username;
  const nama = data.nama || username;
  const base64 = data.image_base64;

  if (!base64 || !idSesi || !username) {
    return { status: 'error', message: 'Data capture tidak lengkap.' };
  }

  const config = getConfigMap();
  const folderId = config.DRIVE_FOLDER_CAPTURE_ID || '';
  const filename = 'CAP_' + idSesi + '_' + username + '_' + Date.now() + '.jpg';
  const fileUrl = saveBase64ToDrive(base64, filename, 'image/jpeg', folderId);

  const logSheet = getSheet(SHEETS.LOG_CAPTURE);
  logSheet.appendRow([new Date().toISOString(), idSesi, username, nama, fileUrl]);

  return { status: 'ok', url: fileUrl };
}

function saveBase64ToDrive(base64Data, filename, mimeType, folderId) {
  const cleanBase64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
  const bytes = Utilities.base64Decode(cleanBase64);
  const blob = Utilities.newBlob(bytes, mimeType || 'image/jpeg', filename);

  let folder;
  if (folderId && String(folderId).trim() !== '') {
    folder = DriveApp.getFolderById(String(folderId).trim());
  } else {
    folder = DriveApp.getRootFolder();
  }

  const file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return 'https://lh3.googleusercontent.com/d/' + file.getId();
}

// ============================================================================
// GURU: MANAJEMEN SESI, BANK SOAL, MONITORING & KOREKSI
// ============================================================================

function saveSesi(data) {
  const sheet = getSheet(SHEETS.SESI_UJIAN);
  const rows = sheetToObjects(sheet);
  const isEdit = Boolean(data.ID_Sesi);
  const idSesi = isEdit ? data.ID_Sesi : generateId('SESI');

  const rowValues = [
    idSesi,
    data.Nama_Ujian || '',
    data.Mapel || '',
    String(data.Token || '').trim().toUpperCase(),
    Number(data.Durasi_Menit || 60),
    data.Waktu_Mulai || '',
    data.Waktu_Selesai || '',
    data.Status || 'Nonaktif',
    Number(data.Interval_Capture_Detik || 60),
    Boolean(data.Acak_Soal),
    Boolean(data.Acak_Opsi),
    data.Pembuat_Guru || ''
  ];

  if (isEdit) {
    const existing = rows.find(r => String(r.ID_Sesi) === String(idSesi));
    if (!existing) return { status: 'error', message: 'Sesi tidak ditemukan.' };
    sheet.getRange(existing._rowIndex, 1, 1, rowValues.length).setValues([rowValues]);
  } else {
    sheet.appendRow(rowValues);
  }

  CacheService.getScriptCache().remove('CACHE_SESI_ALL');
  return { status: 'ok', message: 'Sesi ujian berhasil disimpan.', id_sesi: idSesi };
}

function deleteSesi(data) {
  const sheet = getSheet(SHEETS.SESI_UJIAN);
  const rows = sheetToObjects(sheet);
  const existing = rows.find(r => String(r.ID_Sesi) === String(data.id_sesi));
  if (!existing) return { status: 'error', message: 'Sesi tidak ditemukan.' };

  sheet.deleteRow(existing._rowIndex);
  CacheService.getScriptCache().remove('CACHE_SESI_ALL');
  return { status: 'ok', message: 'Sesi ujian dihapus.' };
}

function uploadGambarSoal(data) {
  if (!data.image_base64) return { status: 'error', message: 'Gambar kosong.' };
  const config = getConfigMap();
  const folderId = config.DRIVE_FOLDER_SOAL_ID || '';
  const mime = data.mime_type || 'image/png';
  const ext = mime.split('/')[1] || 'png';
  const filename = 'SOAL_' + Date.now() + '.' + ext;
  const url = saveBase64ToDrive(data.image_base64, filename, mime, folderId);
  return { status: 'ok', url: url };
}

function saveSoal(data) {
  const sheet = getSheet(SHEETS.BANK_SOAL);
  const rows = sheetToObjects(sheet);
  const isEdit = Boolean(data.ID_Soal);
  const idSoal = isEdit ? data.ID_Soal : generateId('SOAL');

  const rowValues = [
    idSoal,
    data.ID_Sesi,
    Number(data.Nomor || 1),
    data.Tipe_Soal || 'PG',
    data.Pertanyaan_HTML || '',
    data.URL_Gambar || '',
    typeof data.Opsi_JSON === 'string' ? data.Opsi_JSON : JSON.stringify(data.Opsi_JSON || []),
    typeof data.Kunci_Jawaban_JSON === 'string' ? data.Kunci_Jawaban_JSON : JSON.stringify(data.Kunci_Jawaban_JSON || ''),
    Number(data.Bobot || 1)
  ];

  if (isEdit) {
    const existing = rows.find(r => String(r.ID_Soal) === String(idSoal));
    if (!existing) return { status: 'error', message: 'Soal tidak ditemukan.' };
    sheet.getRange(existing._rowIndex, 1, 1, rowValues.length).setValues([rowValues]);
  } else {
    sheet.appendRow(rowValues);
  }

  CacheService.getScriptCache().remove('CACHE_SOAL_' + data.ID_Sesi);
  return { status: 'ok', message: 'Soal berhasil disimpan.', id_soal: idSoal };
}

function deleteSoal(data) {
  const sheet = getSheet(SHEETS.BANK_SOAL);
  const rows = sheetToObjects(sheet);
  const existing = rows.find(r => String(r.ID_Soal) === String(data.id_soal));
  if (!existing) return { status: 'error', message: 'Soal tidak ditemukan.' };

  const idSesi = existing.ID_Sesi;
  sheet.deleteRow(existing._rowIndex);
  CacheService.getScriptCache().remove('CACHE_SOAL_' + idSesi);
  return { status: 'ok', message: 'Soal dihapus.' };
}

function getMonitoring(data) {
  const idSesi = String(data.id_sesi || '');
  const jawRows = sheetToObjects(getSheet(SHEETS.JAWABAN_SISWA))
    .filter(j => String(j.ID_Sesi) === idSesi);
  const soalList = getSoalBySesiCached(idSesi);

  return {
    status: 'ok',
    data: {
      peserta: jawRows.map(j => ({
        id_log: j.ID_Log,
        username: j.Username,
        nama_siswa: j.Nama_Siswa,
        jawaban: safeJsonParse(j.Jawaban_JSON, {}),
        nilai: Number(j.Nilai_Otomatis || 0),
        status: j.Status_Ujian,
        waktu_mulai: j.Waktu_Mulai,
        waktu_selesai: j.Waktu_Selesai,
        sisa_waktu: Number(j.Sisa_Waktu || 0)
      })),
      soal: soalList
    }
  };
}

function getCaptures(data) {
  const idSesi = String(data.id_sesi || '');
  const rows = sheetToObjects(getSheet(SHEETS.LOG_CAPTURE))
    .filter(c => String(c.ID_Sesi) === idSesi)
    .reverse(); // Terbaru di atas
  return { status: 'ok', data: rows };
}

function saveManualGrade(data) {
  const idLog = String(data.id_log || '');
  const manualScores = data.manual_scores || {};

  const jawSheet = getSheet(SHEETS.JAWABAN_SISWA);
  const rows = sheetToObjects(jawSheet);
  const row = rows.find(r => String(r.ID_Log) === idLog);
  if (!row) return { status: 'error', message: 'Data jawaban siswa tidak ditemukan.' };

  const jawJson = safeJsonParse(row.Jawaban_JSON, { answers: {}, ragu: {}, manual_scores: {} });
  jawJson.manual_scores = Object.assign({}, jawJson.manual_scores || {}, manualScores);

  const soalList = getSoalBySesiCached(row.ID_Sesi);
  const newNilai = hitungNilaiOtomatis(soalList, jawJson);

  jawSheet.getRange(row._rowIndex, 5).setValue(JSON.stringify(jawJson));
  jawSheet.getRange(row._rowIndex, 6).setValue(newNilai);

  return { status: 'ok', message: 'Nilai manual disimpan.', nilai: newNilai };
}

// ============================================================================
// ADMIN: MANAJEMEN USER, RESET LOGIN, CONFIG
// ============================================================================

function getUsersList() {
  return sheetToObjects(getSheet(SHEETS.USERS));
}

function saveUser(data) {
  const sheet = getSheet(SHEETS.USERS);
  const rows = sheetToObjects(sheet);
  const isEdit = Boolean(data.ID);
  const id = isEdit ? data.ID : generateId('USR');

  if (!isEdit) {
    const dup = rows.find(r => String(r.Username) === String(data.Username).trim());
    if (dup) return { status: 'error', message: 'Username "' + data.Username + '" sudah digunakan.' };
  }

  const rowValues = [
    id,
    String(data.Username || '').trim(),
    String(data.Password || '').trim(),
    String(data.Nama || '').trim(),
    String(data.Role || 'siswa').toLowerCase(),
    String(data.Kelas || '-').trim(),
    data.Status_Login || 'LOGOUT',
    data.Session_Token || ''
  ];

  if (isEdit) {
    const existing = rows.find(r => String(r.ID) === String(id));
    if (!existing) return { status: 'error', message: 'User tidak ditemukan.' };
    sheet.getRange(existing._rowIndex, 1, 1, rowValues.length).setValues([rowValues]);
  } else {
    sheet.appendRow(rowValues);
  }

  return { status: 'ok', message: 'Data user berhasil disimpan.' };
}

function deleteUser(data) {
  const sheet = getSheet(SHEETS.USERS);
  const rows = sheetToObjects(sheet);
  const existing = rows.find(r => String(r.ID) === String(data.id));
  if (!existing) return { status: 'error', message: 'User tidak ditemukan.' };
  sheet.deleteRow(existing._rowIndex);
  return { status: 'ok', message: 'User berhasil dihapus.' };
}

function importUsers(data) {
  const list = data.users || [];
  if (!list.length) return { status: 'error', message: 'Data import kosong.' };

  const sheet = getSheet(SHEETS.USERS);
  const existingUsernames = new Set(sheetToObjects(sheet).map(u => String(u.Username)));
  const toAppend = [];

  list.forEach(u => {
    const uname = String(u.Username || '').trim();
    if (!uname || existingUsernames.has(uname)) return;
    existingUsernames.add(uname);
    toAppend.push([
      generateId('USR'),
      uname,
      String(u.Password || '123456').trim(),
      String(u.Nama || uname).trim(),
      String(u.Role || 'siswa').toLowerCase(),
      String(u.Kelas || '-').trim(),
      'LOGOUT',
      ''
    ]);
  });

  if (toAppend.length > 0) {
    sheet.getRange(sheet.getLastRow() + 1, 1, toAppend.length, 8).setValues(toAppend);
  }

  return { status: 'ok', message: toAppend.length + ' user berhasil diimport (duplikat dilewati).' };
}

function resetLoginSiswa(data) {
  const sheet = getSheet(SHEETS.USERS);
  const rows = sheetToObjects(sheet);
  const user = rows.find(r => String(r.Username) === String(data.username) || String(r.ID) === String(data.id));
  if (!user) return { status: 'error', message: 'User tidak ditemukan.' };

  sheet.getRange(user._rowIndex, 7).setValue('LOGOUT');
  sheet.getRange(user._rowIndex, 8).setValue('');
  return { status: 'ok', message: 'Status login ' + user.Nama + ' berhasil di-reset.' };
}

function saveConfig(data) {
  const sheet = getSheet(SHEETS.CONFIG);
  const rows = sheetToObjects(sheet);
  const entries = data.config || {};

  Object.keys(entries).forEach(key => {
    const existing = rows.find(r => String(r.Key) === key);
    if (existing) {
      sheet.getRange(existing._rowIndex, 2).setValue(entries[key]);
    } else {
      sheet.appendRow([key, entries[key]]);
    }
  });

  CacheService.getScriptCache().remove('CACHE_CONFIG');
  return { status: 'ok', message: 'Konfigurasi sistem berhasil disimpan.' };
}

function safeJsonParse(str, fallback) {
  if (typeof str === 'object' && str !== null) return str;
  try {
    return JSON.parse(str);
  } catch (e) {
    return fallback;
  }
}
