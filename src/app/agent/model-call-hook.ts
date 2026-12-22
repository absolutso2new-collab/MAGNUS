import type { AppLogger, ModelCallInfo } from '../../core/app-log.js';

/**
 * Wraps a logger so every model call is also reported to `hook` together with the task id.
 * The UI uses it to show which model answered and why other models were skipped.
 * A failing hook never breaks logging.
 */
export function withModelCallHook(inner: AppLogger, hook: (taskId: string, info: ModelCallInfo) => void, taskId = 'system'): AppLogger {
  return {
    info: (msg, fields) => inner.info(msg, fields),
    warn: (msg, fields) => inner.warn(msg, fields),
    error: (msg, fields) => inner.error(msg, fields),
    modelCall(info) {
      inner.modelCall(info);
      try {
        hook(taskId, info);
      } catch {
        // the UI badge is optional; the log entry is already written
      }
    },
    child: (bindings) => withModelCallHook(inner.child(bindings), hook, bindings.taskId),
  };
}
