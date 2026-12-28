import { useEffect, useState } from 'react';
import { X, Brain, Trash2, KeyRound, Plus, Power, Users, Search } from 'lucide-react';
import type { Persona } from '../types';

type MemoryData = {
  summary: string;
  recentSessions: { date: string; note: string }[];
  updatedAt: string | null;
};

type ArchivedSession = {
  id: string;
  sessionDate: string;
  summary: string;
  messageCount: number;
  indexed?: boolean;
  transcript: { speaker: string; name?: string; text: string }[];
};

type SearchHit = {
  id: string;
  sessionDate: string;
  summary: string;
  similarity: number | null;
  excerpt: string;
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
  const [sessions, setSessions] = useState<ArchivedSession[]>([]);
  const [pgVectorEnabled, setPgVectorEnabled] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null);
  const [searchMode, setSearchMode] = useState<string>('');
  const [expandedSessionId, setExpandedSessionId] = useState<string | null>(null);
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
    setSearchHits(null);
    try {
      const [memRes, sessRes] = await Promise.all([
        fetch(`/api/memory/${selectedPersona.id}`, { credentials: 'include' }),
        fetch(`/api/memory/${selectedPersona.id}/sessions?limit=15`, { credentials: 'include' }),
      ]);
      if (memRes.ok) {
        setMemory(await memRes.json());
      }
      if (sessRes.ok) {
        const sData = await sessRes.json();
        setSessions(sData.sessions || []);
        setPgVectorEnabled(Boolean(sData.pgVectorEnabled));
      }
    } finally {
      setMemLoading(false);
    }
  };

  const handleSearchMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits(null);
      return;
    }
    const res = await fetch(
      `/api/memory/${selectedPersona.id}/search?q=${encodeURIComponent(q)}&limit=5`,
      { credentials: 'include' },
    );
    if (res.ok) {
      const data = await res.json();
      setSearchHits(data.results || []);
      setSearchMode(data.mode || '');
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
    setSessions([]);
    setSearchHits(null);
    setSearchQuery('');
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
            <form className="memory-search-form" onSubmit={handleSearchMemory}>
              <input
                type="text"
                placeholder={`Tìm lại chi tiết buổi học cũ (${pgVectorEnabled ? 'pgvector' : 'text'})...`}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              <button type="submit" className="primary-btn icon-text-btn">
                <Search size={14} />
                <span>Tìm</span>
              </button>
            </form>

            {searchHits && (
              <div className="memory-box">
                <div className="memory-title">
                  Kết quả tìm kiếm ({searchHits.length} · {searchMode})
                </div>
                {searchHits.length === 0 ? (
                  <p className="modal-hint">Không tìm thấy đoạn hội thoại phù hợp.</p>
                ) : (
                  <div className="memory-sessions-list">
                    {searchHits.map((hit) => (
                      <div key={hit.id} className="memory-session-item">
                        <div className="memory-session-head">
                          <strong>{hit.sessionDate}</strong>
                          {hit.similarity !== null && (
                            <span className="key-meta">
                              {Math.round(hit.similarity * 100)}% khớp
                            </span>
                          )}
                        </div>
                        <div className="memory-excerpt">{hit.excerpt}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {memLoading ? (
              <p className="modal-hint">Đang tải bộ nhớ...</p>
            ) : memory?.summary || sessions.length > 0 ? (
              <>
                {memory?.summary && (
                  <div className="memory-box">
                    <div className="memory-title">Tóm tắt tích lũy</div>
                    <div className="memory-text">{memory.summary}</div>
                  </div>
                )}
                {sessions.length > 0 && (
                  <div className="memory-box">
                    <div className="memory-title">
                      Lịch sử hội thoại đầy đủ ({sessions.length} buổi)
                    </div>
                    <div className="memory-sessions-list">
                      {sessions.map((s) => {
                        const expanded = expandedSessionId === s.id;
                        return (
                          <div key={s.id} className="memory-session-item">
                            <button
                              type="button"
                              className="memory-session-toggle"
                              onClick={() => setExpandedSessionId(expanded ? null : s.id)}
                            >
                              <span>
                                <strong>{s.sessionDate}:</strong> {s.summary || 'Buổi học'}
                              </span>
                              <span className="key-meta">
                                {s.messageCount} câu {s.indexed ? '· vector' : ''}
                              </span>
                            </button>
                            {expanded && (
                              <div className="memory-excerpt">
                                {s.transcript
                                  .map(
                                    (m) =>
                                      `${m.name || (m.speaker === 'ai' ? selectedPersona.name : 'Học sinh')}: ${m.text}`,
                                  )
                                  .join('\n')}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
                <button type="button" className="danger-outline-btn" onClick={handleClearMemory}>
                  <Trash2 size={14} />
                  <span>Xóa bộ nhớ &amp; lịch sử với {selectedPersona.name}</span>
                </button>
              </>
            ) : (
              <p className="modal-hint">
                Chưa có trí nhớ nào với <strong>{selectedPersona.name}</strong>. Sau mỗi buổi học (và tự động mỗi 2
                phút), AI sẽ lưu lại cả tóm tắt lẫn toàn bộ nội dung hội thoại để tra cứu lại bằng{' '}
                <code>pgvector</code>!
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
