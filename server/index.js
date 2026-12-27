import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { generateSimliSessionToken, generateIceServers } from 'simli-client';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.resolve(__dirname, '../dist');

const PORT = Number(process.env.PORT || 3001);
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_LIVE_MODEL = process.env.GEMINI_LIVE_MODEL || 'gemini-3.1-flash-live-preview';
const AVATAR_PROVIDER = (process.env.AVATAR_PROVIDER || 'none').toLowerCase();

const app = express();
app.use(cors());
app.use(express.json());

// Health & safe capability discovery (never exposes API keys)
app.get('/api/config', (_req, res) => {
  res.json({
    geminiConfigured: Boolean(GEMINI_API_KEY),
    model: GEMINI_LIVE_MODEL,
    avatarProvider: AVATAR_PROVIDER,
    avatarConfigured:
      (AVATAR_PROVIDER === 'simli' && Boolean(process.env.SIMLI_API_KEY && process.env.SIMLI_FACE_ID)) ||
      (AVATAR_PROVIDER === 'heygen' && Boolean(process.env.HEYGEN_API_KEY)) ||
      (AVATAR_PROVIDER === 'tavus' && Boolean(process.env.TAVUS_API_KEY && process.env.TAVUS_REPLICA_ID)),
  });
});

// Modular avatar session endpoint
// Supports Simli, HeyGen, and Tavus; returns clear status when unconfigured
app.post('/api/avatar/session', async (req, res) => {
  const provider = (req.body?.provider || AVATAR_PROVIDER || 'none').toLowerCase();
  const faceId = req.body?.faceId || process.env.SIMLI_FACE_ID || '';

  try {
    if (provider === 'none') {
      return res.json({
        provider: 'none',
        mode: 'local-avatar',
        message: 'Using built-in reactive portrait renderer.',
      });
    }

    if (provider === 'simli') {
      const apiKey = req.body?.simliApiKey || process.env.SIMLI_API_KEY;
      if (!apiKey || !faceId) {
        return res.status(400).json({
          error: 'SIMLI_API_KEY and SIMLI_FACE_ID are required for Simli.',
        });
      }
      const [tokenData, iceServers] = await Promise.all([
        generateSimliSessionToken({
          apiKey,
          config: {
            faceId,
            handleSilence: true,
            maxSessionLength: 600,
            maxIdleTime: 120,
          },
        }),
        generateIceServers(apiKey).catch(() => null),
      ]);
      return res.json({
        provider: 'simli',
        session_token: tokenData.session_token,
        warnings: tokenData.warnings,
        iceServers,
      });
    }

    if (provider === 'heygen') {
      const apiKey = req.body?.heygenApiKey || process.env.HEYGEN_API_KEY;
      if (!apiKey) {
        return res.status(400).json({ error: 'HEYGEN_API_KEY is required for HeyGen.' });
      }
      const response = await fetch('https://api.heygen.com/v1/streaming.create_token', {
        method: 'POST',
        headers: { 'x-api-key': apiKey },
      });
      if (!response.ok) {
        const text = await response.text();
        return res.status(response.status).json({ error: `HeyGen error: ${text}` });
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
        return res.status(400).json({
          error: 'TAVUS_API_KEY and TAVUS_REPLICA_ID are required for Tavus.',
        });
      }
      const response = await fetch('https://tavusapi.com/v2/conversations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
        },
        body: JSON.stringify({
          replica_id: replicaId,
          conversation_name: 'Nuance Live Session',
        }),
      });
      if (!response.ok) {
        const text = await response.text();
        return res.status(response.status).json({ error: `Tavus error: ${text}` });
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

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/live' });

wss.on('connection', (clientWs) => {
  let geminiWs = null;
  let closed = false;
  let awaitingTurn = false;
  let lastUplinkAt = 0;

  const safeSend = (payload) => {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(JSON.stringify(payload));
    }
  };

  clientWs.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    // 1. Initialize Gemini Live session
    if (msg.type === 'init') {
      const apiKey = msg.apiKey || GEMINI_API_KEY;
      const model = msg.model || GEMINI_LIVE_MODEL;
      const voiceName = msg.voiceName || 'Aoede';
      const systemInstruction =
        msg.systemInstruction ||
        'Bạn là cô Nhung, giáo viên dạy lớp Bé Bơ, đang gọi video trò chuyện trực tiếp bằng tiếng Việt với giọng điệu dịu dàng, ấm áp và vui vẻ. Luôn trả lời ngắn gọn bằng tiếng Việt và xưng là cô Nhung.';

      if (!apiKey) {
        safeSend({
          type: 'error',
          message: 'No GEMINI_API_KEY configured. Add it in .env or Settings.',
        });
        return;
      }

      const url = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(apiKey)}`;
      geminiWs = new WebSocket(url);

      let setupDone = false;

      geminiWs.on('open', () => {
        geminiWs._socket?.setNoDelay?.(true);
        const setupPayload = {
          setup: {
            model: model.startsWith('models/') ? model : `models/${model}`,
            generationConfig: {
              responseModalities: ['AUDIO'],
              thinkingConfig: {
                thinkingBudget: 0,
              },
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName,
                  },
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
        };
        geminiWs.send(JSON.stringify(setupPayload));
      });

      geminiWs.on('message', (data) => {
        try {
          const parsed = JSON.parse(data.toString());
          if (parsed.setupComplete && !setupDone) {
            setupDone = true;
            safeSend({ type: 'ready', model, voiceName });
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

      geminiWs.on('error', (err) => {
        console.error('[geminiWs] error:', err.message);
        safeSend({ type: 'error', message: `Gemini Live error: ${err.message}` });
      });

      geminiWs.on('close', (code, reason) => {
        const reasonStr = reason ? reason.toString() : '';
        console.log('[geminiWs] closed:', code, reasonStr);
        if (!closed) {
          if (!setupDone || (code !== 1000 && code !== 1005)) {
            safeSend({
              type: 'error',
              message: `Gemini Live disconnected (${code}${reasonStr ? `: ${reasonStr}` : ''})`,
            });
          }
          safeSend({
            type: 'closed',
            code,
            reason: reasonStr,
          });
        }
      });
      return;
    }

    // 2. Forward realtime PCM audio / JPEG video frames to Gemini Live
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
            realtimeInput: {
              text: msg.text,
            },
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

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Nuance Live server listening on http://0.0.0.0:${PORT}`);
  console.log(`  Gemini configured: ${Boolean(GEMINI_API_KEY)}`);
  console.log(`  Avatar provider:   ${AVATAR_PROVIDER}`);
});
