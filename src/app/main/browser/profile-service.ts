import type { ActionEntry } from '../../../security/action-log.js';
import { assertPublicUrl, type Resolver } from '../../../security/web-guard.js';
import { PROFILE_WARNING } from '../../shared/browser.js';
import { UserFacingError } from '../ipc-guard.js';
import type { SettingsStore } from '../settings-store.js';
import { sessionCookieExpiry, type CookieRecord, type ProfileStore } from './profile-store.js';

const KEY = 'browser_remember_logins';
export const LOGIN_URL_REFUSED = 'Для входа подходит только публичный адрес https:// без логина и пароля в адресе.';

/** The part of Electron's Session that the profile uses (a made-up one in tests). */
export interface ProfileSession {
  cookies: { get(filter: Record<string, never>): Promise<CookieRecord[]>; set(cookie: CookieRecord & { url?: string }): Promise<void> };
  clearStorageData(): Promise<void>;
}

export interface ProfileState {
  /** The owner's switch "Запоминать мои входы в браузере Магнуса". Off by default. */
  enabled: boolean;
  /** Level 3 is on now: only then the switch can be turned on and the sign-ins are used. */
  level3: boolean;
  /** An encrypted file of sign-ins exists. */
  hasData: boolean;
  /** The system encryption is there (without it nothing is stored). */
  encryption: boolean;
}

const cookieUrl = (c: CookieRecord): string => `http${c.secure ? 's' : ''}://${c.domain.replace(/^\./, '')}${c.path}`;

/**
 * "Запоминать мои входы в браузере Магнуса": a separate session of the browser of Magnus (not a profile of Chrome or Edge, no
 * cookies are copied from anywhere) whose cookies are kept encrypted in the data folder. Off by default; turned on only at level 3
 * and only after the owner accepted the warning; used only while level 3 is on. The owner signs in BY HAND in a window the
 * agent cannot reach. Passwords are never typed by the agent (the rules of the browser stay).
 */
export function createBrowserProfileService(deps: {
  settings: Pick<SettingsStore, 'getRaw' | 'setRaw'>;
  actionLog: { append(entry: ActionEntry): void };
  store: ProfileStore;
  session: () => ProfileSession;
  level: () => 1 | 2 | 3;
  isStopped: () => boolean;
  /** Opens the visible window in which the owner signs in. It uses the session of the profile; the agent has no handle on it. */
  openLoginWindow: (url: string) => Promise<void>;
  resolve: Resolver;
  onChange?: () => void;
}) {
  let enabled = false;
  let loaded = false;
  const encryption = () => deps.store.available();
  const useProfile = (): boolean => enabled && deps.level() === 3 && !deps.isStopped();

  return {
    async load(): Promise<void> {
      try {
        enabled = (await deps.settings.getRaw(KEY)) === 'true';
      } catch {
        enabled = false; // an unreadable setting is "off"
      }
      loaded = false;
    },

    async state(): Promise<ProfileState> {
      return { enabled, level3: deps.level() === 3, hasData: deps.store.exists(), encryption: encryption() };
    },

    /** True while the agent's browser should use the shared session with the sign-ins. */
    useProfile,

    async setEnabled(value: boolean, accepted: boolean): Promise<ProfileState> {
      if (deps.isStopped()) throw new UserFacingError('Приложение остановлено кнопкой аварийной остановки. Нажмите «Продолжить».');
      if (value) {
        if (deps.level() !== 3) throw new UserFacingError('Запоминать входы можно только при включённом уровне 3.');
        if (!accepted) throw new UserFacingError(`Сначала примите предупреждение: ${PROFILE_WARNING}`);
        if (!encryption()) throw new UserFacingError('Системное шифрование (DPAPI) недоступно: входы нельзя хранить безопасно.');
      }
      await deps.settings.setRaw(KEY, value ? 'true' : 'false');
      enabled = value;
      loaded = false;
      deps.actionLog.append({ tool: 'setting:browser_remember_logins', args: { value }, decision: 'auto', result: 'changed' });
      deps.onChange?.();
      return this.state();
    },

    /** The agent's browser starts: the saved sign-ins go into the shared session (once per start of the app). Nothing without the switch. */
    async beginUse(): Promise<void> {
      if (!useProfile() || loaded) return;
      const ses = deps.session();
      const nowMs = Date.now();
      for (const c of deps.store.load()) {
        try {
          await ses.cookies.set({ ...c, url: cookieUrl(c), ...(c.expirationDate === undefined ? { expirationDate: sessionCookieExpiry(nowMs) } : {}) });
        } catch {
          // one bad cookie does not stop the others
        }
      }
      loaded = true;
    },

    /** The browser or the sign-in window closed: what the session holds now is saved, encrypted. Nothing without the switch. */
    async endUse(): Promise<void> {
      if (!useProfile()) return;
      const cookies = await deps.session().cookies.get({});
      deps.store.save(cookies);
    },

    /** The owner opens the window to sign in. The address is judged like any page of the browser of Magnus. */
    async openLogin(rawUrl: string): Promise<void> {
      if (deps.isStopped()) throw new UserFacingError('Приложение остановлено кнопкой аварийной остановки. Нажмите «Продолжить».');
      if (!enabled) throw new UserFacingError('Сначала включите «Запоминать мои входы в браузере Магнуса».');
      if (deps.level() !== 3) throw new UserFacingError('Окно для входа открывается только при включённом уровне 3.');
      let url: URL;
      try {
        if (!/^https:\/\//i.test(rawUrl)) throw new Error('scheme');
        url = await assertPublicUrl(rawUrl, deps.resolve);
      } catch {
        throw new UserFacingError(LOGIN_URL_REFUSED);
      }
      if (url.username !== '' || url.password !== '') throw new UserFacingError(LOGIN_URL_REFUSED);
      await this.beginUse();
      deps.actionLog.append({ tool: 'browser_profile:login_window', args: { host: url.hostname }, decision: 'approved', result: 'opened' });
      await deps.openLoginWindow(url.toString());
    },

    /** "Выйти из всех сервисов (очистить профиль)": the file is removed and the session is emptied. */
    async clear(): Promise<ProfileState> {
      deps.store.clear();
      try {
        await deps.session().clearStorageData();
      } catch {
        // the session is in memory; the file is already gone
      }
      loaded = false;
      deps.actionLog.append({ tool: 'browser_profile:clear', args: {}, decision: 'approved', result: 'cleared' });
      deps.onChange?.();
      return this.state();
    },

    /** The level dropped below 3, the kill switch fired: the sign-ins leave the memory of the app (the encrypted file stays). */
    async levelDropped(): Promise<void> {
      try {
        await deps.session().clearStorageData();
      } catch {
        // nothing to drop
      }
      loaded = false;
    },
  };
}

export type BrowserProfileService = ReturnType<typeof createBrowserProfileService>;
