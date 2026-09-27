// Native tactile haptic feedback with safety checks and toggle

export function triggerSuccessHaptic(enabled: boolean = true): void {
  if (!enabled || typeof window === 'undefined' || !navigator.vibrate) return;
  try {
    // [40, 50, 40] pattern: vibrate 40ms, pause 50ms, vibrate 40ms
    navigator.vibrate([40, 50, 40]);
  } catch {
    // Ignore devices that block vibration
  }
}

export function triggerLightHaptic(enabled: boolean = true): void {
  if (!enabled || typeof window === 'undefined' || !navigator.vibrate) return;
  try {
    navigator.vibrate(15);
  } catch {
    // Ignore
  }
}

export function triggerErrorHaptic(enabled: boolean = true): void {
  if (!enabled || typeof window === 'undefined' || !navigator.vibrate) return;
  try {
    navigator.vibrate([80, 40, 80]);
  } catch {
    // Ignore
  }
}

export function triggerDoublePulseHaptic(enabled: boolean = true): void {
  if (!enabled || typeof window === 'undefined' || !navigator.vibrate) return;
  try {
    navigator.vibrate([30, 40, 30]);
  } catch {
    // Ignore
  }
}

