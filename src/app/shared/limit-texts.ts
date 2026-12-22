/**
 * The words of Настройки → Модели → «Лимиты запуска». Plain data, no Node: the window and main use it.
 * Only the TEXTS are here. The internal names of the settings (steps, tokens, totalMs, ...) stay in security/limits.ts and in the saved
 * settings exactly as they were, so nothing saved or tested before changes. The titles are LIMIT_NAME of security/limits.ts (main puts the
 * same words into its refusals). Everything the owner reads is in plain Russian.
 */
import { DEFAULT_LIMITS, isTimeLimit, LIMIT_NAME, type LimitKey } from '../../security/limits.js';

export interface LimitText {
  /** The name of the parameter (also what main writes in its refusals). */
  title: string;
  /** One line: what it is and what it changes. */
  what: string;
  /** An example of a value and what it means. */
  example: string;
  /** The tooltip: all of the above in one go. */
  tooltip: string;
  /** The recommended value, in the unit of the setting (ms for times). */
  recommended: number;
}

const make = (key: LimitKey, what: string, example: string): LimitText => ({ title: LIMIT_NAME[key], what, example, tooltip: `${LIMIT_NAME[key]}. ${what} ${example}`, recommended: DEFAULT_LIMITS[key] });

export const LIMIT_UI: Readonly<Record<LimitKey, LimitText>> = {
  steps: make(
    'steps',
    'За один запуск Магнус может несколько раз обратиться к модели и воспользоваться инструментами (например, прочитать файл, а потом ответить). Это предел таких действий.',
    'Пример: 20 — рекомендуемое, хватает почти на все задачи; 5 — только простые вопросы и одно-два действия.',
  ),
  tokens: make(
    'tokens',
    'Сколько всего текста можно отправить моделям и получить обратно за один запуск. Токен — кусочек слова. Это главный расход лимита и денег у облачных провайдеров; у локальной модели он бесплатный.',
    'Пример: 60 000 — рекомендуемое, это порядка полусотни страниц; 10 000 — хватит на короткий разговор.',
  ),
  totalMs: make(
    'totalMs',
    'Сколько времени дано на весь запуск целиком, со всеми обращениями к моделям и инструментам. Когда оно выйдет, запуск останавливается и в чате написано почему.',
    'Пример: 300 с (5 минут) — рекомендуемое; 60 с — если не хотите ждать долгих задач.',
  ),
  cloudFirstChunkMs: make(
    'cloudFirstChunkMs',
    'Сколько секунд ждать, пока облачная модель начнёт отвечать. Если она молчит дольше, это считается сбоем, и Магнус пробует следующую модель по вашему порядку.',
    'Пример: 15 с — рекомендуемое; 5 с — быстрее переключаться на другую модель, но при медленной связи будут лишние переключения.',
  ),
  cloudStepMs: make(
    'cloudStepMs',
    'Сколько секунд дано облачной модели на один ответ целиком, от вопроса до последнего слова. Длинные ответы идут дольше.',
    'Пример: 60 с — рекомендуемое; 20 с — длинные ответы могут обрываться.',
  ),
  localFirstChunkMs: make(
    'localFirstChunkMs',
    'Сколько секунд ждать, пока локальная модель начнёт отвечать. Времени дано больше, чем облаку: при первом запросе модель сначала загружается в память видеокарты.',
    'Пример: 60 с — рекомендуемое; 20 с — если модель уже загружена и вы хотите быстрее узнавать о сбое.',
  ),
  pages: make(
    'pages',
    'Сколько разных страниц из интернета агент может открыть за один ваш запрос. Нужно, чтобы поиск не превратился в бесконечное чтение сайтов и не съел лимит.',
    'Пример: 6 — рекомендуемое: поиск и два-три источника для сверки; 2 — только быстрая справка.',
  ),
  pageChars: make(
    'pageChars',
    'Сколько знаков одной страницы агент получает за один вызов «прочитать страницу». Остальное читается следующими вызовами по частям. Знаки считаются грубо: примерно три знака на токен.',
    'Пример: 9 000 знаков (около 3 000 токенов) — рекомендуемое; 3 000 — экономнее для моделей с малым окном.',
  ),
  localStepMs: make(
    'localStepMs',
    'Сколько секунд дано локальной модели на один ответ целиком. Она медленнее облачной, поэтому времени больше.',
    'Пример: 180 с (3 минуты) — рекомендуемое; 60 с — на слабом компьютере этого может не хватить.',
  ),
};

