/**
 * The soft two-note chime for an arriving agent message, made with the Web Audio API (no asset): one oscillator that
 * steps up a fifth, under a short envelope. One `AudioContext`, made on first use; the visitor's opening of the chat is
 * the user gesture browsers want before a page may make sound. Kept tiny: it is part of the launcher chunk's budget.
 */
let audio: AudioContext | undefined;

export function chime(): void {
  try {
    const context = (audio ??= new AudioContext());
    const now = context.currentTime;
    const note = context.createOscillator();
    const volume = context.createGain();
    void context.resume();
    note.frequency.setValueAtTime(880, now);
    note.frequency.setValueAtTime(1320, now + 0.14);
    volume.gain.setValueAtTime(0.0001, now);
    volume.gain.exponentialRampToValueAtTime(0.08, now + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, now + 0.5);
    note.connect(volume).connect(context.destination);
    note.start(now);
    note.stop(now + 0.55);
  } catch {
    // No audio here (blocked, unsupported): the badge still tells.
  }
}
