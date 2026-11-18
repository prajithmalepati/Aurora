import { describe, it, expect } from 'vitest';
import { createListenTracker } from '../listenTracker';

/** Play steadily for `sec` seconds in 250 ms ticks; returns count of true returns. */
function playFor(
  t: ReturnType<typeof createListenTracker>,
  clock: { pos: number; wall: number },
  sec: number,
): number {
  let trues = 0;
  for (let i = 0; i < sec * 4; i++) {
    clock.pos += 0.25;
    clock.wall += 250;
    if (t.onTick(clock.pos, clock.wall)) trues++;
  }
  return trues;
}

function start(durationSec: number | null | undefined) {
  const t = createListenTracker({ durationSec });
  const clock = { pos: 0, wall: 1000 };
  t.onPlay(clock.wall);
  t.onTick(clock.pos, clock.wall); // baseline
  return { t, clock };
}

describe('listenTracker', () => {
  it('20 s track never crosses', () => {
    const { t, clock } = start(20);
    expect(t.thresholdMs).toBeNull();
    expect(playFor(t, clock, 60)).toBe(0);
    expect(t.crossed).toBe(false);
  });

  it('45 s track crosses at 22.5 s, not at 22.25 s', () => {
    const { t, clock } = start(45);
    expect(t.thresholdMs).toBe(22_500);
    expect(playFor(t, clock, 22)).toBe(0);
    clock.pos += 0.25;
    clock.wall += 250;
    expect(t.onTick(clock.pos, clock.wall)).toBe(false);
    expect(t.listenedMs).toBe(22_250);
    clock.pos += 0.25;
    clock.wall += 250;
    expect(t.onTick(clock.pos, clock.wall)).toBe(true);
    expect(t.crossed).toBe(true);
  });

  it('10 minute track crosses at 240 s', () => {
    const { t, clock } = start(600);
    expect(playFor(t, clock, 239.75)).toBe(0);
    expect(playFor(t, clock, 0.25)).toBe(1);
    expect(t.listenedMs).toBe(240_000);
  });

  it('unknown duration crosses at 240 s', () => {
    for (const d of [null, undefined, 0, NaN]) {
      const { t, clock } = start(d);
      expect(t.thresholdMs).toBe(240_000);
      expect(playFor(t, clock, 239.75)).toBe(0);
      expect(playFor(t, clock, 0.25)).toBe(1);
    }
  });

  it('pause/resume neither double counts nor loses time', () => {
    const { t, clock } = start(600);
    playFor(t, clock, 10);
    // pause for 30 s of wall time, position frozen
    clock.wall += 30_000;
    t.onPlay(clock.wall);
    t.onTick(clock.pos, clock.wall); // new baseline
    expect(t.listenedMs).toBe(10_000);
    playFor(t, clock, 5);
    expect(t.listenedMs).toBe(15_000);
  });

  it('a forward seek of 100 s inside one tick adds <= 250 ms', () => {
    const { t, clock } = start(600);
    playFor(t, clock, 1);
    clock.pos += 100;
    clock.wall += 250;
    t.onTick(clock.pos, clock.wall);
    expect(t.listenedMs).toBeLessThanOrEqual(1_250);
  });

  it('a tick arriving 5 s late after 5 s of playback adds 5 s', () => {
    const { t, clock } = start(600);
    clock.pos += 5;
    clock.wall += 5_000;
    t.onTick(clock.pos, clock.wall);
    expect(t.listenedMs).toBe(5_000);
  });

  it('a backward seek adds 0', () => {
    const { t, clock } = start(600);
    playFor(t, clock, 2);
    clock.pos -= 60;
    clock.wall += 250;
    t.onTick(clock.pos, clock.wall);
    expect(t.listenedMs).toBe(2_000);
  });

  it('onSeek resets the baseline only', () => {
    const { t, clock } = start(600);
    playFor(t, clock, 2);
    t.onSeek();
    clock.pos += 50;
    clock.wall += 250;
    t.onTick(clock.pos, clock.wall);
    expect(t.listenedMs).toBe(2_000);
    playFor(t, clock, 1);
    expect(t.listenedMs).toBe(3_000);
  });

  it('reset re-arms: three loops of a 45 s track cross three times', () => {
    const { t, clock } = start(45);
    let crossings = 0;
    for (let loop = 0; loop < 3; loop++) {
      crossings += playFor(t, clock, 45);
      expect(t.crossed).toBe(true);
      t.reset();
      expect(t.listenedMs).toBe(0);
      expect(t.crossed).toBe(false);
      clock.pos = 0;
      t.onPlay(clock.wall);
      t.onTick(clock.pos, clock.wall);
    }
    expect(crossings).toBe(3);
  });
});

describe("trimmed span", () => {
  it("gates on the track length but takes half of the trimmed span", () => {
    // 300 s track trimmed to 20 s: counts after 10 s
    const t = createListenTracker({ durationSec: 20, trackSec: 300 })
    expect(t.thresholdMs).toBe(10_000)
    let now = 0
    t.onPlay(now)
    let crossedAt = -1
    for (let pos = 0; pos <= 20; pos += 0.25) {
      now = pos * 1000
      if (t.onTick(pos, now)) crossedAt = pos
    }
    expect(crossedAt).toBe(10)
  })

  it("a short track never counts even inside a longer span", () => {
    expect(createListenTracker({ durationSec: 25, trackSec: 25 }).thresholdMs).toBeNull()
  })
})
