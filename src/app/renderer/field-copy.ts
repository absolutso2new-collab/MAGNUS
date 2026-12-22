/** Wording of the form fields: what is wrong in plain words and how to fix it. The value itself is never part of a message. */

const SPACES = /[\s\p{Z}\p{Cc}\p{Cf}]/u;

/** A key typed in a field: checked on leaving the field. An empty field is not an error until the owner presses the button. */
export function keyFormatProblem(value: string): string | undefined {
  if (value === '') return undefined;
  if (SPACES.test(value)) return 'В ключе есть пробел или перенос строки. Скопируйте ключ заново, без лишнего в начале и в конце.';
  if (value.length < 8) return 'Ключ слишком короткий. Скопируйте его целиком из кабинета сервиса.';
  return undefined;
}

export const KEY_EMPTY = 'Вставьте ключ: без него нечего сохранять.';

/** The messages of main's own rules (shared/connections.ts) with the way to fix them added. */
export function withFix(message: string): string {
  if (message === 'Значение пустое') return KEY_EMPTY;
  if (message === 'Слишком короткий ключ') return 'Ключ слишком короткий. Скопируйте его целиком из кабинета сервиса.';
  if (message.startsWith('В значении не должно быть пробелов')) return 'В значении есть пробел или перенос строки. Скопируйте его заново, без лишнего в начале и в конце.';
  if (message.startsWith('Неверный адрес прокси')) return 'Адрес прокси не распознан. Запишите его так: протокол://хост:порт или протокол://логин:пароль@хост:порт.';
  if (message.startsWith('Слишком длинное значение')) return `${message}. Скопируйте только сам ключ.`;
  return message;
}
