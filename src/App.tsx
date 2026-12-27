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
import {
  PERSONAS,
  type CallStatus,
  type Persona,
  type ServerConfig,
  type TranscriptEntry,
  type UserSettings,
} from './types';
import { AudioStreamPlayer, float32ToBase64PCM16 } from './lib/audio';
import { createAvatarSession } from './lib/avatarAdapter';
import { ReactiveAvatar } from './components/ReactiveAvatar';
import { SettingsModal } from './components/SettingsModal';

const DEFAULT_SETTINGS: UserSettings = {
  geminiApiKey: '',
  model: 'gemini-2.0-flash-exp',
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
  const [showTranscript, setShowTranscript] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null);
  const [tavusUrl, setTavusUrl] = useState<string | null>(null);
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
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const videoTimerRef = useRef<number | null>(null);

  const appendTranscript = useCallback((speaker: TranscriptEntry['speaker'], text: string) => {
    setTranscript((prev) => [
      ...prev.slice(-40),
      { id: `${Date.now()}-${Math.random()}`, speaker, text, timestamp: Date.now() },
    ]);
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
    playerRef.current.interrupt();
    setTavusUrl(null);
    setStatus('idle');
  }, []);

  useEffect(() => stopCall, [stopCall]);

  const startCall = async () => {
    setError(null);
    setStatus('connecting');

    try {
      // 1. Initialize optional photorealistic avatar provider
      const avatarSession = await createAvatarSession(settings);
      if (avatarSession.provider === 'tavus' && avatarSession.conversationUrl) {
        setTavusUrl(avatarSession.conversationUrl);
        appendTranscript('system', 'Connected to Tavus photorealistic video conversation.');
        setStatus('live');
        return;
      }

      if (avatarSession.message) {
        appendTranscript('system', avatarSession.message);
      }

      // 2. Acquire mic + optional camera
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: camEnabled ? { width: 640, height: 360 } : false,
      });
      mediaStreamRef.current = stream;
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }

      // 3. Connect WebSocket bridge to Gemini Live API
      const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${protocol}://${window.location.host}/ws/live`);
      wsRef.current = ws;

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
          setStatus('live');
          appendTranscript('system', `${persona.name} is live. Start speaking naturally.`);
          startMediaStreaming(ws, stream);
        } else if (msg.type === 'error') {
          setError(msg.message);
          setStatus('error');
          stopCall();
        } else if (msg.type === 'gemini') {
          const content = msg.data?.serverContent;
          if (content?.interrupted) {
            playerRef.current.interrupt();
          }
          const parts = content?.modelTurn?.parts || [];
          for (const part of parts) {
            if (part.inlineData?.mimeType?.startsWith('audio/pcm') && part.inlineData.data) {
              playerRef.current.enqueueBase64PCM(part.inlineData.data);
            }
            if (part.text) {
              appendTranscript('ai', part.text);
            }
          }
        }
      };

      ws.onerror = () => {
        setError('WebSocket connection failed. Make sure the Node server is running.');
        setStatus('error');
      };

      ws.onclose = () => {
        setStatus((curr) => (curr === 'live' ? 'idle' : curr));
      };
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start live session.');
      setStatus('error');
      stopCall();
    }
  };

  const startMediaStreaming = (ws: WebSocket, stream: MediaStream) => {
    // 16kHz PCM audio uplink
    const audioCtx = new AudioContext({ sampleRate: 16000 });
    audioCtxRef.current = audioCtx;
    const source = audioCtx.createMediaStreamSource(stream);
    const processor = audioCtx.createScriptProcessor(4096, 1, 1);
    processorRef.current = processor;

    processor.onaudioprocess = (e) => {
      if (!micEnabled || ws.readyState !== WebSocket.OPEN) return;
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

    // Optional 1fps webcam frame uplink so Gemini Live can see you
    const canvas = document.createElement('canvas');
    videoTimerRef.current = window.setInterval(() => {
      const video = localVideoRef.current;
      if (!camEnabled || !video || video.videoWidth === 0 || ws.readyState !== WebSocket.OPEN) return;
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.6);
      const base64 = dataUrl.split(',')[1];
      ws.send(JSON.stringify({ type: 'video', mimeType: 'image/jpeg', data: base64 }));
    }, 1000);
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
      mediaStreamRef.current?.getAudioTracks().forEach((t) => {
        t.enabled = next;
      });
      return next;
    });
  };

  const toggleCam = () => {
    setCamEnabled((prev) => {
      const next = !prev;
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
          <span>Nuance Live AI</span>
        </div>

        <div className="persona-pills" role="tablist" aria-label="Choose persona">
          {PERSONAS.map((p) => (
            <button
              key={p.id}
              className={`persona-pill ${p.id === persona.id ? 'active' : ''}`}
              onClick={() => setPersona(p)}
              disabled={status === 'live'}
            >
              {p.name}
            </button>
          ))}
        </div>

        <button className="icon-btn" onClick={() => setSettingsOpen(true)} aria-label="Settings">
          <Settings size={18} />
        </button>
      </header>

      {error && <div className="error-banner">{error}</div>}

      <main className="stage">
        {tavusUrl ? (
          <iframe
            src={tavusUrl}
            title="Tavus Live Video Conversation"
            className="tavus-frame"
            allow="camera; microphone; autoplay; display-capture"
          />
        ) : (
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
        )}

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

        <div className="user-pip">
          <video ref={localVideoRef} autoPlay muted playsInline />
          <span className="user-pip-label">You {camEnabled ? '' : '(Cam off)'}</span>
        </div>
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
