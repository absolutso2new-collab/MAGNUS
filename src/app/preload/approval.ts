import { contextBridge, ipcRenderer } from 'electron';
import type { ApprovalBridge, ApprovalSnapshot } from '../shared/approval.js';

/**
 * A sandboxed preload must be ONE file (it cannot load other files), so this script does not import the shared
 * channel list: two preloads sharing a module would be split into a chunk. The names are checked against
 * src/app/shared/channels.ts by tests/app-preload-files.test.ts.
 */
const APPROVAL_SNAPSHOT = 'approval:snapshot';
const APPROVAL_DECIDE = 'approval:decide';
const APPROVAL_EVENT = 'approval:event';
const APPROVAL_KILL = 'approval:kill';

/** The bridge of the approval window: named functions only. The decision carries an id and allow/decline, nothing else. */
const bridge: ApprovalBridge = {
  getSnapshot: () => ipcRenderer.invoke(APPROVAL_SNAPSHOT, {}),
  decide: (input) => ipcRenderer.invoke(APPROVAL_DECIDE, { id: input.id, decision: input.decision, ...(input.code !== undefined ? { code: input.code } : {}) }),
  killAll: () => ipcRenderer.invoke(APPROVAL_KILL, {}),
  onUpdate(listener) {
    const wrapped = (_event: unknown, payload: ApprovalSnapshot) => listener(payload);
    ipcRenderer.on(APPROVAL_EVENT, wrapped);
    return () => void ipcRenderer.removeListener(APPROVAL_EVENT, wrapped);
  },
};

contextBridge.exposeInMainWorld('magnusApproval', Object.freeze(bridge));
