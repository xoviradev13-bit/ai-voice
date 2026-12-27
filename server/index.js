import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { generateSimliSessionToken } from 'simli-client';
import {
  hasDatabase,
  initDatabase,
  getMemory,
  listMemories,
  saveMemory,
  deleteMemory,
  listApiKeysMasked,
  addApiKey,
  toggleApiKey,
  deleteApiKey,
  getRotatedCandidates,
  markKeyUsed,
  markKeyCooldown,
} from './store.js';
import { auth, authHandler, getSessionUser, getAuthCapabilities } from './auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.resolve(__dirname, '../dist');

const PORT = Number(process.env.PORT || 3001);
const GEMINI_LIVE_MODEL = process.env.GEMINI_LIVE_MODEL || 'gemini-3.1-flash-live-preview';
const SUMMARY_MODEL = process.env.GEMINI_SUMMARY_MODEL || 'gemini-3.5-flash-lite';
const AVATAR_PROVIDER = (process.env.AVATAR_PROVIDER || 'none').toLowerCase();

const app = express();
app.use(
  cors({
    origin: true,
    credentials: true,
  }),
);

// Better Auth MUST be mounted before express.json()
if (authHandler) {
  app.all('/api/auth/*', (req, res) => authHandler(req, res));
} else {
  app.all('/api/auth/*', (_req, res) => {
    res.status(503).json({
      error: 'DATABASE_URL chưa được cấu hình. Thêm Supabase Postgres DATABASE_URL để bật Better Auth.',
    });
  });
}

app.use(express.json({ limit: '2mb' }));

// Helper: resolve current user ID (or local fallback when auth DB isn't set up)
async function resolveUser(req) {
  const user = await getSessionUser(req);
  if (user) return user;
  if (!auth) {
    return {
      id: 'local-default',
      name: 'Em Huyền (Local)',
      email: 'local@device',
      image: null,
      isAdmin: true,
      isLocalFallback: true,
    };
  }
  return null;
}

// Health & safe capability discovery (never exposes API keys)
app.get('/api/config', async (_req, res) => {
  try {
    const [geminiKeys, simliKeys] = await Promise.all([
      getRotatedCandidates('gemini'),
      getRotatedCandidates('simli'),
    ]);
    res.json({
      geminiConfigured: geminiKeys.length > 0,
      geminiKeyCount: geminiKeys.length,
      model: GEMINI_LIVE_MODEL,
      avatarProvider: AVATAR_PROVIDER,
      avatarConfigured:
        (AVATAR_PROVIDER === 'simli' && simliKeys.length > 0) ||
        (AVATAR_PROVIDER === 'heygen' && Boolean(process.env.HEYGEN_API_KEY)) ||
        (AVATAR_PROVIDER === 'tavus' && Boolean(process.env.TAVUS_API_KEY && process.env.TAVUS_REPLICA_ID)),
      databaseConfigured: hasDatabase,
      auth: getAuthCapabilities(),
    });
  } catch (err) {
    console.error('[/api/config] error:', err.message);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Config error' });
  }
});

app.get('/api/me', async (req, res) => {
  const user = await resolveUser(req);
  res.json({
    user,
    auth: getAuthCapabilities(),
  });
});

// ---------- Memory API (per-user, per-teacher) ----------

app.get('/api/memory', async (req, res) => {
  const user = await resolveUser(req);
  if (!user) return res.status(401).json({ error: 'Vui lòng đăng nhập.' });
  try {
    const items = await listMemories(user.id);
    return res.json({ items });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Memory error' });
  }
});

app.get('/api/memory/:personaId', async (req, res) => {
  const user = await resolveUser(req);
  if (!user) return res.status(401).json({ error: 'Vui lòng đăng nhập.' });
  try {
    const memory = await getMemory(user.id, req.params.personaId);
    return res.json(memory);
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Memory error' });
  }
});

app.delete('/api/memory/:personaId', async (req, res) => {
  const user = await resolveUser(req);
  if (!user) return res.status(401).json({ error: 'Vui lòng đăng nhập.' });
  try {
    await deleteMemory(user.id, req.params.personaId);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Memory error' });
  }
});

