let audio: AudioContext | null = null;

/** Safari only allows sound after a tap, so call `unlockAudio` from a button handler first. */
export function unlockAudio(): void {
  if (!audio) audio = new AudioContext();
  if (audio.state === "suspended") void audio.resume();
}

/** A short countdown beep; the final one is higher. */
export function beep(final = false): void {
  if (!audio) return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.frequency.value = final ? 1320 : 880;
  gain.gain.setValueAtTime(0.25, audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + (final ? 0.35 : 0.15));
  osc.connect(gain).connect(audio.destination);
  osc.start();
  osc.stop(audio.currentTime + 0.4);
}
