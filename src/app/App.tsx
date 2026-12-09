import { spawnSync } from 'node:child_process';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Box, Text, useApp, useInput, useWindowSize } from 'ink';
import type { GitgoneCommand } from '@/cli/command.js';
import { renderError } from '@/cli/errors.js';
import { findAction, listActions, runAction, type AppAction } from '@/app/actions.js';
import { appStore, inkAsker, withAppIO } from '@/app/bridge.js';
import { Dialog } from '@/app/components/Dialog.js';
import { Search } from '@/app/components/Search.js';
import { SECTIONS, type Button, type SectionData } from '@/app/sections.js';
import { getConfig, getLocalConfig, getServerUrl } from '@/lib/config.js';
import { CancelledError } from '@/ui/ask.js';

export const MIN_COLUMNS = 80;
export const MIN_ROWS = 24;

const NAV_WIDTH = 16;
const ACTIVITY_ROWS = 7;

type Focus = 'nav' | 'main';

const WAIT_FOR_ENTER = "process.stdout.write('\\nPress Enter to go back to GitGone.');process.stdin.once('data',()=>process.exit(0));";

const runInTerminal = (action: AppAction, args: string[]) => {
  spawnSync(process.execPath, [...process.execArgv, process.argv[1], ...action.path, ...args], { stdio: 'inherit' });
  spawnSync(process.execPath, ['-e', WAIT_FOR_ENTER], { stdio: 'inherit' });
};

async function missingArguments(action: AppAction, args: string[]) {
  if (action.path[0] === 'run' && args.length === 0) {
    const line = await inkAsker.text({ message: 'Command to run', placeholder: 'npm start' });
    return ['--', ...line.split(' ').filter(Boolean)];
  }
  if (args.length > 0) return args;
  const asked: string[] = [];
  for (const [name, definition] of Object.entries(action.command.args ?? {}) as [string, { type?: string; required?: boolean; description?: string }][]) {
    if (definition.type !== 'positional' || !definition.required) continue;
    asked.push(await inkAsker.text({ message: definition.description ?? name, validate: (value) => (value.trim() ? undefined : 'Required') }));
  }
  return asked;
}

