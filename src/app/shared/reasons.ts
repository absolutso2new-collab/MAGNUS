/**
 * Why a model was skipped, in words for the owner. Plain data: main (the chat notice) and the window use the same texts.
 * Keys are the error kinds of the router; "http_503" is the fallback for an answer with a status and no kind.
 */
const REASON_LABEL: Record<string, string> = {
  location: 'регион не поддерживается',
  forbidden: 'доступ запрещён',
  auth: 'ключ не принят',
  payment: 'нет средств или исчерпан лимит ключа (402)',
  rate_limit: 'лимит запросов',
  server_error: 'сбой сервера',
  timeout: 'таймаут',
  network: 'сеть недоступна',
  bad_request: 'запрос отклонён',
};

export function reasonText(reason: string): string {
  const known = REASON_LABEL[reason];
  if (known !== undefined) return known;
  const http = /^http_(\d{3})$/.exec(reason);
  return http ? `ответ ${http[1]}` : reason;
}
