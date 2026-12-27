-- Run this in Supabase SQL Editor (the app also auto-creates these tables on startup if DATABASE_URL is set)

-- Better Auth core tables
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

-- Per-user, per-teacher AI conversation memory
create table if not exists teacher_memories (
  user_id text not null,
  persona_id text not null,
  summary text not null default '',
  recent_sessions jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, persona_id)
);

-- Admin-managed rotating API key pool (Gemini & Simli)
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
