import { describe, expect, it } from 'vitest';
import { recommendChat, VISION_MODEL } from '../src/app/shared/setup.js';

describe('recommendChat', () => {
  it('a GTX 1060 with 3 GB gets the smallest useful model', () => {
    const r = recommendChat({ vramGb: 3, ramGb: 16 });
    expect(r.model).toBe('qwen3:1.7b');
    expect(r.text).toMatch(/3 ГБ/);
  });

  it('steps up with the video memory', () => {
    expect(recommendChat({ vramGb: 4, ramGb: 16 }).model).toBe('qwen3:4b');
    expect(recommendChat({ vramGb: 6, ramGb: 16 }).model).toBe('qwen3:4b');
    expect(recommendChat({ vramGb: 8, ramGb: 16 }).model).toBe('qwen3:8b');
    expect(recommendChat({ vramGb: 12, ramGb: 32 }).model).toBe('qwen3:14b');
    expect(recommendChat({ vramGb: 24, ramGb: 64 }).model).toBe('qwen3:32b');
  });

  it('without a known video memory it goes by the memory of the computer and says it will be slower', () => {
    const small = recommendChat({ vramGb: undefined, ramGb: 8 });
    expect(small.model).toBe('qwen3:1.7b');
    expect(small.text).toMatch(/процессор/);
    expect(recommendChat({ vramGb: undefined, ramGb: 16 }).model).toBe('qwen3:4b');
    expect(recommendChat({ vramGb: undefined, ramGb: 32 }).model).toBe('qwen3:4b');
  });

  it('gives a size to show before the download', () => {
    expect(recommendChat({ vramGb: 8, ramGb: 16 }).sizeGb).toBeGreaterThan(4);
    expect(VISION_MODEL.model).toBe('richardyoung/xiaomi-ocr-0:latest');
    expect(VISION_MODEL.sizeGb).toBeGreaterThan(0.5);
  });
});
