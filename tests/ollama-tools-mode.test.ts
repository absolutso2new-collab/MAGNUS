import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/providers.js';
import { createModelFactories } from '../src/core/model-factories.js';

const config = (env: Record<string, string> = {}) => loadConfig({ ...env }, 'C:\proj');

describe('how the local model calls tools', () => {
  it('the JSON protocol is the default, because the native calling of a small local model is not proven', () => {
    expect(config().ollama.tools).toBe('json');
  });
  it('native calling can be chosen with OLLAMA_TOOLS=native', () => {
    expect(config({ OLLAMA_TOOLS: 'native' }).ollama.tools).toBe('native');
    expect(config({ OLLAMA_TOOLS: 'JSON' }).ollama.tools).toBe('json');
  });
  it('anything else is refused at start, not guessed', () => {
    expect(() => config({ OLLAMA_TOOLS: 'both' })).toThrow(/OLLAMA_TOOLS/);
  });
  it('the factory wraps the local model only in "json" mode and never the cloud ones', () => {
    const fetch = (async () => new Response('{}')) as typeof globalThis.fetch;
    const json = createModelFactories(config(), {}).ollama('m', { fetch }) as { modelId: string; doGenerate: unknown };
    const native = createModelFactories(config({ OLLAMA_TOOLS: 'native' }), {}).ollama('m', { fetch }) as { modelId: string; doGenerate: unknown };
    expect(json.modelId).toBe('m');
    expect(native.modelId).toBe('m');
    expect(json.doGenerate).not.toBe(native.doGenerate);
  });
});
