# CBT TKA PRO (Decoupled Architecture)

Aplikasi **Computer Based Test (CBT) TKA** siap pakai untuk **100+ siswa serentak**, menggunakan arsitektur **Decoupled**:
- **Frontend**: HTML5, Bootstrap 5, Vanilla JS (deploy gratis di **GitHub Pages**).
- **Backend API**: Google Apps Script (`Code.gs`), **Google Sheets** (Database), dan **Google Drive** (Penyimpanan Gambar Soal & Foto Capture Proctoring).

---

## Struktur File
- `Code.gs` — Backend API Google Apps Script (`doPost`, `CacheService`, `LockService`, `setupDatabase`).
- `config.js` — Konfigurasi `DEFAULT_API_URL` & helper `callAPI()` anti-CORS (`text/plain;charset=utf-8`) + exponential backoff retry.
- `index.html` — Antarmuka Ujian Siswa (Fullscreen, Timer, 5 Tipe Soal, Sync Queue + Jitter, Webcam Proctoring, Anti-Curang).
- `guru.html` — Dashboard Guru (Sesi & Token, Bank Soal 5 Tipe + Upload Gambar Drive, Monitoring, Galeri Capture, Koreksi Uraian, Export CSV).
- `admin.html` — Dashboard Admin (CRUD User, Import Massal CSV/Excel, Reset Login Siswa, Folder ID Drive, Clear Cache, Init Database).

---

## Panduan Deployment Cepat

### 1. Setup Backend (Google Sheets & Apps Script)
1. Buat **Google Sheets** baru di Google Drive Anda.
2. Buka menu **Extensions (Ekstensi) -> Apps Script**.
3. Hapus kode bawaan, lalu salin seluruh isi file `Code.gs` ke editor Apps Script dan simpan (`Ctrl+S`).
4. Pilih fungsi `setupDatabase` di toolbar atas lalu klik **Run** (berikan izin akses Google Sheets & Google Drive saat diminta). Ini akan membuat 6 tab sheet (`Users`, `Bank_Soal`, `Sesi_Ujian`, `Jawaban_Siswa`, `Log_Capture`, `Config`) beserta akun default:
   - **Admin**: `admin` / `admin123`
   - **Guru**: `guru1` / `guru123`
   - **Siswa**: `siswa1` / `siswa123`
5. Klik **Deploy -> New deployment**:
   - **Select type**: `Web app`
   - **Execute as**: `Me` (email Anda)
   - **Who has access**: `Anyone` (Siapa saja)
   - Klik **Deploy**, lalu salin **Web app URL** (berakhiran `/exec`).

### 2. Setup Frontend (GitHub Pages)
1. Buka file `config.js` dan ganti nilai `DEFAULT_API_URL` dengan Web app URL `/exec` Anda.
2. Upload `config.js`, `index.html`, `guru.html`, dan `admin.html` ke repositori GitHub.
3. Aktifkan **Settings -> Pages -> Deploy from branch (main / root)**.
4. Buka `admin.html`, login sebagai `admin` / `admin123`, lalu isi **Folder ID Google Drive** untuk Gambar Soal & Foto Capture di tab **Pengaturan Sistem**.
