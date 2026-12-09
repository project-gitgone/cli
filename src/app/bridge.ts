import { CancelledError, resetAsker, setAsker, type Asker, type Option, type Validate } from '@/ui/ask.js';
import { getOutput, setOutput } from '@/ui/output.js';
import { setSpinnerFactory, type Spinner } from '@/ui/spinner.js';
import { colors, symbols } from '@/ui/theme.js';

type Settle<T> = { id: number; resolve: (value: T) => void; reject: (error: Error) => void };

export type Question =
  | ({ kind: 'text'; message: string; initial?: string; placeholder?: string; validate?: Validate } & Settle<string>)
  | ({ kind: 'password'; message: string; validate?: Validate } & Settle<string>)
  | ({ kind: 'confirm'; message: string; initial?: boolean } & Settle<boolean>)
  | ({ kind: 'select'; message: string; options: Option<unknown>[]; initial?: unknown } & Settle<unknown>)
  | ({ kind: 'search'; message: string; options: Option<unknown>[]; placeholder?: string } & Settle<unknown>)
  | ({ kind: 'multiselect'; message: string; options: Option<unknown>[]; required?: boolean } & Settle<unknown[]>);

type QuestionInput = Question extends infer Q ? (Q extends Question ? Omit<Q, 'id' | 'resolve' | 'reject'> : never) : never;

export type AppState = { question: Question | null; activity: string[]; busy: string | null };

const MAX_ACTIVITY = 200;

let state: AppState = { question: null, activity: [], busy: null };
const listeners = new Set<() => void>();

const update = (changes: Partial<AppState>) => {
  state = { ...state, ...changes };
  for (const listener of listeners) listener();
};

export const appStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getState: () => state,
  clearActivity: () => update({ activity: [] }),
  log(text: string) {
    const lines = text.replace(/\n$/, '').split('\n');
    update({ activity: [...state.activity, ...lines].slice(-MAX_ACTIVITY) });
  },
};

let questionId = 0;

const askQuestion = <T>(question: QuestionInput) =>
  new Promise<T>((resolve, reject) => {
    const settle = (finish: () => void) => {
      update({ question: null });
      finish();
    };
    update({
      question: {
        ...question,
        id: ++questionId,
        resolve: (value: unknown) => settle(() => resolve(value as T)),
        reject: (error: Error) => settle(() => reject(error)),
      } as Question,
    });
  });

export const cancelQuestion = () => state.question?.reject(new CancelledError());

export const inkAsker: Asker = {
  text: (options) => askQuestion({ kind: 'text', ...options }),
  password: (options) => askQuestion({ kind: 'password', ...options }),
  confirm: (options) => askQuestion({ kind: 'confirm', message: options.message, initial: options.initial }),
  select: (options) => askQuestion({ kind: 'select', ...options }),
  search: (options) => askQuestion({ kind: 'search', ...options }),
  multiselect: (options) => askQuestion({ kind: 'multiselect', ...options }),
};

const appSpinner = (initial: string): Spinner => {
  let label = initial;
  let active = true;
  update({ busy: label });
  const end = (symbol: string, text?: string) => {
    if (!active) return;
    active = false;
    update({ busy: null });
    if (symbol) appStore.log(`${symbol} ${text ?? label}`);
  };
  return {
    update: (next) => {
      label = next;
      update({ busy: next });
    },
    succeed: (text) => end(colors.brand(symbols.success), text),
    fail: (text) => end(colors.danger(symbols.error), text),
    warn: (text) => end(colors.warning(symbols.warning), text),
    stop: () => end(''),
    get active() {
      return active;
    },
  };
};

let queue: Promise<unknown> = Promise.resolve();

export function withAppIO<T>(task: () => Promise<T>, { quiet = false } = {}): Promise<T> {
  const run = async () => {
    const previousOutput = getOutput();
    setAsker(inkAsker);
    setOutput(quiet ? () => {} : (text) => appStore.log(text));
    setSpinnerFactory(appSpinner);
    try {
      return await task();
    } finally {
      setSpinnerFactory(null);
      setOutput(previousOutput);
      resetAsker();
      update({ busy: null, question: null });
    }
  };
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}
