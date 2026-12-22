/// <reference types="vite/client" />

/** The version from package.json, put in by the build (vite define; vitest too). */
declare const __APP_VERSION__: string;

/** The bridges exposed by the preload scripts (src/app/preload). */
interface Window {
  magnus?: import('../shared/chat.js').MagnusBridge;
  magnusApproval?: import('../shared/approval.js').ApprovalBridge;
  magnusAccess?: import('../shared/access.js').AccessBridge;
}
