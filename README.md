# Wawa Receipt Vault — aplikasi sebenar (PWA + Supabase + OCR percuma)

Aplikasi ini dibina berdasarkan prototaip Wawa Receipt Vault v3 dan mengekalkan rekaan yang sama: pastel pink/putih/kuning, Wawa chibi dengan 5 ekspresi beranimasi, folder ANIS/FIRDAUS, Master Receipt Register, Needs Review, Laporan, Sandaran & Eksport, Tetapan dan EN/BM.

**Status jujur:** semua kod telah ditulis dan sintaks setiap fail telah disemak. Ia **belum** dipasang, dibina atau diuji dengan projek Supabase dan kunci API anda. Ikut langkah di bawah, kemudian jalankan senarai ujian di Bahagian 8.

---

## 1. Apa yang ada dalam projek

| Bahagian | Fail |
| --- | --- |
| Frontend PWA (React + Vite) | `src/`, `index.html`, `public/` |
| Skrin | `src/screens/` — Home, Upload, Register, Review, Detail, More (Kategori, Laporan, Sandaran, Tetapan), Login |
| Akses data Supabase | `src/lib/api.js` |
| Eksport XLSX/CSV, sandaran & pemulihan ZIP | `src/lib/exporter.js` |
| Skema database + RLS + Storage | `supabase/migrations/0001_wawa_receipt_vault.sql` |
| OCR percuma (pelayar) | `src/lib/ocr.js`, `src/lib/parse.js` |
| Ikon PWA (Wawa pegang resit) | `public/icons/` — 192, 512, 512 maskable, apple-touch 180 |
| Gambar Wawa | `public/wawa/` |
| Contoh ujian | `test-fixtures/caltex-with-handwritten-notes.jpg` |

Semua jadual diberi awalan `wawa_` supaya tidak bertembung dengan sistem lain (contohnya ZUUWA Subcon) dalam projek Supabase yang sama.

## 2. Keperluan

- Node.js 20 LTS — https://nodejs.org
- Projek Supabase Wawa (yang anda sudah ada)
- (Untuk terbitkan) akaun GitHub dan Netlify

## 3. Sediakan Supabase (sekali sahaja)

1. Supabase Dashboard → **SQL Editor** → New query → tampal seluruh isi `supabase/migrations/0001_wawa_receipt_vault.sql` → **Run**.
   - Fail ini selamat dijalankan semula. Ia mencipta jadual `wawa_*` hanya jika belum wujud dan tidak menyentuh jadual lain.
   - Ia mencipta bucket peribadi `wawa-receipts` dengan polisi: hanya ahli Wawa boleh baca/tulis, dan folder teratas hanya `ANIS` atau `FIRDAUS`.
2. **Authentication → Users → Add user**: cipta akaun log masuk (contoh: Anis dan Firdaus, atau satu akaun bersama). Tandakan "Auto confirm".
3. Kembali ke SQL Editor dan daftarkan akaun itu sebagai ahli (tukar e-mel):
   ```sql
   insert into public.wawa_members (user_id, display_name)
   select id, 'Anis' from auth.users where email = 'anis@contoh.com'
   on conflict do nothing;
   ```
4. Disyorkan: **Authentication → Sign In / Providers → Email** → matikan "Allow new users to sign up".

## 4. Bacaan resit — PERCUMA (tiada API berbayar)

Resit dibaca dengan **Tesseract.js** (OCR sumber terbuka) terus dalam pelayar laptop atau iPhone anda. PDF dibaca dengan **pdf.js**: teks diambil terus jika PDF mengandungi teks, dan jika ia imej imbasan (CamScanner), halaman pertama di-OCR.

