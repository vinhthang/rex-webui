import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MobileKeybar } from '../MobileKeybar';
import { AgentInboxDrawer } from '../AgentInboxDrawer';

describe('MobileKeybar & AgentInboxDrawer', () => {
  it('latches sticky Ctrl modifier and sends structured client.key then releases latch', () => {
    const onKey = vi.fn();
    const onText = vi.fn();
    render(<MobileKeybar onClientKey={onKey} onWrite={onText} onNextPane={vi.fn()} />);

    const ctrlBtn = screen.getByRole('button', { name: /ctrl/i });
    fireEvent.click(ctrlBtn);
    expect(ctrlBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'C' }));
    expect(onKey).toHaveBeenCalledWith(expect.objectContaining({ key: 'key_c', mods: 'ctrl' }));
    expect(ctrlBtn).toHaveAttribute('aria-pressed', 'false');
  });

  it('renders cross-host OSC 7501 inbox items and invokes jump handler', () => {
    const onJump = vi.fn();
    render(
      <AgentInboxDrawer
        open={true}
        items={[
          {
            key: 'arm10|block:1',
            host_id: 'arm10',
            host_label: 'arm10',
            session_id: 'session:1',
            block_id: 'block:1',
            state: 'done',
            app: 'pytest',
            msg: 'live code passed',
          },
        ]}
        onClose={vi.fn()}
        onJump={onJump}
      />,
    );

    expect(screen.getByText(/live code passed/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /jump/i }));
    expect(onJump).toHaveBeenCalledWith('arm10', 'session:1', 'block:1');
  });
});
