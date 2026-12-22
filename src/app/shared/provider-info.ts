/**
 * What the owner reads before agreeing to send data to a provider. The texts follow the policies of the providers as they
 * were read on the date below; they are not legal advice. Where a policy says nothing, the text says so and assumes the worse case.
 */
export interface ProviderInfo {
  id: 'deepseek' | 'openrouter';
  title: string;
  /** Where the data goes and what may happen to it. */
  dataNote: string;
  /** The date the policies were read. */
  checked: string;
}

export const PROVIDER_INFO: readonly ProviderInfo[] = [
  {
    id: 'deepseek',
    title: 'DeepSeek',
    dataNote:
      'Запросы уходят на серверы DeepSeek. По их политике приватности (редакция от 10.02.2026) данные хранятся и обрабатываются в Китае и могут использоваться для обучения моделей. Для самого API отдельных условий хранения и обучения я не нашёл: считайте, что так же. Не отправляйте личное. Приватные запросы сюда не уходят.',
    checked: '2026-10-28',
  },
  {
    id: 'openrouter',
    title: 'OpenRouter',
    dataNote:
      'Запросы уходят на OpenRouter, а он пересылает их провайдеру выбранной модели. OpenRouter сам на ваших данных не обучает (политика от 31.08.2026), но часть провайдеров моделей может хранить данные и обучаться; обработка возможна в США и других странах вне ЕЭЗ. Срок хранения текста запросов в политике не указан. В каждом запросе мы просим провайдеров, которые не собирают данные (data_collection: deny). Приватные запросы сюда не уходят.',
    checked: '2026-10-28',
  },
];
