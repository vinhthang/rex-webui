import type { IDisposable, Terminal } from '@xterm/xterm';

export interface PassiveQueryGuard {
  dispose(): void;
  filterOnData(data: string): string;
}

// Synthetic terminal answers emitted in response to program queries. Rex's server-side
// libghostty emulator already answers every VT query locally; forwarding browser replies
// would echo late garbage like `^[[18;3R` and `;3` into the shell after TUI exit.
const REPLY_PATTERNS: readonly RegExp[] = [
  /\x1b\[[?>=]?[0-9;:]*[$ ]?[cn]/g,
  /\x1b\[\??[0-9;]+R/g,
  /\x1b\[\??[0-9;:]*\$y/g,
  /\x1b\[\?[0-9;]*u/g,
  /\x1b\[[0-9;]*[ ]?[xt]/g,
  /\x1b[P\]_^X][^\x1b\x07\x9c]*(?:\x1b\\|\x07|\x9c)/g,
];

export function stripTerminalReplies(text: string): string {
  let out = text;
  for (const re of REPLY_PATTERNS) {
    out = out.replace(re, '');
  }
  return out;
}

export function installPassiveQuerySinks(term: Terminal): PassiveQueryGuard {
  const disposables: IDisposable[] = [];
  let suppressFocus = 0;

  const csiIds = [
    { final: 'c' },
    { prefix: '>', final: 'c' },
    { prefix: '=', final: 'c' },
    { final: 'n' },
    { prefix: '?', final: 'n' },
    { intermediates: '$', final: 'p' },
    { prefix: '?', intermediates: '$', final: 'p' },
    { prefix: '>', final: 'q' },
    { final: 't' },
    { prefix: '?', final: 'u' },
  ];
  for (const id of csiIds) {
    disposables.push(term.parser.registerCsiHandler(id, () => true));
  }

  // Enabling focus reporting (CSI ? 1004 h) makes xterm.js emit an immediate \x1b[I or \x1b[O
  // while output is processed; drop that synthetic reply while still toggling mode 1004.
  disposables.push(
    term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
      for (let i = 0; i < params.length; i++) {
        if (params[i] === 1004) {
          suppressFocus++;
          queueMicrotask(() => {
            suppressFocus = Math.max(0, suppressFocus - 1);
          });
          break;
        }
      }
      return false;
    }),
  );

  for (const id of [
    { intermediates: '$', final: 'q' },
    { intermediates: '+', final: 'q' },
  ]) {
    disposables.push(term.parser.registerDcsHandler(id, () => true));
  }

  for (const osc of [4, 10, 11, 12]) {
    disposables.push(term.parser.registerOscHandler(osc, (data) => data.includes('?')));
  }

  return {
    filterOnData(data: string): string {
      if (suppressFocus > 0 && (data === '\x1b[I' || data === '\x1b[O')) {
        return '';
      }
      return stripTerminalReplies(data);
    },
    dispose(): void {
      for (let i = disposables.length - 1; i >= 0; i--) {
        disposables[i].dispose();
      }
      disposables.length = 0;
    },
  };
}
