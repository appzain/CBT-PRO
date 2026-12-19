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
  LOG_AKTIVITAS: 'Log_Aktivitas',
  CONFIG: 'Config'
};

const HEADERS = {
  Users: ['ID', 'Username', 'Password', 'Nama', 'Role', 'Kelas', 'Status_Login', 'Session_Token', 'Pembuat_Guru'],
  Bank_Soal: ['ID_Soal', 'ID_Sesi', 'Nomor', 'Tipe_Soal', 'Pertanyaan_HTML', 'URL_Gambar', 'Opsi_JSON', 'Kunci_Jawaban_JSON', 'Bobot', 'Pembahasan_HTML', 'Elemen_Bab', 'Pembuat_Guru', 'Visibilitas'],
  Sesi_Ujian: ['ID_Sesi', 'Nama_Ujian', 'Mapel', 'Token', 'Durasi_Menit', 'Waktu_Mulai', 'Waktu_Selesai', 'Status', 'Interval_Capture_Detik', 'Acak_Soal', 'Acak_Opsi', 'Pembuat_Guru', 'Target_Kelas', 'Max_Percobaan', 'Password_Pembahasan', 'Max_Pelanggaran', 'Folder_Soal', 'Wajib_Token'],
  Jawaban_Siswa: ['ID_Log', 'ID_Sesi', 'Username', 'Nama_Siswa', 'Jawaban_JSON', 'Nilai_Otomatis', 'Status_Ujian', 'Waktu_Mulai', 'Waktu_Selesai', 'Sisa_Waktu'],
  Log_Capture: ['Timestamp', 'ID_Sesi', 'Username', 'Nama_Siswa', 'URL_Foto_Drive', 'ID_Log'],
  Log_Aktivitas: ['Timestamp', 'ID_Sesi', 'Username', 'Nama_Siswa', 'Aksi', 'Detail'],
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
  const _rtStart = Date.now();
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
      case 'refreshStudentSessions':
        return jsonResponse(refreshStudentSessions(data));
      case 'logoutSiswa':
        return jsonResponse(withLock(() => logoutSiswa(data)));
      case 'loginStaff':
        return jsonResponse(loginStaff(data));
      case 'changePassword':
        return jsonResponse(withLock(() => changePassword(data)));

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
      case 'logAktivitas':
        return jsonResponse(withLock(() => logAktivitas(data)));

      // --- GURU: SESI UJIAN ---
      case 'getSesiList':
        return jsonResponse({ status: 'ok', data: getAllSesiCached() });
      case 'saveSesi':
        return jsonResponse(withLock(() => saveSesi(data)));
      case 'deleteSesi':
        return jsonResponse(withLock(() => deleteSesi(data)));

      // --- GURU: BANK SOAL ---
      case 'getBankSoal':
        return jsonResponse({ status: 'ok', data: getBankSoalForGuru(data) });
      case 'setFolderVisibility':
        return jsonResponse(withLock(() => setFolderVisibility(data)));
      case 'renameSoalFolder':
        return jsonResponse(withLock(() => renameSoalFolder(data)));
      case 'deleteSoalFolder':
        return jsonResponse(withLock(() => deleteSoalFolder(data)));
      case 'copyFolderToSesi':
        return jsonResponse(withLock(() => copyFolderToSesi(data)));
      case 'saveSoal':
        return jsonResponse(withLock(() => saveSoal(data)));
      case 'deleteSoal':
        return jsonResponse(withLock(() => deleteSoal(data)));
      case 'deleteSoalBatch':
        return jsonResponse(withLock(() => deleteSoalBatch(data)));
      case 'uploadGambarSoal':
        return jsonResponse(uploadGambarSoal(data));
      case 'deleteGambarSoal':
        return jsonResponse(withLock(() => deleteGambarSoal(data)));
      case 'importSoalBatch':
        return jsonResponse(withLock(() => importSoalBatch(data)));
      case 'generateSoalAI':
        return jsonResponse(generateSoalAI(data));

      // --- GURU: MONITORING & NILAI ---
      case 'getMonitoring':
        return jsonResponse(getMonitoring(data));
      case 'deleteJawabanBatch':
        return jsonResponse(withLock(() => deleteJawabanBatch(data)));
      case 'getCaptures':
        return jsonResponse(getCaptures(data));
      case 'deleteCapturesBatch':
        return jsonResponse(withLock(() => deleteCapturesBatch(data)));
      case 'getActivityLogs':
        return jsonResponse(getActivityLogs(data));
      case 'deleteActivityLogs':
        return jsonResponse(withLock(() => deleteActivityLogs(data)));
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
      case 'cleanupOldData':
        return jsonResponse(withLock(() => cleanupOldExamData()));
      case 'getSuperAdminSummary':
        return jsonResponse(getSuperAdminSummary());

      default:
        return jsonResponse({ status: 'error', message: 'Unknown action: ' + action });
    }
  } catch (err) {
    return jsonResponse({
      status: 'error',
      message: err.message || 'Internal Server Error'
    });
  } finally {
    recordDailyRuntime(Date.now() - _rtStart);
  }
}

function getTodayRuntimeKey() {
  const d = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd');
  return 'RT_MS_' + d;
}

function recordDailyRuntime(elapsedMs) {
  try {
    if (!elapsedMs || elapsedMs <= 0) return;
    const props = PropertiesService.getScriptProperties();
    const key = getTodayRuntimeKey();
    const cur = Number(props.getProperty(key) || 0);
    props.setProperty(key, String(cur + elapsedMs));
  } catch (e) { /* ignore */ }
}

function detectRuntimeQuotaMinutes(config) {
  if (config && config.RUNTIME_QUOTA_MIN && Number(config.RUNTIME_QUOTA_MIN) > 0) {
    return Number(config.RUNTIME_QUOTA_MIN);
  }
  try {
    const email = String(Session.getEffectiveUser().getEmail() || '').trim().toLowerCase();
    if (email && !email.endsWith('@gmail.com') && !email.endsWith('@googlemail.com')) {
      return 360; // Akun Google Workspace (6 jam/hari)
    }
  } catch (e) { /* ignore */ }
  return 90; // Akun Google Gratis (90 menit/hari)
}

function getDailyRuntimeStats(config) {
  const quotaMin = detectRuntimeQuotaMinutes(config);
  try {
    const props = PropertiesService.getScriptProperties();
    const usedMs = Number(props.getProperty(getTodayRuntimeKey()) || 0);
    const usedSec = Math.round((usedMs / 1000) * 10) / 10;
    const usedMin = usedMs > 0 && usedMs < 600 ? 0.01 : Math.round((usedMs / 60000) * 100) / 100;
    const remainingMin = Math.max(0, Math.round((quotaMin - usedMin) * 100) / 100);
    return {
      quota_menit: quotaMin,
      terpakai_menit: usedMin,
      terpakai_detik: usedSec,
      sisa_menit: remainingMin
    };
  } catch (e) {
    return { quota_menit: quotaMin, terpakai_menit: 0, terpakai_detik: 0, sisa_menit: quotaMin };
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
  const ssId = '17ikCyTwFLUcQpixjL1G5IlKqnGkfyAlEwVgDwT8MLsU'; // Kosongkan '' jika Code.gs di dalam Spreadsheet (atau isi ID jika di luar Spreadsheet)
  if (ssId && ssId.trim() !== '') {
    return SpreadsheetApp.openById(ssId.trim());
  }
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) {
    throw new Error('Spreadsheet tidak ditemukan. Pastikan ssId di fungsi getSS() sudah diisi dengan ID Spreadsheet yang benar.');
  }
  return active;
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

  // Pastikan Bank_Soal punya kolom Pembahasan_HTML & Sesi_Ujian punya Target_Kelas
  const bankSheet = ss.getSheetByName(SHEETS.BANK_SOAL);
  if (bankSheet) {
    if (bankSheet.getLastColumn() < 10) {
      bankSheet.getRange(1, 10).setValue('Pembahasan_HTML').setFontWeight('bold').setBackground('#e2e8f0');
    }
    if (bankSheet.getLastColumn() < 11) {
      bankSheet.getRange(1, 11).setValue('Elemen_Bab').setFontWeight('bold').setBackground('#e2e8f0');
    }
    if (bankSheet.getLastColumn() < 12) {
      bankSheet.getRange(1, 12).setValue('Pembuat_Guru').setFontWeight('bold').setBackground('#e2e8f0');
    }
    if (bankSheet.getLastColumn() < 13) {
      bankSheet.getRange(1, 13).setValue('Visibilitas').setFontWeight('bold').setBackground('#e2e8f0');
    }
  }
  const sesiSheet = ss.getSheetByName(SHEETS.SESI_UJIAN);
  if (sesiSheet && sesiSheet.getLastColumn() < 18) {
    const extraCols = [
      [13, 'Target_Kelas'], [14, 'Max_Percobaan'], [15, 'Password_Pembahasan'], [16, 'Max_Pelanggaran'], [17, 'Folder_Soal'], [18, 'Wajib_Token']
    ];
    extraCols.forEach(([colIdx, label]) => {
      if (sesiSheet.getLastColumn() < colIdx) {
        sesiSheet.getRange(1, colIdx).setValue(label).setFontWeight('bold').setBackground('#e2e8f0');
      }
    });
  }
  const capSheetInit = ss.getSheetByName(SHEETS.LOG_CAPTURE);
  if (capSheetInit && capSheetInit.getLastColumn() < 6) {
    capSheetInit.getRange(1, 6).setValue('ID_Log').setFontWeight('bold').setBackground('#e2e8f0');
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
    configSheet.appendRow(['RETENTION_DAYS', '60']);
  }

  installCleanupTrigger();

  clearAllCache();
  return {
    status: 'ok',
    message: 'Database berhasil diinisialisasi. Tab baru: ' + (created.length ? created.join(', ') : 'Semua sudah ada')
  };
}

