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
  Bank_Soal: ['ID_Soal', 'ID_Sesi', 'Nomor', 'Tipe_Soal', 'Pertanyaan_HTML', 'URL_Gambar', 'Opsi_JSON', 'Kunci_Jawaban_JSON', 'Bobot', 'Pembahasan_HTML'],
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
        return jsonResponse({ status: 'ok', data: getPublicConfigMap() });
      case 'getAdminConfig':
        return jsonResponse({ status: 'ok', data: getConfigMap() });

      // --- AUTHENTICATION ---
      case 'loginSiswa':
        return jsonResponse(withLock(() => loginSiswa(data)));
      case 'logoutSiswa':
        return jsonResponse(withLock(() => logoutSiswa(data)));
      case 'loginStaff':
        return jsonResponse(loginStaff(data));

      // --- SISWA EXAM & DASHBOARD ---
      case 'mulaiUjianSiswa':
        return jsonResponse(withLock(() => mulaiUjianSiswa(data)));
      case 'getPembahasanSiswa':
        return jsonResponse(getPembahasanSiswa(data));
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
      case 'importSoalBatch':
        return jsonResponse(withLock(() => importSoalBatch(data)));
      case 'generateSoalAI':
        return jsonResponse(generateSoalAI(data));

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

  // Pastikan Bank_Soal punya kolom Pembahasan_HTML jika sheet sudah ada
  const bankSheet = ss.getSheetByName(SHEETS.BANK_SOAL);
  if (bankSheet && bankSheet.getLastColumn() < 10) {
    bankSheet.getRange(1, 10).setValue('Pembahasan_HTML').setFontWeight('bold').setBackground('#e2e8f0');
  }

  // Seed default Config jika kosong
  const configSheet = ss.getSheetByName(SHEETS.CONFIG);
  if (configSheet.getLastRow() < 2) {
    configSheet.appendRow(['DRIVE_FOLDER_SOAL_ID', '1PyJe36QKyxtn_1CkiXtSpA8TDtIWmoME']);
    configSheet.appendRow(['DRIVE_FOLDER_CAPTURE_ID', '17JnCDGJ4pa1GSMocuA9H28SueCOijPv3']);
    configSheet.appendRow(['NAMA_SEKOLAH', 'SMA NEGERI UNGGULAN - CBT TKA']);
    configSheet.appendRow(['LOGIN_LOGO_URL', '']);
    configSheet.appendRow(['LOGIN_TITLE', 'CBT TKA PRO']);
    configSheet.appendRow(['LOGIN_SUBTITLE', 'Tes Kemampuan Akademik Berbasis Komputer']);
    configSheet.appendRow(['AI_DEFAULT_PROVIDER', 'gemini']);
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

function getPublicConfigMap() {
  const full = getConfigMap();
  return {
    NAMA_SEKOLAH: full.NAMA_SEKOLAH || 'CBT TKA PRO',
    LOGIN_LOGO_URL: full.LOGIN_LOGO_URL || '',
    LOGIN_TITLE: full.LOGIN_TITLE || 'CBT TKA PRO',
    LOGIN_SUBTITLE: full.LOGIN_SUBTITLE || 'Tes Kemampuan Akademik Berbasis Komputer',
    DRIVE_FOLDER_SOAL_ID: full.DRIVE_FOLDER_SOAL_ID || '',
    DRIVE_FOLDER_CAPTURE_ID: full.DRIVE_FOLDER_CAPTURE_ID || '',
    AI_DEFAULT_PROVIDER: full.AI_DEFAULT_PROVIDER || 'gemini',
    HAS_GROQ: Boolean(full.AI_GROQ_KEY),
    HAS_GEMINI: Boolean(full.AI_GEMINI_KEY),
    HAS_DEEPSEEK: Boolean(full.AI_DEEPSEEK_KEY)
  };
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
  const clientSessionToken = String(data.session_token || '').trim();

  if (!username || !password) {
    return { status: 'error', message: 'Username dan Password wajib diisi.' };
  }

  // 1. Cek User Siswa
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

  // 2. Cek Status Login (Anti double-login)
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

  // 3. Ambil Daftar Ujian Aktif & History Nilai Siswa
  const allSesi = getAllSesiCached();
  const jawRows = sheetToObjects(getSheet(SHEETS.JAWABAN_SISWA))
    .filter(j => String(j.Username) === username);

  const jawMap = {};
  jawRows.forEach(j => { jawMap[String(j.ID_Sesi)] = j; });

  const activeSessions = allSesi
    .filter(s => String(s.Status) === 'Aktif')
    .map(s => {
      const j = jawMap[String(s.ID_Sesi)];
      return {
        id_sesi: s.ID_Sesi,
        nama_ujian: s.Nama_Ujian,
        mapel: s.Mapel,
        durasi_menit: Number(s.Durasi_Menit || 60),
        status_pengerjaan: j ? j.Status_Ujian : 'Belum Mulai'
      };
    });

  const sesiMap = {};
  allSesi.forEach(s => { sesiMap[String(s.ID_Sesi)] = s; });

  const history = jawRows
    .filter(j => String(j.Status_Ujian) === 'Selesai')
    .map(j => {
      const s = sesiMap[String(j.ID_Sesi)] || {};
      return {
        id_log: j.ID_Log,
        id_sesi: j.ID_Sesi,
        nama_ujian: s.Nama_Ujian || j.ID_Sesi,
        mapel: s.Mapel || '-',
        nilai: Number(j.Nilai_Otomatis || 0),
        waktu_mulai: j.Waktu_Mulai,
        waktu_selesai: j.Waktu_Selesai
      };
    })
    .reverse();

  return {
    status: 'ok',
    data: {
      user: {
        username: user.Username,
        nama: user.Nama,
        kelas: user.Kelas,
        session_token: sessionToken
      },
      active_sessions: activeSessions,
      history: history,
      config: getPublicConfigMap()
    }
  };
}

function logoutSiswa(data) {
  const username = String(data.username || '').trim();
  const usersSheet = getSheet(SHEETS.USERS);
  const users = sheetToObjects(usersSheet);
  const user = users.find(u => String(u.Username) === username);
  if (user) {
    usersSheet.getRange(user._rowIndex, 7).setValue('LOGOUT');
    usersSheet.getRange(user._rowIndex, 8).setValue('');
  }
  return { status: 'ok', message: 'Berhasil logout.' };
}

function mulaiUjianSiswa(data) {
  const username = String(data.username || '').trim();
  const idSesi = String(data.id_sesi || '').trim();

  const allSesi = getAllSesiCached();
  const sesi = allSesi.find(s => String(s.ID_Sesi) === idSesi && String(s.Status) === 'Aktif');
  if (!sesi) {
    return { status: 'error', message: 'Sesi ujian tidak ditemukan atau sudah tidak aktif.' };
  }

  const users = sheetToObjects(getSheet(SHEETS.USERS));
  const user = users.find(u => String(u.Username) === username);
  if (!user) return { status: 'error', message: 'User tidak ditemukan.' };

  const jawSheet = getSheet(SHEETS.JAWABAN_SISWA);
  const jawRows = sheetToObjects(jawSheet);
  let jaw = jawRows.find(j => String(j.ID_Sesi) === idSesi && String(j.Username) === username);

  if (jaw && String(jaw.Status_Ujian) === 'Selesai') {
    return { status: 'error', message: 'Anda sudah menyelesaikan ujian ini.' };
  }

  const nowIso = new Date().toISOString();
  const defaultDurationSec = Number(sesi.Durasi_Menit || 60) * 60;

  if (!jaw) {
    const newIdLog = generateId('LOG');
    const initJson = JSON.stringify({ answers: {}, ragu: {}, manual_scores: {}, tab_switches: 0 });
    jawSheet.appendRow([
      newIdLog, idSesi, username, user.Nama, initJson, 0, 'Mengerjakan', nowIso, '', defaultDurationSec
    ]);
    jaw = { ID_Log: newIdLog, Jawaban_JSON: initJson, Sisa_Waktu: defaultDurationSec };
  }

  const soalRes = getSoalSiswa({ id_sesi: idSesi });

  return {
    status: 'ok',
    data: {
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
      soal: soalRes.data
    }
  };
}

function getPembahasanSiswa(data) {
  const username = String(data.username || '').trim();
  const idSesi = String(data.id_sesi || '').trim();

  const jawRows = sheetToObjects(getSheet(SHEETS.JAWABAN_SISWA));
  const jaw = jawRows.find(j => String(j.ID_Sesi) === idSesi && String(j.Username) === username);

  if (!jaw || String(jaw.Status_Ujian) !== 'Selesai') {
    return { status: 'error', message: 'Pembahasan hanya dapat dibuka setelah ujian berstatus Selesai.' };
  }

  const soalList = getSoalBySesiCached(idSesi).map(s => ({
    id_soal: s.ID_Soal,
    nomor: Number(s.Nomor),
    tipe_soal: s.Tipe_Soal,
    pertanyaan_html: s.Pertanyaan_HTML,
    url_gambar: s.URL_Gambar || '',
    opsi: safeJsonParse(s.Opsi_JSON, []),
    kunci: safeJsonParse(s.Kunci_Jawaban_JSON, ''),
    bobot: Number(s.Bobot || 1),
    pembahasan_html: s.Pembahasan_HTML || ''
  }));

  const jawJson = safeJsonParse(jaw.Jawaban_JSON, { answers: {} });

  return {
    status: 'ok',
    data: {
      nilai: Number(jaw.Nilai_Otomatis || 0),
      answers: jawJson.answers || {},
      soal: soalList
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
    Number(data.Bobot || 1),
    data.Pembahasan_HTML || ''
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

function importSoalBatch(data) {
  const idSesi = String(data.id_sesi || '');
  const list = data.soal_list || [];
  if (!idSesi || !list.length) {
    return { status: 'error', message: 'Sesi atau daftar soal kosong.' };
  }

  const sheet = getSheet(SHEETS.BANK_SOAL);
  const rowsToAppend = list.map((s, idx) => [
    generateId('SOAL'),
    idSesi,
    Number(s.Nomor || (idx + 1)),
    String(s.Tipe_Soal || 'PG').toUpperCase(),
    s.Pertanyaan_HTML || '',
    s.URL_Gambar || '',
    typeof s.Opsi_JSON === 'string' ? s.Opsi_JSON : JSON.stringify(s.Opsi_JSON || []),
    typeof s.Kunci_Jawaban_JSON === 'string' ? s.Kunci_Jawaban_JSON : JSON.stringify(s.Kunci_Jawaban_JSON || ''),
    Number(s.Bobot || 1),
    s.Pembahasan_HTML || ''
  ]);

  sheet.getRange(sheet.getLastRow() + 1, 1, rowsToAppend.length, 10).setValues(rowsToAppend);
  CacheService.getScriptCache().remove('CACHE_SOAL_' + idSesi);
  return { status: 'ok', message: `${rowsToAppend.length} soal berhasil diimport ke Bank Soal.` };
}

function generateSoalAI(data) {
  const config = getConfigMap();
  const provider = String(data.provider || config.AI_DEFAULT_PROVIDER || 'gemini').toLowerCase();
  const mapel = data.mapel || 'Umum';
  const topik = data.topik || 'Materi Pokok';
  const jumlah = Math.min(20, Math.max(1, Number(data.jumlah || 5)));
  const tipe = String(data.tipe || 'PG').toUpperCase();
  const tingkat = data.tingkat || 'Sedang / TKA';
  const instruksi = data.instruksi || '';

  const systemPrompt = `Anda adalah pembuat soal CBT TKA profesional. Hasilkan TEPAT ${jumlah} soal dalam format JSON ARRAY murni (tanpa teks pembuka/penutup, tanpa markdown).
Setiap elemen array wajib memiliki struktur:
{
  "Nomor": number,
  "Tipe_Soal": "PG" | "PGK" | "BS" | "ISIAN" | "URAIAN",
  "Pertanyaan_HTML": string,
  "Opsi_JSON": array (untuk PG/PGK: [{"key":"A","text":"..."},...]; untuk BS: [{"id":"0","text":"..."},...]; untuk ISIAN/URAIAN: []),
  "Kunci_Jawaban_JSON": string/array/object (untuk PG: "A"; untuk PGK: ["A","C"]; untuk BS: {"0":"B","1":"S"}; untuk ISIAN: "jawaban1|jawaban2"; untuk URAIAN: ""),
  "Bobot": number,
  "Pembahasan_HTML": string (penjelasan ringkas dan jelas mengapa jawaban tersebut benar)
}`;

  const userPrompt = `Buatkan ${jumlah} soal mata pelajaran "${mapel}" tentang topik "${topik}".
Tipe soal: ${tipe === 'CAMPURAN' ? 'Campuran PG, PGK, BS, dan ISIAN' : tipe}.
Tingkat kesulitan: ${tingkat}.
${instruksi ? 'Instruksi tambahan: ' + instruksi : ''}
Kembalikan HANYA JSON Array yang valid.`;

  let rawText = '';

  if (provider === 'groq') {
    const apiKey = config.AI_GROQ_KEY;
    if (!apiKey) return { status: 'error', message: 'API Key Groq belum diatur di Panel Admin.' };
    const resp = UrlFetchApp.fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + apiKey },
      payload: JSON.stringify({
        model: config.AI_GROQ_MODEL || 'llama-3.3-70b-versatile',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        temperature: 0.5
      }),
      muteHttpExceptions: true
    });
    const json = JSON.parse(resp.getContentText());
    if (json.error) return { status: 'error', message: 'Groq Error: ' + json.error.message };
    rawText = json.choices[0].message.content;
  } else if (provider === 'deepseek') {
    const apiKey = config.AI_DEEPSEEK_KEY;
    if (!apiKey) return { status: 'error', message: 'API Key DeepSeek belum diatur di Panel Admin.' };
    const resp = UrlFetchApp.fetch('https://api.deepseek.com/chat/completions', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + apiKey },
      payload: JSON.stringify({
        model: config.AI_DEEPSEEK_MODEL || 'deepseek-chat',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        temperature: 0.5
      }),
      muteHttpExceptions: true
    });
    const json = JSON.parse(resp.getContentText());
    if (json.error) return { status: 'error', message: 'DeepSeek Error: ' + json.error.message };
    rawText = json.choices[0].message.content;
  } else {
    // Gemini Flash
    const apiKey = config.AI_GEMINI_KEY;
    if (!apiKey) return { status: 'error', message: 'API Key Gemini Flash belum diatur di Panel Admin.' };
    const model = config.AI_GEMINI_MODEL || 'gemini-2.0-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({
        contents: [{ parts: [{ text: systemPrompt + '\n\n' + userPrompt }] }],
        generationConfig: { temperature: 0.5, responseMimeType: 'application/json' }
      }),
      muteHttpExceptions: true
    });
    const json = JSON.parse(resp.getContentText());
    if (json.error) return { status: 'error', message: 'Gemini Error: ' + json.error.message };
    rawText = json.candidates[0].content.parts[0].text;
  }

  // Bersihkan markdown fence jika ada
  const cleaned = String(rawText).replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  const parsed = JSON.parse(cleaned);
  if (!Array.isArray(parsed)) {
    return { status: 'error', message: 'Format respons AI bukan array JSON.' };
  }

  return { status: 'ok', data: parsed };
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