- **Tiada** Anthropic API, tiada kunci API dan tiada Edge Function. Jika anda sudah deploy `extract-receipt` sebelum ini, padamkannya: Supabase → Edge Functions → extract-receipt → Delete. Secret `ANTHROPIC_API_KEY` juga boleh dipadam.
- Kali pertama, pelayar memuat turun data bahasa OCR (Inggeris + Melayu, kira-kira 15 MB) daripada CDN awam jsDelivr. Selepas itu ia disimpan dalam cache.
- Wawa cuba mencari arah gambar yang betul secara automatik. Jika salah, tekan **↻ Putar** sebelum hantar, atau **Baca semula, putar 90°** pada skrin rekod.
- Medan yang dicari dengan peraturan teks: tarikh, nama kedai, no. resit/invois/transaksi, jumlah, subjumlah, cukai, diskaun, kaedah bayaran, keterangan dan kategori (berdasarkan kata kunci).
- Nilai yang dibaca dengan keyakinan OCR di bawah 85% ditanda **"Tidak pasti"**. Jika sesuatu nilai tidak dijumpai, medan dibiarkan kosong; Wawa tidak mereka-reka nilai.
- Setiap resit masuk ke **Perlu Semakan** dan hanya dikira dalam jumlah selepas anda tekan **Sahkan dan simpan**.

### Catatan tulisan tangan
OCR percuma **tidak boleh** membaca tulisan tangan dengan tepat. Di skrin rekod, tekan **✎ Tambah catatan tangan** dan taip apa yang anda tulis pada kertas (tarikh, kedai, tujuan, jumlah, no. transaksi).
- Jika resit tidak menunjukkan nilai itu, catatan anda dicadangkan dan ditanda **"Catatan tangan (ditaip anda)"**.
- Jika tarikh, jumlah, no. transaksi atau kedai **berbeza** daripada resit, medan itu disorot dan anda mesti pilih *Bercetak*, *Tulisan tangan* atau *Masukkan sendiri* sebelum boleh menyimpan.
- Gambar asal tidak pernah diubah.

### Hasil ujian sebenar (dijalankan di persekitaran pembangunan saya, bukan di iPhone)
Gambar: `test-fixtures/caltex-with-handwritten-notes.jpg`. Enjin: Tesseract.js 5, Inggeris + Melayu, logik pengesanan arah yang sama dengan aplikasi.

| Medan | Hasil OCR + penghurai | Nilai sebenar pada resit | Status dalam aplikasi |
|---|---|---|---|
| Arah gambar | dikesan 270° (betul) | — | ✅ |
| Keyakinan OCR | 56% | — | rendah |
| Kategori | Petrol and Diesel (kata kunci CALTEX/RON95) | betul | ✅ |
| Jumlah | **RM 50.01** | **RM 50.00** | ⚠️ ditanda **Tidak pasti**; OCR tersalah baca digit terakhir |
| No. transaksi | 0200114986 | perlu disahkan dengan resit | ⚠️ ditanda Tidak pasti |
| Kedai | "CALTEX — AYA BUKIT GANTANG Mukajaya bakit" | Muliajaya Bukit Gantang Service Station | ⚠️ ditanda Tidak pasti; perlu dibetulkan |
| Tarikh | tidak dijumpai | 06/01/26 | ❌ kosong; perlu diisi |
| Keterangan | RON95 | 95 Techron | dicadang, boleh disunting |
| Bayaran | tidak dijumpai | Cash | ❌ kosong |
| Tulisan tangan | tidak dapat dibaca dengan betul | — | taip secara manual |

**Kesimpulan:** untuk resit termal yang pudar seperti ini, OCR percuma hanya membantu sebahagian. Wawa menandakan sebab "Jumlah kabur", menyorot medan yang tidak pasti, dan anda melengkapkan selebihnya dengan catatan tangan. Untuk resit yang jelas, ujian penghurai dengan teks resit biasa mengekstrak kedai, invois, tarikh, item, subjumlah, jumlah dan bayaran dengan betul.

## 4b. Had percuma dan kos

| Perkhidmatan | Percuma | Bila mungkin perlu bayar |
|---|---|---|
| Tesseract.js / pdf.js | Percuma sepenuhnya (sumber terbuka) | Tidak |
| Supabase Free | Database 500 MB, Storage 1 GB, 5 GB egress/bulan, 50,000 pengguna aktif | Jika fail resit melebihi kira-kira 1 GB (lebih kurang 2,000–5,000 gambar telefon). Pelan Pro bermula sekitar USD 25 sebulan. **Projek Free dijeda selepas 7 hari tanpa aktiviti**; buka semula di dashboard. Free **tiada sandaran automatik**, jadi gunakan Sandaran ZIP dalam aplikasi secara berkala. |
| Netlify Free | 100 GB bandwidth/bulan, 300 minit build/bulan | Jarang untuk kegunaan dua orang |
| GitHub | Repository peribadi percuma | Tidak |

