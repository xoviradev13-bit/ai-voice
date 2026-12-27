import { useState } from 'react';
import { X, LogIn, UserPlus } from 'lucide-react';
import { authClient } from '../lib/authClient';

type Props = {
  open: boolean;
  onClose: () => void;
  googleEnabled: boolean;
  authEnabled: boolean;
  onSuccess: () => void;
};

export function AuthModal({ open, onClose, googleEnabled, authEnabled, onSuccess }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'register') {
        const res = await authClient.signUp.email({
          name: name.trim() || email.split('@')[0],
          email: email.trim(),
          password,
        });
        if (res.error) throw new Error(res.error.message || 'Đăng ký thất bại');
      } else {
        const res = await authClient.signIn.email({
          email: email.trim(),
          password,
        });
        if (res.error) throw new Error(res.error.message || 'Sai email hoặc mật khẩu');
      }
      onSuccess();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Có lỗi xảy ra.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogle = async () => {
    setError(null);
    setLoading(true);
    try {
      const res = await authClient.signIn.social({
        provider: 'google',
        callbackURL: window.location.origin,
      });
      if (res?.error) {
        throw new Error(res.error.message || 'Không thể đăng nhập bằng Google');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi đăng nhập Google.');
      setLoading(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card auth-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>{mode === 'login' ? 'Đăng nhập' : 'Tạo tài khoản'}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Đóng">
            <X size={18} />
          </button>
        </div>

        {!authEnabled ? (
          <p className="modal-hint">
            Chưa cấu hình <code>DATABASE_URL</code> (Supabase Postgres) trên server. Hiện app đang chạy ở chế độ
            local (dữ liệu lưu tạm trong <code>data/</code>). Thêm <code>DATABASE_URL</code> và{' '}
            <code>BETTER_AUTH_SECRET</code> để bật đăng nhập nhiều người dùng.
          </p>
        ) : (
          <>
            <div className="tab-row">
              <button
                type="button"
                className={`tab-btn ${mode === 'login' ? 'active' : ''}`}
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
              >
                <LogIn size={14} />
                <span>Đăng nhập</span>
              </button>
              <button
                type="button"
                className={`tab-btn ${mode === 'register' ? 'active' : ''}`}
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
              >
                <UserPlus size={14} />
                <span>Đăng ký</span>
              </button>
            </div>

            <form onSubmit={handleSubmit} className="auth-form">
              {mode === 'register' && (
                <div className="field">
                  <label>Tên học sinh</label>
                  <input
                    type="text"
                    placeholder="VD: Em Huyền"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                  />
                </div>
              )}

              <div className="field">
                <label>Email</label>
                <input
                  type="email"
                  placeholder="ten@email.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>

              <div className="field">
                <label>Mật khẩu</label>
                <input
                  type="password"
                  placeholder="Tối thiểu 6 ký tự"
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>

              {error && <div className="inline-error">{error}</div>}

              <button type="submit" className="primary-btn" disabled={loading}>
                {loading ? 'Đang xử lý...' : mode === 'login' ? 'Đăng nhập' : 'Đăng ký ngay'}
              </button>
            </form>

            {googleEnabled && (
              <>
                <div className="divider-text">hoặc</div>
                <button type="button" className="google-btn" onClick={handleGoogle} disabled={loading}>
                  <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#EA4335"
                      d="M12 10.2v3.9h5.5c-.2 1.2-1.4 3.6-5.5 3.6-3.3 0-6-2.7-6-6.1s2.7-6.1 6-6.1c1.9 0 3.1.8 3.9 1.5l2.7-2.6C16.9 2.7 14.7 1.8 12 1.8 6.4 1.8 1.8 6.4 1.8 12S6.4 22.2 12 22.2c6.9 0 9.6-4.8 9.6-7.3 0-.5-.1-.9-.1-1.3H12z"
                    />
                  </svg>
                  <span>Tiếp tục với Google</span>
                </button>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