// ============================================================================
// SEEDER 100 SOAL SIMULASI (50 MATEMATIKA + 50 BAHASA INDONESIA)
// Dapat dijalankan dari editor Apps Script atau tombol di Dashboard Guru
// ============================================================================

function seedSimulasi100Soal() {
  const sesiSheet = getSheet(SHEETS.SESI_UJIAN);
  const soalSheet = getSheet(SHEETS.BANK_SOAL);

  const existingSesi = sheetToObjects(sesiSheet);
  const existingSoal = sheetToObjects(soalSheet);

  const ID_MTK = 'SESI_SIM_MTK';
  const ID_IND = 'SESI_SIM_IND';

  if (!existingSesi.some(s => String(s.ID_Sesi) === ID_MTK)) {
    sesiSheet.appendRow([
      ID_MTK, 'Simulasi TKA Matematika (50 Soal)', 'Matematika', 'MTK500',
      90, '', '', 'Aktif', 60, false, false, 'guru1'
    ]);
  }
  if (!existingSesi.some(s => String(s.ID_Sesi) === ID_IND)) {
    sesiSheet.appendRow([
      ID_IND, 'Simulasi TKA Bahasa Indonesia (50 Soal)', 'Bahasa Indonesia', 'IND500',
      90, '', '', 'Aktif', 60, false, false, 'guru1'
    ]);
  }

  const hasMtk = existingSoal.some(s => String(s.ID_Sesi) === ID_MTK);
  const hasInd = existingSoal.some(s => String(s.ID_Sesi) === ID_IND);

  const rowsToInsert = [];
  if (!hasMtk) {
    buildSimulasiMatematika(ID_MTK).forEach(r => rowsToInsert.push(r));
  }
  if (!hasInd) {
    buildSimulasiBahasaIndonesia(ID_IND).forEach(r => rowsToInsert.push(r));
  }

  if (rowsToInsert.length > 0) {
    soalSheet.getRange(soalSheet.getLastRow() + 1, 1, rowsToInsert.length, 9).setValues(rowsToInsert);
  }

  clearAllCache();

  return {
    status: 'ok',
    message: rowsToInsert.length > 0
      ? `Berhasil menambahkan ${rowsToInsert.length} soal simulasi (Token MTK: MTK500, Token B.Indo: IND500). Semua soal dapat diedit di Dashboard Guru.`
      : 'Soal simulasi Matematika & Bahasa Indonesia sudah ada di database.'
  };
}

