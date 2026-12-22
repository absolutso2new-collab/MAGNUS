/**
 * What the owner is told about the limits of the free tiers next to the model choice. Numbers are copied from the official pages
 * (read 2026-11-02) and are labelled as such; where a page gives no numbers, the text says so and points to the console.
 */
export interface ModelLimitNote {
  title: string;
  text: string;
  source: string;
}

export const MODEL_LIMIT_NOTES: Readonly<Record<'gemini' | 'groq', ModelLimitNote>> = {
  groq: {
    title: 'Лимиты Groq',
    text: 'Для openai/gpt-oss-120b и openai/gpt-oss-20b страница лимитов называет: 30 запросов в минуту, 1 000 в день, 8 000 токенов в минуту, 200 000 токенов в день. Страница пишет, что это базовые лимиты тарифа Developer, и не подписывает их как бесплатные. Для других моделей чисел на той странице нет. Точные лимиты вашей организации смотрите в консоли Groq (Settings → Limits). Упёрлись в лимит: Магнус скажет это простыми словами и перейдёт к следующей модели по порядку.',
    source: 'console.groq.com/docs/rate-limits',
  },
  gemini: {
    title: 'Лимиты Gemini',
    text: 'Страница лимитов Gemini не даёт чисел для бесплатного тарифа: они зависят от модели и показаны в Google AI Studio (aistudio.google.com/rate-limit). У предварительных (preview) моделей лимиты строже. Упёрлись в лимит: Магнус скажет это простыми словами и перейдёт к следующей модели по порядку. Вживую проверялось только имя gemini-flash-lite-latest; остальные имена взяты со страницы моделей и не пробовались.',
    source: 'ai.google.dev/gemini-api/docs/rate-limits',
  },
};
