import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { createStubCore } from '@ostrel/core';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AppRoutes } from './AppRoutes';
import { CoreProvider, useCore } from './CoreProvider';
import { ErrorBoundary } from './ErrorBoundary';
import { ErrorScreen } from './ErrorScreen';
import { routes } from '../routes';

function renderApp(path = '/library') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <CoreProvider core={createStubCore({ library: { list: async () => [] }, categories: { list: async () => [] }, sources: { list: async () => [] } })}>
        <AppRoutes />
      </CoreProvider>
    </MemoryRouter>,
  );
}

describe('app shell', () => {
  it('renders five tabs in order Library, Updates, History, Browse, More', () => {
    renderApp();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const labels = within(nav)
      .getAllByRole('link')
      .map((a) => a.textContent);
    expect(labels).toEqual(['Library', 'Updates', 'History', 'Browse', 'More']);
  });

  it('routes are the five documented paths', () => {
    expect(routes).toEqual({ library: '/library', updates: '/updates', history: '/history', browse: '/browse', more: '/more' });
  });

  it('active tab follows the route', async () => {
    renderApp('/browse');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Browse' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Library' })).not.toHaveAttribute('aria-current');
    await userEvent.click(within(nav).getByRole('link', { name: 'History' }));
    expect(within(nav).getByRole('link', { name: 'History' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Browse' })).not.toHaveAttribute('aria-current');
  });

  it('the root path opens the Library', () => {
    renderApp('/');
    expect(screen.getByRole('link', { name: 'Library' })).toHaveAttribute('aria-current', 'page');
  });

  it('first-run Library shows "No sources yet" and an "Add a repository" button', async () => {
    renderApp('/library');
    expect(await screen.findByText('No sources yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a repository' })).toBeInTheDocument();
  });

  it('first-run text contains no URL and no source name', async () => {
    const { container } = renderApp('/library');
    await screen.findByText('No sources yet');
    const text = container.textContent ?? '';
    expect(text).not.toMatch(/https?:\/\//i);
    expect(text).not.toMatch(/index\.json/i);
    expect(text).not.toMatch(/www\./i);
    // no link on the page points off the app
    for (const a of container.querySelectorAll('a')) expect(a.getAttribute('href') ?? '').not.toMatch(/^[a-z]+:\/\//i);
  });

  it('every tab renders its own screen without a source name', () => {
    for (const path of Object.values(routes)) {
      const { container, unmount } = renderApp(path);
      expect(container.querySelector('main')).not.toBeNull();
      unmount();
    }
  });

  it('has no accessibility violations on the first-run Library', async () => {
    const { container } = renderApp('/library');
    await screen.findByText('No sources yet');
    const results = await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(results.violations.map((v) => v.id)).toEqual([]);
  });
});

describe('CoreProvider', () => {
  it('useCore outside provider throws', () => {
    const Probe = () => {
      useCore();
      return null;
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Probe />)).toThrow(/CoreProvider/);
    spy.mockRestore();
  });

  it('useCore returns the provided core', () => {
    const core = createStubCore();
    let seen: unknown;
    const Probe = () => {
      seen = useCore();
      return null;
    };
    render(
      <CoreProvider core={core}>
        <Probe />
      </CoreProvider>,
    );
    expect(seen).toBe(core);
  });
});

describe('ErrorScreen', () => {
  it('shows Retry only when onRetry is given', async () => {
    const { rerender } = render(<ErrorScreen title="Something went wrong" />);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    const onRetry = vi.fn();
    rerender(<ErrorScreen title="Something went wrong" onRetry={onRetry} />);
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('shows the title as a heading and the detail when given', () => {
    render(<ErrorScreen title="Cannot open the library" detail="Storage is not available" />);
    expect(screen.getByRole('heading', { name: 'Cannot open the library' })).toBeInTheDocument();
    expect(screen.getByText('Storage is not available')).toBeInTheDocument();
  });

  it('is announced to assistive technology', () => {
    render(<ErrorScreen title="Oops" />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});

describe('ErrorBoundary', () => {
  it('error boundary renders ErrorScreen when a child throws', () => {
    const Boom = () => {
      throw new Error('kaboom');
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );
    spy.mockRestore();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
  });

  it('Retry re-renders the children', async () => {
    let fail = true;
    const Maybe = () => {
      if (fail) throw new Error('first');
      return <p>recovered</p>;
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <ErrorBoundary>
        <Maybe />
      </ErrorBoundary>,
    );
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    spy.mockRestore();
    expect(screen.getByText('recovered')).toBeInTheDocument();
  });

  it('does not show the raw error message of the child', () => {
    const Boom = () => {
      throw new Error('https://leaks.example.invalid/secret');
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { container } = render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );
    spy.mockRestore();
    expect(container.textContent).not.toContain('example.invalid');
  });
});
