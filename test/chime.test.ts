/** The chime (`src/chat/chime.ts`) against a stand-in for the Web Audio API. */
import { afterEach, describe, expect, it, vi } from 'vitest';

class FakeContext {
  static made = 0;
  static last: FakeContext;
  currentTime = 1;
  destination = {};
  notes: { steps: [number, number][]; started: number; stopped: number }[] = [];
  resumed = 0;
  constructor() {
    FakeContext.made++;
    FakeContext.last = this;
  }
  resume() {
    this.resumed++;
    return Promise.resolve();
  }
  createOscillator() {
    const note = { steps: [] as [number, number][], started: 0, stopped: 0 };
    this.notes.push(note);
    return {
      frequency: { setValueAtTime: (hertz: number, at: number) => note.steps.push([hertz, at]) },
      connect: (next: unknown) => next,
      start: (at: number) => (note.started = at),
      stop: (at: number) => (note.stopped = at),
    };
  }
  createGain() {
    return { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: (next: unknown) => next };
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  FakeContext.made = 0;
});

describe('the chime', () => {
  it('makes one AudioContext on first use, and each chime is a two-note sound that starts and stops', async () => {
    vi.stubGlobal('AudioContext', FakeContext);
    const { chime } = await import('../src/chat/chime');
    expect(FakeContext.made).toBe(0);
    chime();
    chime();
    expect(FakeContext.made).toBe(1);
    const { notes, resumed } = FakeContext.last;
    expect(resumed).toBe(2);
    expect(notes).toHaveLength(2);
    expect(notes[0].steps.map(([hertz]) => hertz)).toEqual([880, 1320]);
    expect(notes[0].started).toBe(1);
    expect(notes[0].stopped).toBeGreaterThan(1);
  });

  it('does nothing, without an error, where there is no audio', async () => {
    vi.stubGlobal('AudioContext', undefined);
    const { chime } = await import('../src/chat/chime');
    expect(() => chime()).not.toThrow();
  });
});
