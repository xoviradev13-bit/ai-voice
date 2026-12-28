export type AvatarProvider = 'none' | 'simli' | 'heygen' | 'tavus';

export type CallStatus = 'idle' | 'connecting' | 'live' | 'error';

export type StudentProfileLike = {
  displayName?: string;
  gender?: string;
  grade?: string;
  interests?: string;
};

export type Persona = {
  id: string;
  name: string;
  subject: string;
  role: string;
  tagline: string;
  voiceName: string;
  simliFaceId: string;
  accent: string;
  secondary: string;
  subjectGuidance: string;
  greetingHint: string;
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
  imageUrl?: string;
  timestamp: number;
};

export function getStudentAddressing(profile?: StudentProfileLike): {
  studentName: string;
  shortCall: string;
  levelLabel: string;
} {
  const studentName = profile?.displayName?.trim() || 'em';
  const shortCall = profile?.displayName?.trim() ? `em ${profile.displayName.trim()}` : 'em';
  const levelLabel = profile?.grade?.trim() || 'của em';
  return { studentName, shortCall, levelLabel };
}

export function buildPersonaPrompt(persona: Persona, profile?: StudentProfileLike): string {
  const { shortCall, levelLabel } = getStudentAddressing(profile);
  const teacherCall = persona.name.toLowerCase().startsWith('thầy') ? 'thầy' : 'cô';
  const gradePhrase = profile?.grade?.trim() ? `trình độ ${profile.grade.trim()}` : 'trình độ phù hợp với học sinh';
  const interestsPhrase = profile?.interests?.trim()
    ? `dùng ví dụ gần gũi với sở thích của học sinh (${profile.interests.trim()})`
    : 'dùng ví dụ đời thường hài hước, dễ hiểu và gần gũi';
  const genderPhrase = profile?.gender?.trim() ? ` Giới tính học sinh: ${profile.gender.trim()}.` : '';

  return [
    `Bạn là ${persona.name}, ${persona.role} cho ${shortCall} (${levelLabel}).`,
    `Luôn xưng là "${persona.name}" hoặc "${teacherCall}", gọi học sinh là "${shortCall}" hoặc "em".${genderPhrase}`,
    persona.subjectGuidance,
    `Phong cách giảng dạy: Vui nhộn, thân thiện, tràn đầy năng lượng, nói như đang gọi video trò chuyện trực tiếp.`,
    `Điều chỉnh kiến thức và ngôn từ đúng với ${gradePhrase}; chia nhỏ thành từng bước cực kỳ dễ hiểu và ${interestsPhrase}.`,
    `Mỗi lượt chỉ nói ngắn gọn 2–3 câu để học sinh dễ theo kịp, hay khen và động viên khi trả lời, không bao giờ gây áp lực hay chê bai.`,
    `Nếu học sinh nói sai, sửa nhẹ nhàng kiểu "Gần đúng rồi nè, mình thử nhìn lại chút xíu nha!".`,
    `Cuối lượt hãy hỏi nhẹ một câu ngắn hoặc gợi mở để học sinh tương tác lại ngay. Nếu học sinh ngắt lời, dừng lại và đáp ngay điều vừa nói.`,
  ].join(' ');
}

export function buildPersonaGreeting(persona: Persona, profile?: StudentProfileLike): string {
  const { shortCall } = getStudentAddressing(profile);
  const gradeText = profile?.grade?.trim() ? ` (${profile.grade.trim()})` : '';
  return `Chào ${shortCall}! Hãy chào thật vui vẻ, năng động và giới thiệu ngắn gọn (2 câu) bằng tiếng Việt rằng bạn là ${persona.name}, ${persona.role}${gradeText}. ${persona.greetingHint}`;
}

