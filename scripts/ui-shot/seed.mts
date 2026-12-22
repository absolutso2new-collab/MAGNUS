// Test data for the screenshots: a short made-up conversation in a TEMPORARY database. Never the owner's history.
import { openHistoryStore } from '../../src/app/main/history-store.ts';
import { openMemoryStore } from '../../src/app/main/memory-store.ts';

const url = `file:${process.argv[2]!.split(String.fromCharCode(92)).join('/')}`;
let t = Date.now() - 25 * 60_000;
const store = await openHistoryStore({ url, secrets: () => [], now: () => (t += 60_000) });

const answer = (text: string, extra: Record<string, unknown> = {}) =>
  store.add({ role: 'assistant', text, private: false, status: 'ok', provider: 'ollama', model: 'test-model', tools: [], ...extra } as never);

await store.add({ role: 'user', text: 'Покажи, какие файлы есть в sandbox. (тестовые данные)', private: false, status: 'ok' });
await answer('В sandbox пока пусто: ни файлов, ни папок. Могу создать файл, если включена «Запись»: каждую запись вы подтвердите в отдельном окне.', { tools: [{ tool: 'list_dir', status: 'ok' }] });
await store.add({ role: 'user', text: 'Ок.', private: false, status: 'ok' });
await answer('Хорошо. Скажите, что сделать дальше.');
await store.add({ role: 'user', text: 'Напиши короткую функцию на TypeScript, которая складывает два числа.', private: true, status: 'ok' });
await store.add({
  role: 'assistant',
  text: 'Вот функция:\n\n```ts\nexport const add = (a: number, b: number): number => a + b;\n\n// пример\nconsole.log(add(2, 3)); // 5\n```\n\nОна не обращается к файлам и сети. Что важно:\n\n- типы заданы явно, поэтому `add("2", 3)` не скомпилируется;\n- функция чистая: результат зависит только от аргументов;\n- для больших чисел используйте `bigint`.\n\n1. Сохраните код в файл.\n2. Запустите проверку типов.\n3. Добавьте тест.',
  private: true,
  status: 'ok',
  provider: 'ollama',
  model: 'test-model',
  tools: [],
  fallbacks: [{ provider: 'gemini', reason: 'timeout' }],
});
await store.add({ role: 'user', text: 'Создай файл заметки.txt с текстом «привет».', private: false, status: 'ok' });
await answer('Запись не выполнена: «Запись» выключена. Включите её под полем ввода, и я попрошу подтверждение.', { tools: [{ tool: 'write_file', status: 'not_run' }] });
await store.add({
  role: 'user',
  text: 'Объясни простыми словами, чем отличается локальная модель от облачной, и когда лучше выбирать каждую. Мне важно понять, что уходит наружу, а что остаётся на компьютере, и как это связано с режимом «Приватно».',
  private: false,
  status: 'ok',
});
await answer(
  'Коротко: **локальная** модель работает на вашем компьютере, **облачная** — на серверах провайдера.\n\n### Что уходит наружу\n\nВ облако уходит текст запроса и нужный контекст. В режиме «Приватно» запрос обрабатывает только локальная модель, наружу не уходит ничего.\n\n| Модель | Скорость | Приватность |\n| --- | --- | --- |\n| Локальная | зависит от железа | полная |\n| Облачная | высокая | запрос уходит провайдеру |\n\nВыбирайте локальную для личных данных, облачную — для сложных задач, где нужна сила большой модели.',
  { tools: [{ tool: 'read_file', status: 'ok' }] },
);
await store.add({ role: 'user', text: 'Спасибо!', private: false, status: 'ok' });
await answer('Пожалуйста.');
await store.close();

// two made-up notes for the memory screen
const memory = await openMemoryStore({ url, secrets: () => [] });
await memory.add({ text: 'Отвечай коротко и по-русски. (тестовая заметка)', source: 'manual', cloudOk: true });
await memory.add({ text: 'Мой рабочий проект лежит в sandbox/notes. (тестовая заметка)', source: 'message' });
await memory.close();