Had ini boleh berubah. Semak halaman harga Supabase dan Netlify untuk angka terkini.

## 5. Jalankan di laptop

```bash
copy .env.example .env      # Windows  (Mac: cp .env.example .env)
```
Buka `.env` dan isi dua nilai daripada **Project Settings → API**:
```
VITE_SUPABASE_URL=https://xxxx.supabase.co
VITE_SUPABASE_ANON_KEY=kunci-anon-atau-publishable
```
Kemudian:
```bash
npm install
npm run dev
```
Buka http://localhost:5173 dan log masuk.

Untuk mencuba di iPhone pada Wi-Fi yang sama, buka `http://ALAMAT-IP-LAPTOP:5173`. Pemasangan PWA dan ikon memerlukan HTTPS, jadi uji bahagian itu selepas Langkah 7.

## 6. Repository GitHub baharu

1. Di github.com cipta repository **baharu dan peribadi**, contoh `wawa-receipt-vault`. Jangan guna repository ZUUWA.
2. Guna GitHub Desktop: File → Add local repository → pilih folder ini → Publish.
3. `.gitignore` sudah mengecualikan `.env`, `node_modules` dan `dist`. Sebelum publish, pastikan `.env` tidak disenaraikan.

## 7. Terbitkan sebagai PWA (Netlify)

1. Netlify → Add new site → Import from GitHub → pilih repository Wawa.
2. Build command `npm run build`, publish directory `dist`. Kedua-duanya sudah ditetapkan dalam `netlify.toml`.
3. Site settings → **Environment variables**: tambah `VITE_SUPABASE_URL` dan `VITE_SUPABASE_ANON_KEY`, kemudian Deploy.
4. Supabase → Authentication → **URL Configuration** → masukkan alamat Netlify sebagai Site URL.

**Pasang di iPhone:** buka alamat Netlify dalam **Safari** → butang Kongsi → **Add to Home Screen**. Ikon Wawa pegang resit akan dipaparkan.
- Jika ikon lama masih kelihatan: padam ikon dari skrin utama, buka Tetapan → Safari → Advanced → Website Data → padam data laman Wawa, kemudian tambah semula.
- Fail ikon menggunakan `?v=2` dan cache service worker `wawa-shell-v2`, supaya ikon lama tidak terus dipaparkan selepas kemas kini.

## 8. Senarai ujian (belum dijalankan — sila tanda selepas mencuba)

| # | Ujian | Cara | Status |
|---|---|---|---|
| 1 | Log masuk | Log masuk di laptop dan iPhone | ☐ |
| 2 | Kamera iPhone | Muat naik → pilih ANIS → **Ambil Gambar Resit** → Guna gambar → Hantar | ☐ |
| 3 | JPG / PNG / PDF CamScanner | Pilih fail → Hantar | ☐ |
| 4 | Bacaan sebenar | Hasil bacaan muncul dengan status "Perlu semakan" | ☐ |
| 5 | Resit + catatan tangan | Guna `test-fixtures/caltex-with-handwritten-notes.jpg` (lihat Bahagian 9) | ☐ |
| 6 | Sahkan & simpan | Semak dan simpan → status "Disahkan", fail berpindah ke `ANIS/2026/01_Januari/…` | ☐ |
| 7 | Daftar | Rekod muncul; cari, tapis folder/bulan/tarikh/kategori, susun | ☐ |
| 8 | Segerak | Sunting di laptop → iPhone dikemas kini sendiri (realtime) | ☐ |
| 9 | Sunting & padam | Tukar jumlah, simpan, buka semula; padam dengan pengesahan | ☐ |
| 10 | Pendua | Muat naik fail yang sama sekali lagi → "Fail yang sama sudah disimpan" | ☐ |
| 11 | Pindah folder | Pindah ke FIRDAUS → fail asal kekal dan boleh dibuka | ☐ |
| 12 | Fail asal | Buka saiz penuh / Buka PDF | ☐ |
| 13 | Eksport XLSX | Sandaran & Eksport → Excel → buka dalam Excel | ☐ |
| 14 | Sandaran & pulih | Buat sandaran ZIP → Pulihkan → semak kiraan | ☐ |
| 15 | Resit kabur | Muat naik resit pudar → "Jumlah kabur"/"Sukar dibaca" → tambah catatan tangan → sahkan | ☐ |
| 16 | Keselamatan | DevTools → Network: tiada panggilan ke api.anthropic.com; tiada service-role key dalam Sources | ☐ |

