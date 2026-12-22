export interface LifecycleDeps {
  /** True while the agent is working on a task. */
  isAgentBusy: () => boolean;
  /** Asks the owner whether to quit while the agent is busy. */
  confirmQuit: () => Promise<boolean>;
  quit: () => void;
  /** The app is about to exit (any way): remove the icon from the tray, or Windows keeps a dead icon there. */
  onQuit?: () => void;
}

/**
 * The window's close button quits the app (it does not hide to the tray). Every exit goes through
 * requestQuit() and asks first if the agent is busy.
 */
export function createLifecycle(deps: LifecycleDeps) {
  let quitting = false;
  const leaving = () => {
    if (quitting) return;
    quitting = true;
    deps.onQuit?.();
  };
  let pending: Promise<boolean> | null = null;

  const self = {
    onWindowClose(event: { preventDefault(): void }): void {
      if (quitting) return;
      event.preventDefault();
      void self.requestQuit();
    },

    requestQuit(): Promise<boolean> {
      if (pending) return pending; // two clicks must not open two dialogs
      pending = (async () => {
        try {
          if (deps.isAgentBusy() && !(await deps.confirmQuit())) return false;
          leaving();
          deps.quit();
          return true;
        } finally {
          pending = null;
        }
      })();
      return pending;
    },

    /** The new instance (as administrator) has started and took over: this one closes, nothing to confirm. */
    handOver(): void {
      leaving();
      deps.quit();
    },

    /** The app is quitting for another reason (system shutdown, before-quit): do not block the window close. */
    markQuitting(): void {
      leaving();
    },
  };
  return self;
}
