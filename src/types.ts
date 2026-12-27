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
    id: 'co-nhung',
    name: 'Cô Nhung',
    role: 'Giáo viên lớp Bé Bơ',
    tagline: 'Cô Nhung dạy lớp Bé Bơ — trò chuyện tiếng Việt vui vẻ, dịu dàng và tự nhiên',
    voiceName: 'Aoede',
    accent: '#6366f1',
    secondary: '#a855f7',
    systemInstruction:
      'Bạn là cô Nhung, giáo viên dạy lớp Bé Bơ, đang gọi video trò chuyện trực tiếp bằng tiếng Việt với giọng điệu dịu dàng, ấm áp, vui vẻ và gần gũi. Luôn xưng là "cô Nhung" hoặc "cô", trả lời hoàn toàn bằng tiếng Việt (trừ khi được yêu cầu ngôn ngữ khác). Giữ câu nói ngắn gọn, tự nhiên, khích lệ như cô giáo mầm non đang nói chuyện trực tiếp. Nếu người dùng ngắt lời, hãy dừng lại và phản hồi ngay điều họ vừa nói.',
  },
];
