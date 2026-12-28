import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import pg from 'pg';

const { Pool } = pg;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '../data');
const MEMORY_FILE = path.join(DATA_DIR, 'memory.json');
const TRANSCRIPTS_FILE = path.join(DATA_DIR, 'transcripts.json');
const PROFILES_FILE = path.join(DATA_DIR, 'profiles.json');
const KEYS_FILE = path.join(DATA_DIR, 'api_keys.json');
const EMBED_MODEL = process.env.GEMINI_EMBEDDING_MODEL || 'gemini-embedding-001';

let pgVectorEnabled = false;

const DATABASE_URL = process.env.DATABASE_URL || '';

export const hasDatabase = Boolean(DATABASE_URL);

const useSsl =
  Boolean(DATABASE_URL) &&
  !DATABASE_URL.includes('localhost') &&
  !DATABASE_URL.includes('127.0.0.1') &&
  !DATABASE_URL.includes('sslmode=disable') &&
  (DATABASE_URL.includes('supabase.co') ||
    DATABASE_URL.includes('supabase.com') ||
    DATABASE_URL.includes('sslmode=require') ||
    process.env.DATABASE_SSL === 'true');

export const pool = DATABASE_URL
  ? new Pool({
      connectionString: DATABASE_URL,
      ssl: useSsl ? { rejectUnauthorized: false } : false,
      max: 10,
    })
  : null;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readJsonFile(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonFile(file, data) {
  ensureDataDir();
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

export async function initDatabase() {
  if (!pool) return;
  try {
    await pool.query(`
      create table if not exists "user" (
        "id" text primary key,
        "name" text not null,
        "email" text not null unique,
        "emailVerified" boolean not null default false,
        "image" text,
        "createdAt" timestamptz not null default now(),
        "updatedAt" timestamptz not null default now()
      );
      create table if not exists "session" (
        "id" text primary key,
        "expiresAt" timestamptz not null,
        "token" text not null unique,
        "createdAt" timestamptz not null default now(),
        "updatedAt" timestamptz not null default now(),
        "ipAddress" text,
        "userAgent" text,
        "userId" text not null references "user"("id") on delete cascade
      );
      create table if not exists "account" (
        "id" text primary key,
        "accountId" text not null,
        "providerId" text not null,
        "userId" text not null references "user"("id") on delete cascade,
        "accessToken" text,
        "refreshToken" text,
        "idToken" text,
        "accessTokenExpiresAt" timestamptz,
        "refreshTokenExpiresAt" timestamptz,
        "scope" text,
        "password" text,
        "createdAt" timestamptz not null default now(),
        "updatedAt" timestamptz not null default now()
      );
      create table if not exists "verification" (
        "id" text primary key,
        "identifier" text not null,
        "value" text not null,
        "expiresAt" timestamptz not null,
        "createdAt" timestamptz default now(),
        "updatedAt" timestamptz default now()
      );
      create table if not exists teacher_memories (
        user_id text not null,
        persona_id text not null,
        summary text not null default '',
        recent_sessions jsonb not null default '[]'::jsonb,
        recent_messages jsonb not null default '[]'::jsonb,
        updated_at timestamptz not null default now(),
        primary key (user_id, persona_id)
      );
      alter table teacher_memories add column if not exists recent_messages jsonb not null default '[]'::jsonb;
      create table if not exists user_profiles (
        user_id text primary key,
        display_name text not null default '',
        avatar_url text not null default '',
        gender text not null default '',
        grade text not null default '',
        interests text not null default '',
        updated_at timestamptz not null default now()
      );
      create table if not exists api_keys (
        id text primary key,
        provider text not null check (provider in ('gemini', 'simli')),
        label text not null default '',
        api_key text not null,
        enabled boolean not null default true,
        usage_count integer not null default 0,
        last_used_at timestamptz,
        cooldown_until timestamptz,
        last_error text,
        created_at timestamptz not null default now()
      );
    `);

    try {
      await pool.query('create extension if not exists vector;');
      pgVectorEnabled = true;
    } catch (extErr) {
      pgVectorEnabled = false;
      console.warn('[db] pgvector extension unavailable, falling back to text search:', extErr.message);
    }

    await pool.query(`
      create table if not exists call_transcripts (
        id text primary key,
        user_id text not null,
        persona_id text not null,
        session_date text not null,
        summary text not null default '',
        transcript jsonb not null default '[]'::jsonb,
        ${pgVectorEnabled ? 'embedding vector(768),' : ''}
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create index if not exists idx_call_transcripts_user_persona_updated
        on call_transcripts (user_id, persona_id, updated_at desc);
    `);

    if (pgVectorEnabled) {
      await pool.query(`
        alter table call_transcripts add column if not exists embedding vector(768);
        create index if not exists idx_call_transcripts_embedding_hnsw
          on call_transcripts using hnsw (embedding vector_cosine_ops);
      `);
    }

    console.log(`[db] Postgres tables verified (pgvector=${pgVectorEnabled}).`);
  } catch (err) {
    console.error('[db] Failed to initialize Postgres tables:', err.message);
  }
}

// ---------- User Profile Store ----------

export async function getUserProfile(userId) {
  if (pool) {
    const { rows } = await pool.query(
      'select user_id, display_name, avatar_url, gender, grade, interests, updated_at from user_profiles where user_id = $1',
      [userId],
    );
    if (!rows[0]) {
      return {
        userId,
        displayName: '',
        avatarUrl: '',
        gender: '',
        grade: '',
        interests: '',
        updatedAt: null,
      };
    }
    return {
      userId: rows[0].user_id,
      displayName: rows[0].display_name || '',
      avatarUrl: rows[0].avatar_url || '',
      gender: rows[0].gender || '',
      grade: rows[0].grade || '',
      interests: rows[0].interests || '',
      updatedAt: rows[0].updated_at,
    };
  }
  const all = readJsonFile(PROFILES_FILE, {});
  return (
    all[userId] || {
      userId,
      displayName: '',
      avatarUrl: '',
      gender: '',
      grade: '',
      interests: '',
      updatedAt: null,
    }
  );
}

export async function saveUserProfile(userId, { displayName, avatarUrl, gender, grade, interests }) {
  const updatedAt = new Date().toISOString();
  const profile = {
    userId,
    displayName: String(displayName || '').trim().slice(0, 80),
    avatarUrl: String(avatarUrl || '').trim(),
    gender: String(gender || '').trim().slice(0, 20),
    grade: String(grade || '').trim().slice(0, 60),
    interests: String(interests || '').trim().slice(0, 400),
    updatedAt,
  };
  if (pool) {
    await pool.query(
      `insert into user_profiles (user_id, display_name, avatar_url, gender, grade, interests, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (user_id) do update
         set display_name = excluded.display_name,
             avatar_url = excluded.avatar_url,
             gender = excluded.gender,
             grade = excluded.grade,
             interests = excluded.interests,
             updated_at = excluded.updated_at`,
      [
        profile.userId,
        profile.displayName,
        profile.avatarUrl,
        profile.gender,
        profile.grade,
        profile.interests,
        updatedAt,
      ],
    );
    // Sync display name & avatar URL into Better Auth user row if present
    if (profile.displayName) {
      await pool
        .query('update "user" set "name" = $2, "updatedAt" = $3 where "id" = $1', [
          userId,
          profile.displayName,
          updatedAt,
        ])
        .catch(() => {});
    }
  } else {
    const all = readJsonFile(PROFILES_FILE, {});
    all[userId] = profile;
    writeJsonFile(PROFILES_FILE, all);
  }
  return profile;
}

// ---------- Memory Store ----------

export async function getMemory(userId, personaId) {
  if (pool) {
    const { rows } = await pool.query(
      'select user_id, persona_id, summary, recent_sessions, recent_messages, updated_at from teacher_memories where user_id = $1 and persona_id = $2',
      [userId, personaId],
    );
    if (!rows[0]) {
      return { userId, personaId, summary: '', recentSessions: [], recentMessages: [], updatedAt: null };
    }
    return {
      userId: rows[0].user_id,
      personaId: rows[0].persona_id,
      summary: rows[0].summary || '',
      recentSessions: Array.isArray(rows[0].recent_sessions) ? rows[0].recent_sessions : [],
      recentMessages: Array.isArray(rows[0].recent_messages) ? rows[0].recent_messages : [],
      updatedAt: rows[0].updated_at,
    };
  }
  const all = readJsonFile(MEMORY_FILE, {});
  const rec = all[`${userId}::${personaId}`];
  return (
    rec || { userId, personaId, summary: '', recentSessions: [], recentMessages: [], updatedAt: null }
  );
}

export async function listMemories(userId) {
  if (pool) {
    const { rows } = await pool.query(
      'select user_id, persona_id, summary, recent_sessions, recent_messages, updated_at from teacher_memories where user_id = $1',
      [userId],
    );
    return rows.map((r) => ({
      userId: r.user_id,
      personaId: r.persona_id,
      summary: r.summary || '',
      recentSessions: Array.isArray(r.recent_sessions) ? r.recent_sessions : [],
      recentMessages: Array.isArray(r.recent_messages) ? r.recent_messages : [],
      updatedAt: r.updated_at,
    }));
  }
  const all = readJsonFile(MEMORY_FILE, {});
  return Object.values(all).filter((r) => r.userId === userId);
}

export async function saveMemory(userId, personaId, { summary, recentSessions, recentMessages }) {
  const updatedAt = new Date().toISOString();
  const safeSessions = recentSessions || [];
  const safeMessages = recentMessages || [];
  if (pool) {
    await pool.query(
      `insert into teacher_memories (user_id, persona_id, summary, recent_sessions, recent_messages, updated_at)
       values ($1, $2, $3, $4::jsonb, $5::jsonb, $6)
       on conflict (user_id, persona_id) do update
         set summary = excluded.summary,
             recent_sessions = excluded.recent_sessions,
             recent_messages = excluded.recent_messages,
             updated_at = excluded.updated_at`,
      [userId, personaId, summary, JSON.stringify(safeSessions), JSON.stringify(safeMessages), updatedAt],
    );
  } else {
    const all = readJsonFile(MEMORY_FILE, {});
    all[`${userId}::${personaId}`] = {
      userId,
      personaId,
      summary,
      recentSessions: safeSessions,
      recentMessages: safeMessages,
      updatedAt,
    };
    writeJsonFile(MEMORY_FILE, all);
  }
  return { userId, personaId, summary, recentSessions: safeSessions, recentMessages: safeMessages, updatedAt };
}

export async function deleteMemory(userId, personaId) {
  if (pool) {
    await pool.query('delete from teacher_memories where user_id = $1 and persona_id = $2', [
      userId,
      personaId,
    ]);
    await pool.query('delete from call_transcripts where user_id = $1 and persona_id = $2', [
      userId,
      personaId,
    ]);
    return;
  }
  const all = readJsonFile(MEMORY_FILE, {});
  delete all[`${userId}::${personaId}`];
  writeJsonFile(MEMORY_FILE, all);

  const txAll = readJsonFile(TRANSCRIPTS_FILE, []);
  writeJsonFile(
    TRANSCRIPTS_FILE,
    txAll.filter((r) => !(r.userId === userId && r.personaId === personaId)),
  );
}

// ---------- Full Call Transcript Archive & pgvector Semantic Search ----------

export function isPgVectorEnabled() {
  return pgVectorEnabled;
}

export async function generateEmbedding(text) {
  const clean = String(text || '').trim().slice(0, 8000);
  if (!clean) return null;
  const candidates = await getRotatedCandidates('gemini');
  for (const candidate of candidates) {
    try {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${EMBED_MODEL}:embedContent?key=${encodeURIComponent(candidate.apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: `models/${EMBED_MODEL}`,
            content: { parts: [{ text: clean }] },
            outputDimensionality: 768,
          }),
        },
      );
      if (!resp.ok) {
        const errText = await resp.text();
        if (resp.status === 429 || errText.toLowerCase().includes('quota')) {
          await markKeyCooldown(candidate, errText, 60_000);
        }
        continue;
      }
      await markKeyUsed(candidate);
      const data = await resp.json();
      const values = data?.embedding?.values;
      if (Array.isArray(values) && values.length === 768) {
        return values;
      }
    } catch {
      // try next key candidate
    }
  }
  return null;
}

