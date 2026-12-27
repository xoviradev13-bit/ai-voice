import { X } from 'lucide-react';
import type { AvatarProvider, ServerConfig, UserSettings } from '../types';

type Props = {
  open: boolean;
  onClose: () => void;
  settings: UserSettings;
  onChange: (next: UserSettings) => void;
  serverConfig: ServerConfig | null;
};

export function SettingsModal({ open, onClose, settings, onChange, serverConfig }: Props) {
  if (!open) return null;

  const update = <K extends keyof UserSettings>(key: K, value: UserSettings[K]) => {
    onChange({ ...settings, [key]: value });
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Live AI &amp; Avatar Settings</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close settings">
            <X size={18} />
          </button>
        </div>

        <p className="modal-hint">
          Server status: Gemini Live is{' '}
          <strong>{serverConfig?.geminiConfigured ? 'configured in .env' : 'not set in .env'}</strong>.
          You can paste keys here for local testing or add them to your <code>.env</code> file.
        </p>

        <div className="field">
          <label>Gemini API Key (optional override)</label>
          <input
            type="password"
            placeholder="AIza..."
            value={settings.geminiApiKey}
            onChange={(e) => update('geminiApiKey', e.target.value)}
          />
        </div>

        <div className="field">
          <label>Gemini Live Model</label>
          <input
            type="text"
            value={settings.model}
            onChange={(e) => update('model', e.target.value)}
          />
        </div>

        <div className="field">
          <label>Photorealistic Video Avatar Provider</label>
          <select
            value={settings.avatarProvider}
            onChange={(e) => update('avatarProvider', e.target.value as AvatarProvider)}
          >
            <option value="none">Built-in Reactive Portrait (no extra key)</option>
            <option value="simli">Simli (low-latency PCM16 lip-sync)</option>
            <option value="heygen">HeyGen Streaming Avatar</option>
            <option value="tavus">Tavus Conversational Video</option>
          </select>
        </div>

        {settings.avatarProvider === 'simli' && (
          <>
            <div className="field">
              <label>Simli API Key</label>
              <input
                type="password"
                placeholder="simli_..."
                value={settings.simliApiKey}
                onChange={(e) => update('simliApiKey', e.target.value)}
              />
            </div>
            <div className="field">
              <label>Simli Face ID</label>
              <input
                type="text"
                placeholder="tmp9i8bbq7c"
                value={settings.simliFaceId}
                onChange={(e) => update('simliFaceId', e.target.value)}
              />
            </div>
          </>
        )}

        {settings.avatarProvider === 'heygen' && (
          <>
            <div className="field">
              <label>HeyGen API Key</label>
              <input
                type="password"
                value={settings.heygenApiKey}
                onChange={(e) => update('heygenApiKey', e.target.value)}
              />
            </div>
            <div className="field">
              <label>HeyGen Avatar ID</label>
              <input
                type="text"
                value={settings.heygenAvatarId}
                onChange={(e) => update('heygenAvatarId', e.target.value)}
              />
            </div>
          </>
        )}

        {settings.avatarProvider === 'tavus' && (
          <>
            <div className="field">
              <label>Tavus API Key</label>
              <input
                type="password"
                value={settings.tavusApiKey}
                onChange={(e) => update('tavusApiKey', e.target.value)}
              />
            </div>
            <div className="field">
              <label>Tavus Replica ID</label>
              <input
                type="text"
                value={settings.tavusReplicaId}
                onChange={(e) => update('tavusReplicaId', e.target.value)}
              />
            </div>
          </>
        )}

        <button className="primary-btn" onClick={onClose}>
          Save &amp; Close
        </button>
      </div>
    </div>
  );
}
