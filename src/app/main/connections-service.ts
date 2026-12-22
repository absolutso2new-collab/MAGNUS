import { proxySecrets } from '../../core/proxy.js';
import type { ActionEntry } from '../../security/action-log.js';
import type { KeyStore } from '../../security/key-store.js';
import {
  checkConnectionValue,
  maskSecret,
  CONNECTION_IDS,
  CONNECTION_LABEL,
  CONNECTION_SECRET_NAME,
  type ApplyState,
  type ConnectionId,
  type ConnectionRow,
  type ConnectionsPanel,
  type ProbeResult,
  type ProbeTarget,
} from '../shared/connections.js';
import type { Phase } from '../shared/chat.js';
import type { Logger } from './agent-client.js';
import { presetById } from '../../config/provider-presets.js';
import type { ProviderProbeTarget, ToolProbeResult } from './provider-probe.js';

/** A refusal with a message that is safe to show (it never contains a value). */
export class ConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConnectionError';
  }
}

const ENV_NOTE = (name: string) => `Значение задано переменной окружения ${name}. Окружение главнее связки ключей, поэтому правка здесь не подействует. Уберите переменную и перезапустите приложение.`;
const CONSENT_FIRST = 'Сначала дайте согласие на отправку данных этому провайдеру (в «Моделях и ключах»). Без него ничего не отправляется';
const KEYRING_FAILED = 'Связка ключей Windows не отвечает. Значение не сохранено.';

