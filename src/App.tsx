import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  SwitchCamera,
  Phone,
  PhoneOff,
  Settings,
  Send,
  MessageSquare,
  Sparkles,
  Camera,
  UserCircle2,
  ImagePlus,
  X,
} from 'lucide-react';
import { SimliClient, LogLevel } from 'simli-client';
import {
  PERSONAS,
  buildPersonaGreeting,
  buildPersonaPrompt,
  type CallStatus,
  type Persona,
  type ServerConfig,
  type TranscriptEntry,
  type UserSettings,
} from './types';
import { AudioStreamPlayer, PCMResampler24kTo16k, float32ToBase64PCM16 } from './lib/audio';
import { createAvatarSession } from './lib/avatarAdapter';
import { authClient } from './lib/authClient';
import { ReactiveAvatar } from './components/ReactiveAvatar';
import { SettingsModal } from './components/SettingsModal';
import { AuthModal } from './components/AuthModal';
import { ProfileModal, type UserProfile } from './components/ProfileModal';

type AppUser = {
  id: string;
  name: string;
  email: string;
  image?: string | null;
  isAdmin: boolean;
  isLocalFallback?: boolean;
};

type AuthCaps = {
  enabled: boolean;
  googleEnabled: boolean;
};

const DEFAULT_SETTINGS: UserSettings = {
  geminiApiKey: '',
  model: 'gemini-3.1-flash-live-preview',
  avatarProvider: 'none',
  simliApiKey: '',
  simliFaceId: '',
  heygenApiKey: '',
  heygenAvatarId: '',
  tavusApiKey: '',
  tavusReplicaId: '',
};

const DEFAULT_PROFILE: UserProfile = {
  displayName: '',
  avatarUrl: '',
  gender: '',
  grade: '',
  interests: '',
};

