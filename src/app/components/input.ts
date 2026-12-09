import { useState } from 'react';
import { useInput } from 'ink';
import { matchesWords } from '@/app/actions.js';
import type { Option } from '@/ui/ask.js';

type TextInputOptions = { active?: boolean; onSubmit?: (value: string) => void; onCancel?: () => void };

export function useTextInput(initial: string, { active = true, onSubmit, onCancel }: TextInputOptions = {}) {
  const [value, setValue] = useState(initial);
  useInput(
    (input, key) => {
      if (key.escape || (key.ctrl && input === 'c')) return onCancel?.();
      if (key.return) return onSubmit?.(value);
      if (key.backspace || key.delete) return setValue((current) => current.slice(0, -1));
      if (key.ctrl && input === 'u') return setValue('');
      if (key.ctrl || key.meta || key.tab || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
      if (input) setValue((current) => current + input.replace(/[\r\n]/g, ''));
    },
    { isActive: active },
  );
  return value;
}

export const matchOptions = <T>(options: Option<T>[], query: string) =>
  options
    .map((option, index) => ({ option, index }))
    .filter(({ option }) => matchesWords(`${option.label} ${option.hint ?? ''}`, query));
