import { describe, expect, it, vi } from 'vitest';
import { autoConnectLocal, pickModels } from '../src/app/main/local-auto.js';

describe('pickModels', () => {
  it('takes the biggest chat model that fits the memory and keeps the picture model apart', () => {
    const r = pickModels(['nomic-embed-text:latest', 'richardyoung/xiaomi-ocr-0:latest', 'qwen3:4b', 'qwen3:8b', 'llama3:70b'], 9);
    expect(r.chat).toBe('qwen3:8b');
    expect(r.vision).toBe('richardyoung/xiaomi-ocr-0:latest');
  });

  it('with nothing that fits it still takes the smallest, never an embedding model', () => {
    expect(pickModels(['llama3:70b', 'mistral:32b', 'bge-m3:latest'], 4).chat).toBe('mistral:32b');
  });

  it('a model with no size in its name is taken after the ones that fit', () => {
    expect(pickModels(['mymodel:latest', 'gemma2:2b'], 9).chat).toBe('gemma2:2b');
    expect(pickModels(['mymodel:latest'], 9).chat).toBe('mymodel:latest');
  });

  it('only picture or embedding models: no chat model', () => {
    expect(pickModels(['llava:7b', 'nomic-embed-text'], 9).chat).toBeUndefined();
    expect(pickModels(['llava:7b'], 9).vision).toBe('llava:7b');
  });

  it('an empty list gives nothing', () => {
    expect(pickModels([], 9)).toEqual({ chat: undefined, vision: undefined });
  });
});

function setup(over: Partial<Parameters<typeof autoConnectLocal>[0]> = {}) {
  const set = vi.fn(async (_m: string | null) => undefined);
  const setVision = vi.fn(async (_m: string | null) => undefined);
  const notice = vi.fn(async (_t: string) => undefined);
  const deps: Parameters<typeof autoConnectLocal>[0] = {
    scan: async () => ({ servers: [{ id: 'ollama', state: 'running', models: ['qwen3:8b', 'richardyoung/xiaomi-ocr-0:latest'] }], maxBillions: 9 }),
    touched: async () => false,
    hasCloud: () => false,
    chosenChat: () => null,
    chosenVision: () => null,
    setChat: set,
    setVision,
    notice,
    ...over,
  };
  return { deps, set, setVision, notice };
}

describe('autoConnectLocal', () => {
  it('a fresh install with local models and no cloud key connects the models by itself and says so', async () => {
    const { deps, set, setVision, notice } = setup();
    const r = await autoConnectLocal(deps);
    expect(r).toEqual({ chat: 'qwen3:8b', vision: 'richardyoung/xiaomi-ocr-0:latest' });
    expect(set).toHaveBeenCalledWith('qwen3:8b');
    expect(setVision).toHaveBeenCalledWith('richardyoung/xiaomi-ocr-0:latest');
    expect(notice).toHaveBeenCalledTimes(1);
    expect(notice.mock.calls[0]![0]).toContain('qwen3:8b');
  });

  it('does nothing when a cloud key exists', async () => {
    const { deps, set } = setup({ hasCloud: () => true });
    expect(await autoConnectLocal(deps)).toBeUndefined();
    expect(set).not.toHaveBeenCalled();
  });

  it('does nothing when the owner already chose or cleared a model', async () => {
    const touched = setup({ touched: async () => true });
    expect(await autoConnectLocal(touched.deps)).toBeUndefined();
    expect(touched.set).not.toHaveBeenCalled();
    const chosen = setup({ chosenChat: () => 'x:1b' });
    expect(await autoConnectLocal(chosen.deps)).toBeUndefined();
    expect(chosen.set).not.toHaveBeenCalled();
  });

  it('does nothing when Ollama is not running or has no models', async () => {
    const off = setup({ scan: async () => ({ servers: [{ id: 'ollama', state: 'installed', models: [] }], maxBillions: 9 }) });
    expect(await autoConnectLocal(off.deps)).toBeUndefined();
    const empty = setup({ scan: async () => ({ servers: [{ id: 'ollama', state: 'running', models: [] }], maxBillions: 9 }) });
    expect(await autoConnectLocal(empty.deps)).toBeUndefined();
    expect(off.set).not.toHaveBeenCalled();
  });

  it('keeps a picture model the owner already chose', async () => {
    const { deps, setVision } = setup({ chosenVision: () => 'my-vision:latest' });
    const r = await autoConnectLocal(deps);
    expect(r?.vision).toBeUndefined();
    expect(setVision).not.toHaveBeenCalled();
  });

  it('a refusal while setting does not break the start', async () => {
    const { deps } = setup({
      setChat: async () => {
        throw new Error('остановлено');
      },
    });
    expect(await autoConnectLocal(deps)).toBeUndefined();
  });
});

describe('autoConnectLocal and the model that describes photos', () => {
  it('a picture model that is not OCR is connected for describing photos', async () => {
    const setDescribe = vi.fn(async (_m: string) => undefined);
    const { deps } = setup({
      scan: async () => ({ servers: [{ id: 'ollama', state: 'running', models: ['qwen3:8b', 'richardyoung/xiaomi-ocr-0:latest', 'qwen2.5vl:3b'] }], maxBillions: 9 }),
      chosenDescribe: () => null,
      setDescribe,
    });
    const r = await autoConnectLocal(deps);
    expect(r).toMatchObject({ chat: 'qwen3:8b', vision: 'richardyoung/xiaomi-ocr-0:latest', describe: 'qwen2.5vl:3b' });
    expect(setDescribe).toHaveBeenCalledWith('qwen2.5vl:3b');
  });

  it('a picture model is never taken as the main model', async () => {
    const { deps, set } = setup({ scan: async () => ({ servers: [{ id: 'ollama', state: 'running', models: ['qwen2.5vl:3b', 'llava:7b'] }], maxBillions: 9 }) });
    expect(await autoConnectLocal(deps)).toBeUndefined();
    expect(set).not.toHaveBeenCalled();
  });
});
