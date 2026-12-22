export type SettingsTabId = 'voice' | 'security' | 'models' | 'look' | 'limits';

export interface SettingsEntry {
  tab: SettingsTabId;
  title: string;
  words: string;
}

export const SETTINGS_INDEX: readonly SettingsEntry[] = [
  { tab: 'voice', title: 'Голосовое управление', words: 'голос микрофон разрешить включить выключить' },
  { tab: 'voice', title: 'Слушать меня (микрофон)', words: 'микрофон слушать запись звук' },
  { tab: 'voice', title: 'Озвучивать ответы', words: 'колонки озвучка читать вслух звук тихо' },
  { tab: 'voice', title: 'Режим наушников', words: 'наушники перебивать стоп' },
  { tab: 'voice', title: 'Чувствительность микрофона', words: 'чувствительность шум громкость тихо' },
  { tab: 'voice', title: 'Сменить голос', words: 'голос озвучка тембр сервис gemini openai elevenlabs yandex windows' },
  { tab: 'voice', title: 'Свой ключ для голоса', words: 'ключ api голос openai elevenlabs yandex' },
  { tab: 'voice', title: 'Звук подтверждения', words: 'сигнал тон команда принята' },
  { tab: 'voice', title: 'Запасной голос и повтор', words: 'запасной windows облако отказало повторить' },
  { tab: 'voice', title: 'Отладка голоса', words: 'отладка анализ wav шум щелчок' },
  { tab: 'security', title: 'Права агента: чтение, запись, облако', words: 'права читать записывать облако разрешения' },
  { tab: 'security', title: 'Приватно', words: 'приватный режим локальная модель ollama не отправлять' },
  { tab: 'security', title: 'Доступ к файлам (уровни 1, 2, 3)', words: 'доступ папки диск уровень файлы окно доступа' },
  { tab: 'models', title: 'Порядок моделей', words: 'модель провайдер ключ groq gemini deepseek openrouter ollama выбрать' },
  { tab: 'look', title: 'Размер текста', words: 'шрифт крупнее текст размер масштаб' },
  { tab: 'look', title: 'Меньше анимации', words: 'анимация движение мигание' },
  { tab: 'look', title: 'Запускать вместе с Windows', words: 'автозапуск старт windows' },
  { tab: 'limits', title: 'Лимиты запуска', words: 'шаги токены время предел стоп расход' },
];

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е');

export function searchSettings(query: string): readonly SettingsEntry[] {
  const words = norm(query).split(/\s+/).filter((w) => w.length > 0);
  if (words.length === 0) return [];
  return SETTINGS_INDEX.filter((e) => {
    const hay = norm(`${e.title} ${e.words}`);
    return words.every((w) => hay.includes(w));
  });
}
