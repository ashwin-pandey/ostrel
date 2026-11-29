import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Loader } from './Loader';
import { Logo, LOGO_PATHS } from './Logo';

// The mark is locked (docs/logo/v1, decision D7): these are its exact path data.
const LEFT = 'M44 11.22A37 37 0 0 0 44 84.78V70.65A23 23 0 0 1 44 25.35Z';
const RIGHT = 'M52 11.22A37 37 0 0 1 52 84.78V70.65A23 23 0 0 0 52 25.35Z';

describe('Logo', () => {
  it('draws the locked split o geometry', () => {
    expect(LOGO_PATHS).toEqual({ left: LEFT, right: RIGHT });
    const { container } = render(<Logo />);
    const paths = [...container.querySelectorAll('path')].map((p) => p.getAttribute('d'));
    expect(paths).toEqual([LEFT, RIGHT]);
  });

  it('uses the rust and sun tokens with the locked light values as fallback', () => {
    const { container } = render(<Logo />);
    const fills = [...container.querySelectorAll('path')].map((p) => p.getAttribute('fill'));
    expect(fills).toEqual(['var(--logo-left, #D9522B)', 'var(--logo-right, #FFC11F)']);
  });

  it('is decorative by default and labelled when given a title', () => {
    const { container, rerender } = render(<Logo />);
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    rerender(<Logo title="Ostrel" />);
    expect(screen.getByRole('img', { name: 'Ostrel' })).toBeInTheDocument();
  });

  it('scales with the size prop', () => {
    const { container } = render(<Logo size={40} />);
    const svg = container.querySelector('svg')!;
    expect(svg).toHaveAttribute('width', '40');
    expect(svg).toHaveAttribute('viewBox', '0 0 96 96');
  });
});

describe('Loader', () => {
  it('is an accessible status named Loading with the same mark', () => {
    const { container } = render(<Loader />);
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    const paths = [...container.querySelectorAll('path')].map((p) => p.getAttribute('d'));
    expect(paths).toEqual([LEFT, RIGHT]);
  });

  it('rotates the whole mark around its centre through a class, not inline animation', () => {
    const { container } = render(<Loader />);
    const g = container.querySelector('g');
    expect(g).toHaveClass('ostrel-loader-spin');
    expect(g?.getAttribute('style') ?? '').toBe('');
  });

  it('accepts a custom label and size', () => {
    render(<Loader label="Installing" size={32} />);
    const el = screen.getByRole('status', { name: 'Installing' });
    expect(el.querySelector('svg')).toHaveAttribute('width', '32');
  });
});

describe('Loader and theme css', () => {
  const css = readFileSync(join(import.meta.dirname, '../theme/shell.css'), 'utf8');

  it('turns once every 1.2 s and pulses instead when reduced motion is on', () => {
    expect(css).toMatch(/\.ostrel-loader-spin\s*\{[^}]*animation:\s*ostrel-spin 1\.2s/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*animation:\s*ostrel-pulse/);
  });

  it('defines the logo colours from the rust and sun tokens, lighter rust in dark mode', () => {
    expect(css).toMatch(/--logo-left:\s*var\(--rust-500\)/);
    expect(css).toMatch(/--logo-right:\s*var\(--sun-400\)/);
    expect(css).toMatch(/--logo-left:\s*#e8764f/i);
  });

  it('the token file makes no external request (no CDN import)', () => {
    const tokens = readFileSync(join(import.meta.dirname, '../theme/tokens.css'), 'utf8');
    expect(tokens).not.toMatch(/@import|https?:\/\//);
  });
});

describe('Loader decorative mode', () => {
  it('can be hidden from assistive technology when something around it already says what is busy', () => {
    const { container } = render(<Loader size={16} decorative />);
    const el = container.querySelector('.ostrel-loader') as HTMLElement;
    expect(el).toHaveAttribute('aria-hidden', 'true');
    expect(el).not.toHaveAttribute('role');
  });
});
