import { useEffect, useRef } from 'react';
import type { Persona } from '../types';

type Props = {
  persona: Persona;
  getAudioLevel: () => number;
  isLive: boolean;
};

export function ReactiveAvatar({ persona, getAudioLevel, isLive }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let phase = 0;

    const render = () => {
      const dpr = window.devicePixelRatio || 1;
      const size = 420;
      if (canvas.width !== size * dpr || canvas.height !== size * dpr) {
        canvas.width = size * dpr;
        canvas.height = size * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);

      const cx = size / 2;
      const cy = size / 2;
      const level = isLive ? getAudioLevel() : 0;
      phase += 0.025 + level * 0.09;

      // Ambient outer glow
      const glowRadius = 115 + Math.sin(phase) * 8 + level * 55;
      const glow = ctx.createRadialGradient(cx, cy, 20, cx, cy, glowRadius);
      glow.addColorStop(0, `${persona.accent}cc`);
      glow.addColorStop(0.5, `${persona.secondary}44`);
      glow.addColorStop(1, 'transparent');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(cx, cy, glowRadius, 0, Math.PI * 2);
      ctx.fill();

      // Reactive harmonic rings
      const rings = 3;
      for (let r = 0; r < rings; r++) {
        ctx.beginPath();
        const base = 76 + r * 14 + level * (18 + r * 8);
        for (let a = 0; a <= Math.PI * 2 + 0.05; a += 0.08) {
          const wave =
            Math.sin(a * (3 + r) + phase * (1 + r * 0.35)) * (3 + level * 14) +
            Math.cos(a * 5 - phase) * (2 + level * 6);
          const rad = base + wave;
          const x = cx + Math.cos(a) * rad;
          const y = cy + Math.sin(a) * rad;
          if (a === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.strokeStyle = r === 0 ? persona.accent : persona.secondary;
        ctx.globalAlpha = 0.7 - r * 0.18;
        ctx.lineWidth = 2.2 - r * 0.4;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // Inner core sphere
      const coreR = 64 + Math.sin(phase * 1.4) * 2.5 + level * 14;
      const core = ctx.createRadialGradient(cx - 18, cy - 18, 10, cx, cy, coreR);
      core.addColorStop(0, '#ffffff');
      core.addColorStop(0.32, persona.accent);
      core.addColorStop(1, '#11131f');
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
      ctx.fill();

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [persona, getAudioLevel, isLive]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        width: 420,
        height: 420,
        maxWidth: '90vw',
        maxHeight: '90vw',
        marginBottom: 80,
      }}
    />
  );
}
