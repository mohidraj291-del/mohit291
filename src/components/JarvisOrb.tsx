import { useEffect, useRef } from 'react';

export type OrbState = 'idle' | 'listening' | 'thinking' | 'speaking';

interface JarvisOrbProps {
  state: OrbState;
  audioLevel?: number; // 0..1 from Web Audio API
  size?: number;
  className?: string;
}

export function JarvisOrb({ state, audioLevel = 0, size = 240, className = '' }: JarvisOrbProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef(state);
  const levelRef = useRef(audioLevel);

  stateRef.current = state;
  levelRef.current = audioLevel;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    ctx.scale(dpr, dpr);

    let rafId = 0;
    let phase = 0;
    let smoothLevel = 0;

    const render = () => {
      const currentState = stateRef.current;
      const targetLevel = Math.max(0, Math.min(1, levelRef.current));
      smoothLevel += (targetLevel - smoothLevel) * 0.16;

      const speed =
        currentState === 'thinking'
          ? 0.045
          : currentState === 'speaking'
          ? 0.036
          : currentState === 'listening'
          ? 0.025
          : 0.011;
      phase += speed;

      ctx.clearRect(0, 0, size, size);
      const cx = size / 2;
      const cy = size / 2;
      const baseR = size * 0.28;

      const pulse =
        currentState === 'listening'
          ? 1 + smoothLevel * 0.24 + Math.sin(phase * 2) * 0.025
          : currentState === 'speaking'
          ? 1 + Math.abs(Math.sin(phase * 3.1)) * 0.1 + smoothLevel * 0.18
          : currentState === 'thinking'
          ? 1 + Math.sin(phase * 2.5) * 0.045
          : 1 + Math.sin(phase) * 0.022;

      const primaryRgb =
        currentState === 'listening'
          ? '56, 189, 248'
          : currentState === 'speaking'
          ? '125, 211, 252'
          : currentState === 'thinking'
          ? '251, 191, 36'
          : '14, 165, 233';

      // Soft ambient halo
      const halo = ctx.createRadialGradient(cx, cy, baseR * 0.3, cx, cy, size * 0.48);
      halo.addColorStop(0, `rgba(${primaryRgb}, ${currentState === 'idle' ? 0.22 : 0.36})`);
      halo.addColorStop(0.55, `rgba(${primaryRgb}, ${currentState === 'idle' ? 0.06 : 0.12})`);
      halo.addColorStop(1, 'rgba(9, 13, 22, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, size * 0.48, 0, Math.PI * 2);
      ctx.fill();

      // Precision outer calibration ring (segmented arcs)
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(phase * (currentState === 'thinking' ? 1.8 : 0.4));
      ctx.strokeStyle = `rgba(${primaryRgb}, 0.32)`;
      ctx.lineWidth = 1.25;
      const outerR = baseR * 1.48;
      for (let i = 0; i < 6; i++) {
        const start = (i * Math.PI) / 3 + 0.1;
        const end = start + Math.PI / 4.2;
        ctx.beginPath();
        ctx.arc(0, 0, outerR, start, end);
        ctx.stroke();
      }
      ctx.restore();

      // Counter-rotating dashed tick ring
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-phase * (currentState === 'thinking' ? 2.2 : 0.65));
      const tickR = baseR * 1.3;
      const tickCount = 36;
      for (let i = 0; i < tickCount; i++) {
        const angle = (i / tickCount) * Math.PI * 2;
        const amp =
          currentState === 'listening' || currentState === 'speaking'
            ? Math.sin(angle * 4 + phase * 5) * (6 + smoothLevel * 12)
            : 0;
        const r1 = tickR - 2;
        const r2 = tickR + (i % 3 === 0 ? 7 : 3) + Math.max(0, amp);
        ctx.strokeStyle = `rgba(${primaryRgb}, ${i % 3 === 0 ? 0.65 : 0.25})`;
        ctx.lineWidth = i % 3 === 0 ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(Math.cos(angle) * r1, Math.sin(angle) * r1);
        ctx.lineTo(Math.cos(angle) * r2, Math.sin(angle) * r2);
        ctx.stroke();
      }
      ctx.restore();

      // Harmonic fluid contour ring
      ctx.save();
      ctx.translate(cx, cy);
      ctx.beginPath();
      const wavePoints = 84;
      for (let i = 0; i <= wavePoints; i++) {
        const a = (i / wavePoints) * Math.PI * 2;
        const wobble =
          Math.sin(a * 3 + phase * 2.1) * (currentState === 'idle' ? 2 : 5 + smoothLevel * 8) +
          Math.cos(a * 5 - phase * 1.6) * (currentState === 'speaking' ? 5 : 1.5);
        const r = baseR * pulse + wobble;
        const x = Math.cos(a) * r;
        const y = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      const coreGrad = ctx.createRadialGradient(-baseR * 0.25, -baseR * 0.25, baseR * 0.1, 0, 0, baseR * pulse * 1.15);
      coreGrad.addColorStop(0, `rgba(224, 242, 254, ${currentState === 'thinking' ? 0.85 : 0.92})`);
      coreGrad.addColorStop(0.45, `rgba(${primaryRgb}, 0.72)`);
      coreGrad.addColorStop(1, 'rgba(15, 23, 42, 0.92)');
      ctx.fillStyle = coreGrad;
      ctx.fill();
      ctx.strokeStyle = `rgba(${primaryRgb}, 0.85)`;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();

      // Inner optical iris ring
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(phase * 0.9);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, 0, baseR * 0.56 * pulse, 0, Math.PI * 1.35);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, baseR * 0.34 * pulse, Math.PI * 0.5, Math.PI * 1.8);
      ctx.stroke();
      ctx.restore();

      // Subtle center point
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(2.5, baseR * 0.08 * pulse), 0, Math.PI * 2);
      ctx.fill();

      rafId = requestAnimationFrame(render);
    };

    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (mq.matches) {
      render();
      return;
    }

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [size]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width: size, height: size }}
      className={`block select-none ${className}`}
      aria-label={`MOHIT voice orb, ${state}`}
    />
  );
}
