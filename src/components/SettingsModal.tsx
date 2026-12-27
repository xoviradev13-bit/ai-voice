import { useEffect, useState } from 'react';
import { X, Brain, Trash2, KeyRound, Plus, Power, Users } from 'lucide-react';
import type { Persona } from '../types';

type MemoryData = {
  summary: string;
  recentSessions: { date: string; note: string }[];
  updatedAt: string | null;
};

type ApiKeyRow = {
  id: string;
  provider: 'gemini' | 'simli';
  label: string;
  maskedKey: string;
  enabled: boolean;
  usageCount: number;
  cooldownUntil: string | null;
  lastError: string | null;
};

type Props = {
  open: boolean;
  onClose: () => void;
  personas: Persona[];
  selectedPersona: Persona;
  onSelectPersona: (persona: Persona) => void;
  callActive: boolean;
  isAdmin: boolean;
  userName?: string | null;
  onOpenAuth: () => void;
  onLogout: () => void;
  authEnabled: boolean;
  isLocalFallback?: boolean;
};

export function SettingsModal({
  open,
  onClose,
  personas,
  selectedPersona,
  onSelectPersona,
  callActive,
  isAdmin,
  userName,
  onOpenAuth,
  onLogout,
  authEnabled,
  isLocalFallback,
}: Props) {
  const [tab, setTab] = useState<'teachers' | 'memory' | 'keys'>('teachers');
  const [memory, setMemory] = useState<MemoryData | null>(null);
  const [memLoading, setMemLoading] = useState(false);

  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [envFallback, setEnvFallback] = useState({ gemini: 0, simli: 0 });
  const [newProvider, setNewProvider] = useState<'gemini' | 'simli'>('gemini');
  const [newLabel, setNewLabel] = useState('');
  const [newApiKey, setNewApiKey] = useState('');
  const [keyError, setKeyError] = useState<string | null>(null);
  const [keyLoading, setKeyLoading] = useState(false);

  const loadMemory = async () => {
    setMemLoading(true);
    try {
      const res = await fetch(`/api/memory/${selectedPersona.id}`, { credentials: 'include' });
      if (res.ok) {
        setMemory(await res.json());
      }
    } finally {
      setMemLoading(false);
    }
  };

  const loadKeys = async () => {
    setKeyLoading(true);
    setKeyError(null);
    try {
      const res = await fetch('/api/admin/keys', { credentials: 'include' });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Không tải được danh sách key');
      setKeys(data.keys || []);
      setEnvFallback(data.envFallback || { gemini: 0, simli: 0 });
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : 'Lỗi tải key');
    } finally {
      setKeyLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    if (tab === 'memory') void loadMemory();
    if (tab === 'keys' && isAdmin) void loadKeys();
  }, [open, tab, selectedPersona.id, isAdmin]);

  if (!open) return null;

  const handleClearMemory = async () => {
    await fetch(`/api/memory/${selectedPersona.id}`, { method: 'DELETE', credentials: 'include' });
    setMemory({ summary: '', recentSessions: [], updatedAt: null });
  };

  const handleAddKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setKeyError(null);
    try {
      const res = await fetch('/api/admin/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          provider: newProvider,
          label: newLabel.trim() || `${newProvider.toUpperCase()} key`,
          apiKey: newApiKey.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Không thêm được key');
      setNewLabel('');
      setNewApiKey('');
      await loadKeys();
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : 'Lỗi thêm key');
    }
  };

  const handleToggleKey = async (row: ApiKeyRow) => {
    await fetch(`/api/admin/keys/${row.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ enabled: !row.enabled }),
    });
    await loadKeys();
  };

  const handleDeleteKey = async (id: string) => {
    await fetch(`/api/admin/keys/${id}`, { method: 'DELETE', credentials: 'include' });
    await loadKeys();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>
            {tab === 'teachers'
              ? 'Chọn giáo viên'
              : tab === 'memory'
                ? `Bộ nhớ · ${selectedPersona.name}`
                : 'Admin · Xoay vòng API Key'}
          </h2>
          <button className="icon-btn" onClick={onClose} aria-label="Đóng">
            <X size={18} />
          </button>
        </div>

        <div className="tab-row">
          <button
            type="button"
            className={`tab-btn ${tab === 'teachers' ? 'active' : ''}`}
            onClick={() => setTab('teachers')}
          >
            <Users size={14} />
            <span>Giáo viên</span>
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === 'memory' ? 'active' : ''}`}
            onClick={() => setTab('memory')}
          >
            <Brain size={14} />
            <span>Bộ nhớ</span>
          </button>
          {isAdmin && (
            <button
              type="button"
              className={`tab-btn ${tab === 'keys' ? 'active' : ''}`}
              onClick={() => setTab('keys')}
            >
              <KeyRound size={14} />
              <span>API Keys</span>
            </button>
          )}
        </div>

        {tab === 'teachers' && (
          <div className="field">
            <label>
              Chọn thầy/cô &amp; avatar {callActive ? '(tắt cuộc gọi để đổi)' : ''}
            </label>
            <div className="teacher-picker-grid">
              {personas.map((p) => {
                const active = p.id === selectedPersona.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={callActive}
                    className={`teacher-picker-card ${active ? 'active' : ''}`}
                    style={{ '--card-accent': p.accent } as React.CSSProperties}
                    onClick={() => {
                      onSelectPersona(p);
                      onClose();
                    }}
                  >
                    <picture>
                      <source srcSet={`/images/${p.simliFaceId}.avif`} type="image/avif" />
                      <img
                        src={`/images/${p.simliFaceId}.png`}
                        alt={p.name}
                        className="teacher-picker-img"
                      />
                    </picture>
                    <div className="teacher-picker-info">
                      <span className="teacher-picker-name">{p.name}</span>
                      <span className="teacher-picker-subject">{p.subject}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {tab === 'memory' && (
          <div className="memory-panel">
            {memLoading ? (
              <p className="modal-hint">Đang tải bộ nhớ...</p>
            ) : memory?.summary ? (
              <>
                <div className="memory-box">
                  <div className="memory-title">Tóm tắt tích lũy</div>
                  <div className="memory-text">{memory.summary}</div>
                </div>
                {memory.recentSessions?.length > 0 && (
                  <div className="memory-box">
                    <div className="memory-title">Các buổi học gần đây</div>
                    <ul className="memory-list">
                      {memory.recentSessions.map((s, i) => (
                        <li key={i}>
                          <strong>{s.date}:</strong> {s.note}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <button type="button" className="danger-outline-btn" onClick={handleClearMemory}>
                  <Trash2 size={14} />
                  <span>Xóa bộ nhớ với {selectedPersona.name}</span>
                </button>
              </>
            ) : (
              <p className="modal-hint">
                Chưa có trí nhớ nào với <strong>{selectedPersona.name}</strong>. Sau mỗi buổi học khi bấm{' '}
                <strong>Kết thúc</strong>, AI sẽ tự động tóm tắt và lưu lại cho buổi sau!
              </p>
            )}
          </div>
        )}

        {tab === 'keys' && isAdmin && (
          <div className="keys-panel">
            <p className="modal-hint">
              Hệ thống tự động <strong>xoay vòng (round-robin)</strong> các key đang bật và tạm nghỉ 60 giây nếu key bị
              giới hạn quota/rate-limit. Dự phòng trong <code>.env</code>: Gemini ({envFallback.gemini}), Simli (
              {envFallback.simli}).
            </p>

            <form className="key-add-form" onSubmit={handleAddKey}>
              <select
                value={newProvider}
                onChange={(e) => setNewProvider(e.target.value as 'gemini' | 'simli')}
              >
                <option value="gemini">Gemini</option>
                <option value="simli">Simli</option>
              </select>
              <input
                type="text"
                placeholder="Nhãn (VD: Key #1)"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
              />
              <input
                type="password"
                placeholder="Dán API Key..."
                value={newApiKey}
                onChange={(e) => setNewApiKey(e.target.value)}
                required
              />
              <button type="submit" className="primary-btn icon-text-btn">
                <Plus size={14} />
                <span>Thêm</span>
              </button>
            </form>

            {keyError && <div className="inline-error">{keyError}</div>}

            {keyLoading ? (
              <p className="modal-hint">Đang tải danh sách...</p>
            ) : keys.length === 0 ? (
              <p className="modal-hint">Chưa có key nào trong danh sách. Đang dùng key từ .env.</p>
            ) : (
              <div className="key-list">
                {keys.map((row) => {
                  const cooling =
                    row.cooldownUntil && new Date(row.cooldownUntil).getTime() > Date.now();
                  return (
                    <div key={row.id} className={`key-row ${!row.enabled ? 'disabled' : ''}`}>
                      <div className="key-row-main">
                        <span className={`key-badge ${row.provider}`}>{row.provider}</span>
                        <div>
                          <div className="key-label">{row.label}</div>
                          <div className="key-meta">
                            <code>{row.maskedKey}</code> · {row.usageCount} lượt
                            {cooling ? ' · đang nghỉ' : ''}
                          </div>
                        </div>
                      </div>
                      <div className="key-actions">
                        <button
                          type="button"
                          className="mini-btn"
                          onClick={() => handleToggleKey(row)}
                          title={row.enabled ? 'Tạm tắt' : 'Bật lại'}
                        >
                          <Power size={13} />
                        </button>
                        <button
                          type="button"
                          className="mini-btn danger"
                          onClick={() => handleDeleteKey(row.id)}
                          title="Xóa key"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="modal-footer-row">
          {authEnabled && userName && !isLocalFallback ? (
            <button type="button" className="ghost-btn" onClick={onLogout}>
              Đăng xuất ({userName})
            </button>
          ) : (
            <button
              type="button"
              className="ghost-btn"
              onClick={() => {
                onClose();
                onOpenAuth();
              }}
            >
              Đăng nhập / Đổi tài khoản
            </button>
          )}
          <button type="button" className="primary-btn" onClick={onClose}>
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
}
