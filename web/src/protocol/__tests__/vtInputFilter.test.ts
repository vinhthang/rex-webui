import { Terminal } from '@xterm/xterm';
import { describe, expect, it } from 'vitest';
import { installPassiveQuerySinks, stripTerminalReplies } from '../vtInputFilter';

async function writeToTerminal(term: Terminal, chunk: string): Promise<void> {
  await new Promise<void>((resolve) => {
    term.write(chunk, resolve);
  });
  await new Promise<void>((resolve) => queueMicrotask(resolve));
}

describe('vtInputFilter', () => {
  it('strips CPR, DECRPM, DA1/DA2/DSR, Kitty keyboard, XTWINOPS, and DCS/OSC/APC replies', () => {
    expect(stripTerminalReplies('\x1b[18;3R')).toBe('');
    expect(stripTerminalReplies('\x1b[?18;3R')).toBe('');
    expect(stripTerminalReplies('\x1b[?2026;3$y\x1b[?2004;1$y\x1b[12;2$y')).toBe('');
    expect(stripTerminalReplies('\x1b[?62;22c\x1b[>0;276;0c\x1b[0n\x1b[?15n')).toBe('');
    expect(stripTerminalReplies('\x1b[?1u')).toBe('');
    expect(stripTerminalReplies('\x1b[8;25;80t\x1b[2;1;1;120;120;1;0x')).toBe('');
    expect(stripTerminalReplies('\x1b]11;rgb:0d0d/1111/1717\x1b\\')).toBe('');
    expect(stripTerminalReplies('\x1b]10;rgb:ffff/ffff/ffff\x07')).toBe('');
    expect(stripTerminalReplies('\x1bP1$r0m\x1b\\')).toBe('');
    expect(stripTerminalReplies('\x1b[18;3R\x1b[?2026;3$yls\r')).toBe('ls\r');
  });

  it('preserves user typing, cursor/function keys, SGR mouse, focus reports, bracketed paste, and UTF-8', () => {
    const samples = [
      'agy --version\r',
      '\x1b[A',
      '\x1b[1;5C',
      '\x1bOP',
      '\x1b[3~',
      '\x1b[<0;12;8M',
      '\x1b[I',
      '\x1b[O',
      '\x1b[200~echo hi\x1b[201~',
      'xin chào 123',
    ];
    for (const s of samples) {
      expect(stripTerminalReplies(s)).toBe(s);
    }
  });

  it('prevents real xterm.js Terminal from answering server-forwarded TUI queries via onData', async () => {
    const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
    const guard = installPassiveQuerySinks(term);
    const sent: string[] = [];
    const disp = term.onData((data) => {
      const cleaned = guard.filterOnData(data);
      if (cleaned) sent.push(cleaned);
    });

    await writeToTerminal(
      term,
      '\x1b[6n\x1b[c\x1b[>c\x1b[?2026$p\x1b[?2004$p\x1b[?u\x1b]11;?\x1b\\\x1b[?1004hResume with -c\r\n[dev@host-arm ~]$ ',
    );

    expect(sent).toEqual([]);
    disp.dispose();
    guard.dispose();
    term.dispose();
  });
});
