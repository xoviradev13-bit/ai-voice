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
const KEYS_FILE = path.join(DATA_DIR, 'api_keys.json');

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
        updated_at timestamptz not null default now(),
        primary key (user_id, persona_id)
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
    console.log('[db] Postgres tables verified.');
  } catch (err) {
    console.error('[db] Failed to initialize Postgres tables:', err.message);
  }
}

// ---------- Memory Store ----------

export async function getMemory(userId, personaId) {
  if (pool) {
    const { rows } = await pool.query(
      'select user_id, persona_id, summary, recent_sessions, updated_at from teacher_memories where user_id = $1 and persona_id = $2',
      [userId, personaId],
    );
    if (!rows[0]) return { userId, personaId, summary: '', recentSessions: [], updatedAt: null };
    return {
      userId: rows[0].user_id,
      personaId: rows[0].persona_id,
      summary: rows[0].summary || '',
      recentSessions: Array.isArray(rows[0].recent_sessions) ? rows[0].recent_sessions : [],
      updatedAt: rows[0].updated_at,
    };
  }
  const all = readJsonFile(MEMORY_FILE, {});
  const rec = all[`${userId}::${personaId}`];
  return (
    rec || { userId, personaId, summary: '', recentSessions: [], updatedAt: null }
  );
}

export async function listMemories(userId) {
  if (pool) {
    const { rows } = await pool.query(
      'select user_id, persona_id, summary, recent_sessions, updated_at from teacher_memories where user_id = $1',
      [userId],
    );
    return rows.map((r) => ({
      userId: r.user_id,
      personaId: r.persona_id,
      summary: r.summary || '',
      recentSessions: Array.isArray(r.recent_sessions) ? r.recent_sessions : [],
      updatedAt: r.updated_at,
    }));
  }
  const all = readJsonFile(MEMORY_FILE, {});
  return Object.values(all).filter((r) => r.userId === userId);
}

export async function saveMemory(userId, personaId, { summary, recentSessions }) {
  const updatedAt = new Date().toISOString();
  if (pool) {
    await pool.query(
      `insert into teacher_memories (user_id, persona_id, summary, recent_sessions, updated_at)
       values ($1, $2, $3, $4::jsonb, $5)
       on conflict (user_id, persona_id) do update
         set summary = excluded.summary,
             recent_sessions = excluded.recent_sessions,
             updated_at = excluded.updated_at`,
      [userId, personaId, summary, JSON.stringify(recentSessions || []), updatedAt],
    );
  } else {
    const all = readJsonFile(MEMORY_FILE, {});
    all[`${userId}::${personaId}`] = {
      userId,
      personaId,
      summary,
      recentSessions: recentSessions || [],
      updatedAt,
    };
    writeJsonFile(MEMORY_FILE, all);
  }
  return { userId, personaId, summary, recentSessions: recentSessions || [], updatedAt };
}

export async function deleteMemory(userId, personaId) {
  if (pool) {
    await pool.query('delete from teacher_memories where user_id = $1 and persona_id = $2', [
      userId,
      personaId,
    ]);
    return;
  }
  const all = readJsonFile(MEMORY_FILE, {});
  delete all[`${userId}::${personaId}`];
  writeJsonFile(MEMORY_FILE, all);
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