/** The block at the top of the section: 3 or 4 short lines. */
export const HOW_IT_WORKS: readonly string[] = [
  'Один запуск — это ваш запрос, на который Магнус отвечает: он может несколько раз обратиться к модели и воспользоваться инструментами.',
  'Лимиты — предохранитель. Как только любой из них исчерпан, запуск останавливается, а в чате написано почему.',
  'Значения можно только уменьшать: рекомендуемые значения — потолок, выше них приложение не позволяет.',
  'Изменения действуют со следующего запуска. Кнопка «Сбросить к рекомендуемому» возвращает всё как было.',
];

export interface ModelKind {
  title: string;
  points: readonly string[];
}

/** What "local" and "cloud" mean here. */
export const MODEL_KINDS: Readonly<Record<'local' | 'cloud', ModelKind>> = {
  local: {
    title: 'Локальная модель (Ollama)',
    points: ['Работает на этом компьютере, без интернета.', 'Это бесплатно и приватно: текст никуда не уходит.', 'Но работает медленнее облачной, особенно при первом запросе: модель сначала загружается в память.'],
  },
  cloud: {
    title: 'Облачная модель (Gemini, Groq и другие)',
    points: ['Работает у провайдера и отвечает быстрее и умнее локальной.', 'Текст запроса уходит провайдеру, поэтому приватные запросы туда не отправляются.', 'Каждый запрос тратит лимит провайдера или деньги.'],
  },
};

export interface LimitGroup {
  id: 'general' | 'cloud' | 'local' | 'web';
  title: string;
  lead: string;
  keys: readonly LimitKey[];
}

export const LIMIT_GROUPS: readonly LimitGroup[] = [
  { id: 'general', title: 'Общие границы запуска', lead: 'Предохранители на один запуск целиком: когда исчерпан любой, запуск останавливается.', keys: ['steps', 'tokens', 'totalMs'] },
  { id: 'cloud', title: MODEL_KINDS.cloud.title, lead: 'Сколько ждать облачную модель, прежде чем считать это сбоем.', keys: ['cloudFirstChunkMs', 'cloudStepMs'] },
  { id: 'local', title: MODEL_KINDS.local.title, lead: 'Сколько ждать локальную модель. Времени больше: она медленнее.', keys: ['localFirstChunkMs', 'localStepMs'] },
  { id: 'web', title: 'Интернет (браузер Магнуса)', lead: 'Сколько страниц агент может открыть за один ваш запрос и сколько текста одной страницы отдавать модели за один вызов. Остальное читается по частям.', keys: ['pages', 'pageChars'] },
];

/** A warning for a value above the recommended one (null: fine). Waiting times are only marked when they are more than twice the recommended. */
export function limitWarning(key: LimitKey, value: number): string | null {
  const rec = LIMIT_UI[key].recommended;
  if (value <= rec) return null;
  if (key === 'steps') return 'Больше рекомендуемого: агент может дольше ходить по кругу, а облачный провайдер списывает расход за каждое обращение (лимит или деньги).';
  if (key === 'tokens') return 'Больше рекомендуемого: расход лимита и денег у облачных провайдеров растёт вместе с этим числом.';
  if (key === 'totalMs') return 'Больше рекомендуемого: запуск может идти очень долго и всё это время тратить лимит. Остановить можно кнопкой «Остановить всё».';
  if (value > rec * 2) return 'Придётся долго ждать, прежде чем Магнус переключится на другую модель или сообщит о сбое.';
  return null;
}

/** 15 000 ms -> "15 с", 300 000 -> "5 мин", 20 -> "20". */
export function shownValue(key: LimitKey, value: number): string {
  if (!isTimeLimit(key)) return String(value);
  const s = value / 1000;
  return s >= 120 && s % 60 === 0 ? `${s / 60} мин` : `${s} с`;
}
