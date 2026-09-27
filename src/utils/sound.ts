// Self-contained Web Audio API synthesizer
// The ONLY sound effect in the app is the synthesized high-pitched ping chime on successful expense submission (880Hz and 1760Hz).

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (AudioContextClass) {
      audioCtx = new AudioContextClass();
    }
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function playSuccessChime(enabled: boolean = true): void {
  if (!enabled) return;

  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;

    // Master volume to keep it gentle and clear
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.24, now);
    masterGain.connect(ctx.destination);

    // Tone 1: 880 Hz (A5)
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(880, now);

    // Smooth envelope for Tone 1
    gain1.gain.setValueAtTime(0.001, now);
    gain1.gain.exponentialRampToValueAtTime(0.75, now + 0.03);
    gain1.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);

    osc1.connect(gain1);
    gain1.connect(masterGain);

    osc1.start(now);
    osc1.stop(now + 0.35);

    // Tone 2: 1760 Hz (A6) high-pitched chime
    const delay = 0.08;
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(1760, now + delay);

    gain2.gain.setValueAtTime(0.0001, now);
    gain2.gain.setValueAtTime(0.001, now + delay);
    gain2.gain.exponentialRampToValueAtTime(0.9, now + delay + 0.03);
    gain2.gain.exponentialRampToValueAtTime(0.0001, now + delay + 0.45);

    osc2.connect(gain2);
    gain2.connect(masterGain);

    osc2.start(now + delay);
    osc2.stop(now + delay + 0.5);
  } catch (err) {
    console.warn('Web Audio chime playback failed:', err);
  }
}