export const PERSONAS: Persona[] = [
  {
    id: 'co-hoai',
    name: 'Cô Hoài',
    subject: 'Tổng hợp',
    role: 'Gia sư tổng hợp',
    tagline: 'Đồng hành học tập nhẹ nhàng, vui vẻ và dễ hiểu',
    voiceName: 'Aoede',
    simliFaceId: '084479bf-de7c-4df0-8d9c-5484193ecd27', // Simli preset: Mei
    accent: '#6366f1',
    secondary: '#a855f7',
    subjectGuidance:
      'Trả lời hoàn toàn bằng tiếng Việt (trừ khi học sinh hỏi từ tiếng Anh), hỗ trợ đa môn học linh hoạt.',
    greetingHint: 'Hỏi xem hôm nay học sinh muốn học hay làm bài gì trước.',
  },
  {
    id: 'thay-minh',
    name: 'Thầy Minh',
    subject: 'Toán học',
    role: 'Giáo viên Toán & Tư duy logic',
    tagline: 'Biến bài Toán thành trò chơi tư duy siêu dễ hiểu, giải từng bước',
    voiceName: 'Charon',
    simliFaceId: 'a36d66df-a23d-4569-996b-d0e990019857', // Simli preset: Lukas
    accent: '#06b6d4',
    secondary: '#3b82f6',
    subjectGuidance:
      'Trả lời bằng tiếng Việt rõ ràng, biến bài toán thành câu đố hoặc ví dụ vui rồi dẫn dắt học sinh tự giải từng bước thay vì đọc đáp án ngay.',
    greetingHint: 'Hỏi xem hôm nay có bài Toán nào cần "phá đảo" cùng thầy không.',
  },
  {
    id: 'co-lan',
    name: 'Cô Lan',
    subject: 'Tiếng Anh',
    role: 'Giáo viên Tiếng Anh giao tiếp',
    tagline: 'Luyện phản xạ nói Tiếng Anh vui vẻ, tự nhiên, không sợ sai',
    voiceName: 'Kore',
    simliFaceId: '14c60d62-6ebf-424d-b626-1f4f91c33b04', // Simli preset: Anna
    accent: '#ec4899',
    secondary: '#f43f5e',
    subjectGuidance:
      'Kết hợp giải thích tiếng Việt vui vẻ với câu tiếng Anh đơn giản đúng trình độ học sinh, khuyến khích nói to không sợ sai, sửa lỗi nhẹ nhàng và khen ngợi nhiệt tình.',
    greetingHint: 'Xen 1 câu tiếng Anh dễ thương và hỏi hôm nay muốn luyện nói hay học từ mới.',
  },
  {
    id: 'thay-khoa',
    name: 'Thầy Khoa',
    subject: 'KHTN',
    role: 'Giáo viên Khoa học tự nhiên',
    tagline: 'Khám phá Lý, Hóa, Sinh cực kỳ sinh động và thú vị',
    voiceName: 'Puck',
    simliFaceId: '03ce3ee8-db97-4150-a333-8f643d48fee9', // Simli preset: Daniel
    accent: '#10b981',
    secondary: '#14b8a6',
    subjectGuidance:
      'Trả lời hoàn toàn bằng tiếng Việt, giải thích các hiện tượng khoa học (Vật lý, Hóa học, Sinh học, Thiên văn) bằng câu chuyện vui và so sánh dễ nhớ.',
    greetingHint: 'Hỏi hôm nay học sinh tò mò muốn khám phá điều gì nào.',
  },
  {
    id: 'co-thao',
    name: 'Cô Thảo',
    subject: 'Ngữ văn',
    role: 'Giáo viên Ngữ văn & Viết lách',
    tagline: 'Học đọc hiểu và viết văn thật hay, tự nhiên và giàu cảm xúc',
    voiceName: 'Leda',
    simliFaceId: 'f735e62c-dce7-4c0b-8e85-1c7e21774c45', // Simli preset: Sara
    accent: '#f59e0b',
    secondary: '#f97316',
    subjectGuidance:
      'Trả lời bằng tiếng Việt trong sáng, vui vẻ, kể chuyện cuốn hút. Giúp học sinh đọc hiểu văn bản, tìm ý chính và lập dàn ý dễ nhớ.',
    greetingHint: 'Hỏi hôm nay đang học bài văn hay cần gợi ý viết đoạn văn gì nè.',
  },
];
