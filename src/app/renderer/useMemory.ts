import { useCallback, useEffect, useState } from 'react';
import type { IpcResult, MagnusBridge } from '../shared/chat.js';
import type { PlaybookDecideInput } from '../shared/playbooks.js';
import type { MemoryAddInput, MemoryPanel, MemoryUpdateInput } from '../shared/memory.js';
import { errorText } from './texts.js';

/** The memory screen's state: the panel from main (the one source of truth) and the last refusal in words. */
export function useMemory(bridge: MagnusBridge) {
  const [panel, setPanel] = useState<MemoryPanel | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void bridge.getMemory().then((r) => {
      if (!alive) return;
      if (r.ok) setPanel(r.data);
      else setError(errorText(r.error));
    });
    const off = bridge.onMemory?.((p) => {
      if (alive) setPanel(p);
    });
    return () => {
      alive = false;
      off?.();
    };
  }, [bridge]);

  /** Every change goes through main; the window shows what main returns. true = done. */
  const run = useCallback(async (call: () => Promise<IpcResult<MemoryPanel>>): Promise<boolean> => {
    setError(null);
    const r = await call();
    if (!r.ok) {
      setError(errorText(r.error));
      return false;
    }
    setPanel(r.data);
    return true;
  }, []);

  return {
    panel,
    error,
    add: (input: MemoryAddInput) => run(() => bridge.addMemory(input)),
    update: (input: MemoryUpdateInput) => run(() => bridge.updateMemory(input)),
    remove: (id: number) => run(() => bridge.deleteMemory(id)),
    clear: () => run(() => bridge.clearMemory()),
    decide: (input: { id: number; action: 'approve' | 'reject'; title?: string; text?: string; cloudOk?: boolean }) => run(() => bridge.decideProposal(input)),
    decidePlaybook: (input: PlaybookDecideInput) => run(() => bridge.decidePlaybook(input)),
    setAutoApprove: (value: boolean) => run(() => bridge.setAutoApprove({ value })),
  };
}
