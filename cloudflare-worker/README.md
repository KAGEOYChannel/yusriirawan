# Backend TempMail `@yusriirawan.my.id` (Cloudflare Email Worker)

GitHub Pages bersifat statis sehingga tidak bisa menerima protokol SMTP secara langsung. Folder ini berisi **Cloudflare Email Worker** gratis untuk menangkap seluruh email masuk (`*@yusriirawan.my.id`), menyimpannya sementara selama 1 jam di Cloudflare KV, dan menyajikannya lewat JSON API ke `https://yusriirawan.my.id/tempmail.html`.

## Langkah Setup (Gratis di Cloudflare Free Tier)

1. **Aktifkan Cloudflare Email Routing** untuk domain `yusriirawan.my.id`:
   - Buka Cloudflare Dashboard > pilih zona `yusriirawan.my.id` > **Email** > **Email Routing**.
   - Klik **Enable Email Routing** dan biarkan Cloudflare menambahkan DNS record MX & SPF otomatis.

2. **Buat KV Namespace & Deploy Worker**:
   ```bat
   cd /d "D:\agy project\claude skill\my web\yusriirawan-main\yusriirawan-main\cloudflare-worker"
   npx wrangler login
   npx wrangler kv namespace create TEMPMAIL_KV
   ```
   - Salin `id` KV yang muncul, lalu tempel menggantikan `REPLACE_WITH_YOUR_KV_NAMESPACE_ID` di `wrangler.toml`.
   - Deploy worker:
     ```bat
     npx wrangler deploy
     ```
   - Catat URL Worker hasil deploy (misalnya `https://yusri-tempmail-api.<akun>.workers.dev`), atau pasangkan Custom Domain `tempmail-api.yusriirawan.my.id` pada menu **Workers & Pages > Triggers**.

3. **Hubungkan Catch-All ke Worker**:
   - Kembali ke **Email Routing > Routing rules > Catch-all address**.
   - Aktifkan Catch-all, pilih Action: **Send to a Worker**, lalu pilih `yusri-tempmail-api`.

4. **Sambungkan ke `tempmail.html`**:
   - Buka `https://yusriirawan.my.id/tempmail.html`.
   - Klik tombol **API Mail** di kanan atas, tempel URL Worker Anda, lalu klik **Uji & Simpan**.
   - (Opsional) Jika ingin langsung otomatis aktif untuk semua pengunjung tanpa isi manual, isi konstanta `DEFAULT_API_BASE` di `tempmail.html` dengan URL Worker Anda.

## Opsional: Lindungi API dengan Token
Jika hanya ingin dipakai pribadi, jalankan:
```bat
npx wrangler secret put API_TOKEN
```
Lalu masukkan token yang sama di kolom **API Token** pada menu **API Mail** di `tempmail.html`.
