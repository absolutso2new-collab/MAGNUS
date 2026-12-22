import { useCallback, useEffect, useRef, useState } from 'react';
import { applyToolEvent, type StepView } from '../shared/steps.js';
import type { StepComment } from './components/StepsFeed.js';
import type { AppState, ChatEvent, ChatMessage, MagnusBridge } from '../shared/chat.js';
import { errorText } from './texts.js';
import { toPayload } from './attach-files.js';

export interface Usage {
  runId: string;
  steps: number;
  tokens: number;
  elapsedMs: number;
}

export interface Streaming {
  runId: string;
  text: string;
}

const byId = (list: ChatMessage[], m: ChatMessage) => (list.some((x) => x.id === m.id) ? list : [...list, m]);

export function useChat(bridge: MagnusBridge) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState<Streaming | null>(null);
  const [state, setState] = useState<AppState>({ phase: 'idle', private: false });
  const [tool, setTool] = useState<string | null>(null);
  const [steps, setSteps] = useState<StepView[]>([]);
  /** Counts the "Новый диалог" resets: things tied to the dialog (the choice of models) read themselves again. */
  const [epoch, setEpoch] = useState(0);
  const [comments, setComments] = useState<StepComment[]>([]);
  const runText = useRef({ text: '', mark: 0, steps: 0 });
  const [usage, setUsage] = useState<Usage | null>(null);
  const [context, setContext] = useState<{ used: number; window: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // null until the stored state is loaded: nothing can be sent before that
  const [privateMode, setPrivateModeState] = useState<boolean | null>(null);

  useEffect(() => {
    let alive = true;
    const onEvent = (e: ChatEvent) => {
      if (!alive) return;
      switch (e.type) {
        case 'user-message':
        case 'notice':
          setMessages((list) => byId(list, e.message));
          break;
        case 'delta':
          runText.current.text += e.text;
          setStreaming((s) => (s && s.runId === e.runId ? { ...s, text: s.text + e.text } : { runId: e.runId, text: e.text }));
          break;
        case 'tool': {
          setTool(e.state === 'call' ? e.tool : null);
          if (e.state === 'call') {
            // a short remark of the model before a step belongs to the feed (long text is the answer itself)
            const said = runText.current.text.slice(runText.current.mark).trim();
            runText.current.mark = runText.current.text.length;
            if (said !== '' && said.length <= 300) setComments((c) => [...c, { at: runText.current.steps, text: said }].slice(-50));
            runText.current.steps += 1;
          }
          const ev = { tool: e.tool, state: e.state, ...(e.toolCallId ? { toolCallId: e.toolCallId } : {}), ...(e.argsSummary ? { argsSummary: e.argsSummary } : {}), ...(e.preview ? { preview: e.preview } : {}) };
          setSteps((list) => applyToolEvent(list, ev, Date.now()));
          break;
        }
        case 'context-clear':
          setContext(null);
          break;
        case 'context':
          setContext({ used: e.used, window: e.window });
          break;
        case 'usage':
          setUsage({ runId: e.runId, steps: e.steps, tokens: e.tokens, elapsedMs: e.elapsedMs });
          break;
        case 'dialog-reset':
          // a new dialog: the window shows an empty chat (nothing was deleted in the database)
          setMessages([]);
          setEpoch((n) => n + 1);
          setStreaming(null);
          setUsage(null);
          setContext(null);
          setTool(null);
          setSteps([]);
          setComments([]);
          runText.current = { text: '', mark: 0, steps: 0 };
          setError(null);
          break;
        case 'done':
          setUsage((u) => (u && u.runId === e.runId ? null : u));
          setMessages((list) => byId(list, e.message));
          setStreaming((s) => (s && s.runId === e.runId ? null : s));
          setTool(null);
          setSteps([]);
          setComments([]);
          runText.current = { text: '', mark: 0, steps: 0 };
          break;
      }
    };
    const offChat = bridge.onChatEvent(onEvent);
    const offState = bridge.onState((s) => alive && setState(s));
    void bridge.getPrivateMode().then((r) => {
      // a stored value, or ON if it cannot be read (the safe side)
      if (alive) setPrivateModeState(r.ok ? r.data.value : true);
    });
    void bridge.getState().then((r) => alive && r.ok && setState(r.data));
    void bridge.loadHistory({ limit: 50 }).then((r) => {
      if (!alive || !r.ok) return;
      // history may arrive after the first live events: merge, keep the order by id
      setMessages((live) => [...r.data.messages, ...live.filter((m) => !r.data.messages.some((x) => x.id === m.id))].sort((a, b) => a.id - b.id));
    });
    return () => {
      alive = false;
      offChat();
      offState();
    };
  }, [bridge]);

  const send = useCallback(
    async (text: string, isPrivate: boolean, files: readonly File[] = [], options: { full?: boolean } = {}): Promise<boolean> => {
      setError(null);
      let attachments: Awaited<ReturnType<typeof toPayload>> = [];
      try {
        attachments = await toPayload(files);
      } catch {
        setError('Не удалось прочитать файл. Попробуйте приложить его ещё раз.');
        return false;
      }
      const r = await bridge.sendMessage({ text, private: isPrivate, ...(attachments.length > 0 ? { attachments } : {}), ...(options.full === true ? { full: true } : {}) });
      if (!r.ok) {
        setError(errorText(r.error));
        return false;
      }
      return true;
    },
    [bridge],
  );

  const setPrivateMode = useCallback(
    async (value: boolean) => {
      const before = privateMode;
      setError(null);
      setPrivateModeState(value);
      const r = await bridge.setPrivateMode(value);
      if (!r.ok) {
        setPrivateModeState(before ?? true); // not saved: go back to what is stored
        setError(errorText(r.error));
      }
    },
    [bridge, privateMode],
  );

  const newDialog = useCallback(async () => {
    setError(null);
    const r = await bridge.newDialog();
    if (!r.ok) setError(errorText(r.error));
  }, [bridge]);

  const stop = useCallback(async () => {
    const r = await bridge.stop();
    if (!r.ok) setError(errorText(r.error));
  }, [bridge]);

  return { messages, streaming, state, tool, steps, comments, epoch, usage, context, error, privateMode, setPrivateMode, send, stop, newDialog };
}
