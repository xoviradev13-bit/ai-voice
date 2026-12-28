import crypto from 'crypto';

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const BUCKET = process.env.SUPABASE_STORAGE_BUCKET || 'ai-voice-uploads';

export const storageConfigured = Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);

let bucketReady = false;

function authHeaders(extra = {}) {
  return {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    ...extra,
  };
}

export async function ensureBucket() {
  if (!storageConfigured || bucketReady) return bucketReady;
  try {
    const res = await fetch(`${SUPABASE_URL}/storage/v1/bucket`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: BUCKET,
        name: BUCKET,
        public: true,
        file_size_limit: 5 * 1024 * 1024,
        allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
      }),
    });
    if (res.ok || res.status === 409) {
      bucketReady = true;
      return true;
    }
    const text = await res.text();
    if (text.toLowerCase().includes('already exists') || text.toLowerCase().includes('duplicate')) {
      bucketReady = true;
      return true;
    }
    console.warn('[storage] ensureBucket failed:', res.status, text);
    return false;
  } catch (err) {
    console.warn('[storage] ensureBucket error:', err instanceof Error ? err.message : err);
    return false;
  }
}

function parseDataUrl(dataUrl) {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(String(dataUrl || ''));
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  const extMap = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
  };
  return {
    mimeType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
    ext: extMap[mimeType] || 'jpg',
    buffer: Buffer.from(match[2], 'base64'),
  };
}

export async function uploadImageDataUrl({ dataUrl, folder = 'chat', userId = 'anon' }) {
  if (!storageConfigured) {
    return { url: dataUrl, storage: 'inline' };
  }
  const parsed = parseDataUrl(dataUrl);
  if (!parsed) {
    // Already an HTTP(S) URL or empty string — return as-is
    return { url: String(dataUrl || ''), storage: 'external' };
  }
  if (parsed.buffer.length > 5 * 1024 * 1024) {
    throw new Error('Ảnh quá lớn (tối đa 5MB).');
  }

  await ensureBucket();

  const safeFolder = String(folder).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeUser = String(userId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'user';
  const objectPath = `${safeFolder}/${safeUser}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${parsed.ext}`;

  const uploadUrl = `${SUPABASE_URL}/storage/v1/object/${encodeURIComponent(BUCKET)}/${objectPath}`;
  const res = await fetch(uploadUrl, {
    method: 'POST',
    headers: authHeaders({
      'Content-Type': parsed.mimeType,
      'x-upsert': 'true',
    }),
    body: parsed.buffer,
  });

  if (!res.ok) {
    const errText = await res.text();
    console.warn('[storage] upload failed, falling back to inline:', res.status, errText);
    return { url: dataUrl, storage: 'inline' };
  }

  const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/${encodeURIComponent(BUCKET)}/${objectPath}`;
  return { url: publicUrl, storage: 'supabase', path: objectPath };
}
