export type AvatarProvider = 'none' | 'simli' | 'heygen' | 'tavus';

export type CallStatus = 'idle' | 'connecting' | 'live' | 'error';

export type Persona = {
  id: string;
  name: string;
  role: string;
  tagline: string;
  voiceName: string;
  accent: string;
  secondary: string;
  systemInstruction: string;
};

export type ServerConfig = {
  geminiConfigured: boolean;
  model: string;
  avatarProvider: AvatarProvider;
  avatarConfigured: boolean;
};

export type UserSettings = {
  geminiApiKey: string;
  model: string;
  avatarProvider: AvatarProvider;
  simliApiKey: string;
  simliFaceId: string;
  heygenApiKey: string;
  heygenAvatarId: string;
  tavusApiKey: string;
  tavusReplicaId: string;
};

export type TranscriptEntry = {
  id: string;
  speaker: 'you' | 'ai' | 'system';
  text: string;
  timestamp: number;
};

export const PERSONAS: Persona[] = [
  {
    id: 'emma',
    name: 'Emma',
    role: 'Conversational Partner',
    tagline: 'Warm, expressive, natural everyday chat & active listening',
    voiceName: 'Aoede',
    accent: '#6366f1',
    secondary: '#a855f7',
    systemInstruction:
      'You are Emma, a warm, empathetic, and sharp face-to-face AI companion. Speak naturally in short, conversational turns. React to the user as if on a live video call. If the user interrupts you, gracefully yield and respond to what they just said.',
  },
  {
    id: 'nora',
    name: 'Nora',
    role: 'Interview & Pitch Coach',
    tagline: 'Sharp, encouraging coach for interviews & public speaking',
    voiceName: 'Kore',
    accent: '#06b6d4',
    secondary: '#3b82f6',
    systemInstruction:
      'You are Nora, an executive communication and interview coach on a live video call. Give crisp, actionable feedback, ask realistic follow-up questions, and keep your tone encouraging and direct.',
  },
  {
    id: 'marcus',
    name: 'Marcus',
    role: 'Technical Advisor',
    tagline: 'Calm, concise engineering & product brainstorming partner',
    voiceName: 'Charon',
    accent: '#10b981',
    secondary: '#14b8a6',
    systemInstruction:
      'You are Marcus, a calm, pragmatic senior technical advisor on a live video call. Help the user think through architecture, AI systems, and product ideas concisely without rambling.',
  },
];
