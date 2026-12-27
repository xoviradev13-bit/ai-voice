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
import { AudioStreamPlayer, float32ToBase64PCM16, resamplePCM16Base64_24kTo16k } from './lib/audio';
import { createAvatarSession } from './lib/avatarAdapter';
import { ReactiveAvatar } from './components/ReactiveAvatar';
import { SettingsModal } from './components/SettingsModal';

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
  const [persona] = useState<Persona>(PERSONAS[0]);
  const [status, setStatus] = useState<CallStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [micEnabled, setMicEnabled] = useState(true);
  const [camEnabled, setCamEnabled] = useState(true);
  const micEnabledRef = useRef(true);
  const camEnabledRef = useRef(true);
  const [showTranscript, setShowTranscript] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null);
  const [tavusUrl, setTavusUrl] = useState<string | null>(null);
  const [simliActive, setSimliActive] = useState(false);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [textInput, setTextInput] = useState('');
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([
    {
      id: 'welcome',
      speaker: 'system',
      text: 'Choose a persona and click Start Call to begin a real-time Gemini Live conversation.',
      timestamp: Date.now(),
    },
  ]);

  const wsRef = useRef<WebSocket | null>(null);
  const playerRef = useRef<AudioStreamPlayer>(new AudioStreamPlayer());
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const simliVideoRef = useRef<HTMLVideoElement | null>(null);
  const simliAudioRef = useRef<HTMLAudioElement | null>(null);
  const simliClientRef = useRef<SimliClient | null>(null);
  const isFirstTurnAudioRef = useRef(true);
  const simliPendingBytesRef = useRef<Uint8Array>(new Uint8Array(0));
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

  useEffect(() => {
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
  }, []);

  const stopCall = useCallback(() => {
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
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (simliClientRef.current) {
      void simliClientRef.current.stop();
      simliClientRef.current = null;
    }
    simliPendingBytesRef.current = new Uint8Array(0);
    isFirstTurnAudioRef.current = true;
    playerRef.current.interrupt();
    setSimliActive(false);
    setTavusUrl(null);
    setStatus('idle');
  }, []);

  useEffect(() => stopCall, [stopCall]);

  const startCall = async () => {
    setError(null);
    setStatus('connecting');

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
              voiceName: persona.voiceName,
              systemInstruction: persona.systemInstruction,
            }),
          );
        };

        ws.onmessage = (event) => {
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
                if (isFirstTurnAudioRef.current && lastSpeechAtRef.current > 0) {
                  const elapsed = Math.round(performance.now() - lastSpeechAtRef.current);
                  setLatencyMs(elapsed);
                  console.log(`[timing] Voice-to-first-audio latency: ${elapsed}ms`);
                }
                if (simliClientRef.current) {
                  const pcm16k = resamplePCM16Base64_24kTo16k(part.inlineData.data);
                  const prev = simliPendingBytesRef.current;
                  const merged = new Uint8Array(prev.length + pcm16k.length);
                  merged.set(prev, 0);
                  merged.set(pcm16k, prev.length);

                  // Send steady ~4000-byte (125ms) chunks to Simli to prevent jitter/stutter
                  const CHUNK_BYTES = 4000;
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
        const avatarSession = await createAvatarSession(settings);
        if (avatarSession.provider === 'tavus' && avatarSession.conversationUrl) {
          setTavusUrl(avatarSession.conversationUrl);
          appendTranscript('system', 'Connected to Tavus photorealistic video conversation.');
          return 'tavus' as const;
        }
        if (avatarSession.provider === 'simli' && avatarSession.sessionToken) {
          if (!simliVideoRef.current || !simliAudioRef.current) {
            throw new Error('Simli media elements are not ready.');
          }
          const client = new SimliClient(
            avatarSession.sessionToken,
            simliVideoRef.current,
            simliAudioRef.current,
            avatarSession.iceServers ?? null,
            LogLevel.ERROR,
          );
          client.on('stop', () => {
            setSimliActive(false);
          });
          // Connect Simli WebRTC in the background so mic + Gemini voice go live immediately
          void client
            .start()
            .then(() => {
              simliClientRef.current = client;
              setSimliActive(true);
            })
            .catch((err) => {
              console.error('[Simli] background start failed:', err);
              setSimliActive(false);
            });
        }
        if (avatarSession.message) {
          appendTranscript('system', avatarSession.message);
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
            text: 'Chào bạn! Hãy chào thật vui vẻ và tự giới thiệu ngắn gọn bằng tiếng Việt rằng bạn là cô Nhung, giáo viên dạy lớp Bé Bơ.',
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

    // Send compact webcam frame every 2s so Gemini sees you with minimal latency impact
    const canvas = document.createElement('canvas');
    videoTimerRef.current = window.setInterval(() => {
      const video = localVideoRef.current;
      if (!camEnabledRef.current || !video || video.videoWidth === 0 || ws.readyState !== WebSocket.OPEN) return;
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

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand">
          <span className={`brand-dot ${status}`} />
          <span>Realistic Voice{latencyMs !== null && status === 'live' ? ` · ${latencyMs}ms` : ''}</span>
        </div>

        <button className="icon-btn" onClick={() => setSettingsOpen(true)} aria-label="Settings">
          <Settings size={18} />
        </button>
      </header>

      {error && <div className="error-banner">{error}</div>}

      <main className="stage">
        <div className="video-grid">
          <div className="video-frame">
            <video
              ref={simliVideoRef}
              autoPlay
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
            ) : !simliActive ? (
              <div className="avatar-stage">
                <ReactiveAvatar persona={persona} getAudioLevel={getAudioLevel} isLive={status === 'live'} />
                <div className="persona-meta">
                  <div className="persona-name">{persona.name}</div>
                  <div className="persona-role">{persona.role}</div>
                  <div className="status-badge">
                    {status === 'live'
                      ? 'Live · Full-duplex Gemini Audio'
                      : status === 'connecting'
                        ? 'Connecting...'
                        : 'Ready to call'}
                  </div>
                </div>
              </div>
            ) : null}

            <span className="frame-label">
              {persona.name} {status === 'live' ? '· Live' : ''}
            </span>
          </div>

          <div className="video-frame">
            <video ref={localVideoRef} autoPlay muted playsInline className="user-video" />
            <span className="frame-label">You {camEnabled ? '' : '(Cam off)'}</span>
          </div>
        </div>

        {showTranscript && (
          <aside className="transcript-panel">
            <div className="transcript-header">
              <span>Live Transcript</span>
              <span>{settings.avatarProvider === 'none' ? 'Reactive Portrait' : settings.avatarProvider}</span>
            </div>
            <div className="transcript-list">
              {transcript.map((item) => (
                <div key={item.id} className={`msg-row ${item.speaker}`}>
                  {item.speaker !== 'system' && (
                    <span className="msg-speaker">{item.speaker === 'ai' ? persona.name : 'You'}</span>
                  )}
                  <span className="msg-text">{item.text}</span>
                </div>
              ))}
            </div>
            <div className="transcript-input">
              <input
                type="text"
                placeholder="Type a message..."
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') sendText();
                }}
              />
              <button className="icon-btn" onClick={sendText} aria-label="Send message">
                <Send size={15} />
              </button>
            </div>
          </aside>
        )}
      </main>

      <div className="dock-wrap">
        <div className="control-dock">
          <button
            className={`dock-btn ${!micEnabled ? 'off' : ''}`}
            onClick={toggleMic}
            aria-label="Toggle microphone"
          >
            {micEnabled ? <Mic size={20} /> : <MicOff size={20} />}
          </button>

          <button
            className={`dock-btn ${!camEnabled ? 'off' : ''}`}
            onClick={toggleCam}
            aria-label="Toggle camera"
          >
            {camEnabled ? <Video size={20} /> : <VideoOff size={20} />}
          </button>

          {status === 'live' ? (
            <button className="call-btn hangup" onClick={stopCall}>
              <PhoneOff size={18} />
              <span>End Call</span>
            </button>
          ) : (
            <button className="call-btn" onClick={startCall} disabled={status === 'connecting'}>
              <Phone size={18} />
              <span>{status === 'connecting' ? 'Connecting...' : 'Start Call'}</span>
            </button>
          )}

          <button
            className="dock-btn"
            onClick={() => setShowTranscript((v) => !v)}
            aria-label="Toggle transcript"
          >
            <MessageSquare size={20} />
          </button>
        </div>
      </div>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onChange={setSettings}
        serverConfig={serverConfig}
      />
    </div>
  );
}
