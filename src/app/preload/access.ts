import { contextBridge, ipcRenderer } from 'electron';
import type { AccessBridge, AccessState } from '../shared/access.js';

/**
 * A sandboxed preload must be ONE file (it cannot load other files), so this script does not import the shared
 * channel list. The names are checked against src/app/shared/channels.ts by tests/app-preload-files.test.ts.
 */
const ACCESS_STATE = 'access-win:state';
const ACCESS_PICK = 'access-win:pick';
const ACCESS_REMOVE = 'access-win:remove';
const ACCESS_REQUEST = 'access-win:request';
const ACCESS_CONFIRM = 'access-win:confirm';
const ACCESS_CHALLENGE = 'access-win:challenge';
const ACCESS_CANCEL = 'access-win:cancel';
const ACCESS_DISABLE = 'access-win:disable';
const ACCESS_TAINT_LIST = 'access-win:taint-list';
const ACCESS_TAINT_CLEAR = 'access-win:taint-clear';
const ACCESS_EVENT = 'access:event';

/** The bridge of the access window: named functions only. The page never sends a folder path or a source. */
const bridge: AccessBridge = {
  getState: () => ipcRenderer.invoke(ACCESS_STATE, {}),
  pickFolder: () => ipcRenderer.invoke(ACCESS_PICK, {}),
  removeFolder: (input) => ipcRenderer.invoke(ACCESS_REMOVE, { path: input.path }),
  requestEnable: (input) => ipcRenderer.invoke(ACCESS_REQUEST, { level: input.level }),
  confirmEnable: (input) => ipcRenderer.invoke(ACCESS_CONFIRM, { level: input.level, ...(input.code !== undefined ? { code: input.code } : {}) }),
  getChallenge: () => ipcRenderer.invoke(ACCESS_CHALLENGE, {}),
  cancelEnable: () => ipcRenderer.invoke(ACCESS_CANCEL, {}),
  disable: () => ipcRenderer.invoke(ACCESS_DISABLE, {}),
  listMarked: () => ipcRenderer.invoke(ACCESS_TAINT_LIST, {}),
  clearMark: (input) => ipcRenderer.invoke(ACCESS_TAINT_CLEAR, { path: input.path }),
  onUpdate(listener) {
    const wrapped = (_event: unknown, payload: AccessState) => listener(payload);
    ipcRenderer.on(ACCESS_EVENT, wrapped);
    return () => void ipcRenderer.removeListener(ACCESS_EVENT, wrapped);
  },
};

contextBridge.exposeInMainWorld('magnusAccess', Object.freeze(bridge));