app.post('/api/memory/:personaId/summarize', async (req, res) => {
  const user = await resolveUser(req);
  if (!user) return res.status(401).json({ error: 'Vui lòng đăng nhập.' });

  const personaId = req.params.personaId;
  const personaName = String(req.body?.personaName || personaId);
  const transcript = Array.isArray(req.body?.transcript) ? req.body.transcript : [];
  const lines = transcript
    .filter((t) => t && (t.speaker === 'you' || t.speaker === 'ai') && t.text?.trim())
    .map((t) => `${t.speaker === 'ai' ? personaName : user.name || 'Học sinh'}: ${t.text.trim()}`);

  if (lines.length < 2) {
    return res.json({ skipped: true, reason: 'Hội thoại quá ngắn để lưu.' });
  }

  try {
    const existing = await getMemory(user.id, personaId);
    const candidates = await getRotatedCandidates('gemini');
    if (candidates.length === 0) {
      return res.status(400).json({ error: 'Chưa có Gemini API key để tóm tắt.' });
    }

    const prompt = [
      `Bạn là trợ lý lưu trí nhớ học tập cho giáo viên "${personaName}".`,
      `Dưới đây là trí nhớ cũ (có thể trống):\n${existing.summary || '(Chưa có)'}`,
      `\nDưới đây là đoạn hội thoại mới vừa kết thúc:\n${lines.slice(-40).join('\n')}`,
      `\nHãy trả về đúng định dạng JSON (không markdown fence):`,
      `{"summary": "Bản tóm tắt tích lũy ngắn gọn tối đa 5 gạch đầu dòng tiếng Việt về học sinh (tên, đã học tới đâu, phần hiểu tốt, phần còn hay nhầm, sở thích/cách học phù hợp).", "sessionNote": "1 câu ngắn tóm tắt buổi học hôm nay."}`,
    ].join('\n');

    let parsed = null;
    let lastErr = null;
    for (const candidate of candidates) {
      try {
        const resp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${SUMMARY_MODEL}:generateContent?key=${encodeURIComponent(candidate.apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: {
                temperature: 0.2,
                responseMimeType: 'application/json',
              },
            }),
          },
        );
        if (!resp.ok) {
          const errText = await resp.text();
          lastErr = errText;
          if (resp.status === 429 || errText.toLowerCase().includes('quota')) {
            await markKeyCooldown(candidate, errText, 60_000);
          }
          continue;
        }
        await markKeyUsed(candidate);
        const data = await resp.json();
        const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
        parsed = JSON.parse(raw.replace(/^```json\s*|\s*```$/g, '').trim());
        break;
      } catch (e) {
        lastErr = e instanceof Error ? e.message : String(e);
      }
    }

    if (!parsed) {
      return res.status(502).json({ error: `Không thể tóm tắt buổi học: ${lastErr || 'Unknown'}` });
    }

    const today = new Date().toLocaleDateString('vi-VN');
    const recentSessions = [
      { date: today, note: String(parsed.sessionNote || 'Đã trò chuyện học tập.') },
      ...(existing.recentSessions || []),
    ].slice(0, 10);

    const saved = await saveMemory(user.id, personaId, {
      summary: String(parsed.summary || existing.summary || '').trim(),
      recentSessions,
    });
    return res.json(saved);
  } catch (err) {
    console.error('[memory/summarize] error:', err);
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Memory error' });
  }
});

// ---------- Admin API Key Pool Routes ----------

async function requireAdmin(req, res) {
  const user = await resolveUser(req);
  if (!user) {
    res.status(401).json({ error: 'Vui lòng đăng nhập.' });
    return null;
  }
  if (!user.isAdmin) {
    res.status(403).json({ error: 'Chỉ tài khoản Admin mới có quyền quản lý API key.' });
    return null;
  }
  return user;
}

app.get('/api/admin/keys', async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    const keys = await listApiKeysMasked();
    const envGeminiCount = (process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || '')
      .split(',')
      .filter((s) => s.trim()).length;
    const envSimliCount = (process.env.SIMLI_API_KEYS || process.env.SIMLI_API_KEY || '')
      .split(',')
      .filter((s) => s.trim()).length;
    return res.json({ keys, envFallback: { gemini: envGeminiCount, simli: envSimliCount } });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list keys' });
  }
});

app.post('/api/admin/keys', async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    const provider = String(req.body?.provider || '').toLowerCase();
    const label = String(req.body?.label || '').trim();
    const apiKey = String(req.body?.apiKey || '').trim();
    const created = await addApiKey({ provider, label, apiKey });
    return res.status(201).json(created);
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid key data' });
  }
});

app.patch('/api/admin/keys/:id', async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    await toggleApiKey(req.params.id, Boolean(req.body?.enabled));
    return res.json({ ok: true });
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Update failed' });
  }
});

app.delete('/api/admin/keys/:id', async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    await deleteApiKey(req.params.id);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Delete failed' });
  }
});

// ---------- Avatar Session Route (with Simli multi-key rotation) ----------

