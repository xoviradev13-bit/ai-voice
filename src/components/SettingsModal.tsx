import { X } from 'lucide-react';
import type { Persona } from '../types';

type Props = {
  open: boolean;
  onClose: () => void;
  personas: Persona[];
  selectedPersona: Persona;
  onSelectPersona: (persona: Persona) => void;
  callActive: boolean;
};

export function SettingsModal({
  open,
  onClose,
  personas,
  selectedPersona,
  onSelectPersona,
  callActive,
}: Props) {
  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Chọn giáo viên</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Đóng">
            <X size={18} />
          </button>
        </div>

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

        <button className="primary-btn" onClick={onClose}>
          Đóng
        </button>
      </div>
    </div>
  );
}
