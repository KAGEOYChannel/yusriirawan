# Backend TempMail `@yusriirawan.my.id` (Cloudflare Email Worker + D1)

Folder ini berisi **Cloudflare Email Worker** gratis dengan penyimpanan **Cloudflare D1** (SQLite serverless *strongly consistent*) agar email masuk ke `*@yusriirawan.my.id` langsung terbaca di `https://yusriirawan.my.id/tempmail.html` dalam hitungan detik tanpa jeda cache KV.

## Langkah Setup / Upgrade ke D1 (Gratis di Cloudflare Free Tier)

1. **Buat database D1**:
   ```bat
   cd /d "D:\agy project\claude skill\my web\yusriirawan-main\yusriirawan-main\cloudflare-worker"
   npx wrangler d1 create tempmail_db
   ```
   - Salin nilai `database_id` yang muncul di terminal, lalu tempel menggantikan `REPLACE_WITH_YOUR_D1_DATABASE_ID` pada `wrangler.toml`.
   - Tabel `messages` dibuat otomatis saat Worker pertama kali menerima atau membaca request (tidak perlu migrasi manual).

2. **Deploy Worker**:
   ```bat
   npx wrangler deploy
   ```

3. **Pastikan Email Routing Catch-all aktif**:
   - Di Cloudflare Dashboard > `yusriirawan.my.id` > **Email** > **Email Routing** > **Routing rules** > **Catch-all address**.
   - Action: **Send to a Worker** -> **`yusri-tempmail-api`** (status **Active**).