function toVectorLiteral(vec) {
  return `[${vec.map((n) => Number(n).toFixed(6)).join(',')}]`;
}

export async function upsertCallTranscript({ id, userId, personaId, sessionDate, summary, transcript }) {
  const sessionId = id || crypto.randomUUID();
  const updatedAt = new Date().toISOString();
  const safeTranscript = Array.isArray(transcript) ? transcript : [];

  if (pool) {
    await pool.query(
      `insert into call_transcripts (id, user_id, persona_id, session_date, summary, transcript, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7, $7)
       on conflict (id) do update
         set session_date = excluded.session_date,
             summary = excluded.summary,
             transcript = excluded.transcript,
             updated_at = excluded.updated_at`,
      [sessionId, userId, personaId, sessionDate, summary || '', JSON.stringify(safeTranscript), updatedAt],
    );
  } else {
    const all = readJsonFile(TRANSCRIPTS_FILE, []);
    const idx = all.findIndex((r) => r.id === sessionId);
    const rec = {
      id: sessionId,
      userId,
      personaId,
      sessionDate,
      summary: summary || '',
      transcript: safeTranscript,
      createdAt: idx >= 0 ? all[idx].createdAt : updatedAt,
      updatedAt,
    };
    if (idx >= 0) all[idx] = rec;
    else all.unshift(rec);
    writeJsonFile(TRANSCRIPTS_FILE, all.slice(0, 200));
  }

  return { id: sessionId, userId, personaId, sessionDate, summary: summary || '', updatedAt };
}

