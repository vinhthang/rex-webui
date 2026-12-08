import { useEffect, useId, useRef, useState } from 'react';
import { Search } from 'lucide-react';

interface Command {
  id: string;
  label: string;
  detail?: string;
  keywords?: string;
  run: () => void;
}

export interface CommandGroup {
  label: string;
  commands: Command[];
}

function matchesCommand(command: Command, terms: string[]): boolean {
  const text = [command.label, command.detail, command.keywords].filter(Boolean).join(' ').toLowerCase();
  return terms.every((term) => {
    let offset = 0;
    for (const character of term) {
      offset = text.indexOf(character, offset);
      if (offset < 0) return false;
      offset++;
    }
    return true;
  });
}

export function CommandPalette({ groups, onClose }: { groups: CommandGroup[]; onClose: () => void }) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visibleGroups = groups.map((group) => ({
    ...group,
    commands: group.commands.filter((command) => matchesCommand(command, terms)),
  })).filter((group) => group.commands.length > 0);
  const commands = visibleGroups.flatMap((group) => group.commands);
  const selection = Math.min(activeIndex, commands.length - 1);
  const optionId = (id: string) => `${listId}-${encodeURIComponent(id)}`;
  const selected = commands[selection];
  const selectedId = selected ? optionId(selected.id) : undefined;

  useEffect(() => {
    const previous = document.activeElement;
    inputRef.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    if (selectedId) document.getElementById(selectedId)?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedId]);

  const run = (command: Command) => {
    onClose();
    command.run();
  };

  return (
    <div className="command-palette-backdrop" data-testid="command-palette-backdrop"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="command-palette" role="dialog" aria-modal="true" aria-label="Command Palette" data-testid="command-palette">
        <div className="command-palette-search">
          <Search size={18} aria-hidden="true" />
          <input
            ref={inputRef}
            role="combobox"
            aria-label="Search commands"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={selectedId}
            placeholder="Search hosts, sessions, alerts, or actions…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (!['Escape', 'Enter', 'ArrowDown', 'ArrowUp', 'Tab'].includes(e.key)) return;
              e.preventDefault();
              e.stopPropagation();
              if (e.key === 'Escape') onClose();
              if (e.key === 'Enter' && selected) run(selected);
              if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && commands.length > 0) {
                const offset = e.key === 'ArrowDown' ? 1 : -1;
                setActiveIndex((selection + offset + commands.length) % commands.length);
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="command-palette-results" id={listId} role="listbox" aria-label="Commands">
          {visibleGroups.map((group) => (
            <div className="command-palette-group" key={group.label} role="group" aria-label={group.label}>
              <div className="command-palette-group-label" aria-hidden="true">{group.label}</div>
              {group.commands.map((command) => (
                <div
                  className="command-palette-option"
                  key={command.id}
                  id={optionId(command.id)}
                  role="option"
                  aria-selected={command === selected}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => run(command)}
                >
                  <span>{command.label}</span>
                  {command.detail && <span className="command-palette-detail">{command.detail}</span>}
                </div>
              ))}
            </div>
          ))}
        </div>
        {commands.length === 0 && <div className="empty-state" role="status">No matching commands.</div>}
      </section>
    </div>
  );
}
