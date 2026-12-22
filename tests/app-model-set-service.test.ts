import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createModelSetService } from '../src/app/main/model-set-service.js';

let store: Map<string, string>;
let journal: Array<{ tool: string; args: any }>;
const make = (over: { stopped?: () => boolean } = {}) =>
  createModelSetService({
    settings: { getRaw: async (k) => store.get(k), setRaw: async (k, v) => void store.set(k, v) },
    actionLog: { append: (e) => void journal.push(e as never) },
    isStopped: over.stopped ?? (() => false),
    onChange: vi.fn(),
  });

beforeEach(() => {
  store = new Map();
  journal = [];
});

describe('the choice of models: the dialog and the default', () => {
  it('starts as "Авто" for both', async () => {
    expect(await make().get()).toEqual({ dialog: undefined, default: { kind: 'auto' }, effective: { kind: 'auto' } });
  });

  it('the dialog choice wins over the default and is remembered for the dialog', async () => {
    const svc = make();
    await svc.set('default', { kind: 'groq+gemini' });
    await svc.set('dialog', { kind: 'local' });
    const s = await svc.get();
    expect(s.effective).toEqual({ kind: 'local' });
    expect(s.default).toEqual({ kind: 'groq+gemini' });
    expect((await make().get()).effective).toEqual({ kind: 'local' });
  });

  it('a new dialog goes back to the default', async () => {
    const svc = make();
    await svc.set('default', { kind: 'gemini' });
    await svc.set('dialog', { kind: 'local' });
    await svc.resetDialog();
    expect((await svc.get()).effective).toEqual({ kind: 'gemini' });
  });

  it('a damaged saved value means "Авто"', async () => {
    store.set('model_set_default', '{not json');
    store.set('model_set_dialog', JSON.stringify({ kind: 'everything' }));
    expect((await make().get()).effective).toEqual({ kind: 'auto' });
  });

  it('only a valid choice is saved; the old one stays when a bad one comes', async () => {
    const svc = make();
    await svc.set('dialog', { kind: 'groq' });
    await expect(svc.set('dialog', { kind: 'manual', ids: [], local: false } as never)).rejects.toThrow();
    await expect(svc.set('dialog', { kind: 'nope' } as never)).rejects.toThrow();
    expect((await svc.get()).effective).toEqual({ kind: 'groq' });
  });

  it('is journaled without anything secret, and refused while the app is stopped', async () => {
    const svc = make();
    await svc.set('dialog', { kind: 'manual', ids: ['groq'], local: true });
    expect(journal.at(-1)).toMatchObject({ tool: 'setting:model_set', args: { scope: 'dialog', kind: 'manual', models: 2 } });
    const stopped = make({ stopped: () => true });
    await expect(stopped.set('dialog', { kind: 'groq' })).rejects.toThrow();
  });
});