/**
 * Jalankan fungsi ini SEKALI di editor Apps Script untuk memberi izin:
 * Google Sheets, Google Drive, Trigger, dan UrlFetchApp (API AI)
 */
function authorizeAllPermissions() {
  getSS().getName();
  DriveApp.getRootFolder().getName();
  UrlFetchApp.fetch('https://www.google.com', { muteHttpExceptions: true });
  ScriptApp.getProjectTriggers();
  Logger.log('Semua izin berhasil diberikan!');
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
    KELAS_LIST: safeJsonParse(full.KELAS_LIST, []),
    LOGIN_LOGO_URL: full.LOGIN_LOGO_URL || '',
    LOGIN_TITLE: full.LOGIN_TITLE || 'CBT TKA PRO',
    LOGIN_SUBTITLE: full.LOGIN_SUBTITLE || 'Tes Kemampuan Akademik Berbasis Komputer',
    FOOTER_COPYRIGHT: full.FOOTER_COPYRIGHT || 'Copyright © 2026 CBT PRO',
    PWA_ICON_URL: full.PWA_ICON_URL || '',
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
  if (String(idSesi) === 'ALL') {
    return sheetToObjects(getSheet(SHEETS.BANK_SOAL))
      .sort((a, b) => Number(a.Nomor) - Number(b.Nomor));
  }
  const cacheKey = 'CACHE_SOAL_' + idSesi;
  const cache = CacheService.getScriptCache();
  const cached = cache.get(cacheKey);
  if (cached) return JSON.parse(cached);

  const allSoal = sheetToObjects(getSheet(SHEETS.BANK_SOAL));
  const sesiObj = getAllSesiCached().find(x => String(x.ID_Sesi) === String(idSesi));
  const targetFolder = sesiObj && sesiObj.Folder_Soal ? String(sesiObj.Folder_Soal).trim() : '';

  const filtered = allSoal
    .filter(s => {
      if (String(s.ID_Sesi) === String(idSesi)) return true;
      if (targetFolder && extractFolderTagBackend(s.Pertanyaan_HTML) === targetFolder) return true;
      return false;
    })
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

function computeRealRemainingSec(jaw, sesi) {
  const durationSec = Number(sesi.Durasi_Menit || 60) * 60;
  if (!jaw || !jaw.Waktu_Mulai) return durationSec;
  const startMs = new Date(jaw.Waktu_Mulai).getTime();
  if (isNaN(startMs)) return Number(jaw.Sisa_Waktu || durationSec);
  const elapsedSec = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
  let rem = Math.max(0, durationSec - elapsedSec);
  if (sesi.Waktu_Selesai && String(sesi.Waktu_Selesai).trim() !== '') {
    const endMs = new Date(sesi.Waktu_Selesai).getTime();
    if (!isNaN(endMs)) {
      rem = Math.min(rem, Math.max(0, Math.floor((endMs - Date.now()) / 1000)));
    }
  }
  return rem;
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

  // 2. Cek Status Login (Anti double-login: 1 akun hanya boleh login 1x dalam 1 waktu)
  if (String(user.Status_Login).toUpperCase() === 'LOGIN') {
    return {
      status: 'error',
      message: 'Akun Anda sedang aktif/login di perangkat atau tab lain. Hubungi Admin/Proktor untuk Reset Login.'
    };
  }

  const sessionToken = Utilities.getUuid();
  usersSheet.getRange(user._rowIndex, 7).setValue('LOGIN');
  usersSheet.getRange(user._rowIndex, 8).setValue(sessionToken);
  SpreadsheetApp.flush();
  appendActivityLog('', username, user.Nama, 'LOGIN', 'Login siswa (' + (user.Kelas || '-') + ')');

  // 3. Ambil Daftar Ujian Aktif & History Nilai Siswa
  const allSesi = getAllSesiCached();
  const jawRows = sheetToObjects(getSheet(SHEETS.JAWABAN_SISWA))
    .filter(j => String(j.Username) === username);

  const jawMap = {};
  jawRows.forEach(j => { jawMap[String(j.ID_Sesi)] = j; });

  const activeSessions = allSesi
    .filter(s => String(s.Status) === 'Aktif' && isKelasAllowed(s.Target_Kelas, user.Kelas))
    .map(s => {
      const sesiJaw = jawRows.filter(j => String(j.ID_Sesi) === String(s.ID_Sesi));
      const ongoing = sesiJaw.find(j => String(j.Status_Ujian) === 'Mengerjakan');
      const finishedCount = sesiJaw.filter(j => String(j.Status_Ujian) === 'Selesai').length;
      const maxPercobaan = Number(s.Max_Percobaan || 0); // 0 = tidak terbatas
      let statusPengerjaan = 'Belum Mulai';
      if (ongoing) statusPengerjaan = 'Mengerjakan';
      else if (maxPercobaan > 0 && finishedCount >= maxPercobaan) statusPengerjaan = 'Selesai';

      const sesiCapRaw = (s.Interval_Capture_Detik !== '' && s.Interval_Capture_Detik !== undefined)
        ? Number(s.Interval_Capture_Detik)
        : 60;
      const guruUname = String(s.Pembuat_Guru || '').trim();
      const guruObj = users.find(u => String(u.Username) === guruUname);
      const namaGuru = guruObj ? guruObj.Nama : guruUname;
      const realRem = ongoing ? computeRealRemainingSec(ongoing, s) : Number(s.Durasi_Menit || 60) * 60;
      return {
        id_sesi: s.ID_Sesi,
        nama_ujian: s.Nama_Ujian,
        mapel: s.Mapel,
        nama_guru: namaGuru,
        durasi_menit: Number(s.Durasi_Menit || 60),
        jumlah_soal: getSoalBySesiCached(s.ID_Sesi).length,
        waktu_mulai: s.Waktu_Mulai || '',
        waktu_selesai: s.Waktu_Selesai || '',
        akses_foto: sesiCapRaw > 0,
        interval_capture: sesiCapRaw,
        max_percobaan: maxPercobaan,
        attempt_count: finishedCount,
        max_pelanggaran: Number(s.Max_Pelanggaran || 0),
        wajib_token: s.Wajib_Token === true || String(s.Wajib_Token).toUpperCase() === 'TRUE',
        has_pembahasan_password: Boolean(s.Password_Pembahasan && String(s.Password_Pembahasan).trim() !== ''),
        status_pengerjaan: statusPengerjaan,
        expired_ongoing: Boolean(ongoing && realRem <= 0),
        sisa_waktu_real: realRem
      };
    })
    .reverse();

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
        waktu_selesai: j.Waktu_Selesai,
        has_pembahasan_password: Boolean(s.Password_Pembahasan && String(s.Password_Pembahasan).trim() !== '')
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

function refreshStudentSessions(data) {
  const username = String(data.username || '').trim();
  const users = sheetToObjects(getSheet(SHEETS.USERS));
  const user = users.find(u => String(u.Username) === username);
  if (!user) return { status: 'error', message: 'User tidak ditemukan.' };

  const allSesi = getAllSesiCached();
  const jawRows = sheetToObjects(getSheet(SHEETS.JAWABAN_SISWA))
    .filter(j => String(j.Username) === username);

  const activeSessions = allSesi
    .filter(s => String(s.Status) === 'Aktif' && isKelasAllowed(s.Target_Kelas, user.Kelas))
    .map(s => {
      const sesiJaw = jawRows.filter(j => String(j.ID_Sesi) === String(s.ID_Sesi));
      const ongoing = sesiJaw.find(j => String(j.Status_Ujian) === 'Mengerjakan');
      const finishedCount = sesiJaw.filter(j => String(j.Status_Ujian) === 'Selesai').length;
      const maxPercobaan = Number(s.Max_Percobaan || 0);
      let statusPengerjaan = 'Belum Mulai';
      if (ongoing) statusPengerjaan = 'Mengerjakan';
      else if (maxPercobaan > 0 && finishedCount >= maxPercobaan) statusPengerjaan = 'Selesai';
      const sesiCapRaw = (s.Interval_Capture_Detik !== '' && s.Interval_Capture_Detik !== undefined) ? Number(s.Interval_Capture_Detik) : 60;
      const guruUname = String(s.Pembuat_Guru || '').trim();
      const guruObj = users.find(u => String(u.Username) === guruUname);
      const namaGuru = guruObj ? guruObj.Nama : guruUname;
      const realRem = ongoing ? computeRealRemainingSec(ongoing, s) : Number(s.Durasi_Menit || 60) * 60;
      return {
        id_sesi: s.ID_Sesi,
        nama_ujian: s.Nama_Ujian,
        mapel: s.Mapel,
        nama_guru: namaGuru,
        durasi_menit: Number(s.Durasi_Menit || 60),
        jumlah_soal: getSoalBySesiCached(s.ID_Sesi).length,
        waktu_mulai: s.Waktu_Mulai || '',
        waktu_selesai: s.Waktu_Selesai || '',
        akses_foto: sesiCapRaw > 0,
        interval_capture: sesiCapRaw,
        max_percobaan: maxPercobaan,
        attempt_count: finishedCount,
        max_pelanggaran: Number(s.Max_Pelanggaran || 0),
        wajib_token: s.Wajib_Token === true || String(s.Wajib_Token).toUpperCase() === 'TRUE',
        has_pembahasan_password: Boolean(s.Password_Pembahasan && String(s.Password_Pembahasan).trim() !== ''),
        status_pengerjaan: statusPengerjaan,
        expired_ongoing: Boolean(ongoing && realRem <= 0),
        sisa_waktu_real: realRem
      };
    })
    .reverse();

  return { status: 'ok', active_sessions: activeSessions };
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

  const wajibToken = sesi.Wajib_Token === true || String(sesi.Wajib_Token).toUpperCase() === 'TRUE';
  if (wajibToken) {
    const inputTok = String(data.token || '').trim().toUpperCase();
    const realTok = String(sesi.Token || '').trim().toUpperCase();
    if (!inputTok || inputTok !== realTok) {
      return { status: 'error', message: 'Token ujian tidak valid! Silakan masukkan token yang benar.' };
    }
  }

  const nowMs = Date.now();
  if (sesi.Waktu_Mulai && String(sesi.Waktu_Mulai).trim() !== '') {
    const startMs = new Date(sesi.Waktu_Mulai).getTime();
    if (!isNaN(startMs) && nowMs < startMs) {
      return { status: 'error', message: 'Ujian belum dimulai. Jadwal mulai: ' + new Date(startMs).toLocaleString('id-ID') };
    }
  }
  if (sesi.Waktu_Selesai && String(sesi.Waktu_Selesai).trim() !== '') {
    const endMs = new Date(sesi.Waktu_Selesai).getTime();
    if (!isNaN(endMs) && nowMs > endMs) {
      return { status: 'error', message: 'Waktu pelaksanaan ujian sudah berakhir.' };
    }
  }

  const users = sheetToObjects(getSheet(SHEETS.USERS));
  const user = users.find(u => String(u.Username) === username);
  if (!user) return { status: 'error', message: 'User tidak ditemukan.' };
  if (!isKelasAllowed(sesi.Target_Kelas, user.Kelas)) {
    return { status: 'error', message: 'Ujian ini tidak ditujukan untuk kelas Anda (' + user.Kelas + ').' };
  }

  const jawSheet = getSheet(SHEETS.JAWABAN_SISWA);
  const jawRows = sheetToObjects(jawSheet).filter(j => String(j.ID_Sesi) === idSesi && String(j.Username) === username);
  let jaw = jawRows.find(j => String(j.Status_Ujian) === 'Mengerjakan');
  const finishedCount = jawRows.filter(j => String(j.Status_Ujian) === 'Selesai').length;
  const maxPercobaan = Number(sesi.Max_Percobaan || 0);

  if (!jaw && maxPercobaan > 0 && finishedCount >= maxPercobaan) {
    return { status: 'error', message: 'Batas pengerjaan ujian (' + maxPercobaan + ' kali) sudah tercapai.' };
  }

  const nowIso = new Date().toISOString();
  const defaultDurationSec = Number(sesi.Durasi_Menit || 60) * 60;
  let realSisaWaktu = defaultDurationSec;

  if (!jaw) {
    const newIdLog = generateId('LOG');
    const initJson = JSON.stringify({ answers: {}, ragu: {}, manual_scores: {}, tab_switches: 0 });
    jawSheet.appendRow([
      newIdLog, idSesi, username, user.Nama, initJson, 0, 'Mengerjakan', nowIso, '', defaultDurationSec
    ]);
    jaw = { ID_Log: newIdLog, Jawaban_JSON: initJson, Sisa_Waktu: defaultDurationSec, Waktu_Mulai: nowIso };
    appendActivityLog(idSesi, username, user.Nama, 'MULAI_UJIAN', 'Percobaan ke-' + (finishedCount + 1));
  } else {
    realSisaWaktu = computeRealRemainingSec(jaw, sesi);
    appendActivityLog(idSesi, username, user.Nama, 'LANJUT_UJIAN', 'Melanjutkan sesi (sisa: ' + realSisaWaktu + ' dtk)');
  }

  const soalRes = getSoalSiswa({ id_sesi: idSesi });

  const guruUname = String(sesi.Pembuat_Guru || '').trim();
  const guruObj = users.find(u => String(u.Username) === guruUname);
  const namaGuru = guruObj ? guruObj.Nama : guruUname;

  return {
    status: 'ok',
    time_expired: realSisaWaktu <= 0,
    data: {
      sesi: {
        id_sesi: sesi.ID_Sesi,
        nama_ujian: sesi.Nama_Ujian,
        mapel: sesi.Mapel,
        nama_guru: namaGuru,
        durasi_menit: Number(sesi.Durasi_Menit),
        akses_foto: ((sesi.Interval_Capture_Detik !== '' && sesi.Interval_Capture_Detik !== undefined) ? Number(sesi.Interval_Capture_Detik) : 60) > 0,
        interval_capture: (sesi.Interval_Capture_Detik !== '' && sesi.Interval_Capture_Detik !== undefined) ? Number(sesi.Interval_Capture_Detik) : 60,
        acak_soal: sesi.Acak_Soal === true || String(sesi.Acak_Soal).toUpperCase() === 'TRUE',
        acak_opsi: sesi.Acak_Opsi === true || String(sesi.Acak_Opsi).toUpperCase() === 'TRUE',
        max_pelanggaran: Number(sesi.Max_Pelanggaran || 0)
      },
      progress: {
        id_log: jaw.ID_Log,
        jawaban_json: safeJsonParse(jaw.Jawaban_JSON, { answers: {}, ragu: {}, tab_switches: 0 }),
        sisa_waktu: realSisaWaktu
      },
      soal: soalRes.data
    }
  };
}

function getPembahasanSiswa(data) {
  const username = String(data.username || '').trim();
  const idSesi = String(data.id_sesi || '').trim();
  const passInput = String(data.password_pembahasan || '').trim();

  const allSesi = getAllSesiCached();
  const sesi = allSesi.find(s => String(s.ID_Sesi) === idSesi);
  const requiredPass = sesi && sesi.Password_Pembahasan ? String(sesi.Password_Pembahasan).trim() : '';
  if (requiredPass !== '' && passInput !== requiredPass) {
    return { status: 'error', require_password: true, message: 'Password pembahasan salah atau wajib diisi.' };
  }

  const jawRows = sheetToObjects(getSheet(SHEETS.JAWABAN_SISWA))
    .filter(j => String(j.ID_Sesi) === idSesi && String(j.Username) === username && String(j.Status_Ujian) === 'Selesai');
  const jaw = jawRows.length ? jawRows[jawRows.length - 1] : null;

  if (!jaw) {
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
  const row = jawRows.find(j => String(j.ID_Sesi) === idSesi && String(j.Username) === username && String(j.Status_Ujian) === 'Mengerjakan')
    || jawRows.find(j => String(j.ID_Sesi) === idSesi && String(j.Username) === username);

  if (!row) {
    return { status: 'error', message: 'Record ujian siswa tidak ditemukan.' };
  }

  if (String(row.Status_Ujian) === 'Selesai') {
    return { status: 'ok', message: 'Ujian sudah berstatus Selesai.', already_finished: true };
  }

  const existingJson = safeJsonParse(row.Jawaban_JSON, {});
  const mergedJson = {
    answers: { ...(existingJson.answers || {}), ...(clientPayload.answers || {}) },
    ragu: { ...(existingJson.ragu || {}), ...(clientPayload.ragu || {}) },
    tab_switches: Number(clientPayload.tab_switches || 0),
    current_no: Number(clientPayload.current_no || existingJson.current_no || 1),
    last_seen: clientPayload.last_seen || new Date().toISOString(),
    question_times: clientPayload.question_times || existingJson.question_times || {},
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
    appendActivityLog(idSesi, username, row.Nama_Siswa, 'SUBMIT_UJIAN', 'Submit ujian (Nilai: ' + nilai + ')');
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
    const bobot = 1; // Bobot otomatis merata berdasarkan jumlah soal dalam folder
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
      } else {
        const keywords = Array.isArray(kunci)
          ? kunci.map(x => String(x).trim().toLowerCase()).filter(Boolean)
          : String(kunci || '').split(/[,|]/).map(x => x.trim().toLowerCase()).filter(Boolean);
        if (keywords.length > 0) {
          const jStr = String(jwb || '').toLowerCase();
          const matched = keywords.filter(kw => jStr.includes(kw)).length;
          totalEarned += (matched / keywords.length) * bobot;
        }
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
  const idLog = String(data.id_log || '').trim();
  const base64 = data.image_base64;

  if (!base64 || !idSesi || !username) {
    return { status: 'error', message: 'Data capture tidak lengkap.' };
  }

  const config = getConfigMap();
  const folderId = config.DRIVE_FOLDER_CAPTURE_ID || '';
  const filename = 'CAP_' + idSesi + '_' + username + '_' + Date.now() + '.jpg';
  const fileUrl = saveBase64ToDrive(base64, filename, 'image/jpeg', folderId);

  const logSheet = getSheet(SHEETS.LOG_CAPTURE);
  logSheet.appendRow([new Date().toISOString(), idSesi, username, nama, fileUrl, idLog]);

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

function isKelasAllowed(targetKelas, userKelas) {
  const target = String(targetKelas || '').trim().toUpperCase();
  if (!target || target === 'SEMUA' || target === 'ALL' || target === '-') return true;
  const uKelas = String(userKelas || '').trim().toUpperCase();
  const allowedList = target.split(',').map(k => k.trim()).filter(Boolean);
  return allowedList.includes(uKelas);
}

function ensureHeaders(sheet, expectedHeaders) {
  if (!sheet || !expectedHeaders || !expectedHeaders.length) return;
  const lastCol = sheet.getLastColumn();
  if (lastCol < expectedHeaders.length) {
    for (let c = lastCol + 1; c <= expectedHeaders.length; c++) {
      sheet.getRange(1, c).setValue(expectedHeaders[c - 1]).setFontWeight('bold').setBackground('#e2e8f0');
    }
  } else {
    // Pastikan kolom yang kosong di baris header tetap terisi nama header yang benar
    const hdrRow = sheet.getRange(1, 1, 1, expectedHeaders.length).getValues()[0];
    expectedHeaders.forEach((h, idx) => {
      if (!hdrRow[idx] || String(hdrRow[idx]).trim() === '') {
        sheet.getRange(1, idx + 1).setValue(h).setFontWeight('bold').setBackground('#e2e8f0');
      }
    });
  }
}

function saveSesi(data) {
  const sheet = getSheet(SHEETS.SESI_UJIAN);
  ensureHeaders(sheet, HEADERS.Sesi_Ujian);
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
    (data.Interval_Capture_Detik !== undefined && data.Interval_Capture_Detik !== '')
      ? (Number(data.Interval_Capture_Detik) <= 0 ? 0 : Math.max(60, Number(data.Interval_Capture_Detik)))
      : 60,
    Boolean(data.Acak_Soal),
    Boolean(data.Acak_Opsi),
    data.Pembuat_Guru || '',
    String(data.Target_Kelas || 'SEMUA').trim(),
    Number(data.Max_Percobaan !== undefined ? data.Max_Percobaan : 1),
    String(data.Password_Pembahasan || '').trim(),
    Number(data.Max_Pelanggaran !== undefined ? data.Max_Pelanggaran : 0),
    String(data.Folder_Soal || '').trim(),
    Boolean(data.Wajib_Token)
  ];

  if (isEdit) {
    const existing = rows.find(r => String(r.ID_Sesi) === String(idSesi));
    if (!existing) return { status: 'error', message: 'Sesi tidak ditemukan.' };
    sheet.getRange(existing._rowIndex, 1, 1, rowValues.length).setValues([rowValues]);
  } else {
    sheet.appendRow(rowValues);
  }

  CacheService.getScriptCache().remove('CACHE_SESI_ALL');
  CacheService.getScriptCache().remove('CACHE_SOAL_' + idSesi);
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
  const prefix = String(data.prefix || 'SOAL_').replace(/[^A-Z0-9_-]/gi, '');
  const filename = prefix + Date.now() + '.' + ext;
  const url = saveBase64ToDrive(data.image_base64, filename, mime, folderId);

  if (data.replace_old_url) {
    const match = String(data.replace_old_url).match(/\/d\/([a-zA-Z0-9_-]+)/);
    if (match && match[1]) {
      try { DriveApp.getFileById(match[1]).setTrashed(true); } catch (e) { /* ignore */ }
    }
  }
  return { status: 'ok', url: url };
}

function deleteGambarSoal(data) {
  const url = String(data.url || '').trim();
  const idSoal = String(data.id_soal || '').trim();
  const configKey = String(data.config_key || '').trim();
  if (url) {
    const match = url.match(/\/d\/([a-zA-Z0-9_-]+)/);
    if (match && match[1]) {
      try { DriveApp.getFileById(match[1]).setTrashed(true); } catch (e) { /* ignore */ }
    }
  }
  if (idSoal) {
    const sheet = getSheet(SHEETS.BANK_SOAL);
    const rows = sheetToObjects(sheet);
    const existing = rows.find(r => String(r.ID_Soal) === idSoal);
    if (existing) {
      sheet.getRange(existing._rowIndex, 6).setValue('');
      CacheService.getScriptCache().remove('CACHE_SOAL_' + existing.ID_Sesi);
    }
  }
  if (configKey) {
    const cfgSheet = getSheet(SHEETS.CONFIG);
    const cfgRows = sheetToObjects(cfgSheet);
    const cfgRow = cfgRows.find(r => String(r.Key) === configKey);
    if (cfgRow) {
      cfgSheet.getRange(cfgRow._rowIndex, 2).setValue('');
      CacheService.getScriptCache().remove('CACHE_CONFIG');
    }
  }
  return { status: 'ok', message: 'Gambar berhasil dihapus dari Drive & Database.' };
}

function clearRelatedSesiCache(idSesi, folderTag) {
  const cache = CacheService.getScriptCache();
  if (idSesi) cache.remove('CACHE_SOAL_' + idSesi);
  if (folderTag) {
    getAllSesiCached().forEach(s => {
      if (String(s.Folder_Soal || '').trim() === folderTag) {
        cache.remove('CACHE_SOAL_' + s.ID_Sesi);
      }
    });
  }
}

function saveSoal(data) {
  const sheet = getSheet(SHEETS.BANK_SOAL);
  ensureHeaders(sheet, HEADERS.Bank_Soal);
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
    data.Pembahasan_HTML || '',
    String(data.Elemen_Bab || '').trim(),
    String(data.Pembuat_Guru || '').trim(),
    String(data.Visibilitas || 'PRIVAT').toUpperCase() === 'PUBLIK' ? 'PUBLIK' : 'PRIVAT'
  ];

  if (isEdit) {
    const existing = rows.find(r => String(r.ID_Soal) === String(idSoal));
    if (!existing) return { status: 'error', message: 'Soal tidak ditemukan.' };
    sheet.getRange(existing._rowIndex, 1, 1, rowValues.length).setValues([rowValues]);
  } else {
    sheet.appendRow(rowValues);
  }

  clearRelatedSesiCache(data.ID_Sesi, extractFolderTagBackend(data.Pertanyaan_HTML));
  return { status: 'ok', message: 'Soal berhasil disimpan.', id_soal: idSoal };
}

function importSoalBatch(data) {
  const idSesi = String(data.id_sesi || '');
  const list = data.soal_list || [];
  if (!idSesi || !list.length) {
    return { status: 'error', message: 'Sesi atau daftar soal kosong.' };
  }

  const sheet = getSheet(SHEETS.BANK_SOAL);
  ensureHeaders(sheet, HEADERS.Bank_Soal);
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
    s.Pembahasan_HTML || '',
    String(s.Elemen_Bab || s.elemen_bab || s.Elemen || s.Bab || s.Tag_Materi || '').trim(),
    String(s.Pembuat_Guru || data.pembuat_guru || '').trim(),
    String(s.Visibilitas || data.visibilitas || 'PRIVAT').toUpperCase() === 'PUBLIK' ? 'PUBLIK' : 'PRIVAT'
  ]);

  sheet.getRange(sheet.getLastRow() + 1, 1, rowsToAppend.length, 13).setValues(rowsToAppend);
  const fSet = new Set(list.map(s => extractFolderTagBackend(s.Pertanyaan_HTML)));
  fSet.forEach(f => clearRelatedSesiCache(idSesi, f));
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
  "Elemen_Bab": string (nama bab / elemen / tag materi singkat, misal: "Bilangan Bulat", "Kecepatan"),
  "Pembahasan_HTML": string (WAJIB DIISI untuk SETIAP soal! Jelaskan langkah penyelesaian / alasan mengapa kunci jawaban benar dan mengapa opsi lain kurang tepat secara ringkas namun jelas)
}`;

  const userPrompt = `Buatkan ${jumlah} soal mata pelajaran "${mapel}" tentang topik "${topik}".
Tipe soal: ${tipe === 'CAMPURAN' ? 'Campuran PG, PGK, BS, dan ISIAN' : tipe}.
Tingkat kesulitan: ${tingkat}.
${instruksi ? 'Materi / Referensi yang harus dijadikan sumber soal:\n' + instruksi : ''}
PASTIKAN setiap objek soal memiliki field "Pembahasan_HTML" yang terisi lengkap (tidak boleh kosong).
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

  const normalized = parsed.map((s, idx) => ({
    ...s,
    Nomor: s.Nomor || (idx + 1),
    Elemen_Bab: String(s.Elemen_Bab || s.elemen_bab || s.Elemen || s.Bab || topik || '').trim(),
    Pembahasan_HTML: s.Pembahasan_HTML || s.pembahasan_html || s.Pembahasan || s.pembahasan || s.explanation || ''
  }));

  return { status: 'ok', data: normalized };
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

function deleteSoalBatch(data) {
  const ids = new Set((data.id_soal_list || []).map(String));
  if (!ids.size) return { status: 'error', message: 'Tidak ada soal yang dipilih.' };

  const sheet = getSheet(SHEETS.BANK_SOAL);
  const rows = sheetToObjects(sheet);
  const toDelete = rows.filter(r => ids.has(String(r.ID_Soal))).sort((a, b) => b._rowIndex - a._rowIndex);
  if (!toDelete.length) return { status: 'error', message: 'Soal tidak ditemukan.' };

  const sesiSet = new Set();
  toDelete.forEach(r => {
    sesiSet.add(String(r.ID_Sesi));
    sheet.deleteRow(r._rowIndex);
  });

  sesiSet.forEach(idSesi => CacheService.getScriptCache().remove('CACHE_SOAL_' + idSesi));
  return { status: 'ok', message: toDelete.length + ' soal berhasil dihapus.' };
}

function appendActivityLog(idSesi, username, nama, aksi, detail) {
  try {
    const ss = getSS();
    let sheet = ss.getSheetByName(SHEETS.LOG_AKTIVITAS);
    if (!sheet) {
      sheet = ss.insertSheet(SHEETS.LOG_AKTIVITAS);
      sheet.appendRow(HEADERS.Log_Aktivitas);
    }
    sheet.appendRow([new Date().toISOString(), idSesi || '', username || '', nama || '', aksi || '', detail || '']);
  } catch (e) { /* ignore */ }
}

function logAktivitas(data) {
  appendActivityLog(data.id_sesi, data.username, data.nama, data.aksi, data.detail);
  return { status: 'ok' };
}

function getMonitoring(data) {
  const idSesi = String(data.id_sesi || '');
  const jawRows = sheetToObjects(getSheet(SHEETS.JAWABAN_SISWA))
    .filter(j => String(j.ID_Sesi) === idSesi);
  const soalList = getSoalBySesiCached(idSesi);

  let logs = [];
  try {
    const logSheet = getSS().getSheetByName(SHEETS.LOG_AKTIVITAS);
    if (logSheet) {
      logs = sheetToObjects(logSheet)
        .filter(l => String(l.ID_Sesi) === idSesi)
        .reverse()
        .slice(0, 150);
    }
  } catch (e) { /* ignore */ }

  const allSesi = getAllSesiCached();
  const sesi = allSesi.find(s => String(s.ID_Sesi) === idSesi) || {};
  const allUsers = sheetToObjects(getSheet(SHEETS.USERS)).filter(u =>
    String(u.Role).toLowerCase() === 'siswa' && isKelasAllowed(sesi.Target_Kelas, u.Kelas)
  );

  const jawByUser = {};
  jawRows.forEach(j => {
    const uname = String(j.Username);
    // Prioritaskan Mengerjakan, atau ambil yang terbaru
    if (!jawByUser[uname] || String(j.Status_Ujian) === 'Mengerjakan') {
      jawByUser[uname] = j;
    }
  });

  const siswaStatus = allUsers.map(u => {
    const uname = String(u.Username);
    const j = jawByUser[uname];
    const jData = j ? safeJsonParse(j.Jawaban_JSON, {}) : {};
    const statusUjian = j ? String(j.Status_Ujian) : 'Belum';
    let nilaiLive = j ? Number(j.Nilai_Otomatis || 0) : 0;
    if (j && (statusUjian === 'Mengerjakan' || (nilaiLive === 0 && Object.keys(jData.answers || {}).length > 0))) {
      nilaiLive = hitungNilaiOtomatis(soalList, jData);
    }
    return {
      username: uname,
      nama: u.Nama,
      kelas: u.Kelas,
      is_online: String(u.Status_Login) === 'LOGIN',
      status_ujian: statusUjian,
      current_no: Number(jData.current_no || 0),
      last_seen: jData.last_seen || (j ? j.Waktu_Mulai : ''),
      nilai: nilaiLive,
      sisa_waktu: j ? Number(j.Sisa_Waktu || 0) : 0
    };
  });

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
      siswa_status: siswaStatus,
      soal: soalList,
      logs: logs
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

function deleteCapturesBatch(data) {
  const sheet = getSheet(SHEETS.LOG_CAPTURE);
  const rows = sheetToObjects(sheet);
  let toDelete = [];

  if (data.delete_all_for_user && data.id_sesi && data.username) {
    const targetIdLog = String(data.id_log || '').trim();
    const startMs = data.waktu_mulai ? new Date(data.waktu_mulai).getTime() : NaN;
    const endMs = data.waktu_selesai ? new Date(data.waktu_selesai).getTime() : NaN;
    toDelete = rows.filter(r => {
      if (String(r.ID_Sesi) !== String(data.id_sesi) || String(r.Username) !== String(data.username)) return false;
      if (targetIdLog) {
        if (r.ID_Log && String(r.ID_Log).trim() !== '') {
          return String(r.ID_Log).trim() === targetIdLog;
        }
        const t = new Date(r.Timestamp).getTime();
        if (!isNaN(t) && !isNaN(startMs)) {
          if (t < startMs - 5000) return false;
          if (!isNaN(endMs) && t > endMs + 5000) return false;
        }
      }
      return true;
    });
  } else {
    const urlSet = new Set((data.urls || []).map(String));
    toDelete = rows.filter(r => urlSet.has(String(r.URL_Foto_Drive)));
  }

  if (!toDelete.length) return { status: 'error', message: 'Tidak ada foto yang dipilih untuk dihapus.' };

  toDelete.sort((a, b) => b._rowIndex - a._rowIndex).forEach(r => {
    const match = String(r.URL_Foto_Drive || '').match(/\/d\/([a-zA-Z0-9_-]+)/);
    if (match && match[1]) {
      try { DriveApp.getFileById(match[1]).setTrashed(true); } catch (e) { /* ignore */ }
    }
    sheet.deleteRow(r._rowIndex);
  });

  return { status: 'ok', message: toDelete.length + ' foto capture berhasil dihapus dari Drive & Log.' };
}

function deleteJawabanBatch(data) {
  const idSet = new Set((data.id_logs || []).map(String));
  if (!idSet.size) return { status: 'error', message: 'Tidak ada hasil ujian yang dipilih.' };
  const sheet = getSheet(SHEETS.JAWABAN_SISWA);
  const rows = sheetToObjects(sheet);
  const toDelete = rows.filter(r => idSet.has(String(r.ID_Log)));
  if (!toDelete.length) return { status: 'error', message: 'Data hasil ujian tidak ditemukan.' };
  toDelete.sort((a, b) => b._rowIndex - a._rowIndex).forEach(r => sheet.deleteRow(r._rowIndex));
  return { status: 'ok', deleted: toDelete.length, message: `${toDelete.length} hasil ujian berhasil dihapus.` };
}

function isTrackedActivityAction(aksi) {
  const a = String(aksi || '').toUpperCase();
  return a === 'LOGIN' ||
    a.includes('SUBMIT') ||
    a.includes('SELESAI') ||
    a.includes('PINDAH_TAB') ||
    a.includes('PELANGGARAN');
}

function getActivityLogs(data) {
  const config = getConfigMap();
  const retentionDays = Number(config.RETENTION_DAYS !== undefined && config.RETENTION_DAYS !== '' ? config.RETENTION_DAYS : 60);
  const logSheet = getSS().getSheetByName(SHEETS.LOG_AKTIVITAS);
  if (!logSheet) {
    return { status: 'ok', data: [], retention_days: retentionDays };
  }

  const sesiMap = {};
  getAllSesiCached().forEach(s => { sesiMap[String(s.ID_Sesi)] = s.Nama_Ujian || s.ID_Sesi; });

  const rows = sheetToObjects(logSheet)
    .filter(r => isTrackedActivityAction(r.Aksi))
    .reverse()
    .map(r => ({
      row_index: r._rowIndex,
      Timestamp: r.Timestamp,
      ID_Sesi: r.ID_Sesi || '',
      Nama_Ujian: r.ID_Sesi ? (sesiMap[String(r.ID_Sesi)] || r.ID_Sesi) : '-',
      Username: r.Username || '',
      Nama_Siswa: r.Nama_Siswa || '',
      Aksi: r.Aksi || '',
      Detail: r.Detail || ''
    }));

  return { status: 'ok', data: rows, retention_days: retentionDays };
}

function deleteActivityLogs(data) {
  const logSheet = getSS().getSheetByName(SHEETS.LOG_AKTIVITAS);
  if (!logSheet) return { status: 'ok', message: 'Log aktivitas sudah kosong.' };
  const rows = sheetToObjects(logSheet);
  let toDelete = [];

  if (data.delete_all) {
    toDelete = rows.filter(r => isTrackedActivityAction(r.Aksi));
  } else {
    const keys = new Set((data.keys || []).map(String));
    toDelete = rows.filter(r => {
      const k = String(r.Timestamp) + '||' + String(r.Username) + '||' + String(r.Aksi);
      return keys.has(k);
    });
  }

  if (!toDelete.length) return { status: 'error', message: 'Tidak ada log aktivitas yang dipilih.' };

  toDelete.sort((a, b) => b._rowIndex - a._rowIndex).forEach(r => {
    logSheet.deleteRow(r._rowIndex);
  });

  return { status: 'ok', message: toDelete.length + ' log aktivitas berhasil dihapus.' };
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

  const uname = String(data.Username || '').trim();
  const dup = rows.find(r =>
    String(r.Username || '').trim().toLowerCase() === uname.toLowerCase() &&
    (!isEdit || String(r.ID) !== String(id))
  );
  if (dup) {
    return { status: 'error', message: 'Username "' + uname + '" sudah ada dalam database, silakan ganti dengan yang lain.' };
  }

  if (sheet.getLastColumn() < 9) {
    sheet.getRange(1, 9).setValue('Pembuat_Guru');
  }
  const pembuatGuru = String(data.Pembuat_Guru || '').trim();
  if (!isEdit && pembuatGuru && String(data.Role || 'siswa').toLowerCase() === 'siswa') {
    const guruCount = rows.filter(r =>
      String(r.Role || '').toLowerCase() === 'siswa' &&
      String(r.Pembuat_Guru || '').trim().toLowerCase() === pembuatGuru.toLowerCase()
    ).length;
    if (guruCount >= 35) {
      return { status: 'error', message: 'Batas maksimal 35 siswa per guru sudah tercapai.' };
    }
  }

  const existing = isEdit ? rows.find(r => String(r.ID) === String(id)) : null;
  if (isEdit && !existing) return { status: 'error', message: 'User tidak ditemukan.' };

  const rowValues = [
    id,
    String(data.Username || '').trim(),
    String(data.Password || '').trim(),
    String(data.Nama || '').trim(),
    String(data.Role || 'siswa').toLowerCase(),
    String(data.Kelas || '-').trim(),
    data.Status_Login || (existing ? existing.Status_Login : 'LOGOUT'),
    data.Session_Token !== undefined ? data.Session_Token : (existing ? existing.Session_Token : ''),
    pembuatGuru || (existing ? (existing.Pembuat_Guru || '') : '')
  ];

  if (isEdit) {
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
  if (sheet.getLastColumn() < 9) {
    sheet.getRange(1, 9).setValue('Pembuat_Guru');
  }
  const allRows = sheetToObjects(sheet);
  const existingUsernames = new Set(allRows.map(u => String(u.Username || '').trim().toLowerCase()));
  const batchGuru = String(data.pembuat_guru || '').trim();
  if (batchGuru) {
    const curGuruCount = allRows.filter(r =>
      String(r.Role || '').toLowerCase() === 'siswa' &&
      String(r.Pembuat_Guru || '').trim().toLowerCase() === batchGuru.toLowerCase()
    ).length;
    if (curGuruCount + list.length > 35) {
      return { status: 'error', message: 'Batas maksimal 35 siswa per guru! Sisa kuota Anda: ' + Math.max(0, 35 - curGuruCount) + ' siswa.' };
    }
  }
  const seenInBatch = new Set();
  const dupNames = [];
  const toAppend = [];

  list.forEach(u => {
    const uname = String(u.Username || '').trim();
    if (!uname) return;
    const low = uname.toLowerCase();
    if (existingUsernames.has(low) || seenInBatch.has(low)) {
      if (dupNames.indexOf(uname) === -1) dupNames.push(uname);
      return;
    }
    seenInBatch.add(low);
    toAppend.push([
      generateId('USR'),
      uname,
      String(u.Password || '123456').trim(),
      String(u.Nama || uname).trim(),
      String(u.Role || 'siswa').toLowerCase(),
      String(u.Kelas || '-').trim(),
      'LOGOUT',
      '',
      String(u.Pembuat_Guru || batchGuru || '').trim()
    ]);
  });

  if (dupNames.length > 0) {
    return {
      status: 'error',
      message: 'Username "' + dupNames.join('", "') + '" sudah ada dalam database, silakan ganti dengan yang lain.'
    };
  }

  if (toAppend.length > 0) {
    sheet.getRange(sheet.getLastRow() + 1, 1, toAppend.length, 9).setValues(toAppend);
  }

  return { status: 'ok', message: toAppend.length + ' user berhasil diimport.' };
}

function changePassword(data) {
  const username = String(data.username || '').trim();
  const oldPass = String(data.old_password || '').trim();
  const newPass = String(data.new_password || '').trim();

  if (!username || !oldPass || newPass.length < 4) {
    return { status: 'error', message: 'Password baru minimal 4 karakter.' };
  }

  const sheet = getSheet(SHEETS.USERS);
  const rows = sheetToObjects(sheet);
  const user = rows.find(u => String(u.Username) === username && String(u.Password) === oldPass);
  if (!user) {
    return { status: 'error', message: 'Password lama tidak sesuai.' };
  }

  sheet.getRange(user._rowIndex, 3).setValue(newPass);
  return { status: 'ok', message: 'Password berhasil diperbarui!' };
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

function installCleanupTrigger() {
  try {
    const triggers = ScriptApp.getProjectTriggers();
    const exists = triggers.some(t => t.getHandlerFunction() === 'cleanupOldExamData');
    if (!exists) {
      ScriptApp.newTrigger('cleanupOldExamData').timeBased().everyDays(1).atHour(2).create();
    }
  } catch (e) { /* ignore if run from unauthorized context */ }
}

function cleanupOldExamData() {
  const config = getConfigMap();
  const days = Number(config.RETENTION_DAYS !== undefined && config.RETENTION_DAYS !== '' ? config.RETENTION_DAYS : 60);
  if (isNaN(days) || days <= 0) {
    return { status: 'ok', message: 'Pembersihan otomatis dinonaktifkan (RETENTION_DAYS = 0).' };
  }

  const cutoffMs = Date.now() - (days * 86400000);
  let deletedJawaban = 0;
  let deletedCapture = 0;
  let deletedLogs = 0;

  // 1. Hapus Jawaban_Siswa yang sudah Selesai > X hari
  const jawSheet = getSheet(SHEETS.JAWABAN_SISWA);
  const jawRows = sheetToObjects(jawSheet)
    .filter(r => {
      if (String(r.Status_Ujian) !== 'Selesai') return false;
      const t = new Date(r.Waktu_Selesai || r.Waktu_Mulai).getTime();
      return !isNaN(t) && t < cutoffMs;
    })
    .sort((a, b) => b._rowIndex - a._rowIndex);
  jawRows.forEach(r => {
    jawSheet.deleteRow(r._rowIndex);
    deletedJawaban++;
  });

  // 2. Hapus Log_Capture & File Foto di Google Drive > X hari
  const capSheet = getSheet(SHEETS.LOG_CAPTURE);
  const capRows = sheetToObjects(capSheet)
    .filter(r => {
      const t = new Date(r.Timestamp).getTime();
      return !isNaN(t) && t < cutoffMs;
    })
    .sort((a, b) => b._rowIndex - a._rowIndex);
  capRows.forEach(r => {
    const url = String(r.URL_Foto_Drive || '');
    const match = url.match(/\/d\/([a-zA-Z0-9_-]+)/);
    if (match && match[1]) {
      try { DriveApp.getFileById(match[1]).setTrashed(true); } catch (e) { /* ignore */ }
    }
    capSheet.deleteRow(r._rowIndex);
    deletedCapture++;
  });

  // 3. Hapus Log_Aktivitas > X hari
  try {
    const logSheet = getSS().getSheetByName(SHEETS.LOG_AKTIVITAS);
    if (logSheet) {
      const logRows = sheetToObjects(logSheet)
        .filter(r => {
          const t = new Date(r.Timestamp).getTime();
          return !isNaN(t) && t < cutoffMs;
        })
        .sort((a, b) => b._rowIndex - a._rowIndex);
      logRows.forEach(r => {
        logSheet.deleteRow(r._rowIndex);
        deletedLogs++;
      });
    }
  } catch (e) { /* ignore */ }

  return {
    status: 'ok',
    message: `Pembersihan selesai (> ${days} hari): ${deletedJawaban} hasil ujian, ${deletedCapture} foto capture, ${deletedLogs} log aktivitas dihapus.`
  };
}

function getSuperAdminSummary() {
  const cfgRows = sheetToObjects(getSheet(SHEETS.CONFIG));
  const config = {};
  cfgRows.forEach(r => { config[r.Key] = r.Value; });
  const bankRows = sheetToObjects(getSheet(SHEETS.BANK_SOAL));
  const users = sheetToObjects(getSheet(SHEETS.USERS));

  const guruList = users
    .filter(u => String(u.Role).toLowerCase() === 'guru')
    .map(u => ({ id: u.ID, username: u.Username, nama: u.Nama }));

  const siswaList = users
    .filter(u => String(u.Role).toLowerCase() === 'siswa')
    .map(u => ({ id: u.ID, username: u.Username, nama: u.Nama, kelas: u.Kelas }));

  const adminList = users
    .filter(u => String(u.Role).toLowerCase() === 'admin')
    .map(u => ({ id: u.ID, username: u.Username, password: u.Password, nama: u.Nama }));

  return {
    status: 'ok',
    data: {
      nama_sekolah: config.NAMA_SEKOLAH || 'Sekolah CBT',
      jumlah_soal: bankRows.length,
      jumlah_guru: guruList.length,
      jumlah_siswa: siswaList.length,
      guru: guruList,
      siswa: siswaList,
      admins: adminList,
      runtime: getDailyRuntimeStats(config),
      server_time: new Date().toISOString()
    }
  };
}

function extractFolderTagBackend(pertanyaanHtml) {
  const html = String(pertanyaanHtml || '');
  const m = html.match(/<!--FOLDER:(.*?)-->/);
  if (m && m[1]) return m[1].trim();
  const plain = html.replace(/<[^>]+>/g, '').trim();
  const pm = plain.match(/^([A-Za-z0-9 ]{2,20}?)\s*-\s*\d+\b/);
  return pm && pm[1] ? pm[1].trim() : 'Umum';
}

function getBankSoalForGuru(data) {
  const idSesi = String(data.id_sesi || 'ALL');
  const reqUser = String(data.requester_username || '').trim();
  const baseRows = getSoalBySesiCached(idSesi);

  // Jika memilih sesi tertentu, tetap tampilkan juga folder PUBLIK milik guru lain agar bisa dipakai
  let rows = baseRows;
  if (idSesi !== 'ALL' && reqUser) {
    const allSoal = sheetToObjects(getSheet(SHEETS.BANK_SOAL));
    const existingIds = new Set(baseRows.map(r => String(r.ID_Soal)));
    const publicOthers = allSoal.filter(s =>
      !existingIds.has(String(s.ID_Soal)) &&
      String(s.Visibilitas || '').toUpperCase() === 'PUBLIK' &&
      String(s.Pembuat_Guru || '').trim() !== reqUser
    );
    rows = baseRows.concat(publicOthers);
  }

  // Filter: soal milik guru lain yang PRIVAT tidak terlihat di Bank Soal guru lain
  // (kecuali sudah masuk ke ID_Sesi tertentu yang sedang dibuka di sesi ujian itu? Tidak, untuk Bank Soal tetap disembunyikan dari guru lain jika PRIVAT)
  const users = sheetToObjects(getSheet(SHEETS.USERS));
  const namaMap = {};
  users.forEach(u => { namaMap[String(u.Username)] = u.Nama; });

  return rows
    .filter(s => {
      const owner = String(s.Pembuat_Guru || '').trim();
      const vis = String(s.Visibilitas || 'PRIVAT').toUpperCase();
      if (!reqUser || !owner || owner === reqUser) return true;
      return vis === 'PUBLIK';
    })
    .map(s => ({
      ...s,
      Pembuat_Nama: s.Pembuat_Guru ? (namaMap[String(s.Pembuat_Guru)] || s.Pembuat_Guru) : ''
    }));
}

function setFolderVisibility(data) {
  const folderName = String(data.folder_name || '').trim();
  const owner = String(data.requester_username || '').trim();
  const vis = String(data.visibilitas || 'PRIVAT').toUpperCase() === 'PUBLIK' ? 'PUBLIK' : 'PRIVAT';
  if (!folderName) return { status: 'error', message: 'Nama folder kosong.' };

  const sheet = getSheet(SHEETS.BANK_SOAL);
  const rows = sheetToObjects(sheet);
  let updated = 0;
  const sesiSet = new Set();

  rows.forEach(r => {
    const f = extractFolderTagBackend(r.Pertanyaan_HTML);
    const rOwner = String(r.Pembuat_Guru || '').trim();
    if (f === folderName && (!rOwner || !owner || rOwner === owner)) {
      if (!rOwner && owner) sheet.getRange(r._rowIndex, 12).setValue(owner);
      sheet.getRange(r._rowIndex, 13).setValue(vis);
      sesiSet.add(String(r.ID_Sesi));
      updated++;
    }
  });

  sesiSet.forEach(idS => CacheService.getScriptCache().remove('CACHE_SOAL_' + idS));
  return { status: 'ok', message: `Folder "${folderName}" diubah ke ${vis} (${updated} soal).` };
}

function renameSoalFolder(data) {
  const oldFolder = String(data.old_folder || '').trim();
  const newFolder = String(data.new_folder || '').trim();
  const owner = String(data.requester_username || '').trim();
  if (!oldFolder || !newFolder) return { status: 'error', message: 'Nama folder lama dan baru wajib diisi.' };
  if (oldFolder === newFolder) return { status: 'ok', message: 'Nama folder tidak berubah.' };

  const sheet = getSheet(SHEETS.BANK_SOAL);
  const rows = sheetToObjects(sheet);
  let updated = 0;
  const sesiSet = new Set();

  rows.forEach(r => {
    const f = extractFolderTagBackend(r.Pertanyaan_HTML);
    const rOwner = String(r.Pembuat_Guru || '').trim();
    if (f === oldFolder && (!rOwner || !owner || rOwner === owner)) {
      let html = String(r.Pertanyaan_HTML || '');
      if (/<!--FOLDER:.*?-->/.test(html)) {
        html = html.replace(/<!--FOLDER:.*?-->/g, `<!--FOLDER:${newFolder}-->`);
      } else {
        html = `<!--FOLDER:${newFolder}-->` + html;
      }
      sheet.getRange(r._rowIndex, 5).setValue(html);
      sesiSet.add(String(r.ID_Sesi));
      updated++;
    }
  });

  // Ikut perbarui Folder_Soal di Sesi_Ujian jika ada sesi yang memakai folder ini
  const sesiSheet = getSheet(SHEETS.SESI_UJIAN);
  const sesiRows = sheetToObjects(sesiSheet);
  sesiRows.forEach(s => {
    if (String(s.Folder_Soal || '').trim() === oldFolder) {
      sesiSheet.getRange(s._rowIndex, 17).setValue(newFolder);
      sesiSet.add(String(s.ID_Sesi));
    }
  });

  CacheService.getScriptCache().remove('CACHE_SESI_ALL');
  sesiSet.forEach(idS => CacheService.getScriptCache().remove('CACHE_SOAL_' + idS));
  return { status: 'ok', message: `Folder "${oldFolder}" diubah menjadi "${newFolder}" (${updated} soal).` };
}

function deleteSoalFolder(data) {
  const folderName = String(data.folder_name || '').trim();
  const owner = String(data.requester_username || '').trim();
  if (!folderName) return { status: 'error', message: 'Nama folder kosong.' };

  const sheet = getSheet(SHEETS.BANK_SOAL);
  const rows = sheetToObjects(sheet);
  const toDelete = rows.filter(r => {
    const f = extractFolderTagBackend(r.Pertanyaan_HTML);
    const rOwner = String(r.Pembuat_Guru || '').trim();
    return f === folderName && (!rOwner || !owner || rOwner === owner);
  });

  if (!toDelete.length) return { status: 'error', message: 'Tidak ada soal pada folder ini.' };

  const sesiSet = new Set();
  toDelete.sort((a, b) => b._rowIndex - a._rowIndex).forEach(r => {
    sesiSet.add(String(r.ID_Sesi));
    sheet.deleteRow(r._rowIndex);
  });

  sesiSet.forEach(idS => CacheService.getScriptCache().remove('CACHE_SOAL_' + idS));
  return { status: 'ok', message: `Folder "${folderName}" beserta ${toDelete.length} soal berhasil dihapus.` };
}

function copyFolderToSesi(data) {
  const folderName = String(data.folder_name || '').trim();
  const ownerFilter = String(data.owner_username || '').trim();
  const targetSesi = String(data.target_id_sesi || '').trim();
  const requester = String(data.requester_username || '').trim();
  if (!folderName || !targetSesi || targetSesi === 'ALL') {
    return { status: 'error', message: 'Pilih Sesi Ujian tujuan terlebih dahulu (bukan "Semua Soal").' };
  }

  const sheet = getSheet(SHEETS.BANK_SOAL);
  const allRows = sheetToObjects(sheet);
  const sources = allRows.filter(r => {
    if (extractFolderTagBackend(r.Pertanyaan_HTML) !== folderName) return false;
    const rOwner = String(r.Pembuat_Guru || '').trim();
    if (ownerFilter && rOwner !== ownerFilter) return false;
    return rOwner === requester || String(r.Visibilitas || '').toUpperCase() === 'PUBLIK' || !rOwner;
  });

  if (!sources.length) return { status: 'error', message: 'Tidak ada soal yang bisa disalin dari folder ini.' };

  const existingInTarget = allRows.filter(r => String(r.ID_Sesi) === targetSesi);
  let nextNo = existingInTarget.length ? Math.max(...existingInTarget.map(r => Number(r.Nomor) || 0)) + 1 : 1;

  const rowsToAppend = sources.map(s => [
    generateId('SOAL'),
    targetSesi,
    nextNo++,
    s.Tipe_Soal || 'PG',
    s.Pertanyaan_HTML || '',
    s.URL_Gambar || '',
    typeof s.Opsi_JSON === 'string' ? s.Opsi_JSON : JSON.stringify(s.Opsi_JSON || []),
    typeof s.Kunci_Jawaban_JSON === 'string' ? s.Kunci_Jawaban_JSON : JSON.stringify(s.Kunci_Jawaban_JSON || ''),
    Number(s.Bobot || 1),
    s.Pembahasan_HTML || '',
    s.Elemen_Bab || '',
    s.Pembuat_Guru || requester,
    'PRIVAT'
  ]);

  sheet.getRange(sheet.getLastRow() + 1, 1, rowsToAppend.length, 13).setValues(rowsToAppend);
  CacheService.getScriptCache().remove('CACHE_SOAL_' + targetSesi);
  return { status: 'ok', message: `${rowsToAppend.length} soal dari folder "${folderName}" berhasil dimasukkan ke sesi ujian.` };
}

function safeJsonParse(str, fallback) {
  if (typeof str === 'object' && str !== null) return str;
  try {
    return JSON.parse(str);
  } catch (e) {
    return fallback;
  }
}
