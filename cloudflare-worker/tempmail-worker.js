const MAX_RAW_BYTES = 512 * 1024;
const MAX_MESSAGES_PER_INBOX = 25;
const MESSAGE_TTL_MS = 3600 * 1000;

let schemaReady = false;

function corsHeaders(env, reqOrigin) {
  const allowed = (env.ALLOWED_ORIGIN || 'https://yusriirawan.my.id').split(',').map((s) => s.trim());
  const origin = allowed.includes('*') ? '*' : (allowed.includes(reqOrigin) ? reqOrigin : allowed[0]);
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Pragma': 'no-cache',
    'Vary': 'Origin'
  };
}

function jsonResponse(body, status, env, reqOrigin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(env, reqOrigin)
    }
  });
}

async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        recipient TEXT NOT NULL,
        sender TEXT NOT NULL,
        subject TEXT NOT NULL,
        date TEXT NOT NULL,
        text_body TEXT NOT NULL,
        html_body TEXT NOT NULL,
        raw_body TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      )
    `),
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_messages_recipient_created
      ON messages (recipient, created_at DESC)
    `),
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_messages_expires
      ON messages (expires_at)
    `)
  ]);
  schemaReady = true;
}

function normalizeEmail(raw, domain) {
  const cleaned = String(raw || '').trim().toLowerCase();
  const match = cleaned.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/);
  const addr = match ? match[0] : '';
  if (!addr || !addr.endsWith(`@${domain.toLowerCase()}`)) return '';
  return addr;
}

function decodeQuotedPrintable(str) {
  const unfolded = str.replace(/=\r?\n/g, '');
  const bytes = [];
  for (let i = 0; i < unfolded.length; i++) {
    if (unfolded[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      bytes.push(parseInt(unfolded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(unfolded.charCodeAt(i) & 0xff);
    }
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(bytes));
}

function decodeBase64Utf8(str) {
  const clean = str.replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function decodeRfc2047(value) {
  return String(value || '').replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_m, _charset, enc, data) => {
    try {
      if (enc.toUpperCase() === 'B') return decodeBase64Utf8(data);
      return decodeQuotedPrintable(data.replace(/_/g, ' '));
    } catch {
      return data;
    }
  });
}

function parseHeaders(headerBlock) {
  const headers = {};
  const lines = headerBlock.replace(/\r\n/g, '\n').split('\n');
  let currentKey = '';
  for (const line of lines) {
    if (/^[ \t]/.test(line) && currentKey) {
      headers[currentKey] += ' ' + line.trim();
    } else {
      const idx = line.indexOf(':');
      if (idx > 0) {
        currentKey = line.slice(0, idx).trim().toLowerCase();
        headers[currentKey] = line.slice(idx + 1).trim();
      }
    }
  }
  return headers;
}

function decodeBody(body, encoding) {
  const enc = String(encoding || '').toLowerCase().trim();
  try {
    if (enc === 'base64') return decodeBase64Utf8(body);
    if (enc === 'quoted-printable') return decodeQuotedPrintable(body);
  } catch {}
  return body;
}

function extractMimeParts(raw) {
  const normalized = raw.replace(/\r\n/g, '\n');
  const splitIdx = normalized.indexOf('\n\n');
  const headText = splitIdx >= 0 ? normalized.slice(0, splitIdx) : normalized;
  const bodyText = splitIdx >= 0 ? normalized.slice(splitIdx + 2) : '';
  const headers = parseHeaders(headText);
  const contentType = headers['content-type'] || 'text/plain';
  const encoding = headers['content-transfer-encoding'] || '';

  const boundaryMatch = contentType.match(/boundary="?([^";\s]+)"?/i);
  if (!boundaryMatch) {
    const decoded = decodeBody(bodyText, encoding);
    if (/text\/html/i.test(contentType)) return { text: '', html: decoded };
    return { text: decoded, html: '' };
  }

  const boundary = `--${boundaryMatch[1]}`;
  const chunks = bodyText.split(boundary).slice(1);
  let text = '';
  let html = '';

  for (const chunk of chunks) {
    const trimmed = chunk.trim();
    if (!trimmed || trimmed === '--') continue;
    const cleaned = trimmed.endsWith('--') ? trimmed.slice(0, -2).trim() : trimmed;
    const part = extractMimeParts(cleaned);
    if (!text && part.text) text = part.text;
    if (!html && part.html) html = part.html;
  }
  return { text, html };
}

async function readStreamBounded(stream, maxBytes) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > maxBytes) {
      const remaining = maxBytes - total;
      if (remaining > 0) chunks.push(value.slice(0, remaining));
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const merged = new Uint8Array(chunks.reduce((acc, c) => acc + c.byteLength, 0));
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

function isAuthorized(request, env) {
  if (!env.API_TOKEN) return true;
  const auth = request.headers.get('Authorization') || '';
  return auth === `Bearer ${env.API_TOKEN}`;
}

export default {
  async email(message, env) {
    if (!env.TEMPMAIL_DB) return;
    const domain = env.DOMAIN || 'yusriirawan.my.id';
    const recipient = normalizeEmail(message.to, domain);
    if (!recipient) return;

    await ensureSchema(env.TEMPMAIL_DB);

    const raw = await readStreamBounded(message.raw, MAX_RAW_BYTES);
    const { text, html } = extractMimeParts(raw);
    const now = Date.now();
    const id = `${now}-${crypto.randomUUID().slice(0, 8)}`;
    const subject = decodeRfc2047(message.headers.get('subject') || '(Tanpa subjek)');
    const sender = decodeRfc2047(message.headers.get('from') || message.from || 'unknown');
    const date = new Date(now).toISOString();
    const expiresAt = now + MESSAGE_TTL_MS;

    await env.TEMPMAIL_DB.batch([
      env.TEMPMAIL_DB.prepare(`
        INSERT INTO messages (id, recipient, sender, subject, date, text_body, html_body, raw_body, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(id, recipient, sender, subject, date, text, html, raw, now, expiresAt),
      env.TEMPMAIL_DB.prepare('DELETE FROM messages WHERE expires_at < ?').bind(now),
      env.TEMPMAIL_DB.prepare(`
        DELETE FROM messages
        WHERE recipient = ? AND id NOT IN (
          SELECT id FROM messages WHERE recipient = ? ORDER BY created_at DESC LIMIT ?
        )
      `).bind(recipient, recipient, MAX_MESSAGES_PER_INBOX)
    ]);
  },

  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env, origin) });
    }

    if (!isAuthorized(request, env)) {
      return jsonResponse({ error: 'Unauthorized' }, 401, env, origin);
    }

    if (!env.TEMPMAIL_DB) {
      return jsonResponse({ error: 'Binding TEMPMAIL_DB (D1) belum dikonfigurasi' }, 500, env, origin);
    }

    await ensureSchema(env.TEMPMAIL_DB);

    const url = new URL(request.url);
    const domain = env.DOMAIN || 'yusriirawan.my.id';
    const now = Date.now();

    if (request.method === 'GET' && url.pathname === '/api/health') {
      return jsonResponse({ ok: true, domain, storage: 'd1' }, 200, env, origin);
    }

    if (url.pathname === '/api/messages') {
      const recipient = normalizeEmail(url.searchParams.get('to'), domain);
      if (!recipient) {
        return jsonResponse({ error: `Parameter 'to' harus berakhiran @${domain}` }, 400, env, origin);
      }

      if (request.method === 'GET') {
        const { results } = await env.TEMPMAIL_DB.prepare(`
          SELECT id, recipient AS to_addr, sender AS from_addr, subject, date, text_body, html_body
          FROM messages
          WHERE recipient = ? AND expires_at > ?
          ORDER BY created_at DESC
          LIMIT ?
        `).bind(recipient, now, MAX_MESSAGES_PER_INBOX).all();

        const messages = (results || []).map((r) => ({
          id: r.id,
          to: r.to_addr,
          from: r.from_addr,
          subject: r.subject,
          date: r.date,
          text: r.text_body,
          html: r.html_body
        }));

        return jsonResponse({ address: recipient, messages }, 200, env, origin);
      }

      if (request.method === 'DELETE') {
        const res = await env.TEMPMAIL_DB.prepare('DELETE FROM messages WHERE recipient = ?').bind(recipient).run();
        return jsonResponse({ ok: true, deleted: res.meta?.changes || 0 }, 200, env, origin);
      }
    }

    if (url.pathname.startsWith('/api/message/')) {
      const id = decodeURIComponent(url.pathname.slice('/api/message/'.length));
      const recipient = normalizeEmail(url.searchParams.get('to'), domain);
      if (!id || !recipient) {
        return jsonResponse({ error: 'ID pesan dan parameter to wajib valid' }, 400, env, origin);
      }

      if (request.method === 'GET') {
        const row = await env.TEMPMAIL_DB.prepare(`
          SELECT id, recipient AS to_addr, sender AS from_addr, subject, date, text_body, html_body, raw_body
          FROM messages
          WHERE id = ? AND recipient = ? AND expires_at > ?
          LIMIT 1
        `).bind(id, recipient, now).first();

        if (!row) {
          return jsonResponse({ error: 'Pesan tidak ditemukan atau sudah kedaluwarsa' }, 404, env, origin);
        }

        return jsonResponse({
          id: row.id,
          to: row.to_addr,
          from: row.from_addr,
          subject: row.subject,
          date: row.date,
          text: row.text_body,
          html: row.html_body,
          raw: row.raw_body
        }, 200, env, origin);
      }

      if (request.method === 'DELETE') {
        await env.TEMPMAIL_DB.prepare('DELETE FROM messages WHERE id = ? AND recipient = ?').bind(id, recipient).run();
        return jsonResponse({ ok: true, id }, 200, env, origin);
      }
    }

    return jsonResponse({ error: 'Not Found' }, 404, env, origin);
  }
};
