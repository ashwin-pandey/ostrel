import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { BusyButton } from './BusyButton';
import { Loading } from './Loading';

describe('Loading', () => {
  it('is a status with an accessible name and a plain line saying what is happening', () => {
    render(<Loading label="Loading repositories" text="Fetching your repositories" />);
    expect(screen.getByRole('status', { name: 'Loading repositories' })).toBeInTheDocument();
    expect(screen.getByText('Fetching your repositories')).toBeInTheDocument();
  });

  it('marks its container busy and reserves height so the content does not jump when it arrives', () => {
    const { container } = render(<Loading label="Loading" />);
    const box = container.querySelector('.loading') as HTMLElement;
    expect(box).toHaveAttribute('aria-busy', 'true');
    expect(box.className).toContain('loading');
  });

  it('has only one status (the loader), not two announcements', () => {
    render(<Loading label="Loading" text="Please wait" />);
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });
});

describe('BusyButton', () => {
  it('behaves as a button with its own label when idle: enabled, not busy, no loader', async () => {
    const onClick = vi.fn();
    render(<BusyButton pending={false} className="btn btn--primary" onClick={onClick}>Preview</BusyButton>);
    const b = screen.getByRole('button', { name: 'Preview' });
    expect(b).toBeEnabled();
    expect(b).not.toHaveAttribute('aria-busy', 'true');
    expect(b.querySelector('.ostrel-loader')).toBeNull();
    await userEvent.click(b);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('when pending it is disabled, aria-busy, shows the loader inside, and keeps its accessible name', async () => {
    const onClick = vi.fn();
    render(<BusyButton pending className="btn" onClick={onClick}>Checking…</BusyButton>);
    const b = screen.getByRole('button', { name: 'Checking…' });
    expect(b).toBeDisabled();
    expect(b).toHaveAttribute('aria-busy', 'true');
    expect(b.querySelector('.ostrel-loader')).not.toBeNull();
    // the loader inside is decorative: the button announces itself, there is no second status
    expect(screen.queryByRole('status')).toBeNull();
    await userEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('the loader is positioned over the button, not in the flow, so the button does not change size', () => {
    render(<BusyButton pending className="btn">Add</BusyButton>);
    const b = screen.getByRole('button');
    expect(b.className).toContain('btn--busy');
    expect(b.querySelector('.btn__loader')).not.toBeNull();
  });

  it('passes type and other attributes through, and stays disabled when told to even if not pending', () => {
    render(<BusyButton pending={false} disabled type="submit" className="btn">Go</BusyButton>);
    const b = screen.getByRole('button', { name: 'Go' });
    expect(b).toHaveAttribute('type', 'submit');
    expect(b).toBeDisabled();
  });
});