export interface ConnectionsServiceDeps {
  /** Read-only view of the environment. */
  env: KeyStore;
  /** Windows Credential Manager (service "magnus"). */
  keyring: KeyStore;
  actionLog: { append(entry: ActionEntry): void };
  /**
   * Refreshes the list of strings that are cut out of logs and error text. `extra` are values that may not be in the
   * stores (yet or any more): the new value BEFORE it is written, the old value after it was replaced or removed.
   */
  scrub: (extra: readonly string[]) => void;
  chatPhase: () => Phase;
  /** Stopping the agent process makes the next request start a new one with the current secrets. */
  agent: { kill(): void };
  onChange: (panel: ConnectionsPanel) => void;
  /** The key list changed: the provider list of the limits panel is built again. */
  onKeysChanged?: () => void;
  probe: {
    /** A reason why a live check must not run now (the app is stopped, the cloud is off), or undefined. */
    allowed: () => string | undefined;
    run: (target: ProbeTarget, secrets: Readonly<Record<string, string>>) => Promise<ProbeResult>;
    /** The one safe tool-call test of DeepSeek / OpenRouter (list_dir, nothing is run). */
    tool?: (target: ProviderProbeTarget, secrets: Readonly<Record<string, string>>, model: string) => Promise<ToolProbeResult>;
  };
  /** The owner's consent for a provider that needs it. Without it no check is sent. */
  consent?: (providerId: string) => boolean;
  /** A good check brought the list of model names of the provider (for the choice of the model). */
  onModels?: (target: ProbeTarget, models: string[]) => void;
  /** The model the owner chose for the provider, if any. */
  chosenModel?: (target: ProviderProbeTarget) => string | undefined;
  readSecrets: () => Record<string, string>;
  log: Logger;
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The "Подключения" window: API keys and the proxy address. The value goes in (to main) and never comes back:
 * the panel only knows "set / not set" and the source. The environment is stronger than the keyring.
 * Knows nothing about Electron.
 */
export function createConnectionsService(deps: ConnectionsServiceDeps) {
  /** Changes the running agent process does not know yet. */
  let pending = false;
  let probing = false;

  const readStore = (store: KeyStore, name: string): { value: string | undefined; failed: boolean } => {
    try {
      return { value: store.get(name), failed: false };
    } catch {
      return { value: undefined, failed: true };
    }
  };

  const applyState = (): ApplyState => {
    if (!pending) return 'none';
    return deps.chatPhase() === 'stopped' ? 'after_continue' : 'after_request';
  };

  function row(id: ConnectionId): ConnectionRow {
    const name = CONNECTION_SECRET_NAME[id];
    const envValue = readStore(deps.env, name).value;
    const fromEnv = envValue !== undefined;
    const ring = readStore(deps.keyring, name);
    const inKeyring = ring.value !== undefined;
    const source = fromEnv ? 'env' : inKeyring ? 'keyring' : 'none';
    const note = fromEnv ? ENV_NOTE(name) : ring.failed ? 'Связка ключей Windows сейчас не читается.' : undefined;
    return {
      id,
      label: CONNECTION_LABEL[id],
      set: source !== 'none',
      source,
      inKeyring,
      canReplace: !fromEnv,
      canRemove: inKeyring,
      // the value in use (the environment wins): only its mask leaves main; the proxy address has none
      ...(id !== 'gemini_proxy' && (envValue ?? ring.value) !== undefined ? { mask: maskSecret((envValue ?? ring.value)!) } : {}),
      ...(note ? { note } : {}),
    };
  }

  const panel = (): ConnectionsPanel => ({ rows: CONNECTION_IDS.map(row), apply: applyState() });
  const notify = () => {
    try {
      deps.onChange(panel());
    } catch (e) {
      deps.log.warn('connections: the window could not be updated', { error: messageOf(e) });
    }
  };

  const extraFor = (id: ConnectionId, value: string): string[] => (id === 'gemini_proxy' ? proxySecrets(value) : [value]);

  /** The agent takes new secrets only when its process is started again: never in the middle of a request, never after a kill. */
  function applyIfPossible(): void {
    if (!pending) return;
    const phase = deps.chatPhase();
    if (phase !== 'idle') return; // thinking / waiting for approval: after the request; stopped: after "Продолжить"
    pending = false;
    deps.agent.kill();
  }

  function audit(id: ConnectionId, decision: ActionEntry['decision'], result: string): void {
    deps.actionLog.append({ tool: `setting:connection_${id}`, args: {}, decision, result });
  }

  function refuse(id: ConnectionId, message: string, reason: string): never {
    audit(id, 'denied', reason);
    throw new ConnectionError(message);
  }

  async function afterChange(id: ConnectionId, result: 'changed' | 'deleted'): Promise<void> {
    audit(id, 'auto', result);
    pending = true;
    try {
      deps.onKeysChanged?.();
    } catch (e) {
      deps.log.warn('connections: the provider list could not be updated', { error: messageOf(e) });
    }
    applyIfPossible();
    notify();
  }

  return {
    panel,

    async set(id: ConnectionId, value: string): Promise<ConnectionsPanel> {
      const name = CONNECTION_SECRET_NAME[id];
      if (readStore(deps.env, name).value !== undefined) return refuse(id, ENV_NOTE(name), 'locked_by_environment');
      const problem = checkConnectionValue(id, value);
      if (problem) return refuse(id, problem, 'invalid');
      const old = readStore(deps.keyring, name).value;
      // first the scrub list, then everything else: from now on the value can appear in a log only as [REDACTED]
      deps.scrub([...extraFor(id, value), ...(old ? extraFor(id, old) : [])]);
      try {
        deps.keyring.set(name, value);
      } catch {
        audit(id, 'denied', 'keyring_failed');
        throw new ConnectionError(KEYRING_FAILED);
      }
      deps.scrub([]); // the stores are read again
      await afterChange(id, 'changed');
      return panel();
    },

    async remove(id: ConnectionId): Promise<ConnectionsPanel> {
      const name = CONNECTION_SECRET_NAME[id];
      const old = readStore(deps.keyring, name).value;
      if (old === undefined) {
        if (readStore(deps.env, name).value !== undefined) return refuse(id, ENV_NOTE(name), 'locked_by_environment');
        return refuse(id, 'Нечего удалять: значение не задано', 'not_set');
      }
      deps.scrub(extraFor(id, old)); // the running agent may still hold it
      try {
        deps.keyring.delete(name);
      } catch {
        audit(id, 'denied', 'keyring_failed');
        throw new ConnectionError(KEYRING_FAILED);
      }
      deps.scrub(extraFor(id, old));
      await afterChange(id, 'deleted');
      return panel();
    },

    /** The set of secrets the agent may hold changed for another reason than a key (the owner's consent): the same way as a key change. */
    secretsChanged(): void {
      pending = true;
      try {
        deps.onKeysChanged?.();
      } catch (e) {
        deps.log.warn('connections: the provider list could not be updated', { error: messageOf(e) });
      }
      applyIfPossible();
      notify();
    },

    /** Called on every change of the chat state. */
    onChatPhase(_phase: Phase): void {
      applyIfPossible();
      notify();
    },

    async probe(target: ProbeTarget): Promise<ProbeResult> {
      const refusal = deps.probe.allowed();
      if (refusal) throw new ConnectionError(refusal);
      if (probing) throw new ConnectionError('Проверка уже идёт, подождите её окончания');
      const preset = presetById(target);
      // a provider that needs consent is not called, and its key is not even looked at, until the owner has agreed
      if (preset?.needsConsent && deps.consent?.(target) !== true) throw new ConnectionError(CONSENT_FIRST);
      const secrets = deps.readSecrets();
      if (target === 'gemini' && !secrets[CONNECTION_SECRET_NAME.gemini_key]) throw new ConnectionError('Сначала задайте ключ Gemini');
      if (target === 'groq' && !secrets[CONNECTION_SECRET_NAME.groq_key]) throw new ConnectionError('Сначала задайте ключ Groq');
      if (preset?.needsConsent && !secrets[preset.keyName]) throw new ConnectionError(`Сначала задайте ключ ${preset.label}`);
      probing = true;
      try {
        const result = await deps.probe.run(target, secrets);
        if (result.models && result.models.length > 0) deps.onModels?.(target, result.models);
        return result;
      } catch {
        // the raw error may carry an address or a key: only a generic text goes on
        deps.log.warn('connections: the live check failed unexpectedly', { target });
        throw new ConnectionError('Проверка не удалась из-за внутренней ошибки. Подробности в журнале.');
      } finally {
        probing = false;
      }
    },
    /** One safe tool-call test (list_dir, nothing is run), by the owner's button. Same gates as the check. */
    async probeTool(target: ProviderProbeTarget): Promise<ToolProbeResult> {
      const refusal = deps.probe.allowed();
      if (refusal) throw new ConnectionError(refusal);
      if (probing) throw new ConnectionError('Проверка уже идёт, подождите её окончания');
      const preset = presetById(target);
      if (!preset?.needsConsent || !deps.probe.tool) throw new ConnectionError('Этот тест есть только для DeepSeek и OpenRouter');
      if (deps.consent?.(target) !== true) throw new ConnectionError(CONSENT_FIRST);
      const secrets = deps.readSecrets();
      if (!secrets[preset.keyName]) throw new ConnectionError(`Сначала задайте ключ ${preset.label}`);
      const model = deps.chosenModel?.(target) ?? (preset.defaultModel === '' ? undefined : preset.defaultModel);
      if (model === undefined) throw new ConnectionError('Сначала выберите модель');
      probing = true;
      try {
        return await deps.probe.tool(target, secrets, model);
      } catch {
        deps.log.warn('connections: the tool test failed unexpectedly', { target });
        throw new ConnectionError('Проверка не удалась из-за внутренней ошибки. Подробности в журнале.');
      } finally {
        probing = false;
      }
    },
  };
}

export type ConnectionsService = ReturnType<typeof createConnectionsService>;