export async function setTranscriptEmbedding(id, embedding) {
  if (!pool || !pgVectorEnabled || !Array.isArray(embedding) || embedding.length !== 768) return false;
  await pool.query('update call_transcripts set embedding = $2::vector where id = $1', [
    id,
    toVectorLiteral(embedding),
  ]);
  return true;
}

export async function listCallTranscripts(userId, personaId, limit = 20) {
  if (pool) {
    const { rows } = await pool.query(
      `select id, user_id, persona_id, session_date, summary, transcript, updated_at, (embedding is not null) as indexed
       from call_transcripts
       where user_id = $1 and persona_id = $2
       order by updated_at desc
       limit $3`,
      [userId, personaId, Math.min(50, Math.max(1, limit))],
    );
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      personaId: r.persona_id,
      sessionDate: r.session_date,
      summary: r.summary || '',
      transcript: Array.isArray(r.transcript) ? r.transcript : [],
      messageCount: Array.isArray(r.transcript) ? r.transcript.length : 0,
      indexed: Boolean(r.indexed),
      updatedAt: r.updated_at,
    }));
  }
  const all = readJsonFile(TRANSCRIPTS_FILE, []);
  return all
    .filter((r) => r.userId === userId && r.personaId === personaId)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, limit)
    .map((r) => ({
      ...r,
      messageCount: Array.isArray(r.transcript) ? r.transcript.length : 0,
      indexed: false,
    }));
}

