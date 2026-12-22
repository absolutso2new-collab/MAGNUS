/**
 * The rule of the minute, part two: after a refusal the agent does not ask for administrator rights again for a while. In "Автомат" one more
 * request is allowed, for a different command (a changed plan). A new request of the owner opens it again.
 */
export function createAdminLimiter(deps: { now: () => number; retryMin: () => number }) {
  let deniedAt: number | undefined;
  let lastCommand: string | undefined;
  let retried = false;
  return {
    mayAsk(commandKey: string, opts: { automat: boolean }): { ok: boolean } {
      if (deniedAt === undefined) return { ok: true };
      if (deps.now() - deniedAt > deps.retryMin() * 60_000) {
        deniedAt = undefined;
        retried = false;
        return { ok: true };
      }
      if (opts.automat && !retried && commandKey !== lastCommand) {
        retried = true;
        return { ok: true };
      }
      return { ok: false };
    },
    denied(commandKey: string): void {
      deniedAt = deps.now();
      lastCommand = commandKey;
    },
    ownerAsked(): void {
      deniedAt = undefined;
      lastCommand = undefined;
      retried = false;
    },
  };
}