function fileToCompressedJpeg(file: File, maxSize = 1024): Promise<{ dataUrl: string; base64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Không đọc được ảnh.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('File không phải ảnh hợp lệ.'));
      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas error'));
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
        resolve({ dataUrl, base64: dataUrl.split(',')[1] || '' });
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export default function App() {
  const [persona, setPersona] = useState<Persona>(PERSONAS[0]);
  const [status, setStatus] = useState<CallStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [micEnabled, setMicEnabled] = useState(true);
  const [camEnabled, setCamEnabled] = useState(true);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const micEnabledRef = useRef(true);
  const camEnabledRef = useRef(true);
  const facingModeRef = useRef<'user' | 'environment'>('user');
  const [showTranscript, setShowTranscript] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth > 960 : true,
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [currentUser, setCurrentUser] = useState<AppUser | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile>(DEFAULT_PROFILE);
  const [authCaps, setAuthCaps] = useState<AuthCaps>({ enabled: false, googleEnabled: false });
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null);
  const transcriptRef = useRef<TranscriptEntry[]>([]);
  const chatImageInputRef = useRef<HTMLInputElement | null>(null);
  const [tavusUrl, setTavusUrl] = useState<string | null>(null);
  const [simliActive, setSimliActive] = useState(false);
  const [simliUnavailable, setSimliUnavailable] = useState(false);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [textInput, setTextInput] = useState('');
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([
    {
      id: 'welcome',
      speaker: 'system',
      text: 'Chọn thầy/cô ở thanh phía trên và bấm "Bắt đầu học" để trò chuyện trực tiếp.',
      timestamp: Date.now(),
    },
  ]);

  const wsRef = useRef<WebSocket | null>(null);
  const playerRef = useRef<AudioStreamPlayer>(new AudioStreamPlayer());
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const simliVideoRef = useRef<HTMLVideoElement | null>(null);
  const simliAudioRef = useRef<HTMLAudioElement | null>(null);
  const simliClientRef = useRef<SimliClient | null>(null);
  const callIdRef = useRef(0);
  const isFirstTurnAudioRef = useRef(true);
  const simliPendingBytesRef = useRef<Uint8Array>(new Uint8Array(0));
  const resamplerRef = useRef<PCMResampler24kTo16k>(new PCMResampler24kTo16k());
  const aiSpeakingRef = useRef(false);
  const lastSpeechAtRef = useRef<number>(0);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<AudioNode | null>(null);
  const videoTimerRef = useRef<number | null>(null);
  const autoSaveTimerRef = useRef<number | null>(null);
  const memorySavePromiseRef = useRef<Promise<void> | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const fullTranscriptRef = useRef<TranscriptEntry[]>([]);

  const appendTranscript = useCallback(
    (speaker: TranscriptEntry['speaker'], text: string, imageUrl?: string) => {
      const appendTo = (list: TranscriptEntry[], maxLen?: number) => {
        const last = list[list.length - 1];
        if (last && last.speaker === speaker && speaker !== 'system' && !imageUrl && !last.imageUrl) {
          const updated = [...list];
          updated[updated.length - 1] = {
            ...last,
            text: `${last.text}${text}`,
            timestamp: Date.now(),
          };
          return updated;
        }
        const next = [
          ...list,
          { id: `${Date.now()}-${Math.random()}`, speaker, text, imageUrl, timestamp: Date.now() },
        ];
        return maxLen ? next.slice(-maxLen) : next;
      };

      fullTranscriptRef.current = appendTo(fullTranscriptRef.current);
      setTranscript((prev) => appendTo(prev, 40));
    },
    [],
  );

  const loadMe = useCallback(() => {
    fetch('/api/me', { credentials: 'include' })
      .then((r) => r.json())
      .then((data) => {
        setCurrentUser(data.user || null);
        if (data.profile) {
          setUserProfile({
            displayName: data.profile.displayName || data.user?.name || '',
            avatarUrl: data.profile.avatarUrl || '',
            gender: data.profile.gender || '',
            grade: data.profile.grade || '',
            interests: data.profile.interests || '',
          });
        } else if (data.user?.name) {
          setUserProfile((prev) => ({ ...prev, displayName: data.user.name }));
        }
        if (data.auth) setAuthCaps(data.auth);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    transcriptRef.current = transcript;
  }, [transcript]);

  useEffect(() => {
    loadMe();
    fetch('/api/config')
      .then((r) => r.json())
      .then((cfg: ServerConfig) => {
        setServerConfig(cfg);
        setSettings((prev) => ({
          ...prev,
          model: cfg.model || prev.model,
          avatarProvider: cfg.avatarProvider || prev.avatarProvider,
        }));
      })
      .catch(() => {
        // backend may not be running yet
      });
  }, [loadMe]);

  const stopCall = useCallback(() => {
    callIdRef.current += 1;
    if (videoTimerRef.current) {
      window.clearInterval(videoTimerRef.current);
      videoTimerRef.current = null;
    }
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close();
      audioCtxRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = null;
    }
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (simliClientRef.current) {
      const oldClient = simliClientRef.current;
      simliClientRef.current = null;
      void oldClient.stop();
    }
    if (simliVideoRef.current) {
      simliVideoRef.current.srcObject = null;
      simliVideoRef.current.load();
    }
    if (simliAudioRef.current) {
      simliAudioRef.current.srcObject = null;
    }
    simliPendingBytesRef.current = new Uint8Array(0);
    resamplerRef.current.reset();
    aiSpeakingRef.current = false;
    isFirstTurnAudioRef.current = true;
    playerRef.current.interrupt();
    setSimliActive(false);
    setSimliUnavailable(false);
    setTavusUrl(null);
    setStatus('idle');
  }, []);

  const saveMemorySnapshot = useCallback(
    (activePersona: Persona, snapshot: TranscriptEntry[], autoSave: boolean, sessionId?: string | null) => {
      const spokenLines = snapshot.filter((t) => t.speaker === 'you' || t.speaker === 'ai');
      if (spokenLines.length < 2) return Promise.resolve();
      if (!autoSave) {
        appendTranscript('system', `Đang lưu trí nhớ buổi học với ${activePersona.name}...`);
      }
      const p = fetch(`/api/memory/${activePersona.id}/summarize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          personaName: activePersona.name,
          transcript: snapshot,
          autoSave,
          sessionId: sessionId || undefined,
        }),
      })
        .then((r) => r.json())
        .then((data) => {
          if (data?.summary && !autoSave) {
            appendTranscript('system', `Đã lưu trí nhớ & toàn bộ hội thoại với ${activePersona.name}.`);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (memorySavePromiseRef.current === p) {
            memorySavePromiseRef.current = null;
          }
        });
      memorySavePromiseRef.current = p;
      return p;
    },
    [appendTranscript],
  );

  const handleEndCall = useCallback(() => {
    const snapshot = [...(fullTranscriptRef.current.length ? fullTranscriptRef.current : transcriptRef.current)];
    const activePersona = persona;
    const activeSessionId = sessionIdRef.current;
    sessionIdRef.current = null;
    stopCall();
    void saveMemorySnapshot(activePersona, snapshot, false, activeSessionId);
  }, [persona, stopCall, saveMemorySnapshot]);

  // Auto-save memory & full transcript every 2 minutes during an active call
  useEffect(() => {
    if (status !== 'live') {
      if (autoSaveTimerRef.current) {
        window.clearInterval(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      return;
    }
    autoSaveTimerRef.current = window.setInterval(() => {
      const snapshot = [...(fullTranscriptRef.current.length ? fullTranscriptRef.current : transcriptRef.current)];
      void saveMemorySnapshot(persona, snapshot, true, sessionIdRef.current);
    }, 120_000);
    return () => {
      if (autoSaveTimerRef.current) {
        window.clearInterval(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, [status, persona, saveMemorySnapshot]);

  useEffect(() => stopCall, [stopCall]);

  const isAuthenticated = !authCaps.enabled || Boolean(currentUser && !currentUser.isLocalFallback);

  const requireAuth = useCallback(() => {
    if (isAuthenticated) return true;
    setError('Vui lòng đăng nhập để bắt đầu học và sử dụng các tính năng.');
    setAuthOpen(true);
    return false;
  }, [isAuthenticated]);

  const startCall = async () => {
    if (!requireAuth()) return;
    const currentCallId = ++callIdRef.current;
    setError(null);
    setStatus('connecting');
    setSimliActive(false);
    setSimliUnavailable(false);

    // Wait briefly for any in-flight memory save from the previous call so re-call always remembers
    if (memorySavePromiseRef.current) {
      await memorySavePromiseRef.current;
    }

    sessionIdRef.current = crypto.randomUUID ? crypto.randomUUID() : `sess-${Date.now()}`;
    fullTranscriptRef.current = [];

    try {
      const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${protocol}://${window.location.host}/ws/live`);
      wsRef.current = ws;

      const effectiveProfile = {
        ...userProfile,
        displayName:
          userProfile.displayName ||
          (currentUser && !currentUser.isLocalFallback ? currentUser.name : ''),
      };

      const geminiReadyPromise = new Promise<void>((resolve, reject) => {
        ws.onopen = () => {
          ws.send(
            JSON.stringify({
              type: 'init',
              apiKey: settings.geminiApiKey || undefined,
              model: settings.model,
              personaId: persona.id,
              voiceName: persona.voiceName,
              systemInstruction: buildPersonaPrompt(persona, effectiveProfile),
            }),
          );
        };

        ws.onmessage = (event) => {
          if (callIdRef.current !== currentCallId) return;
          const msg = JSON.parse(event.data);
          if (msg.type === 'ready') {
            resolve();
          } else if (msg.type === 'error') {
            setError(msg.message);
            setStatus('error');
            reject(new Error(msg.message));
            stopCall();
          } else if (msg.type === 'gemini') {
            const content = msg.data?.serverContent;
            if (content?.interrupted) {
              playerRef.current.interrupt();
              simliClientRef.current?.ClearBuffer();
              simliPendingBytesRef.current = new Uint8Array(0);
              resamplerRef.current.reset();
              aiSpeakingRef.current = false;
              isFirstTurnAudioRef.current = true;
            }
            if (content?.turnComplete) {
              // Flush any remaining buffered PCM16 audio for Simli at end of turn
              if (simliClientRef.current && simliPendingBytesRef.current.length > 0) {
                if (isFirstTurnAudioRef.current) {
                  simliClientRef.current.sendAudioDataImmediate(simliPendingBytesRef.current);
                } else {
                  simliClientRef.current.sendAudioData(simliPendingBytesRef.current);
                }
                simliPendingBytesRef.current = new Uint8Array(0);
              }
              resamplerRef.current.reset();
              aiSpeakingRef.current = false;
              isFirstTurnAudioRef.current = true;
            }
            if (content?.inputTranscription?.text) {
              appendTranscript('you', content.inputTranscription.text);
            }
            if (content?.outputTranscription?.text) {
              appendTranscript('ai', content.outputTranscription.text);
            }
            const parts = content?.modelTurn?.parts || [];
            for (const part of parts) {
              if (part.inlineData?.mimeType?.startsWith('audio/pcm') && part.inlineData.data) {
                aiSpeakingRef.current = true;
                if (isFirstTurnAudioRef.current && lastSpeechAtRef.current > 0) {
                  const elapsed = Math.round(performance.now() - lastSpeechAtRef.current);
                  setLatencyMs(elapsed);
                  console.log(`[timing] Voice-to-first-audio latency: ${elapsed}ms`);
                }
                if (simliClientRef.current) {
                  const pcm16k = resamplerRef.current.processBase64(part.inlineData.data);
                  const prev = simliPendingBytesRef.current;
                  const merged = new Uint8Array(prev.length + pcm16k.length);
                  merged.set(prev, 0);
                  merged.set(pcm16k, prev.length);

                  // Send steady 6400-byte (200ms) chunks to Simli to absorb WebRTC jitter cleanly
                  const CHUNK_BYTES = 6400;
                  let offset = 0;
                  while (merged.length - offset >= CHUNK_BYTES) {
                    const chunk = merged.slice(offset, offset + CHUNK_BYTES);
                    offset += CHUNK_BYTES;
                    if (isFirstTurnAudioRef.current) {
                      isFirstTurnAudioRef.current = false;
                      simliClientRef.current.sendAudioDataImmediate(chunk);
                    } else {
                      simliClientRef.current.sendAudioData(chunk);
                    }
                  }
                  simliPendingBytesRef.current = merged.slice(offset);
                } else {
                  isFirstTurnAudioRef.current = false;
                  playerRef.current.enqueueBase64PCM(part.inlineData.data);
                }
              }
              if (part.text) {
                appendTranscript('ai', part.text);
              }
            }
          }
        };

        ws.onerror = () => {
          const msg = 'WebSocket connection failed. Make sure the Node server is running.';
          setError(msg);
          setStatus('error');
          reject(new Error(msg));
        };

        ws.onclose = () => {
          setStatus((curr) => (curr === 'live' ? 'idle' : curr));
        };
      });

      const videoConstraints =
        facingMode === 'environment'
          ? { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }
          : { facingMode: { ideal: 'user' }, width: { ideal: 640 }, height: { ideal: 480 } };

      const mediaPromise = navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: camEnabled ? videoConstraints : false,
      });

      const avatarPromise = (async () => {
        try {
          const avatarSession = await createAvatarSession(settings, persona.simliFaceId);
          if (avatarSession.provider === 'none') {
            setSimliUnavailable(true);
            return 'ok' as const;
          }
          if (avatarSession.provider === 'tavus' && avatarSession.conversationUrl) {
            setTavusUrl(avatarSession.conversationUrl);
            appendTranscript('system', 'Connected to Tavus photorealistic video conversation.');
            return 'tavus' as const;
          }
          if (avatarSession.provider === 'simli' && avatarSession.sessionToken) {
            if (!simliVideoRef.current || !simliAudioRef.current) {
              setSimliUnavailable(true);
              return 'ok' as const;
            }
            const client = new SimliClient(
              avatarSession.sessionToken,
              simliVideoRef.current,
              simliAudioRef.current,
              avatarSession.iceServers ?? null,
              LogLevel.ERROR,
            );
            client.on('stop', () => {
              if (callIdRef.current === currentCallId) {
                setSimliActive(false);
                setSimliUnavailable(true);
              }
            });
            // Connect Simli WebRTC in the background so mic + Gemini voice go live immediately
            void client
              .start()
              .then(() => {
                if (callIdRef.current !== currentCallId) {
                  void client.stop();
                  return;
                }
                // Stop local fallback audio immediately so it never overlaps Simli WebRTC audio
                playerRef.current.interrupt();
                simliPendingBytesRef.current = new Uint8Array(0);
                resamplerRef.current.reset();
                isFirstTurnAudioRef.current = true;
                simliClientRef.current = client;
                setSimliActive(true);
                setSimliUnavailable(false);
              })
              .catch((err) => {
                console.error('[Simli] background start failed:', err);
                if (callIdRef.current === currentCallId) {
                  setSimliActive(false);
                  setSimliUnavailable(true);
                }
              });
          }
          if (avatarSession.message) {
            appendTranscript('system', avatarSession.message);
          }
        } catch (err) {
          console.error('[Avatar] session error:', err);
          if (callIdRef.current === currentCallId) {
            setSimliActive(false);
            setSimliUnavailable(true);
          }
        }
        return 'ok' as const;
      })();

      // Start mic/cam + Gemini Live immediately; don't wait 4s for Simli LiveKit handshake
      const [stream] = await Promise.all([mediaPromise, geminiReadyPromise]);
      mediaStreamRef.current = stream;
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }

      void avatarPromise;

      setStatus('live');
      appendTranscript('system', `${persona.name} is live. Start speaking naturally.`);
      void startMediaStreaming(ws, stream);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'text',
            text: buildPersonaGreeting(persona, effectiveProfile),
          }),
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start live session.');
      setStatus('error');
      stopCall();
    }
  };

  const startMediaStreaming = async (ws: WebSocket, stream: MediaStream) => {
    // Low-latency 16kHz PCM audio uplink via AudioWorklet (off main thread, ~32ms frames)
    const audioCtx = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' });
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    audioCtxRef.current = audioCtx;
    const source = audioCtx.createMediaStreamSource(stream);

    if (audioCtx.audioWorklet) {
      const workletCode = `
        class PCMUploader extends AudioWorkletProcessor {
          constructor() {
            super();
            this.buf = new Float32Array(512);
            this.offset = 0;
          }
          process(inputs) {
            const input = inputs[0]?.[0];
            if (!input) return true;
            for (let i = 0; i < input.length; i++) {
              this.buf[this.offset++] = input[i];
              if (this.offset >= this.buf.length) {
                this.port.postMessage(this.buf.slice());
                this.offset = 0;
              }
            }
            return true;
          }
        }
        registerProcessor('pcm-uploader', PCMUploader);
      `;
      const blobUrl = URL.createObjectURL(new Blob([workletCode], { type: 'application/javascript' }));
      await audioCtx.audioWorklet.addModule(blobUrl);
      URL.revokeObjectURL(blobUrl);

      const workletNode = new AudioWorkletNode(audioCtx, 'pcm-uploader');
      workletNode.port.onmessage = (ev: MessageEvent<Float32Array>) => {
        if (!micEnabledRef.current || ws.readyState !== WebSocket.OPEN) return;
        let energy = 0;
        for (let i = 0; i < ev.data.length; i += 8) energy += Math.abs(ev.data[i]);
        if (energy / (ev.data.length / 8) > 0.015) {
          lastSpeechAtRef.current = performance.now();
        }
        ws.send(
          JSON.stringify({
            type: 'audio',
            mimeType: 'audio/pcm;rate=16000',
            data: float32ToBase64PCM16(ev.data),
          }),
        );
      };
      source.connect(workletNode);
      workletNode.connect(audioCtx.destination);
      processorRef.current = workletNode;
    } else {
      const processor = audioCtx.createScriptProcessor(1024, 1, 1);
      processor.onaudioprocess = (e) => {
        if (!micEnabledRef.current || ws.readyState !== WebSocket.OPEN) return;
        const input = e.inputBuffer.getChannelData(0);
        ws.send(
          JSON.stringify({
            type: 'audio',
            mimeType: 'audio/pcm;rate=16000',
            data: float32ToBase64PCM16(input),
          }),
        );
      };
      source.connect(processor);
      processor.connect(audioCtx.destination);
      processorRef.current = processor;
    }

    // Send webcam frame every 2s when AI isn't speaking and socket isn't congested
    // Use sharper resolution for rear camera so Gemini can read homework/text clearly
    const canvas = document.createElement('canvas');
    videoTimerRef.current = window.setInterval(() => {
      const video = localVideoRef.current;
      const isRear = facingModeRef.current === 'environment';
      const maxBuf = isRear ? 131072 : 32768;
      if (
        !camEnabledRef.current ||
        !video ||
        video.videoWidth === 0 ||
        ws.readyState !== WebSocket.OPEN ||
        aiSpeakingRef.current ||
        ws.bufferedAmount > maxBuf
      ) {
        return;
      }
      const targetW = isRear ? 640 : 256;
      const aspect = video.videoHeight > 0 ? video.videoHeight / video.videoWidth : 9 / 16;
      canvas.width = targetW;
      canvas.height = Math.round(targetW * aspect);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', isRear ? 0.72 : 0.45);
      const base64 = dataUrl.split(',')[1];
      ws.send(JSON.stringify({ type: 'video', mimeType: 'image/jpeg', data: base64 }));
    }, 2000);
  };

  const sendText = () => {
    if (!requireAuth()) return;
    const trimmed = textInput.trim();
    if (!trimmed) return;
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'text', text: trimmed }));
    }
    appendTranscript('you', trimmed);
    setTextInput('');
  };

  const handleChatImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    if (!requireAuth()) return;
    try {
      const { dataUrl, base64 } = await fileToCompressedJpeg(file, 1024);
      const caption = textInput.trim() || 'Em gửi thầy/cô xem ảnh này ạ!';
      const entryId = `${Date.now()}-${Math.random()}`;
      const newEntry: TranscriptEntry = {
        id: entryId,
        speaker: 'you',
        text: caption,
        imageUrl: dataUrl,
        timestamp: Date.now(),
      };
      fullTranscriptRef.current = [...fullTranscriptRef.current, newEntry];
      setTranscript((prev) => [...prev, newEntry].slice(-40));

      // Send immediately to Gemini Live for zero latency
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'image',
            mimeType: 'image/jpeg',
            data: base64,
            text: caption,
          }),
        );
      } else {
        appendTranscript('system', 'Hãy bấm "Bắt đầu học" để thầy/cô xem và giải thích ảnh này.');
      }
      setTextInput('');

      // Upload to Supabase Storage in the background so call_transcripts keeps a permanent URL
      void fetch('/api/upload/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ dataUrl, folder: 'chat' }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((uploaded) => {
          if (uploaded?.storage === 'supabase' && uploaded.url) {
            fullTranscriptRef.current = fullTranscriptRef.current.map((item) =>
              item.id === entryId ? { ...item, imageUrl: uploaded.url } : item,
            );
            setTranscript((prev) =>
              prev.map((item) => (item.id === entryId ? { ...item, imageUrl: uploaded.url } : item)),
            );
          }
        })
        .catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không tải được ảnh.');
    }
  };

  const toggleMic = () => {
    setMicEnabled((prev) => {
      const next = !prev;
      micEnabledRef.current = next;
      mediaStreamRef.current?.getAudioTracks().forEach((t) => {
        t.enabled = next;
      });
      return next;
    });
  };

  const toggleCam = async () => {
    const next = !camEnabled;
    setCamEnabled(next);
    camEnabledRef.current = next;
    const stream = mediaStreamRef.current;
    if (!stream) return;

    const existingTracks = stream.getVideoTracks();
    if (existingTracks.length > 0) {
      existingTracks.forEach((t) => {
        t.enabled = next;
      });
      return;
    }

    // If the call started with camera off, acquire a camera track now
    if (next) {
      try {
        const resConstraints =
          facingModeRef.current === 'environment'
            ? { width: { ideal: 1280 }, height: { ideal: 720 } }
            : { width: { ideal: 640 }, height: { ideal: 480 } };
        const camStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: facingModeRef.current }, ...resConstraints },
        });
        const newTrack = camStream.getVideoTracks()[0];
        if (newTrack) {
          stream.addTrack(newTrack);
          if (localVideoRef.current) {
            localVideoRef.current.srcObject = stream;
          }
        }
      } catch (err) {
        setCamEnabled(false);
        camEnabledRef.current = false;
        setError(err instanceof Error ? err.message : 'Không bật được camera.');
      }
    }
  };

  const switchCamera = async () => {
    const nextFacing: 'user' | 'environment' = facingMode === 'user' ? 'environment' : 'user';
    const stream = mediaStreamRef.current;
    if (!stream || !camEnabledRef.current) {
      facingModeRef.current = nextFacing;
      setFacingMode(nextFacing);
      return;
    }

    const oldVideoTracks = stream.getVideoTracks();
    const oldDeviceId = oldVideoTracks[0]?.getSettings?.().deviceId;
    const audioTracks = stream.getAudioTracks();

    // Release active camera FIRST — required on mobile Safari/Chrome before opening the rear camera
    oldVideoTracks.forEach((t) => {
      t.stop();
    });

    const sizeConstraints =
      nextFacing === 'environment'
        ? { width: { ideal: 1280 }, height: { ideal: 720 } }
        : { width: { ideal: 640 }, height: { ideal: 480 } };

    const acquireCamera = async (): Promise<MediaStream> => {
      try {
        return await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { exact: nextFacing }, ...sizeConstraints },
        });
      } catch {
        // Fallback: pick another videoinput device (e.g. back lens or secondary webcam)
        const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
        const cameras = devices.filter((d) => d.kind === 'videoinput');
        const other =
          cameras.find((d) =>
            nextFacing === 'environment'
              ? /back|rear|environment|sau/i.test(d.label)
              : /front|user|trước/i.test(d.label),
          ) || cameras.find((d) => d.deviceId && d.deviceId !== oldDeviceId);

        if (other?.deviceId) {
          return navigator.mediaDevices.getUserMedia({
            video: { deviceId: { exact: other.deviceId }, ...sizeConstraints },
          });
        }

        return navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: nextFacing }, ...sizeConstraints },
        });
      }
    };

    try {
      const newCamStream = await acquireCamera();
      const newTrack = newCamStream.getVideoTracks()[0];
      if (!newTrack) throw new Error('Không tìm thấy camera khác.');

      const actualFacing = newTrack.getSettings?.().facingMode;
      const resolvedFacing =
        actualFacing === 'environment' || actualFacing === 'user' ? actualFacing : nextFacing;
      facingModeRef.current = resolvedFacing;
      setFacingMode(resolvedFacing);

      const nextStream = new MediaStream([...audioTracks, newTrack]);
      mediaStreamRef.current = nextStream;
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = nextStream;
        void localVideoRef.current.play().catch(() => {});
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không đổi được camera trước/sau.');
      // Re-open default camera so the user isn't left with a blank frame
      try {
        const fallback = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        const fbTrack = fallback.getVideoTracks()[0];
        if (fbTrack) {
          const nextStream = new MediaStream([...audioTracks, fbTrack]);
          mediaStreamRef.current = nextStream;
          if (localVideoRef.current) {
            localVideoRef.current.srcObject = nextStream;
            void localVideoRef.current.play().catch(() => {});
          }
        }
      } catch {
        setCamEnabled(false);
        camEnabledRef.current = false;
      }
    }
  };

  const studentDisplayName =
    userProfile.displayName ||
    (currentUser && !currentUser.isLocalFallback ? currentUser.name : 'Học sinh');

  const getAudioLevel = useCallback(() => playerRef.current.getLevel(), []);

  const appStyle = {
    '--accent': persona.accent,
    '--accent-secondary': persona.secondary,
  } as React.CSSProperties;

  const handleUserPillClick = () => {
    if (currentUser && (!authCaps.enabled || !currentUser.isLocalFallback)) {
      setProfileOpen(true);
    } else {
      setAuthOpen(true);
    }
  };

  return (
    <div className="app-shell" style={appStyle}>
      <header className="top-bar">
        <div className="brand">
          <span className={`brand-dot ${status}`} />
          <span>Realistic Voice{latencyMs !== null && status === 'live' ? ` · ${latencyMs}ms` : ''}</span>
        </div>

        <div className="persona-pills" role="tablist" aria-label="Chọn giáo viên">
          {PERSONAS.map((p) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={p.id === persona.id}
              className={`persona-pill ${p.id === persona.id ? 'active' : ''}`}
              onClick={() => setPersona(p)}
              disabled={status === 'live' || status === 'connecting'}
              title={p.role}
            >
              <span className="persona-dot" style={{ background: p.accent }} />
              <span>{p.name}</span>
              <span className="persona-subject">{p.subject}</span>
            </button>
          ))}
        </div>

        <div className="header-actions">
          <button
            type="button"
            className="user-pill-btn"
            onClick={handleUserPillClick}
            title={currentUser ? `${studentDisplayName} · Mở hồ sơ` : 'Đăng nhập'}
          >
            {userProfile.avatarUrl ? (
              <img src={userProfile.avatarUrl} alt={studentDisplayName} className="user-pill-avatar" />
            ) : (
              <UserCircle2 size={16} />
            )}
            <span>
              {currentUser && (!authCaps.enabled || !currentUser.isLocalFallback)
                ? studentDisplayName
                : 'Đăng nhập'}
            </span>
          </button>
          <button className="icon-btn" onClick={() => setSettingsOpen(true)} aria-label="Cài đặt">
            <Settings size={18} />
          </button>
        </div>
      </header>

      {error && <div className="error-banner">{error}</div>}

      <main className="stage">
        <div className="video-grid">
          {/* Left Hero Frame: Teacher Avatar */}
          <div className="video-frame teacher-frame">
            <div className="teacher-badge-top">
              <span className="teacher-badge-name">{persona.name}</span>
              <span className="teacher-badge-subject">{persona.subject}</span>
            </div>

            <div className={`live-pill ${status}`}>
              <span className={`brand-dot ${status}`} />
              <span>
                {status === 'live'
                  ? 'Đang học trực tiếp'
                  : status === 'connecting'
                    ? 'Đang kết nối...'
                    : 'Sẵn sàng'}
              </span>
            </div>

            <video
              ref={simliVideoRef}
              autoPlay
              muted
              playsInline
              className="simli-video"
              style={{ display: simliActive ? 'block' : 'none' }}
            />
            <audio ref={simliAudioRef} autoPlay style={{ display: 'none' }} />

            {tavusUrl ? (
              <iframe
                src={tavusUrl}
                title="Tavus Live Video Conversation"
                className="tavus-frame"
                allow="camera; microphone; autoplay; display-capture"
              />
            ) : !simliActive && (status === 'idle' || simliUnavailable) ? (
              <div className="teacher-poster">
                <picture key={persona.id}>
                  <source srcSet={`/images/${persona.simliFaceId}.avif`} type="image/avif" />
                  <img
                    src={`/images/${persona.simliFaceId}.png`}
                    alt={persona.name}
                    className="teacher-poster-img"
                  />
                </picture>
                <div className="teacher-poster-scrim" />
                <div className="persona-meta">
                  <div className="persona-name">{persona.name}</div>
                  <div className="persona-role">{persona.role}</div>
                  <div className="persona-tagline">{persona.tagline}</div>
                  <div className="status-badge">
                    {status === 'live'
                      ? 'Đang trò chuyện bằng giọng nói'
                      : status === 'connecting'
                        ? 'Đang kết nối với giáo viên...'
                        : 'Bấm "Bắt đầu học" để gặp giáo viên'}
                  </div>
                </div>
              </div>
            ) : !simliActive ? (
              <div className="avatar-stage">
                <ReactiveAvatar persona={persona} getAudioLevel={getAudioLevel} isLive={status === 'live'} />
                <div className="persona-meta">
                  <div className="persona-name">{persona.name}</div>
                  <div className="persona-role">{persona.role}</div>
                  <div className="persona-tagline">{persona.tagline}</div>
                  <div className="status-badge">
                    {status === 'live'
                      ? 'Đang trò chuyện · Hình ảnh đang tải...'
                      : status === 'connecting'
                        ? 'Đang kết nối với giáo viên...'
                        : 'Bấm "Bắt đầu học" để gặp giáo viên'}
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {/* Right Column: Student Camera + Live Transcript / Tips */}
          <div className="side-column">
            <div className="video-frame student-frame">
              <video
                ref={localVideoRef}
                autoPlay
                muted
                playsInline
                className={`user-video ${facingMode === 'environment' ? 'rear-cam' : ''}`}
                style={{ opacity: status === 'live' && camEnabled ? 1 : 0 }}
              />
              {(status !== 'live' || !camEnabled) && (
                <div className="student-placeholder">
                  {userProfile.avatarUrl ? (
                    <img
                      src={userProfile.avatarUrl}
                      alt={studentDisplayName}
                      className="student-avatar-full"
                    />
                  ) : (
                    <>
                      <Camera size={28} />
                      <span>Camera của {studentDisplayName}</span>
                    </>
                  )}
                </div>
              )}
              <span className="frame-label">
                {studentDisplayName} {camEnabled ? '' : '(Tắt cam)'}
              </span>
            </div>

            {showTranscript ? (
              <aside className="study-card chat-panel">
                <div className="transcript-header">
                  <span>Hội thoại trực tiếp</span>
                  <div className="transcript-header-right">
                    <span>{persona.subject}</span>
                    <button
                      type="button"
                      className="mini-btn mobile-chat-close"
                      onClick={() => setShowTranscript(false)}
                      aria-label="Đóng hội thoại"
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
                <div className="transcript-list">
                  {transcript.map((item) => (
                    <div key={item.id} className={`msg-row ${item.speaker}`}>
                      {item.speaker !== 'system' && (
                        <span className="msg-speaker">
                          {item.speaker === 'ai' ? persona.name : studentDisplayName}
                        </span>
                      )}
                      {item.imageUrl && (
                        <img src={item.imageUrl} alt="Ảnh đính kèm" className="msg-image" />
                      )}
                      <span className="msg-text">{item.text}</span>
                    </div>
                  ))}
                </div>
                <div className="transcript-input">
                  <input
                    ref={chatImageInputRef}
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={handleChatImageUpload}
                  />
                  <button
                    type="button"
                    className="icon-btn upload-btn"
                    onClick={() => chatImageInputRef.current?.click()}
                    aria-label="Tải ảnh bài tập"
                    title="Gửi ảnh bài tập"
                  >
                    <ImagePlus size={16} />
                  </button>
                  <input
                    type="text"
                    placeholder="Gõ câu hỏi cho thầy/cô..."
                    value={textInput}
                    onChange={(e) => setTextInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') sendText();
                    }}
                  />
                  <button className="icon-btn" onClick={sendText} aria-label="Gửi tin nhắn">
                    <Send size={15} />
                  </button>
                </div>
              </aside>
            ) : (
              <div className="study-card tips-card">
                <div className="tips-body">
                  <div>
                    <div className="tips-title">{persona.role}</div>
                    <div className="tips-desc">{persona.tagline}</div>
                  </div>
                  <div className="tips-list">
                    <div className="tip-item">
                      <Sparkles size={14} color={persona.accent} />
                      <span>Nói trực tiếp, giơ bài tập trước camera hoặc gửi ảnh trong chat.</span>
                    </div>
                    <div className="tip-item">
                      <MessageSquare size={14} color={persona.accent} />
                      <span>Bấm nút tin nhắn bên dưới để mở khung hội thoại.</span>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>

      <div className="dock-wrap">
        <div className="control-dock">
          <button
            className={`dock-btn ${!micEnabled ? 'off' : ''}`}
            onClick={toggleMic}
            aria-label="Bật/tắt micro"
            title="Bật/tắt micro"
          >
            {micEnabled ? <Mic size={20} /> : <MicOff size={20} />}
          </button>

          <button
            className={`dock-btn ${!camEnabled ? 'off' : ''}`}
            onClick={toggleCam}
            aria-label="Bật/tắt camera"
            title="Bật/tắt camera"
          >
            {camEnabled ? <Video size={20} /> : <VideoOff size={20} />}
          </button>

          <button
            className={`dock-btn ${facingMode === 'environment' ? 'active' : ''}`}
            onClick={switchCamera}
            aria-label="Đổi camera trước/sau"
            title={facingMode === 'user' ? 'Chuyển sang camera sau' : 'Chuyển sang camera trước'}
          >
            <SwitchCamera size={20} />
          </button>

          {status === 'live' ? (
            <button className="call-btn hangup" onClick={handleEndCall}>
              <PhoneOff size={18} />
              <span>Kết thúc</span>
            </button>
          ) : (
            <button className="call-btn" onClick={startCall} disabled={status === 'connecting'}>
              <Phone size={18} />
              <span>{status === 'connecting' ? 'Đang kết nối...' : 'Bắt đầu học'}</span>
            </button>
          )}

          <button
            className={`dock-btn ${showTranscript ? 'active' : ''}`}
            onClick={() => setShowTranscript((v) => !v)}
            aria-label="Bật/tắt hội thoại"
            title="Bật/tắt hội thoại"
          >
            <MessageSquare size={20} />
          </button>
        </div>
      </div>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        personas={PERSONAS}
        selectedPersona={persona}
        onSelectPersona={(p) => {
          setPersona(p);
          setSettings((prev) => ({ ...prev, simliFaceId: '' }));
        }}
        callActive={status === 'live' || status === 'connecting'}
        isAdmin={Boolean(currentUser?.isAdmin)}
        userName={studentDisplayName}
        authEnabled={authCaps.enabled}
        isLocalFallback={Boolean(currentUser?.isLocalFallback)}
        onOpenAuth={() => setAuthOpen(true)}
        onLogout={async () => {
          await authClient.signOut();
          setUserProfile(DEFAULT_PROFILE);
          loadMe();
          setSettingsOpen(false);
        }}
      />

      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        googleEnabled={authCaps.googleEnabled}
        authEnabled={authCaps.enabled}
        onSuccess={loadMe}
      />

      <ProfileModal
        open={profileOpen}
        onClose={() => setProfileOpen(false)}
        userEmail={currentUser?.email || null}
        profile={{
          ...userProfile,
          displayName: userProfile.displayName || currentUser?.name || '',
        }}
        onSaved={(next) => {
          setUserProfile(next);
          if (currentUser && next.displayName) {
            setCurrentUser({ ...currentUser, name: next.displayName });
          }
        }}
        canLogout={Boolean(authCaps.enabled && currentUser && !currentUser.isLocalFallback)}
        onLogout={async () => {
          await authClient.signOut();
          setUserProfile(DEFAULT_PROFILE);
          loadMe();
        }}
      />
    </div>
  );
}
