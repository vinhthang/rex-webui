import { describe, expect, it } from 'vitest';
import {
  formatShortCwd,
  selectTrustedResumeCommand,
  shellJoinArgv,
  toXtermTheme,
} from '../paneMetadata';

describe('paneMetadata', () => {
  it('formats file:// URIs and home prefixes into concise readable paths', () => {
    expect(formatShortCwd('file://host-arm/home/dev/github/rex-webui', '/home/dev')).toBe('~/github/rex-webui');
    expect(formatShortCwd('/home/dev', '/home/dev')).toBe('~');
    expect(formatShortCwd('/home/dev/a/b/c/d', '/home/dev')).toBe('~/…/c/d');
    expect(formatShortCwd('file://host-x64/var/log/caddy', '/home/ops')).toBe('/var/log/caddy');
  });

  it('quotes argv cleanly using POSIX single-quoting only when needed', () => {
    expect(shellJoinArgv(['agy', '--conversation=abc-123'])).toBe('agy --conversation=abc-123');
    expect(shellJoinArgv(['claude', '--prompt', "it's live"])).toBe("claude --prompt 'it'\\''s live'");
  });

  it('selects trusted chosen resume command only when shell is in foreground', () => {
    const records = [
      { program: 'vim', chosen: false, trusted: true, command: ['vim', 'main.go'] },
      { program: 'agy', chosen: true, trusted: true, command: ['agy', '--conversation=abc-123'] },
      { program: 'codex', chosen: false, trusted: false, command: ['codex', '--resume'] },
    ];
    expect(selectTrustedResumeCommand(records, 'agy')).toBeNull();
    expect(selectTrustedResumeCommand(records, 'bash')).toEqual({
      label: 'agy',
      commandLine: 'agy --conversation=abc-123',
    });
    expect(selectTrustedResumeCommand([{ program: 'codex', chosen: true, trusted: false, command: ['codex'] }], '-zsh')).toBeNull();
  });

  it('maps Rex theme APC palette into xterm ITheme fields', () => {
    const theme = toXtermTheme({
      foreground: '#f0f6fc',
      background: '#090d13',
      cursor: '#58a6ff',
      palette: [
        '#000000', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#bbbbbb',
        '#555555', '#ff6e6e', '#69ff94', '#ffffa5', '#d6acff', '#ff92df', '#a4ffff', '#ffffff',
      ],
    });
    expect(theme).toMatchObject({
      foreground: '#f0f6fc',
      background: '#090d13',
      cursor: '#58a6ff',
      black: '#000000',
      red: '#ff5555',
      brightWhite: '#ffffff',
    });
  });
});
