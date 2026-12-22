import { describe, expect, it } from 'vitest';
import { parseMessengerRequest } from '../src/app/shared/messenger-request.js';

describe('parseMessengerRequest: a plain request to write to a contact', () => {
  it('the request of the owner: AyuGram, the beloved, what to say', () => {
    expect(parseMessengerRequest('открой аурограм разверни и напиши любимой что я её люблю')).toEqual({ chat: 'любим', text: 'я её люблю' });
    expect(parseMessengerRequest('открой аурограм разверни и напиши любимой что я ее люблю')).toEqual({ chat: 'любим', text: 'я ее люблю' });
  });

  it('a relation without a messenger, a name with a messenger, a @username', () => {
    expect(parseMessengerRequest('напиши маме что буду в семь')).toEqual({ chat: 'мам', text: 'буду в семь' });
    expect(parseMessengerRequest('напиши в аурограм Алине привет')).toEqual({ chat: 'алин', text: 'привет' });
    expect(parseMessengerRequest('напиши в телеграм @alina_love привет, как дела')).toEqual({ chat: '@alina_love', text: 'привет, как дела' });
    expect(parseMessengerRequest('отправь любимая в чат: я тебя люблю')).toEqual({ chat: 'любим', text: 'я тебя люблю' });
    expect(parseMessengerRequest('напиши в чат любимая я тебя люблю')).toEqual({ chat: 'любим', text: 'я тебя люблю' });
  });

  it('a colon, quotes and the word "сообщение" are cut off', () => {
    expect(parseMessengerRequest('отправь маме сообщение: буду поздно')).toEqual({ chat: 'мам', text: 'буду поздно' });
    expect(parseMessengerRequest('напиши маме «буду поздно»')).toEqual({ chat: 'мам', text: 'буду поздно' });
  });

  it('writing tasks for the model are not requests to a contact', () => {
    for (const t of ['напиши стих про осень', 'напиши функцию на python', 'напиши мне письмо начальнику', 'напиши код для бота', 'напиши привет', 'открой аурограм', 'отправь']) expect(parseMessengerRequest(t), t).toBeUndefined();
  });

  it('a contact that is neither a relation nor tied to a messenger is left to the model', () => {
    expect(parseMessengerRequest('напиши Васе что я опоздаю')).toBeUndefined();
    expect(parseMessengerRequest('напиши в аурограм Васе что я опоздаю')).toEqual({ chat: 'вас', text: 'я опоздаю' });
  });
});