function makePG(idSesi, no, tanya, opsArray, kunci, bobot) {
  const keys = ['A', 'B', 'C', 'D', 'E'];
  const opsi = opsArray.map((t, i) => ({ key: keys[i], text: t }));
  return [generateId('SOAL'), idSesi, no, 'PG', tanya, '', JSON.stringify(opsi), JSON.stringify(kunci), bobot || 2, ''];
}

function makePGK(idSesi, no, tanya, opsArray, kunciArr, bobot) {
  const keys = ['A', 'B', 'C', 'D', 'E'];
  const opsi = opsArray.map((t, i) => ({ key: keys[i], text: t }));
  return [generateId('SOAL'), idSesi, no, 'PGK', tanya, '', JSON.stringify(opsi), JSON.stringify(kunciArr), bobot || 2, ''];
}

function makeBS(idSesi, no, tanya, statements, kunciObj, bobot) {
  const opsi = statements.map((t, i) => ({ id: String(i), text: t }));
  return [generateId('SOAL'), idSesi, no, 'BS', tanya, '', JSON.stringify(opsi), JSON.stringify(kunciObj), bobot || 2, ''];
}

function makeMatch(idSesi, no, tanya, kiriArr, kananArr, kunciObj, bobot) {
  const kiri = kiriArr.map((t, i) => ({ id: 'K' + (i + 1), text: t }));
  const kanan = kananArr.map((t, i) => ({ id: 'P' + (i + 1), text: t }));
  return [generateId('SOAL'), idSesi, no, 'MATCH', tanya, '', JSON.stringify({ kiri: kiri, kanan: kanan }), JSON.stringify(kunciObj), bobot || 2, ''];
}