function buildExcerpt(transcript, query, maxLines = 6) {
  if (!Array.isArray(transcript) || transcript.length === 0) return '';
  const terms = String(query || '')
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  let bestIdx = 0;
  let bestScore = -1;
  for (let i = 0; i < transcript.length; i++) {
    const text = String(transcript[i]?.text || '').toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (text.includes(term)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  const start = Math.max(0, bestIdx - 2);
  const end = Math.min(transcript.length, start + maxLines);
  return transcript
    .slice(start, end)
    .map((m) => `${m.name || (m.speaker === 'ai' ? 'Giáo viên' : 'Học sinh')}: ${m.text}`)
    .join('\n');
}

export async function searchCallTranscripts(userId, personaId, query, limit = 3) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return { mode: 'empty', results: [] };
  const safeLimit = Math.min(8, Math.max(1, limit));

  if (pool && pgVectorEnabled) {
    const vec = await generateEmbedding(cleanQuery);
    if (vec) {
      const vecLit = toVectorLiteral(vec);
      const { rows } = await pool.query(
        `select id, session_date, summary, transcript, updated_at,
                (1 - (embedding <=> $3::vector)) as similarity
         from call_transcripts
         where user_id = $1 and persona_id = $2 and embedding is not null
         order by embedding <=> $3::vector asc
         limit $4`,
        [userId, personaId, vecLit, safeLimit],
      );
      if (rows.length > 0) {
        return {
          mode: 'pgvector',
          results: rows.map((r) => ({
            id: r.id,
            sessionDate: r.session_date,
            summary: r.summary || '',
            similarity: Number(Number(r.similarity || 0).toFixed(3)),
            excerpt: buildExcerpt(r.transcript, cleanQuery),
            updatedAt: r.updated_at,
          })),
        };
      }
    }
  }

  // Fallback: SQL ILIKE or JSON substring search
  if (pool) {
    const pattern = `%${cleanQuery}%`;
    const { rows } = await pool.query(
      `select id, session_date, summary, transcript, updated_at
       from call_transcripts
       where user_id = $1 and persona_id = $2
         and (summary ilike $3 or transcript::text ilike $3)
       order by updated_at desc
       limit $4`,
      [userId, personaId, pattern, safeLimit],
    );
    return {
      mode: 'text',
      results: rows.map((r) => ({
        id: r.id,
        sessionDate: r.session_date,
        summary: r.summary || '',
        similarity: null,
        excerpt: buildExcerpt(r.transcript, cleanQuery),
        updatedAt: r.updated_at,
      })),
    };
  }

  const all = readJsonFile(TRANSCRIPTS_FILE, []);
  const q = cleanQuery.toLowerCase();
  const hits = all
    .filter((r) => r.userId === userId && r.personaId === personaId)
    .filter((r) => {
      const hay = `${r.summary || ''} ${JSON.stringify(r.transcript || [])}`.toLowerCase();
      return hay.includes(q);
    })
    .slice(0, safeLimit);
  return {
    mode: 'text',
    results: hits.map((r) => ({
      id: r.id,
      sessionDate: r.sessionDate,
      summary: r.summary || '',
      similarity: null,
      excerpt: buildExcerpt(r.transcript, cleanQuery),
      updatedAt: r.updatedAt,
    })),
  };
}

// ---------- Admin API Key Pool & Round-Robin Rotation ----------

const rrCursor = { gemini: 0, simli: 0 };

function maskKey(key) {
  if (!key || key.length < 10) return '****';
  return `${key.slice(0, 6)}...${key.slice(-4)}`;
}

function getEnvFallbackKeys(provider) {
  const raw =
    provider === 'gemini'
      ? process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || ''
      : process.env.SIMLI_API_KEYS || process.env.SIMLI_API_KEY || '';
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((apiKey, idx) => ({
      id: `env-${provider}-${idx}`,
      provider,
      label: `.env #${idx + 1}`,
      apiKey,
      enabled: true,
      isEnv: true,
    }));
}

async function listRawKeys(provider) {
  if (pool) {
    const { rows } = provider
      ? await pool.query('select * from api_keys where provider = $1 order by created_at asc', [provider])
      : await pool.query('select * from api_keys order by provider asc, created_at asc');
    return rows.map((r) => ({
      id: r.id,
      provider: r.provider,
      label: r.label,
      apiKey: r.api_key,
      enabled: r.enabled,
      usageCount: r.usage_count || 0,
      lastUsedAt: r.last_used_at,
      cooldownUntil: r.cooldown_until,
      lastError: r.last_error,
      createdAt: r.created_at,
    }));
  }
  const all = readJsonFile(KEYS_FILE, []);
  return provider ? all.filter((k) => k.provider === provider) : all;
}

export async function listApiKeysMasked(provider) {
  const rows = await listRawKeys(provider);
  return rows.map((r) => ({
    id: r.id,
    provider: r.provider,
    label: r.label,
    maskedKey: maskKey(r.apiKey),
    enabled: r.enabled,
    usageCount: r.usageCount || 0,
    lastUsedAt: r.lastUsedAt || null,
    cooldownUntil: r.cooldownUntil || null,
    lastError: r.lastError || null,
    createdAt: r.createdAt || null,
  }));
}

export async function addApiKey({ provider, label, apiKey }) {
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const cleanKey = String(apiKey || '').trim();
  const cleanLabel = String(label || `${provider.toUpperCase()} key`).trim();
  if (!['gemini', 'simli'].includes(provider)) {
    throw new Error('Provider must be "gemini" or "simli"');
  }
  if (!cleanKey) {
    throw new Error('API key cannot be empty');
  }

  if (pool) {
    await pool.query(
      'insert into api_keys (id, provider, label, api_key, enabled, created_at) values ($1, $2, $3, $4, true, $5)',
      [id, provider, cleanLabel, cleanKey, createdAt],
    );
  } else {
    const all = readJsonFile(KEYS_FILE, []);
    all.push({
      id,
      provider,
      label: cleanLabel,
      apiKey: cleanKey,
      enabled: true,
      usageCount: 0,
      lastUsedAt: null,
      cooldownUntil: null,
      lastError: null,
      createdAt,
    });
    writeJsonFile(KEYS_FILE, all);
  }
  return {
    id,
    provider,
    label: cleanLabel,
    maskedKey: maskKey(cleanKey),
    enabled: true,
    usageCount: 0,
    lastUsedAt: null,
    cooldownUntil: null,
    lastError: null,
    createdAt,
  };
}

export async function toggleApiKey(id, enabled) {
  if (pool) {
    await pool.query('update api_keys set enabled = $2, cooldown_until = null where id = $1', [
      id,
      Boolean(enabled),
    ]);
    return;
  }
  const all = readJsonFile(KEYS_FILE, []);
  const item = all.find((k) => k.id === id);
  if (item) {
    item.enabled = Boolean(enabled);
    item.cooldownUntil = null;
    writeJsonFile(KEYS_FILE, all);
  }
}

export async function deleteApiKey(id) {
  if (pool) {
    await pool.query('delete from api_keys where id = $1', [id]);
    return;
  }
  const all = readJsonFile(KEYS_FILE, []);
  writeJsonFile(
    KEYS_FILE,
    all.filter((k) => k.id !== id),
  );
}

export async function markKeyUsed(keyEntry) {
  if (!keyEntry || keyEntry.isEnv) return;
  const now = new Date().toISOString();
  try {
    if (pool) {
      await pool.query(
        'update api_keys set usage_count = usage_count + 1, last_used_at = $2, last_error = null where id = $1',
        [keyEntry.id, now],
      );
    } else {
      const all = readJsonFile(KEYS_FILE, []);
      const item = all.find((k) => k.id === keyEntry.id);
      if (item) {
        item.usageCount = (item.usageCount || 0) + 1;
        item.lastUsedAt = now;
        item.lastError = null;
        writeJsonFile(KEYS_FILE, all);
      }
    }
  } catch {
    // ignore telemetry write errors
  }
}

export async function markKeyCooldown(keyEntry, errorMessage, cooldownMs = 60_000) {
  if (!keyEntry || keyEntry.isEnv) return;
  const until = new Date(Date.now() + cooldownMs).toISOString();
  const msg = String(errorMessage || '').slice(0, 200);
  try {
    if (pool) {
      await pool.query(
        'update api_keys set cooldown_until = $2, last_error = $3 where id = $1',
        [keyEntry.id, until, msg],
      );
    } else {
      const all = readJsonFile(KEYS_FILE, []);
      const item = all.find((k) => k.id === keyEntry.id);
      if (item) {
        item.cooldownUntil = until;
        item.lastError = msg;
        writeJsonFile(KEYS_FILE, all);
      }
    }
  } catch {
    // ignore telemetry write errors
  }
}

export async function getRotatedCandidates(provider) {
  const dbKeys = (await listRawKeys(provider)).filter((k) => k.enabled);
  const envKeys = getEnvFallbackKeys(provider);
  const combined = dbKeys.length > 0 ? [...dbKeys, ...envKeys] : envKeys;
  if (combined.length === 0) return [];

  const now = Date.now();
  const healthy = combined.filter(
    (k) => !k.cooldownUntil || new Date(k.cooldownUntil).getTime() <= now,
  );
  const poolList = healthy.length > 0 ? healthy : combined;

  const start = rrCursor[provider] % poolList.length;
  rrCursor[provider] = (start + 1) % poolList.length;

  return [...poolList.slice(start), ...poolList.slice(0, start)];
}

export async function isFirstUserAdmin(email) {
  if (!pool || !email) return false;
  const { rows } = await pool.query('select email from "user" order by "createdAt" asc limit 1');
  return rows[0]?.email?.toLowerCase() === email.toLowerCase();
}
