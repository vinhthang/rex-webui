import type { ITheme } from '@xterm/xterm';
import type { ProgramResumeRecord } from './types';

export interface ResumeChoice {
  label: string;
  commandLine: string;
}

const SHELL_NAMES = new Set(['bash', 'zsh', 'sh', 'fish', 'ash', 'dash', 'ksh', 'tcsh', 'csh', 'nu', 'pwsh']);

type PaletteColorKey =
  | 'black'
  | 'red'
  | 'green'
  | 'yellow'
  | 'blue'
  | 'magenta'
  | 'cyan'
  | 'white'
  | 'brightBlack'
  | 'brightRed'
  | 'brightGreen'
  | 'brightYellow'
  | 'brightBlue'
  | 'brightMagenta'
  | 'brightCyan'
  | 'brightWhite';

const PALETTE_KEYS: ReadonlyArray<PaletteColorKey> = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
];

function stripFileScheme(raw: string): string {
  if (!raw.startsWith('file://')) return raw;
  try {
    const parsed = new URL(raw);
    return decodeURIComponent(parsed.pathname || raw.slice(7));
  } catch {
    const slashIdx = raw.indexOf('/', 7);
    return slashIdx >= 0 ? raw.slice(slashIdx) : raw.slice(7);
  }
}

export function formatShortCwd(rawPwd?: string, home?: string): string {
  if (!rawPwd) return '';
  let path = stripFileScheme(rawPwd.trim());
  if (!path) return '';

  const cleanHome = home ? stripFileScheme(home.trim()).replace(/\/+$/, '') : '';
  if (cleanHome && (path === cleanHome || path.startsWith(`${cleanHome}/`))) {
    path = path === cleanHome ? '~' : `~${path.slice(cleanHome.length)}`;
  }

  if (path === '~' || path === '/') return path;
  const parts = path.split('/').filter(Boolean);
  if (path.startsWith('~/')) {
    if (parts.length <= 3) return path;
    return `~/…/${parts.slice(-2).join('/')}`;
  }
  if (parts.length <= 3) return path;
  return `/…/${parts.slice(-2).join('/')}`;
}

export function shellJoinArgv(argv: readonly string[]): string {
  return argv
    .map((arg) => {
      if (arg === '') return "''";
      if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(arg)) return arg;
      return `'${arg.replace(/'/g, "'\\''")}'`;
    })
    .join(' ');
}

export function isShellProcess(name?: string): boolean {
  if (!name) return false;
  const base = name.replace(/^-+/, '').split('/').pop()?.toLowerCase() || '';
  return SHELL_NAMES.has(base);
}

export function selectTrustedResumeCommand(
  records: readonly ProgramResumeRecord[] | null | undefined,
  foregroundName?: string,
): ResumeChoice | null {
  if (!records?.length) return null;
  if (foregroundName && !isShellProcess(foregroundName)) {
    return null;
  }
  const trusted = records.filter(
    (r) => r.trusted === true && Array.isArray(r.command) && r.command.length > 0,
  );
  if (trusted.length === 0) return null;
  const picked = trusted.find((r) => r.chosen) ?? trusted[trusted.length - 1];
  const cmd = picked.command!;
  const label = picked.program?.trim() || cmd[0].split('/').pop() || 'agent';
  return {
    label,
    commandLine: shellJoinArgv(cmd),
  };
}

export function toXtermTheme(apc: {
  foreground?: string;
  background?: string;
  cursor?: string;
  palette?: string[];
}): ITheme {
  const out: ITheme = {};
  if (apc.foreground) out.foreground = apc.foreground;
  if (apc.background) out.background = apc.background;
  if (apc.cursor) out.cursor = apc.cursor;
  if (Array.isArray(apc.palette)) {
    for (let i = 0; i < PALETTE_KEYS.length && i < apc.palette.length; i++) {
      const color = apc.palette[i];
      if (color) {
        out[PALETTE_KEYS[i]] = color;
      }
    }
  }
  return out;
}