function makeIsian(idSesi, no, tanya, kunciStr, bobot) {
  return [generateId('SOAL'), idSesi, no, 'ISIAN', tanya, '', '[]', JSON.stringify(kunciStr), bobot || 2, ''];
}

function makeUraian(idSesi, no, tanya, bobot) {
  return [generateId('SOAL'), idSesi, no, 'URAIAN', tanya, '', '[]', '""', bobot || 4, ''];
}

function buildSimulasiMatematika(idSesi) {
  const list = [
    makePG(idSesi, 1, 'Diketahui fungsi f(x) = 3x - 5. Nilai dari f(4) adalah...', ['5', '7', '9', '11', '12'], 'B'),
    makePG(idSesi, 2, 'Akar-akar persamaan kuadrat x² - 7x + 12 = 0 adalah...', ['2 dan 5', '3 dan 4', '-3 dan -4', '2 dan 6', '1 dan 12'], 'B'),
    makePG(idSesi, 3, 'Nilai dari ²log 16 + ³log 27 adalah...', ['5', '6', '7', '8', '9'], 'C'),
    makePG(idSesi, 4, 'Jika suku pertama barisan aritmetika adalah 4 dan bedanya 3, maka suku ke-10 adalah...', ['28', '31', '34', '37', '40'], 'B'),
    makePG(idSesi, 5, 'Nilai dari sin 30° + cos 60° adalah...', ['0', '0,5', '1', '1,5', '2'], 'C'),
    makePG(idSesi, 6, 'Turunan pertama dari fungsi f(x) = 4x³ - 2x² + 5x - 7 adalah...', ['12x² - 4x + 5', '12x² - 2x + 5', '4x² - 4x + 5', '12x³ - 4x + 5', '12x² - 4x - 7'], 'A'),
    makePG(idSesi, 7, 'Hasil dari ∫ (6x² + 4x - 1) dx adalah...', ['2x³ + 2x² - x + C', '3x³ + 2x² - x + C', '6x³ + 4x² - x + C', '2x³ + 4x² - x + C', '12x + 4 + C'], 'A'),
    makePG(idSesi, 8, 'Nilai limit lim (x→2) (x² - 4) / (x - 2) adalah...', ['0', '2', '4', '6', 'Tak hingga'], 'C'),
    makePG(idSesi, 9, 'Sebuah dadu dilempar sekali. Peluang munculnya mata dadu bilangan prima adalah...', ['1/6', '1/3', '1/2', '2/3', '5/6'], 'C'),
    makePG(idSesi, 10, 'Rata-rata dari data: 6, 8, 7, 9, 10 adalah...', ['7', '7,5', '8', '8,5', '9'], 'C'),
    makePG(idSesi, 11, 'Diketahui matriks A = [[2, 3], [1, 4]]. Determinan matriks A adalah...', ['2', '5', '8', '11', '-5'], 'B'),
    makePG(idSesi, 12, 'Himpunan penyelesaian dari 2x + 3 < 11 untuk x bilangan asli adalah...', ['{1, 2, 3}', '{1, 2, 3, 4}', '{0, 1, 2, 3}', '{1, 2}', '{4, 5}'], 'A'),
    makePG(idSesi, 13, 'Jika 2^(x+1) = 32, maka nilai x adalah...', ['2', '3', '4', '5', '6'], 'C'),
    makePG(idSesi, 14, 'Jumlah 5 suku pertama deret geometri 2 + 6 + 18 + ... adalah...', ['162', '242', '244', '484', '121'], 'B'),
    makePG(idSesi, 15, 'Gradien garis yang melalui titik (2, 3) dan (4, 9) adalah...', ['2', '3', '4', '1/3', '-3'], 'B'),
    makePG(idSesi, 16, 'Diketahui f(x) = x + 2 dan g(x) = 3x. Nilai (f ∘ g)(2) adalah...', ['6', '8', '10', '12', '4'], 'B'),
    makePG(idSesi, 17, 'Invers dari fungsi f(x) = 2x - 6 adalah...', ['(x + 6)/2', '(x - 6)/2', '2x + 6', '(x + 3)/2', '(6 - x)/2'], 'A'),
    makePG(idSesi, 18, 'Panjang sisi miring segitiga siku-siku dengan sisi penyiku 6 cm dan 8 cm adalah...', ['9 cm', '10 cm', '12 cm', '14 cm', '15 cm'], 'B'),
    makePG(idSesi, 19, 'Banyaknya cara menyusun 4 buku berbeda pada sebuah rak adalah...', ['12', '16', '24', '32', '64'], 'C'),
    makePG(idSesi, 20, 'Nilai dari tan 45° × cos 0° adalah...', ['0', '1/2', '1', '√2', '√3'], 'C'),
    makePG(idSesi, 21, 'Diketahui sistem persamaan 2x + y = 7 dan x - y = 2. Nilai x + y adalah...', ['4', '5', '6', '7', '3'], 'A'),
    makePG(idSesi, 22, 'Persamaan lingkaran yang berpusat di (0,0) dan berjari-jari 5 adalah...', ['x² + y² = 5', 'x² + y² = 10', 'x² + y² = 25', 'x² + y² = 50', 'x² - y² = 25'], 'C'),
    makePG(idSesi, 23, 'Median dari data: 3, 5, 7, 8, 10, 12, 15 adalah...', ['7', '8', '9', '10', '7,5'], 'B'),
    makePG(idSesi, 24, 'Nilai dari ⁵log 125 - ⁵log 5 adalah...', ['1', '2', '3', '4', '5'], 'B'),
    makePG(idSesi, 25, 'Panjang diagonal ruang kubus dengan panjang rusuk 6 cm adalah...', ['6 cm', '6√2 cm', '6√3 cm', '12 cm', '3√6 cm'], 'C'),
    makePG(idSesi, 26, 'Jika vektor a = (3, 4) dan b = (1, -2), maka a · b adalah...', ['-5', '-1', '5', '11', '0'], 'A'),
    makePG(idSesi, 27, 'Banyaknya kombinasi 2 orang yang dipilih dari 5 orang adalah...', ['5', '10', '15', '20', '25'], 'B'),
    makePG(idSesi, 28, 'Nilai maksimum dari f(x, y) = 3x + 2y pada titik pojok (0,0), (4,0), (2,3), (0,4) adalah...', ['8', '10', '12', '14', '16'], 'C'),
    makePG(idSesi, 29, 'Suku ke-6 dari barisan bilangan 1, 4, 9, 16, 25, ... adalah...', ['30', '35', '36', '42', '49'], 'C'),
    makePG(idSesi, 30, 'Nilai dari lim (x→∞) (6x² + 3x) / (2x² - 5) adalah...', ['0', '2', '3', '6', '∞'], 'C'),
    makePG(idSesi, 31, 'Jika sin A = 3/5 (A sudut lancip), maka nilai cos A adalah...', ['3/5', '4/5', '5/4', '3/4', '4/3'], 'B'),
    makePG(idSesi, 32, 'Volume tabung dengan jari-jari 7 cm dan tinggi 10 cm (π = 22/7) adalah...', ['770 cm³', '1.440 cm³', '1.540 cm³', '1.760 cm³', '440 cm³'], 'C'),
    makePG(idSesi, 33, 'Bentuk sederhana dari (2³ × 2⁴) / 2⁵ adalah...', ['2', '4', '8', '16', '32'], 'B'),
    makePG(idSesi, 34, 'Modus dari data: 4, 5, 5, 6, 7, 7, 7, 8, 9 adalah...', ['5', '6', '7', '8', '9'], 'C'),
    makePG(idSesi, 35, 'Titik puncak grafik fungsi kuadrat f(x) = x² - 4x + 7 adalah...', ['(2, 3)', '(-2, 3)', '(2, 7)', '(4, 7)', '(-2, 19)'], 'A'),

    // PGK (5 Soal)
    makePGK(idSesi, 36, 'Manakah pernyataan yang BENAR mengenai fungsi kuadrat f(x) = x² - 6x + 8?', [
      'Grafik terbuka ke atas',
      'Memotong sumbu X di x = 2 dan x = 4',
      'Sumbu simetri adalah x = -3',
      'Memotong sumbu Y di (0, 8)',
      'Nilai diskriminan kurang dari 0'
    ], ['A', 'B', 'D']),
    makePGK(idSesi, 37, 'Bilangan berikut yang merupakan penyelesaian dari pertidaksamaan 3x - 2 ≥ 7 adalah...', [
      '1', '2', '3', '4', '5'
    ], ['C', 'D', 'E']),
    makePGK(idSesi, 38, 'Diketahui dua buah dadu dilempar bersamaan. Kejadian yang memiliki peluang 1/6 adalah...', [
      'Muncul mata dadu berjumlah 7',
      'Muncul mata dadu kembar (sama)',
      'Muncul mata dadu berjumlah 2',
      'Muncul mata dadu berjumlah 12',
      'Muncul mata dadu berjumlah 10'
    ], ['A', 'B']),
    makePGK(idSesi, 39, 'Sifat-sifat yang berlaku pada operasi matriks persegi ordo 2×2 adalah...', [
      'A + B = B + A',
      'A × B selalu sama dengan B × A',
      '(A + B) + C = A + (B + C)',
      'det(A × B) = det(A) × det(B)',
      'Setiap matriks memiliki invers'
    ], ['A', 'C', 'D']),
    makePGK(idSesi, 40, 'Nilai sudut yang memiliki nilai sin x = 1/2 untuk 0° ≤ x ≤ 360° adalah...', [
      '30°', '60°', '120°', '150°', '210°'
    ], ['A', 'D']),

    // Benar / Salah (4 Soal)
    makeBS(idSesi, 41, 'Tentukan Benar atau Salah untuk setiap pernyataan sifat logaritma berikut:', [
      '²log 8 = 3',
      '³log 1 = 1',
      '⁵log 25 + ⁵log 5 = 3',
      '¹⁰log 100 = 2'
    ], { '0': 'B', '1': 'S', '2': 'B', '3': 'B' }),
    makeBS(idSesi, 42, 'Diberikan barisan aritmetika: 5, 9, 13, 17, ... Tentukan Benar atau Salah:', [
      'Suku pertama (a) adalah 5',
      'Beda (b) adalah 4',
      'Suku ke-5 adalah 20',
      'Suku ke-10 adalah 41'
    ], { '0': 'B', '1': 'B', '2': 'S', '3': 'B' }),
    makeBS(idSesi, 43, 'Perhatikan data nilai ulangan: 70, 80, 80, 90, 100. Tentukan Benar atau Salah:', [
      'Modus data tersebut adalah 80',
      'Median data tersebut adalah 80',
      'Rata-rata data tersebut adalah 85',
      'Jangkauan (range) data adalah 30'
    ], { '0': 'B', '1': 'B', '2': 'S', '3': 'B' }),
    makeBS(idSesi, 44, 'Tentukan Benar atau Salah mengenai bangun ruang kubus dengan rusuk 4 cm:', [
      'Banyaknya rusuk kubus adalah 12',
      'Luas permukaan kubus adalah 96 cm²',
      'Volume kubus adalah 64 cm³',
      'Panjang diagonal sisi adalah 4√3 cm'
    ], { '0': 'B', '1': 'B', '2': 'B', '3': 'S' }),

    // Menjodohkan (3 Soal)
    makeMatch(idSesi, 45, 'Pasangkan fungsi f(x) di sebelah kiri dengan turunan pertamanya f\'(x) di sebelah kanan:', [
      'f(x) = x³',
      'f(x) = 5x²',
      'f(x) = 7x - 4'
    ], [
      '7',
      '3x²',
      '10x'
    ], { K1: 'P2', K2: 'P3', K3: 'P1' }),
    makeMatch(idSesi, 46, 'Pasangkan ekspresi trigonometri kiri dengan nilainya di kanan:', [
      'sin 90°',
      'cos 60°',
      'tan 45°'
    ], [
      '1/2',
      '1',
      '0'
    ], { K1: 'P2', K2: 'P1', K3: 'P2' }),
    makeMatch(idSesi, 47, 'Pasangkan bangun datar kiri dengan rumus luasnya di kanan:', [
      'Persegi Panjang',
      'Segitiga',
      'Lingkaran'
    ], [
      'π × r²',
      'p × l',
      '1/2 × a × t'
    ], { K1: 'P2', K2: 'P3', K3: 'P1' }),

    // Isian Singkat (2 Soal)
    makeIsian(idSesi, 48, 'Jika f(x) = 2x + 5 dan f(a) = 15, maka nilai a adalah ... (tulis angka saja)', '5'),
    makeIsian(idSesi, 49, 'Nilai determinan dari matriks [[5, 2], [3, 4]] adalah ... (tulis angka saja)', '14'),

    // Uraian (1 Soal)
    makeUraian(idSesi, 50, 'Sebuah toko menjual 2 buku dan 3 pensil seharga Rp16.000, sedangkan 1 buku dan 2 pensil seharga Rp9.500. Tentukan harga 1 buku dan 1 pensil beserta langkah penyelesaiannya!', 4)
  ];
  return list;
}