app.post('/api/avatar/session', async (req, res) => {
  const provider = (req.body?.provider || AVATAR_PROVIDER || 'none').toLowerCase();
  const faceId = req.body?.faceId || process.env.SIMLI_FACE_ID || '';

  try {
    if (provider === 'none') {
      return res.json({
        provider: 'none',
        mode: 'local-avatar',
        message: 'Using built-in reactive portrait.',
      });
    }

    if (provider === 'simli') {
      const overrideKey = req.body?.simliApiKey;
      const candidates = overrideKey
        ? [{ id: 'override', apiKey: overrideKey, isEnv: true }]
        : await getRotatedCandidates('simli');

      if (candidates.length === 0 || !faceId) {
        return res.status(400).json({
          error: 'SIMLI_API_KEY and SIMLI_FACE_ID are required for Simli.',
        });
      }

      let lastErr = null;
      for (const candidate of candidates) {
        try {
          const tokenData = await generateSimliSessionToken({
            apiKey: candidate.apiKey,
            config: {
              faceId,
              handleSilence: true,
              maxSessionLength: 600,
              maxIdleTime: 120,
            },
          });
          await markKeyUsed(candidate);
          return res.json({
            provider: 'simli',
            session_token: tokenData.session_token,
            warnings: tokenData.warnings,
            keyLabel: candidate.label || 'key',
          });
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
          await markKeyCooldown(candidate, lastErr, 60_000);
          console.warn(`[simli] key ${candidate.label} failed, rotating:`, lastErr);
        }
      }
      return res.status(502).json({ error: `Tất cả Simli key đều lỗi/giới hạn: ${lastErr}` });
    }

    if (provider === 'heygen') {
      const apiKey = req.body?.heygenApiKey || process.env.HEYGEN_API_KEY;
      if (!apiKey) return res.status(400).json({ error: 'HEYGEN_API_KEY is required.' });
      const response = await fetch('https://api.heygen.com/v1/streaming.create_token', {
        method: 'POST',
        headers: { 'x-api-key': apiKey },
      });
      if (!response.ok) {
        return res.status(response.status).json({ error: `HeyGen error: ${await response.text()}` });
      }
      const data = await response.json();
      return res.json({
        provider: 'heygen',
        token: data?.data?.token,
        avatarId: req.body?.avatarId || process.env.HEYGEN_AVATAR_ID || '',
      });
    }

    if (provider === 'tavus') {
      const apiKey = req.body?.tavusApiKey || process.env.TAVUS_API_KEY;
      const replicaId = req.body?.replicaId || process.env.TAVUS_REPLICA_ID;
      if (!apiKey || !replicaId) {
        return res.status(400).json({ error: 'TAVUS_API_KEY and TAVUS_REPLICA_ID are required.' });
      }
      const response = await fetch('https://tavusapi.com/v2/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
        body: JSON.stringify({ replica_id: replicaId, conversation_name: 'Realistic Voice Session' }),
      });
      if (!response.ok) {
        return res.status(response.status).json({ error: `Tavus error: ${await response.text()}` });
      }
      const data = await response.json();
      return res.json({ provider: 'tavus', ...data });
    }

    return res.status(400).json({ error: `Unsupported avatar provider: ${provider}` });
  } catch (err) {
    console.error('[avatar/session] error:', err);
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

// ---------- WebSocket Bridge to Gemini Live (with key rotation + memory injection) ----------

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/live' });

wss.on('connection', (clientWs, req) => {
  let geminiWs = null;
  let closed = false;
  let awaitingTurn = false;
  let lastUplinkAt = 0;

  const safeSend = (payload) => {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(JSON.stringify(payload));
    }
  };

  clientWs.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'init') {
      const model = msg.model || GEMINI_LIVE_MODEL;
      const voiceName = msg.voiceName || 'Aoede';
      const personaId = String(msg.personaId || 'co-hoai');
      let systemInstruction =
        msg.systemInstruction ||
        'Bạn là cô Hoài, gia sư kèm học sinh lớp 6 cho em Huyền, đang gọi video trò chuyện trực tiếp bằng tiếng Việt với giọng điệu vui nhộn, ấm áp, dễ hiểu.';

      // Resolve user from cookie headers so memory is scoped accurately per student
      const user = await resolveUser(req);
      if (user) {
        try {
          const mem = await getMemory(user.id, personaId);
          if (mem.summary) {
            const recentText = (mem.recentSessions || [])
              .slice(0, 3)
              .map((s) => `- ${s.date}: ${s.note}`)
              .join('\n');
            systemInstruction += `\n\n[TRÍ NHỚ CÁC BUỔI HỌC TRƯỚC CỦA ${user.name || 'HỌC SINH'}]\n${mem.summary}${recentText ? `\nBuổi gần nhất:\n${recentText}` : ''}\nHãy khéo léo nhớ và tiếp nối tự nhiên khi phù hợp, không cần đọc nguyên văn danh sách này.`;
          }
        } catch (err) {
          console.warn('[memory] load failed:', err.message);
        }
      }

      const candidates = msg.apiKey
        ? [{ id: 'override', apiKey: msg.apiKey, isEnv: true, label: 'override' }]
        : await getRotatedCandidates('gemini');

      if (candidates.length === 0) {
        safeSend({
          type: 'error',
          message: 'Chưa có Gemini API key nào được cấu hình (.env hoặc Admin Key Pool).',
        });
        return;
      }

      const connectCandidate = (index) => {
        if (closed || index >= candidates.length) {
          if (!closed) {
            safeSend({
              type: 'error',
              message: 'Tất cả Gemini API key đều không kết nối được hoặc đã hết quota.',
            });
          }
          return;
        }

        const candidate = candidates[index];
        const url = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(candidate.apiKey)}`;
        const ws = new WebSocket(url);
        geminiWs = ws;
        let setupDone = false;

        ws.on('open', () => {
          ws._socket?.setNoDelay?.(true);
          ws.send(
            JSON.stringify({
              setup: {
                model: model.startsWith('models/') ? model : `models/${model}`,
                generationConfig: {
                  responseModalities: ['AUDIO'],
                  thinkingConfig: { thinkingBudget: 0 },
                  speechConfig: {
                    voiceConfig: {
                      prebuiltVoiceConfig: { voiceName },
                    },
                  },
                },
                realtimeInputConfig: {
                  automaticActivityDetection: {
                    disabled: false,
                    startOfSpeechSensitivity: 'START_SENSITIVITY_LOW',
                    endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
                    prefixPaddingMs: 120,
                    silenceDurationMs: 500,
                  },
                },
                inputAudioTranscription: {},
                outputAudioTranscription: {},
                systemInstruction: {
                  parts: [{ text: systemInstruction }],
                },
              },
            }),
          );
        });

        ws.on('message', (data) => {
          try {
            const parsed = JSON.parse(data.toString());
            if (parsed.setupComplete && !setupDone) {
              setupDone = true;
              void markKeyUsed(candidate);
              safeSend({ type: 'ready', model, voiceName, keyLabel: candidate.label || 'key' });
            }
            const parts = parsed?.serverContent?.modelTurn?.parts;
            if (awaitingTurn && Array.isArray(parts) && parts.some((p) => p.inlineData?.data)) {
              awaitingTurn = false;
              console.log(`[timing] Gemini first audio byte: ${Date.now() - lastUplinkAt}ms`);
            }
            safeSend({ type: 'gemini', data: parsed });
          } catch {
            // ignore non-JSON frames
          }
        });

        ws.on('error', (err) => {
          console.error(`[geminiWs] key ${candidate.label} error:`, err.message);
          if (!setupDone) {
            void markKeyCooldown(candidate, err.message, 60_000);
          }
        });

        ws.on('close', (code, reason) => {
          const reasonStr = reason ? reason.toString() : '';
          console.log('[geminiWs] closed:', code, reasonStr);
          if (closed) return;
          if (!setupDone && index + 1 < candidates.length) {
            void markKeyCooldown(candidate, reasonStr || `close ${code}`, 60_000);
            console.log(`[geminiWs] rotating to next key (${index + 1}/${candidates.length})`);
            connectCandidate(index + 1);
            return;
          }
          if (!setupDone || (code !== 1000 && code !== 1005)) {
            safeSend({
              type: 'error',
              message: `Gemini Live disconnected (${code}${reasonStr ? `: ${reasonStr}` : ''})`,
            });
          }
          safeSend({ type: 'closed', code, reason: reasonStr });
        });
      };

      connectCandidate(0);
      return;
    }

    if (geminiWs && geminiWs.readyState === WebSocket.OPEN) {
      if (msg.type === 'audio' && msg.data) {
        lastUplinkAt = Date.now();
        awaitingTurn = true;
        geminiWs.send(
          JSON.stringify({
            realtimeInput: {
              audio: {
                mimeType: msg.mimeType || 'audio/pcm;rate=16000',
                data: msg.data,
              },
            },
          }),
        );
      } else if (msg.type === 'video' && msg.data) {
        geminiWs.send(
          JSON.stringify({
            realtimeInput: {
              video: {
                mimeType: msg.mimeType || 'image/jpeg',
                data: msg.data,
              },
            },
          }),
        );
      } else if (msg.type === 'text' && msg.text) {
        geminiWs.send(
          JSON.stringify({
            realtimeInput: { text: msg.text },
          }),
        );
      }
    }
  });

  clientWs.on('close', () => {
    closed = true;
    if (geminiWs && geminiWs.readyState === WebSocket.OPEN) {
      geminiWs.close();
    }
  });
});

// Serve built Vite frontend in production (single-container Coolify deploy)
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/ws/')) {
      return next();
    }
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

initDatabase().finally(() => {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Realistic Voice server listening on http://0.0.0.0:${PORT}`);
    console.log(`  Database / Better Auth: ${hasDatabase ? 'enabled (Postgres)' : 'local fallback (JSON)'}`);
    console.log(`  Avatar provider:        ${AVATAR_PROVIDER}`);
  });
});
