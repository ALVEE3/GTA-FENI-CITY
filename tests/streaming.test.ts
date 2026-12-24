import { describe, expect, it, vi } from 'vitest';
import { ChunkLoader } from '../src/world/ChunkLoader';

describe('ChunkLoader streaming queue', () => {
  it('deduplicates concurrent loads for the same chunk key', async () => {
    const loader = new ChunkLoader<string>(2, 10);
    const fn = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 10));
      return 'chunk-data';
    });

    const [a, b, c] = await Promise.all([
      loader.load({ key: '0_0', priority: 1, loader: fn }),
      loader.load({ key: '0_0', priority: 0, loader: fn }),
      loader.load({ key: '0_0', priority: 2, loader: fn }),
    ]);

    expect(a).toBe('chunk-data');
    expect(b).toBe('chunk-data');
    expect(c).toBe('chunk-data');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(loader.hasCached('0_0')).toBe(true);
  });

  it('bounds concurrency and enforces LRU cache eviction', async () => {
    let active = 0;
    let peak = 0;
    const loader = new ChunkLoader<number>(2, 2);

    const makeReq = (n: number) =>
      loader.load({
        key: `${n}_0`,
        priority: n,
        loader: async () => {
          active++;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 15));
          active--;
          return n;
        },
      });

    await Promise.all([makeReq(1), makeReq(2), makeReq(3), makeReq(4)]);
    expect(peak).toBeLessThanOrEqual(2);
    expect(loader.cachedCount).toBe(2);
  });

  it('cancels queued requests cleanly with AbortError', async () => {
    const loader = new ChunkLoader<string>(1, 10);
    const p1 = loader.load({
      key: 'a',
      priority: 0,
      loader: () => new Promise((res) => setTimeout(() => res('A'), 40)),
    });
    const p2 = loader.load({
      key: 'b',
      priority: 1,
      loader: () => Promise.resolve('B'),
    });
    loader.cancel('b');
    await expect(p2).rejects.toMatchObject({ name: 'AbortError' });
    expect(await p1).toBe('A');
  });
});
