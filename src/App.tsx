import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  Phone,
  PhoneOff,
  Settings,
  Send,
  MessageSquare,
  Sparkles,
  Camera,
  UserCircle2,
} from 'lucide-react';
import { SimliClient, LogLevel } from 'simli-client';
import {
  PERSONAS,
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

export default function App() {
  const [persona, setPersona] = useState<Persona>(PERSONAS[0]);
  const [status, setStatus] = useState<CallStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [micEnabled, setMicEnabled] = useState(true);
  const [camEnabled, setCamEnabled] = useState(true);
  const micEnabledRef = useRef(true);
  const camEnabledRef = useRef(true);
  const [showTranscript, setShowTranscript] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [currentUser, setCurrentUser] = useState<AppUser | null>(null);
  const [authCaps, setAuthCaps] = useState<AuthCaps>({ enabled: false, googleEnabled: false });
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null);
  const transcriptRef = useRef<TranscriptEntry[]>([]);
  const [tavusUrl, setTavusUrl] = useState<string | null>(null);
  const [simliActive, setSimliActive] = useState(false);
  const [simliUnavailable, setSimliUnavailable] = useState(false);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [textInput, setTextInput] = useState('');
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([
    {
      id: 'welcome',
      speaker: 'system',
      text: 'Chọn thầy/cô ở thanh phía trên và bấm "Bắt đầu học" để trò chuyện trực tiếp cùng em Huyền.',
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

  const appendTranscript = useCallback((speaker: TranscriptEntry['speaker'], text: string) => {
    setTranscript((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.speaker === speaker && speaker !== 'system') {
        const updated = [...prev];
        updated[updated.length - 1] = {
          ...last,
          text: `${last.text}${text}`,
          timestamp: Date.now(),
        };
        return updated;
      }
      return [
        ...prev.slice(-40),
        { id: `${Date.now()}-${Math.random()}`, speaker, text, timestamp: Date.now() },
      ];
    });
  }, []);

  const loadMe = useCallback(() => {
    fetch('/api/me', { credentials: 'include' })
      .then((r) => r.json())
      .then((data) => {
        setCurrentUser(data.user || null);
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

  const handleEndCall = useCallback(() => {
    const snapshot = [...transcriptRef.current];
    const activePersona = persona;
    stopCall();

    const spokenLines = snapshot.filter((t) => t.speaker === 'you' || t.speaker === 'ai');
    if (spokenLines.length >= 2) {
      appendTranscript('system', `Đang lưu trí nhớ buổi học với ${activePersona.name}...`);
      fetch(`/api/memory/${activePersona.id}/summarize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ personaName: activePersona.name, transcript: snapshot }),
      })
        .then((r) => r.json())
        .then((data) => {
          if (data?.summary) {
            appendTranscript('system', `Đã lưu trí nhớ buổi học với ${activePersona.name}.`);
          }
        })
        .catch(() => {});
    }
  }, [persona, stopCall, appendTranscript]);

  useEffect(() => stopCall, [stopCall]);

  const startCall = async () => {
    const currentCallId = ++callIdRef.current;
    setError(null);
    setStatus('connecting');
    setSimliActive(false);
    setSimliUnavailable(false);

    try {
      const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${protocol}://${window.location.host}/ws/live`);
      wsRef.current = ws;

      const geminiReadyPromise = new Promise<void>((resolve, reject) => {
        ws.onopen = () => {
          ws.send(
            JSON.stringify({
              type: 'init',
              apiKey: settings.geminiApiKey || undefined,
              model: settings.model,
              personaId: persona.id,
              voiceName: persona.voiceName,
              systemInstruction: persona.systemInstruction,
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

      const mediaPromise = navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: camEnabled ? { width: 640, height: 360 } : false,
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
            text: persona.greeting,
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

    // Send compact webcam frame every 2s when AI isn't speaking and socket isn't congested
    const canvas = document.createElement('canvas');
    videoTimerRef.current = window.setInterval(() => {
      const video = localVideoRef.current;
      if (
        !camEnabledRef.current ||
        !video ||
        video.videoWidth === 0 ||
        ws.readyState !== WebSocket.OPEN ||
        aiSpeakingRef.current ||
        ws.bufferedAmount > 32768
      ) {
        return;
      }
      canvas.width = 256;
      canvas.height = 144;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.45);
      const base64 = dataUrl.split(',')[1];
      ws.send(JSON.stringify({ type: 'video', mimeType: 'image/jpeg', data: base64 }));
    }, 2000);
  };

  const sendText = () => {
    const trimmed = textInput.trim();
    if (!trimmed) return;
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'text', text: trimmed }));
    }
    appendTranscript('you', trimmed);
    setTextInput('');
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

  const toggleCam = () => {
    setCamEnabled((prev) => {
      const next = !prev;
      camEnabledRef.current = next;
      mediaStreamRef.current?.getVideoTracks().forEach((t) => {
        t.enabled = next;
      });
      return next;
    });
  };

  const getAudioLevel = useCallback(() => playerRef.current.getLevel(), []);

  const appStyle = {
    '--accent': persona.accent,
    '--accent-secondary': persona.secondary,
  } as React.CSSProperties;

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
            onClick={() => setAuthOpen(true)}
            title={currentUser ? currentUser.email : 'Đăng nhập'}
          >
            <UserCircle2 size={16} />
            <span>
              {currentUser && !currentUser.isLocalFallback ? currentUser.name : 'Đăng nhập'}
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
              <video ref={localVideoRef} autoPlay muted playsInline className="user-video" />
              {status === 'idle' && (
                <div className="student-placeholder">
                  <Camera size={24} />
                  <span>Camera của em Huyền</span>
                </div>
              )}
              <span className="frame-label">Em Huyền {camEnabled ? '' : '(Tắt cam)'}</span>
            </div>

            {showTranscript ? (
              <aside className="study-card">
                <div className="transcript-header">
                  <span>Hội thoại trực tiếp</span>
                  <span>{persona.subject}</span>
                </div>
                <div className="transcript-list">
                  {transcript.map((item) => (
                    <div key={item.id} className={`msg-row ${item.speaker}`}>
                      {item.speaker !== 'system' && (
                        <span className="msg-speaker">{item.speaker === 'ai' ? persona.name : 'Em Huyền'}</span>
                      )}
                      <span className="msg-text">{item.text}</span>
                    </div>
                  ))}
                </div>
                <div className="transcript-input">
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
              <div className="study-card">
                <div className="tips-body">
                  <div>
                    <div className="tips-title">{persona.role}</div>
                    <div className="tips-desc">{persona.tagline}</div>
                  </div>
                  <div className="tips-list">
                    <div className="tip-item">
                      <Sparkles size={14} color={persona.accent} />
                      <span>Nói trực tiếp hoặc giơ bài tập trước camera để hỏi.</span>
                    </div>
                    <div className="tip-item">
                      <MessageSquare size={14} color={persona.accent} />
                      <span>Bấm nút tin nhắn bên dưới để xem phụ đề hội thoại.</span>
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
        userName={currentUser?.name || null}
        authEnabled={authCaps.enabled}
        isLocalFallback={Boolean(currentUser?.isLocalFallback)}
        onOpenAuth={() => setAuthOpen(true)}
        onLogout={async () => {
          await authClient.signOut();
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
    </div>
  );
}
