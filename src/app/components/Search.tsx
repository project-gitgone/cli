import { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { matchActions, type AppAction } from '@/app/actions.js';
import { useTextInput } from '@/app/components/input.js';

type Props = { actions: AppAction[]; height: number; onPick: (action: AppAction) => void; onClose: () => void };

export function Search({ actions, height, onPick, onClose }: Props) {
  const [cursor, setCursor] = useState(0);
  const query = useTextInput('', { onCancel: onClose });
  const visible = matchActions(actions, query);
  const size = Math.max(3, height - 6);
  useEffect(() => setCursor(0), [query]);
  useInput((_input, key) => {
    if (key.upArrow) setCursor((value) => Math.max(0, value - 1));
    if (key.downArrow) setCursor((value) => Math.min(visible.length - 1, value + 1));
    if (key.return && visible[cursor]) onPick(visible[cursor]);
  });
  const start = Math.max(0, Math.min(cursor - Math.floor(size / 2), visible.length - size));
  const width = Math.max(...actions.map((action) => action.line.length)) + 2;
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="green" paddingX={1} flexGrow={1}>
      <Text>
        <Text color="green">{'/ '}</Text>
        {query || <Text dimColor>Search every action of GitGone</Text>}
        <Text inverse> </Text>
      </Text>
      <Box flexDirection="column" marginTop={1}>
        {visible.slice(start, start + size).map((action, offset) => {
          const selected = start + offset === cursor;
          return (
            <Text key={action.line} color={selected ? 'green' : undefined} wrap="truncate-end">
              {selected ? '› ' : '  '}
              {action.description}
              <Text dimColor>{`  ${action.line.padEnd(width)}`}</Text>
            </Text>
          );
        })}
        {visible.length === 0 ? <Text dimColor>No action matches.</Text> : null}
      </Box>
    </Box>
  );
}
