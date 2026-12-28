import { useEffect, useRef, useState } from 'react';
import { X, Upload, LogOut, UserCircle2, Save } from 'lucide-react';

export type UserProfile = {
  displayName: string;
  avatarUrl: string;
  gender: string;
  grade: string;
  interests: string;
};

type Props = {
  open: boolean;
  onClose: () => void;
  userEmail?: string | null;
  profile: UserProfile;
  onSaved: (next: UserProfile) => void;
  onLogout: () => void;
  canLogout: boolean;
};

function resizeImageToDataUrl(file: File, maxSize = 256): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Không đọc được ảnh.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('File không phải ảnh hợp lệ.'));
      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas error'));
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function ProfileModal({
  open,
  onClose,
  userEmail,
  profile,
  onSaved,
  onLogout,
  canLogout,
}: Props) {
  const [form, setForm] = useState<UserProfile>(profile);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setForm(profile);
      setError(null);
    }
  }, [open, profile]);

  if (!open) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const dataUrl = await resizeImageToDataUrl(file, 320);
      setForm((prev) => ({ ...prev, avatarUrl: dataUrl }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi tải ảnh');
    } finally {
      e.target.value = '';
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Không lưu được thông tin');
      onSaved({
        displayName: data.displayName || '',
        avatarUrl: data.avatarUrl || '',
        gender: data.gender || '',
        grade: data.grade || '',
        interests: data.interests || '',
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi lưu thông tin');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card profile-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Hồ sơ cá nhân</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Đóng">
            <X size={18} />
          </button>
        </div>

        <form className="auth-form" onSubmit={handleSubmit}>
          <div className="profile-avatar-row">
            <div className="profile-avatar-preview">
              {form.avatarUrl ? (
                <img src={form.avatarUrl} alt="Avatar" />
              ) : (
                <UserCircle2 size={44} />
              )}
            </div>
            <div className="profile-avatar-actions">
              <div className="profile-email">{userEmail || 'Tài khoản học sinh'}</div>
              <div className="profile-btn-group">
                <button
                  type="button"
                  className="ghost-btn icon-text-btn"
                  onClick={() => fileRef.current?.click()}
                >
                  <Upload size={14} />
                  <span>Tải ảnh lên</span>
                </button>
                {form.avatarUrl && (
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() => setForm((prev) => ({ ...prev, avatarUrl: '' }))}
                  >
                    Xóa ảnh
                  </button>
                )}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={handleFileChange}
              />
            </div>
          </div>

          <div className="field">
            <label>Link ảnh Avatar (tùy chọn)</label>
            <input
              type="text"
              placeholder="https://... hoặc dùng nút Tải ảnh lên"
              value={form.avatarUrl}
              onChange={(e) => setForm((prev) => ({ ...prev, avatarUrl: e.target.value }))}
            />
          </div>

          <div className="field">
            <label>Tên hiển thị</label>
            <input
              type="text"
              placeholder="VD: Em Huyền"
              value={form.displayName}
              onChange={(e) => setForm((prev) => ({ ...prev, displayName: e.target.value }))}
              required
            />
          </div>

          <div className="profile-two-col">
            <div className="field">
              <label>Giới tính</label>
              <select
                value={form.gender}
                onChange={(e) => setForm((prev) => ({ ...prev, gender: e.target.value }))}
              >
                <option value="">Không chọn</option>
                <option value="Nữ">Nữ</option>
                <option value="Nam">Nam</option>
                <option value="Khác">Khác</option>
              </select>
            </div>
            <div className="field">
              <label>Tuổi / Lớp</label>
              <input
                type="text"
                placeholder="VD: 11 tuổi · Lớp 6"
                value={form.grade}
                onChange={(e) => setForm((prev) => ({ ...prev, grade: e.target.value }))}
              />
            </div>
          </div>

          <div className="field">
            <label>Sở thích / Cách học phù hợp (giúp thầy/cô lấy ví dụ hay hơn)</label>
            <input
              type="text"
              placeholder="VD: Thích trà sữa, vẽ tranh, giải thích chậm và vui nhộn..."
              value={form.interests}
              onChange={(e) => setForm((prev) => ({ ...prev, interests: e.target.value }))}
            />
          </div>

          {error && <div className="inline-error">{error}</div>}

          <div className="modal-footer-row">
            {canLogout ? (
              <button
                type="button"
                className="danger-outline-btn"
                onClick={() => {
                  onLogout();
                  onClose();
                }}
              >
                <LogOut size={14} />
                <span>Đăng xuất</span>
              </button>
            ) : (
              <span />
            )}
            <button type="submit" className="primary-btn icon-text-btn" disabled={saving}>
              <Save size={14} />
              <span>{saving ? 'Đang lưu...' : 'Lưu hồ sơ'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
