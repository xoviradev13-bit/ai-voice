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

-- Enable pgvector for semantic search across past sessions
create extension if not exists vector;

-- Per-user, per-teacher AI conversation memory (fast hot summary loaded at call start)
create table if not exists teacher_memories (
  user_id text not null,
  persona_id text not null,
  summary text not null default '',
  recent_sessions jsonb not null default '[]'::jsonb,
  recent_messages jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, persona_id)
);

-- Full archived call transcripts with pgvector embeddings for on-demand recall
create table if not exists call_transcripts (
  id text primary key,
  user_id text not null,
  persona_id text not null,
  session_date text not null,
  summary text not null default '',
  transcript jsonb not null default '[]'::jsonb,
  embedding vector(768),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_call_transcripts_user_persona_updated
  on call_transcripts (user_id, persona_id, updated_at desc);

create index if not exists idx_call_transcripts_embedding_hnsw
  on call_transcripts using hnsw (embedding vector_cosine_ops);

-- User profile for personalizing tutor/assistant & student call avatar
create table if not exists user_profiles (
  user_id text primary key,
  display_name text not null default '',
  avatar_url text not null default '',
  gender text not null default '',
  grade text not null default '',
  interests text not null default '',
  updated_at timestamptz not null default now()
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
