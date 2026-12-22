import { createHash } from 'node:crypto';
import { AUTOMAT_CONSENT_TEXT, isComputerTool } from '../../shared/computer.js';
import type { ApprovalPreview } from '../../shared/approval.js';
import { showVisibly } from '../approval-preview.js';

/** The requests of main that use the approval window and are not tools of the agent. */
const OWNER_REQUESTS = new Set(['automat_enable', 'automat_no_ask', 'admin_unsafe_install', 'automat_restart', 'setting_change']);
export const isComputerRequest = (tool: string): boolean => isComputerTool(tool) || OWNER_REQUESTS.has(tool);

const MAX_SHOWN = 12_000;
const TITLES: Readonly<Record<string, string>> = {
  shell_run: 'Команда в терминале',
  claude_code_run: 'Задание для Claude Code',
  model_delegate: 'Задание облачной модели',
  launch_app: 'Запуск программы',
  kill_process: 'Завершение процесса',
  admin_run: 'Команда от администратора',
  admin_restart: 'Перезапуск Магнуса от администратора',
  snapshot_make: 'Снимок рабочих папок',
  shell_bg_stop: 'Остановка фонового процесса',
};

/**
 * What the approval window shows for the computer, built by our code from the real arguments: the exact text of a command, whole.
 * The words of the agent are marked as words of the agent, next to the facts from the system. The window itself does not change.
 */
export function buildComputerPreview(tool: string, args: unknown): ApprovalPreview {
  const a = (args ?? {}) as Record<string, unknown>;
  if (tool === 'automat_enable') return { title: 'Включить режим «Автомат»', tool, rawArgs: AUTOMAT_CONSENT_TEXT, allowable: true };
  if (tool === 'automat_no_ask') return { title: 'Больше не спрашивать?', tool, rawArgs: `Категория: ${String(a['label'] ?? '')}.\nВ режиме «Автомат» Магнус перестанет спрашивать вас о таких действиях. Вернуть вопрос можно на вкладке «Автомат».`, allowable: true };
  if (tool === 'admin_unsafe_install') return { title: 'Папка Магнуса открыта для записи', tool, rawArgs: `${String(a['text'] ?? '')}\n\nРазрешить значит «Всё равно запустить».`, allowable: true };
  if (tool === 'setting_change') return { title: 'Подтвердите изменение настройки', tool, rawArgs: `${String(a['what'] ?? '')}

Это просит само приложение: вы нажали кнопку в главном окне. Пока у агента могут работать программы, такое изменение подтверждается здесь.`, allowable: true };
  if (tool === 'automat_restart') return { title: 'Перезапустить Магнус от администратора', tool, rawArgs: 'После вашего подтверждения Windows покажет своё окно (UAC). Его нажимаете вы: программа не может нажать его сама.', allowable: true };

  const main = typeof a['command'] === 'string' ? a['command'] : typeof a['task'] === 'string' ? a['task'] : '';
  const why = typeof a['why'] === 'string' ? a['why'] : '';
  const danger = typeof a['danger'] === 'string' ? `Опасная категория: ${a['danger']}.\n\n` : '';
  const sha = createHash('sha256').update(main, 'utf8').digest('hex');
  const cut = main.length > MAX_SHOWN;
  const lines = main !== ''
    ? [`${danger}Точный текст (${main.length} знаков):`, showVisibly(cut ? main.slice(0, MAX_SHOWN) : main), ...(cut ? [`… показано ${MAX_SHOWN} знаков.`] : [])]
    : [`${danger}Аргументы:`, showVisibly(JSON.stringify({ ...a, danger: undefined }, null, 2) ?? '{}')];
  if (why !== '') lines.push('', 'Объяснение агента (это слова модели, а не факты):', showVisibly(why));
  lines.push('', 'Факты от системы:', `Инструмент: ${tool}.`);
  if (main !== '') lines.push(`SHA-256 текста: ${sha}.`);
  if (typeof a['cwd'] === 'string') lines.push(`Папка: ${showVisibly(a['cwd'])}.`);
  if (tool === 'admin_run' || tool === 'admin_restart') lines.push('Дальше откроется окно Windows (UAC). Его нажимаете вы: программа не может нажать его сама.');
  return { title: TITLES[tool] ?? `Действие на компьютере: ${tool}`, tool, rawArgs: lines.join('\n'), ...(main !== '' ? { contentSha256: sha, truncated: cut } : {}), allowable: !cut };
}