## 9. Fungsi resit + catatan tangan

Jika resit kabur atau pudar, tampal resit pada kertas dan tulis di sebelahnya: tarikh, nama kedai, tujuan, jumlah dan no. transaksi. Kemudian ambil satu gambar yang mengandungi kedua-duanya.

- Claude membaca **resit bercetak** dan **tulisan tangan** secara berasingan. Kedua-duanya dipaparkan bersebelahan di skrin rekod: "Daripada resit bercetak" dan "Daripada catatan tulisan tangan".
- Nilai bercetak digunakan jika jelas. Jika bercetak tiada atau kabur, nilai tulisan tangan dicadangkan dan ditanda **"Catatan tangan"**.
- Jika tarikh, jumlah, no. transaksi atau nama kedai **bercanggah**, tiada nilai dipilih secara automatik. Medan itu dikosongkan dan anda mesti memilih "Bercetak", "Tulisan tangan" atau "Masukkan sendiri" sebelum boleh menyimpan.
- Setiap medan menunjukkan sumbernya: Tercetak pada resit / Catatan tangan / Disimpulkan Wawa / Dimasukkan oleh anda. Bacaan pertama Wawa kekal disimpan.
- Fail gambar asal disimpan tanpa diubah. Untuk foto melebihi 4.5 MB, satu salinan kecil dibuat untuk bacaan sahaja dan dipadam selepas pengesahan.

**Apa yang saya baca sendiri pada gambar contoh (untuk perbandingan, bukan output aplikasi):**
- **Resit bercetak:** Caltex, MULIAJAYA BUKIT GANTANG SERVICE STATION, Taiping, Perak; tarikh 06/01/26; 95 Techron 25.125 L; subsidi RON95 −RM14.32; Total RM50.00; Cash RM50.00; Transaction number 02001149…
- **Tulisan tangan:** 6/1/26; "Mulajaya Bukit Gantang service station"; "95 Techron RM50.00"; "Txn no: 02001149…"
- **Jangkaan:** tarikh 2026-01-06 dan jumlah RM50.00 sepadan. Jika ejaan nama kedai (Muliajaya/Mulajaya) atau mana-mana digit no. transaksi dibaca berbeza, medan itu akan diminta untuk anda sahkan.
- **Belum disahkan:** gambar ini diambil secara melintang. Arahan kepada Claude meminta ia membaca dalam apa jua orientasi, tetapi ini belum diuji dengan kunci API sebenar.

## 10. Data dan privasi

Gambar resit dibaca **dalam peranti anda** dan tidak dihantar ke mana-mana perkhidmatan AI. Fail asal dan rekod disimpan hanya dalam projek Supabase anda (bucket peribadi + RLS). Data bahasa OCR dimuat turun dari jsDelivr; hanya fail bahasa yang dimuat turun, tiada data resit dihantar.

## 11. Had yang diketahui

- Tiada mod luar talian untuk rekod. Aplikasi perlu internet untuk menyimpan dan membaca resit; hanya rangka aplikasi disimpan dalam cache.
- Sandaran memuat turun semua fail ke pelayar. Untuk ribuan resit, proses ini mungkin mengambil masa beberapa minit.
- Resit tanpa tarikh disimpan sementara mengikut tarikh muat naik dan kekal "Perlu semakan" sehingga tarikh ditetapkan.
- Ketepatan bacaan bergantung pada kualiti gambar dan model Claude. Setiap resit perlu disahkan sebelum dikira dalam jumlah.