function buildSimulasiBahasaIndonesia(idSesi) {
  const list = [
    makePG(idSesi, 1, 'Penulisan kata baku yang tepat di bawah ini adalah...', ['Apotik', 'Praktek', 'Aktifitas', 'Analisis', 'Nasehat'], 'D'),
    makePG(idSesi, 2, 'Gagasan utama yang menjadi dasar pengembangan sebuah paragraf disebut...', ['Kalimat penjelas', 'Ide pokok', 'Konjungsi', 'Latar belakang', 'Amanat'], 'B'),
    makePG(idSesi, 3, 'Manakah kalimat berikut yang termasuk kalimat efektif?', [
      'Para hadirin sekalian dimohon berdiri.',
      'Demi untuk kemajuan bersama, kita harus bersatu.',
      'Siswa-siswa kelas XII mengikuti ujian dengan tertib.',
      'Banyak rumah-rumah warga yang terendam banjir.',
      'Kepada Bapak Kepala Sekolah waktu dan tempat dipersilakan.'
    ], 'C'),
    makePG(idSesi, 4, 'Majas yang melukiskan sesuatu dengan membandingkan benda mati seolah-olah hidup seperti manusia disebut majas...', ['Hiperbola', 'Metafora', 'Personifikasi', 'Simile', 'Litotes'], 'C'),
    makePG(idSesi, 5, 'Penulisan judul karangan yang sesuai dengan EYD/PUEBI adalah...', [
      'Peningkatan Minat Baca Di Kalangan Remaja',
      'Peningkatan Minat Baca di Kalangan Remaja',
      'Peningkatan minat baca di kalangan remaja',
      'Peningkatan Minat Baca Di kalangan Remaja',
      'peningkatan Minat Baca di Kalangan Remaja'
    ], 'B'),
    makePG(idSesi, 6, 'Kata penghubung "meskipun" dan "walaupun" termasuk konjungsi...', ['Kausalitas', 'Temporal', 'Konsesif', 'Syarat', 'Tujuan'], 'C'),
    makePG(idSesi, 7, 'Sinonim dari kata "akselerasi" adalah...', ['Perlambatan', 'Percepatan', 'Perubahan', 'Penghambatan', 'Penyelarasan'], 'B'),
    makePG(idSesi, 8, 'Antonim dari kata "sporadis" adalah...', ['Jarang', 'Kerap / Teratur', 'Acak', 'Tiba-tiba', 'Sementara'], 'B'),
    makePG(idSesi, 9, 'Teks yang bertujuan memaparkan informasi atau pengetahuan secara objektif dan jelas disebut teks...', ['Narasi', 'Deskripsi', 'Eksposisi', 'Persuasi', 'Rekon'], 'C'),
    makePG(idSesi, 10, 'Pesan moral yang ingin disampaikan pengarang kepada pembaca melalui karya sastra disebut...', ['Tema', 'Alur', 'Amanat', 'Sudut pandang', 'Penokohan'], 'C'),
    makePG(idSesi, 11, 'Kalimat berikut yang merupakan kalimat FAKTA adalah...', [
      'Indonesia merupakan negara terindah di Asia Tenggara.',
      'Menurut saya, film itu sangat membosankan.',
      'Proklamasi kemerdekaan Indonesia dibacakan pada 17 Agustus 1945.',
      'Sebaiknya pemerintah segera menurunkan harga beras.',
      'Cuaca hari ini terasa lebih panas dari biasanya.'
    ], 'C'),
    makePG(idSesi, 12, 'Penulisan kata serapan yang baku sesuai KBBI adalah...', ['Kualitas', 'Kwalitas', 'Jadual', 'Ijin', 'Resiko'], 'A'),
    makePG(idSesi, 13, 'Paragraf yang kalimat utamanya terletak di akhir paragraf disebut paragraf...', ['Deduktif', 'Induktif', 'Campuran', 'Naratif', 'Ineratif'], 'B'),
    makePG(idSesi, 14, '"Suaranya menggelegar membelah angkasa." Kalimat tersebut menggunakan majas...', ['Litotes', 'Ironi', 'Hiperbola', 'Eufemisme', 'Asosiasi'], 'C'),
    makePG(idSesi, 15, 'Penggunaan tanda koma (,) yang tepat terdapat pada kalimat...', [
      'Ibu membeli bayam, wortel dan, tomat.',
      'Meskipun hujan deras, Andi tetap berangkat ke sekolah.',
      'Saya ingin pergi tetapi, hari sudah malam.',
      'Dia mengatakan, bahwa ia tidak bersalah.',
      'Buku itu mahal, namun berkualitas rendah.'
    ], 'B'),
    makePG(idSesi, 16, 'Struktur teks negosiasi yang tepat secara berurutan adalah...', [
      'Orientasi - Pengajuan - Penawaran - Persetujuan',
      'Pernyataan umum - Deretan penjelas - Interpretasi',
      'Tesis - Argumentasi - Penegasan ulang',
      'Abstrak - Orientasi - Krisis - Reaksi - Koda',
      'Tujuan - Langkah-langkah - Penutup'
    ], 'A'),
    makePG(idSesi, 17, 'Makna ungkapan "banting tulang" adalah...', ['Menyerah', 'Bekerja keras', 'Beristirahat', 'Sakit parah', 'Berdiam diri'], 'B'),
    makePG(idSesi, 18, 'Kalimat yang menggunakan kata berimbuhan meN- dengan makna "menuju ke" adalah...', [
      'Ibu menggoreng ikan di dapur.',
      'Pesawat itu mendarat dengan mulus.',
      'Adik menangis tersedu-sedu.',
      'Ayah membaca koran pagi.',
      'Kakak menulis surat lamaran.'
    ], 'B'),
    makePG(idSesi, 19, 'Unsur ekstrinsik dalam karya sastra meliputi hal-hal berikut, KECUALI...', [
      'Latar belakang pengarang',
      'Nilai budaya masyarakat',
      'Kondisi sosial ekonomi',
      'Alur atau plot cerita',
      'Nilai religius'
    ], 'D'),
    makePG(idSesi, 20, 'Penggunaan huruf kapital yang benar terdapat pada...', [
      'Saya suka makan jeruk Bali.',
      'Ayah baru saja pulang dari pulau Jawa.',
      'Presiden Joko Widodo meresmikan jembatan baru.',
      'Mereka menyeberangi selat Sunda.',
      'Bulan Agustus ini banyak lomba.'
    ], 'C'),
    makePG(idSesi, 21, 'Teks yang berisi langkah-langkah atau tahapan untuk melakukan sesuatu secara berurutan disebut...', ['Teks Eksplanasi', 'Teks Prosedur', 'Teks Laporan', 'Teks Editorial', 'Teks Anekdot'], 'B'),
    makePG(idSesi, 22, 'Makna kata "fluktuasi" dalam teks ekonomi adalah...', ['Kestabilan harga', 'Ketidakstabilan / naik turun', 'Penurunan drastis', 'Kenaikan terus-menerus', 'Keuntungan bersih'], 'B'),
    makePG(idSesi, 23, 'Kalimat pasif yang tepat di bawah ini adalah...', [
      'Ani menyiram bunga setiap sore.',
      'Bunga disiram oleh Ani setiap sore.',
      'Mereka bermain bola di lapangan.',
      'Ayah sedang mencuci mobil.',
      'Kucing itu mengejar tikus.'
    ], 'B'),
    makePG(idSesi, 24, 'Dalam teks eksplanasi, bagian yang menjelaskan proses terjadinya suatu fenomena disebut...', [
      'Pernyataan umum',
      'Deretan penjelas',
      'Interpretasi',
      'Orientasi',
      'Koda'
    ], 'B'),
    makePG(idSesi, 25, 'Penulisan kata depan "di" yang tepat adalah...', [
      'Buku itu disimpan didalam laci.',
      'Mereka berkumpul dihalaman sekolah.',
      'Surat itu ditulis oleh Dina di ruang tamu.',
      'Kucing itu tidur diatas meja.',
      'Ayah pergi kekantor pagi ini.'
    ], 'C'),
    makePG(idSesi, 26, 'Sudut pandang pengarang yang menggunakan kata ganti "aku" atau "saya" disebut...', [
      'Orang pertama pelaku utama/sampingan',
      'Orang kedua',
      'Orang ketiga serba tahu',
      'Orang ketiga pengamat',
      'Sudut pandang campuran'
    ], 'A'),
    makePG(idSesi, 27, 'Ciri utama teks anekdot adalah...', [
      'Berisi langkah-langkah teknis',
      'Mengandung humor dan sindiran',
      'Menjelaskan proses alam secara ilmiah',
      'Memaparkan data statistik lengkap',
      'Menceritakan sejarah kerajaan'
    ], 'B'),
    makePG(idSesi, 28, 'Perbaikan kata "merubah" agar menjadi bentuk baku sesuai kaidah morfologi adalah...', [
      'Merobah', 'Mengubah', 'Diubah', 'Terubah', 'Berubah'
    ], 'B'),
    makePG(idSesi, 29, 'Hubungan makna antara kata "bunga" (tumbuhan) dan "bunga" (bank) disebut...', [
      'Sinonim', 'Antonim', 'Homonim', 'Hiponim', 'Hipernim'
    ], 'C'),
    makePG(idSesi, 30, 'Kalimat utama pada paragraf deduktif terletak di...', [
      'Awal paragraf', 'Tengah paragraf', 'Akhir paragraf', 'Awal dan akhir', 'Seluruh kalimat'
    ], 'A'),
    makePG(idSesi, 31, 'Penulisan singkatan gelar akademik yang benar adalah...', [
      'Dr. Budi Santoso, S.Pd.',
      'Dr Budi Santoso S.Pd',
      'Dr. Budi Santoso, S,Pd.',
      'dr. Budi Santoso, Spd.',
      'DR. Budi Santoso, S.Pd'
    ], 'A'),
    makePG(idSesi, 32, 'Tujuan utama teks persuasi adalah...', [
      'Menggambarkan objek secara rinci',
      'Memengaruhi atau mengajak pembaca melakukan sesuatu',
      'Menghibur pembaca dengan kisah lucu',
      'Melaporkan hasil pengamatan ilmiah',
      'Menceritakan pengalaman masa lalu'
    ], 'B'),
    makePG(idSesi, 33, 'Kata "efisien" memiliki arti...', [
      'Tepat guna dan tidak membuang waktu/tenaga',
      'Mewah dan mahal',
      'Lambat namun pasti',
      'Berlebihan dalam bekerja',
      'Sangat sulit dilakukan'
    ], 'A'),
    makePG(idSesi, 34, 'Manakah yang merupakan kalimat opini?', [
      'Air mendidih pada suhu 100 derajat Celcius.',
      'Jakarta adalah ibu kota negara Indonesia.',
      'Pendidikan karakter jauh lebih penting daripada nilai ujian semata.',
      'Matahari terbit dari sebelah timur.',
      'Satu tahun terdiri atas 12 bulan.'
    ], 'C'),
    makePG(idSesi, 35, 'Imbuhan asing "-wan" pada kata "wartawan" bermakna...', [
      'Tempat', 'Alat', 'Orang yang ahli/bekerja di bidang', 'Sifat', 'Proses'
    ], 'C'),

    // PGK (5 Soal)
    makePGK(idSesi, 36, 'Pilihlah kalimat-kalimat yang menggunakan kata BAKU dengan tepat:', [
      'Penelitian itu menggunakan metode kuantitatif.',
      'Apotik tersebut buka selama 24 jam.',
      'Kita harus menjaga ekosistem hutan.',
      'Jadual ujian telah diumumkan.',
      'Sertifikat ini adalah dokumen resmi.'
    ], ['A', 'C', 'E']),
    makePGK(idSesi, 37, 'Manakah yang termasuk unsur INTRINSIK dalam sebuah cerpen?', [
      'Tema', 'Alur / Plot', 'Latar belakang pendidikan penulis', 'Penokohan', 'Nilai ekonomi pembaca'
    ], ['A', 'B', 'D']),
    makePGK(idSesi, 38, 'Ciri-ciri kalimat efektif antara lain adalah...', [
      'Hemat kata (tidak bertele-tele)',
      'Memiliki subjek dan predikat yang jelas',
      'Menggunakan banyak kata ulang sekaligus',
      'Logis dan tidak bermakna ganda (ambigu)',
      'Selalu diakhiri tanda seru'
    ], ['A', 'B', 'D']),
    makePGK(idSesi, 39, 'Struktur utama dalam teks eksposisi meliputi...', [
      'Tesis (Pernyataan pendapat)',
      'Argumentasi',
      'Krisis dan Reaksi',
      'Penegasan ulang',
      'Orientasi dan Koda'
    ], ['A', 'B', 'D']),
    makePGK(idSesi, 40, 'Penulisan huruf kapital yang BENAR terdapat pada kalimat...', [
      'Kami berlibur ke Danau Toba.',
      'Dia sedang belajar bahasa Inggris.',
      'Ayah membeli pisang Ambon di pasar.',
      'Ibu pergi ke Rumah Sakit.',
      'Sungai Musi terletak di Sumatra Selatan.'
    ], ['A', 'B', 'E']),

    // Benar / Salah (4 Soal)
    makeBS(idSesi, 41, 'Tentukan Benar atau Salah mengenai penggunaan kata baku berikut:', [
      'Kata "risiko" adalah bentuk baku dari "resiko"',
      'Kata "ijin" adalah bentuk baku dari "izin"',
      'Kata "sistem" adalah bentuk baku dari "sistim"',
      'Kata "antre" adalah bentuk baku dari "antri"'
    ], { '0': 'B', '1': 'S', '2': 'B', '3': 'B' }),
    makeBS(idSesi, 42, 'Tentukan Benar atau Salah mengenai jenis majas pada kalimat berikut:', [
      '"Angin malam berbisik lembut" menggunakan majas personifikasi',
      '"Air matanya mengalir menganak sungai" menggunakan majas hiperbola',
      '"Rumahku adalah istanaku" menggunakan majas litotes',
      '"Wajahnya bersinar bagaikan rembulan" menggunakan majas simile'
    ], { '0': 'B', '1': 'B', '2': 'S', '3': 'B' }),
    makeBS(idSesi, 43, 'Tentukan Benar atau Salah tentang kaidah penulisan di/ke:', [
      'Penulisan "di sekolah" harus dipisah karena menunjukkan tempat',
      'Penulisan "dibaca" harus digabung karena merupakan imbuhan kata kerja pasif',
      'Penulisan "dirumah" harus digabung',
      'Penulisan "ke atas" harus dipisah'
    ], { '0': 'B', '1': 'B', '2': 'S', '3': 'B' }),
    makeBS(idSesi, 44, 'Tentukan Benar atau Salah mengenai jenis paragraf berdasarkan letak kalimat utama:', [
      'Deduktif: kalimat utama di awal paragraf',
      'Induktif: kalimat utama di akhir paragraf',
      'Campuran: kalimat utama di awal dan di akhir',
      'Ineratif: kalimat utama selalu di luar paragraf'
    ], { '0': 'B', '1': 'B', '2': 'B', '3': 'S' }),

    // Menjodohkan (3 Soal)
    makeMatch(idSesi, 45, 'Pasangkan istilah sastra di kiri dengan pengertiannya di kanan:', [
      'Protagonis',
      'Antagonis',
      'Tritagonis'
    ], [
      'Tokoh penengah / pendamai',
      'Tokoh utama berwatak baik',
      'Tokoh penentang / berwatak jahat'
    ], { K1: 'P2', K2: 'P3', K3: 'P1' }),
    makeMatch(idSesi, 46, 'Pasangkan konjungsi di kiri dengan jenis hubungannya di kanan:', [
      'Karena',
      'Kemudian',
      'Tetapi'
    ], [
      'Pertentangan',
      'Sebab-akibat (Kausalitas)',
      'Urutan waktu (Temporal)'
    ], { K1: 'P2', K2: 'P3', K3: 'P1' }),
    makeMatch(idSesi, 47, 'Pasangkan kata tidak baku di kiri dengan bentuk bakunya di kanan:', [
      'Aktifitas',
      'Praktek',
      'Nomer'
    ], [
      'Nomor',
      'Aktivitas',
      'Praktik'
    ], { K1: 'P2', K2: 'P3', K3: 'P1' }),

    // Isian Singkat (2 Soal)
    makeIsian(idSesi, 48, 'Bentuk kata baku dari "technologi" atau "tehnologi" sesuai KBBI adalah ...', 'teknologi'),
    makeIsian(idSesi, 49, 'Sinonim dari kata "valid" adalah ... (tulis 1 kata)', 'sahih|sah|benar|akurat'),

    // Uraian (1 Soal)
    makeUraian(idSesi, 50, 'Tuliskan sebuah paragraf argumentasi singkat (minimal 3 kalimat) tentang pentingnya literasi digital bagi pelajar di era kecerdasan buatan!', 4)
  ];
  return list;
}
