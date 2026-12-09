import { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { Question } from '@/app/bridge.js';
import { cancelQuestion } from '@/app/bridge.js';
import { matchOptions, useTextInput } from '@/app/components/input.js';

const Frame = ({ title, children, footer }: { title: string; children: React.ReactNode; footer: string }) => (
  <Box flexDirection="column" borderStyle="round" borderColor="green" paddingX={1}>
    <Text bold>{title}</Text>
    <Box flexDirection="column" marginY={1}>
      {children}
    </Box>
    <Text dimColor>{footer}</Text>
  </Box>
);

function TextQuestion({ question }: { question: Extract<Question, { kind: 'text' | 'password' }> }) {
  const [error, setError] = useState<string | null>(null);
  const initial = question.kind === 'text' ? (question.initial ?? '') : '';
  const value = useTextInput(initial, {
    onSubmit: (text) => {
      const problem = question.validate?.(text);
      if (problem) return setError(problem);
      question.resolve(text);
    },
    onCancel: cancelQuestion,
  });
  const shown = question.kind === 'password' ? '•'.repeat(value.length) : value;
  const placeholder = question.kind === 'text' && !value ? question.placeholder : undefined;
  return (
    <Frame title={question.message} footer="Enter: confirm   Esc: cancel">
      <Text>
        <Text color="green">{'› '}</Text>
        {placeholder ? <Text dimColor>{placeholder}</Text> : shown}
        <Text inverse> </Text>
      </Text>
      {error ? <Text color="red">{error}</Text> : null}
    </Frame>
  );
}

function ConfirmQuestion({ question }: { question: Extract<Question, { kind: 'confirm' }> }) {
  const [yes, setYes] = useState(question.initial ?? true);
  useInput((input, key) => {
    if (key.escape || (key.ctrl && input === 'c')) return cancelQuestion();
    if (key.leftArrow || key.rightArrow || key.tab) setYes((current) => !current);
    if (input === 'y') question.resolve(true);
    if (input === 'n') question.resolve(false);
    if (key.return) question.resolve(yes);
  });
  return (
    <Frame title={question.message} footer="Left/Right: choose   Enter: confirm   Esc: cancel">
      <Box gap={2}>
        <Text inverse={yes} color={yes ? 'green' : undefined}>{' Yes '}</Text>
        <Text inverse={!yes} color={!yes ? 'green' : undefined}>{' No '}</Text>
      </Box>
    </Frame>
  );
}

function ChoiceQuestion({ question }: { question: Extract<Question, { kind: 'select' | 'search' | 'multiselect' }> }) {
  const filterable = question.kind === 'search';
  const [cursor, setCursor] = useState(() =>
    question.kind === 'select' ? Math.max(0, question.options.findIndex((option) => option.value === question.initial)) : 0,
  );
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const query = useTextInput('', { active: filterable });
  const visible = filterable ? matchOptions(question.options, query) : question.options.map((option, index) => ({ option, index }));
  useEffect(() => {
    if (filterable) setCursor(0);
  }, [filterable, query]);
  const current = visible[Math.min(cursor, visible.length - 1)];
  useInput((input, key) => {
    if (key.escape || (key.ctrl && input === 'c')) return cancelQuestion();
    if (key.upArrow) setCursor((value) => Math.max(0, value - 1));
    if (key.downArrow) setCursor((value) => Math.min(visible.length - 1, value + 1));
    if (question.kind === 'multiselect' && input === ' ' && current) {
      setPicked((set) => {
        const next = new Set(set);
        if (next.has(current.index)) next.delete(current.index);
        else next.add(current.index);
        return next;
      });
    }
    if (!key.return) return;
    if (question.kind === 'multiselect') {
      if (question.required && picked.size === 0) return;
      question.resolve([...picked].sort((a, b) => a - b).map((index) => question.options[index].value));
    } else if (current) {
      question.resolve(current.option.value);
    }
  });
  const footer =
    question.kind === 'multiselect'
      ? 'Up/Down: move   Space: pick   Enter: confirm   Esc: cancel'
      : `${filterable ? 'Type to filter   ' : ''}Up/Down: move   Enter: choose   Esc: cancel`;
  const start = Math.max(0, Math.min(cursor - 4, visible.length - 10));
  return (
    <Frame title={question.message} footer={footer}>
      {filterable ? (
        <Text>
          <Text color="green">{'/ '}</Text>
          {query}
          <Text inverse> </Text>
        </Text>
      ) : null}
      {visible.slice(start, start + 10).map(({ option, index }, offset) => {
        const selected = start + offset === cursor;
        const mark = question.kind === 'multiselect' ? (picked.has(index) ? '[x] ' : '[ ] ') : '';
        return (
          <Text key={index} color={selected ? 'green' : undefined}>
            {selected ? '› ' : '  '}
            {mark}
            {option.label}
            {option.hint ? <Text dimColor>{`  ${option.hint}`}</Text> : null}
          </Text>
        );
      })}
      {visible.length === 0 ? <Text dimColor>No match.</Text> : null}
    </Frame>
  );
}

export function Dialog({ question }: { question: Question }) {
  if (question.kind === 'text' || question.kind === 'password') return <TextQuestion key={question.id} question={question} />;
  if (question.kind === 'confirm') return <ConfirmQuestion key={question.id} question={question} />;
  return <ChoiceQuestion key={question.id} question={question} />;
}
