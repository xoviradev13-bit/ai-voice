import type { AvatarProvider, UserSettings } from '../types';

export type AvatarSessionResult = {
  provider: AvatarProvider;
  mode: 'local-avatar' | 'remote-video';
  sessionToken?: string;
  iceServers?: RTCIceServer[] | null;
  conversationUrl?: string;
  message?: string;
};

export async function createAvatarSession(
  settings: UserSettings,
  faceIdOverride?: string,
): Promise<AvatarSessionResult> {
  if (settings.avatarProvider === 'none') {
    return {
      provider: 'none',
      mode: 'local-avatar',
      message: 'Built-in reactive portrait active',
    };
  }

  const res = await fetch('/api/avatar/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: settings.avatarProvider,
      simliApiKey: settings.simliApiKey || undefined,
      faceId: settings.simliFaceId || faceIdOverride || undefined,
      heygenApiKey: settings.heygenApiKey || undefined,
      avatarId: settings.heygenAvatarId || undefined,
      tavusApiKey: settings.tavusApiKey || undefined,
      replicaId: settings.tavusReplicaId || undefined,
    }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `Failed to start ${settings.avatarProvider} session`);
  }

  return {
    provider: settings.avatarProvider,
    mode: 'remote-video',
    sessionToken: data.session_token || data.token,
    iceServers: data.iceServers ?? null,
    conversationUrl: data.conversation_url,
    message: `Connected to ${settings.avatarProvider.toUpperCase()} avatar session`,
  };
}