function Header() {
  const local = getLocalConfig();
  const host = getServerUrl().replace(/^https?:\/\//, '');
  return (
    <Box borderStyle="round" borderColor="green" paddingX={1} justifyContent="space-between">
      <Text>
        <Text bold color="green">
          GitGone
        </Text>
        {local?.projectName ? <Text>{`  ${local.projectName}`}</Text> : null}
        {local?.environment ? <Text color="cyan">{`  ${local.environment}`}</Text> : null}
      </Text>
      <Text dimColor>{`${getConfig().userEmail ?? 'not logged in'}  ${host}`}</Text>
    </Box>
  );
}

function Nav({ index, focused }: { index: number; focused: boolean }) {
  return (
    <Box flexDirection="column" width={NAV_WIDTH} flexShrink={0} paddingX={1} borderStyle="single" borderColor={focused ? 'green' : 'gray'}>
      {SECTIONS.map((section, position) => (
        <Text key={section.id} bold={position === index} color={position === index ? 'green' : undefined}>
          {position === index ? '› ' : '  '}
          {section.title}
        </Text>
      ))}
    </Box>
  );
}

function SectionView({ data, row, button, focused, height }: { data: SectionData | null; row: number; button: number; focused: boolean; height: number }) {
  if (!data) return <Text dimColor>Loading…</Text>;
  const buttons = [...(data.rows[row]?.buttons ?? []), ...data.buttons];
  const size = Math.max(1, height - data.lines.length - 4);
  const start = Math.max(0, Math.min(row - Math.floor(size / 2), data.rows.length - size));
  return (
    <Box flexDirection="column">
      {data.lines.map((line, index) => (
        <Text key={index}>{line}</Text>
      ))}
      <Box flexDirection="column" marginY={1}>
        {data.rows.slice(start, start + size).map((item, offset) => {
          const selected = start + offset === row;
          return (
            <Text key={item.key} wrap="truncate-end" color={selected && focused ? 'green' : undefined}>
              {selected ? '› ' : '  '}
              {item.text}
            </Text>
          );
        })}
        {data.rows.length === 0 && data.empty ? <Text dimColor>{data.empty}</Text> : null}
      </Box>
      <Box flexWrap="wrap" columnGap={1}>
        {buttons.map((item, index) => (
          <Text key={`${item.label}:${index}`} inverse={focused && index === button} color="green">
            {`[ ${item.label} ]`}
          </Text>
        ))}
      </Box>
    </Box>
  );
}

function Activity({ lines, busy }: { lines: string[]; busy: string | null }) {
  const shown = lines.slice(-(ACTIVITY_ROWS - (busy ? 1 : 0)));
  return (
    <Box flexDirection="column" height={ACTIVITY_ROWS + 2} borderStyle="single" borderColor="gray" paddingX={1}>
      {shown.map((line, index) => (
        <Text key={index} wrap="truncate-end">
          {line}
        </Text>
      ))}
      {busy ? <Text color="yellow">{`… ${busy}`}</Text> : null}
    </Box>
  );
}

export function App({ root }: { root: GitgoneCommand<any> }) {
  const { exit, suspendTerminal } = useApp();
  const { columns, rows } = useWindowSize();
  const store = useSyncExternalStore(appStore.subscribe, appStore.getState);
  const actions = useMemo(() => listActions(root), [root]);
  const [sectionIndex, setSectionIndex] = useState(0);
  const [focus, setFocus] = useState<Focus>('main');
  const [data, setData] = useState<SectionData | null>(null);
  const [row, setRow] = useState(0);
  const [button, setButton] = useState(0);
  const [searching, setSearching] = useState(false);
  const [running, setRunning] = useState(false);
  const [reloads, setReloads] = useState(0);

  const section = SECTIONS[sectionIndex];
  const buttons: Button[] = data ? [...(data.rows[row]?.buttons ?? []), ...data.buttons] : [];

  useEffect(() => {
    let current = true;
    setData(null);
    withAppIO(() => section.load(), { quiet: true }).then((loaded) => {
      if (!current) return;
      setData(loaded);
      setRow((value) => Math.min(value, Math.max(0, loaded.rows.length - 1)));
    });
    return () => {
      current = false;
    };
  }, [section, reloads]);

  useEffect(() => setButton(0), [row, sectionIndex]);

  const perform = useCallback(
    async (action: AppAction, args: string[] = []) => {
      setRunning(true);
      try {
        const finalArgs = await missingArguments(action, args);
        if (action.terminal) {
          await suspendTerminal(() => runInTerminal(action, finalArgs));
        } else {
          await runAction(action, finalArgs);
        }
      } catch (error) {
        appStore.log(error instanceof CancelledError ? 'Cancelled.' : renderError(error).message);
      } finally {
        setRunning(false);
        setReloads((value) => value + 1);
      }
    },
    [suspendTerminal],
  );

  const press = (target: Button | undefined) => {
    const action = target && findAction(actions, target.path);
    if (action) void perform(action, target.args);
  };

  useInput(
    (input, key) => {
      if (input === 'q' || (key.ctrl && input === 'c')) return exit();
      if (input === '/') return setSearching(true);
      if (input === 'r') return setReloads((value) => value + 1);
      if (key.tab) return setFocus((value) => (value === 'nav' ? 'main' : 'nav'));
      if (focus === 'nav') {
        if (key.upArrow) setSectionIndex((value) => (value + SECTIONS.length - 1) % SECTIONS.length);
        if (key.downArrow) setSectionIndex((value) => (value + 1) % SECTIONS.length);
        if (key.upArrow || key.downArrow) setRow(0);
        if (key.return || key.rightArrow) setFocus('main');
        return;
      }
      if (key.escape) return setFocus('nav');
      if (key.upArrow) setRow((value) => Math.max(0, value - 1));
      if (key.downArrow) setRow((value) => Math.min(Math.max(0, (data?.rows.length ?? 1) - 1), value + 1));
      if (key.leftArrow) setButton((value) => Math.max(0, value - 1));
      if (key.rightArrow) setButton((value) => Math.min(buttons.length - 1, value + 1));
      if (key.return) press(buttons[button]);
    },
    { isActive: !store.question && !searching && !running },
  );

  if (columns < MIN_COLUMNS || rows < MIN_ROWS) {
    return (
      <Box padding={1}>
        <Text color="yellow">{`The terminal is too small for GitGone (${MIN_COLUMNS}x${MIN_ROWS} needed). Enlarge it, or press q to quit.`}</Text>
      </Box>
    );
  }

  const mainHeight = rows - ACTIVITY_ROWS - 2 - 3 - 1;
  const footer = searching
    ? 'Type to search   Up/Down: move   Enter: run   Esc: close'
    : 'Tab: menu/actions   Up/Down: select   Left/Right: button   Enter: run   /: search   r: refresh   q: quit';

  return (
    <Box flexDirection="column" width={columns} height={rows}>
      <Header />
      <Box flexGrow={1} height={mainHeight}>
        <Nav index={sectionIndex} focused={focus === 'nav' && !searching && !store.question} />
        <Box flexDirection="column" flexGrow={1} paddingX={1}>
          {store.question ? (
            <Dialog question={store.question} />
          ) : searching ? (
            <Search
              actions={actions}
              height={mainHeight}
              onClose={() => setSearching(false)}
              onPick={(action) => {
                setSearching(false);
                void perform(action);
              }}
            />
          ) : (
            <SectionView data={data} row={row} button={button} focused={focus === 'main' && !running} height={mainHeight} />
          )}
        </Box>
      </Box>
      <Activity lines={store.activity} busy={store.busy} />
      <Text dimColor wrap="truncate-end">
        {footer}
      </Text>
    </Box>
  );
}
