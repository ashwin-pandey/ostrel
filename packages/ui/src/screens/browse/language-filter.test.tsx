import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { available, renderWithCore, repo } from '../../testing/test-utils';
import { RepoSources } from './RepoSources';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const settings = { get: async () => false, set: async () => undefined };
const CODES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'ru', 'ja', 'ko', 'zh', 'ar', 'tr', 'pl', 'nl', 'sv', 'da', 'fi', 'no', 'cs', 'hu', 'el', 'he', 'id', 'th', 'vi', 'uk', 'ro', 'bg', 'hr', 'sk', 'sl', 'sr', 'lt', 'lv', 'et', 'hi', 'bn', 'ms', 'fa', 'ca'];
const many = CODES.map((c, i) => available({ pkgId: `com.example.p${i}`, name: `Source ${c}`, contentWarning: 'safe', sources: [{ key: c, name: `Source ${c}`, lang: c }] }));

function render(catalogue = many, opts: { repoId?: number; preferredLanguages?: string[] } = {}) {
  const repoId = opts.repoId ?? 1;
  return renderWithCore(
    <Routes>
      <Route path="/browse/repositories/:repoId" element={<RepoSources />} />
    </Routes>,
    {
      path: `/browse/repositories/${repoId}`,
      overrides: { repos: { list: async () => [repo({ id: 1 }), repo({ id: 2 })] }, sources: { available: async () => catalogue, list: async () => [] }, settings } as never,
      platform: opts.preferredLanguages ? { preferredLanguages: opts.preferredLanguages } : {},
    },
  );
}
const list = () => within(screen.getByTestId('source-list'));
const openSheet = async () => userEvent.click(await screen.findByRole('button', { name: /^Languages/ }));

describe('the language filter of a repository', () => {
  it('with 40 languages the filter row is a Languages button and the Hide NSFW toggle, not a chip per language', async () => {
    const { container } = render();
    await screen.findByText('Source en');
    const row = container.querySelector('.chips--filters')!;
    expect(row.querySelectorAll('button')).toHaveLength(2);
    expect(within(row as HTMLElement).getByRole('button', { name: 'Languages: All languages' })).toBeInTheDocument();
    expect(within(row as HTMLElement).getByRole('button', { name: 'Hide NSFW' })).toBeInTheDocument();
  });

  it('the button opens a sheet with a searchable, checkable list of languages with source counts', async () => {
    render([...many, available({ pkgId: 'com.example.en2', name: 'Another English', contentWarning: 'safe', sources: [{ key: 'en', name: 'Another English', lang: 'en' }] })]);
    await openSheet();
    const sheet = within(screen.getByRole('dialog', { name: 'Languages' }));
    const english = sheet.getByRole('checkbox', { name: /English/ });
    expect(english).not.toBeChecked();
    expect(english.closest('li')).toHaveTextContent('2 sources');
    expect(sheet.getByRole('checkbox', { name: /Spanish/ }).closest('li')).toHaveTextContent('1 source');
    expect(sheet.getAllByRole('checkbox')).toHaveLength(40);
  });

  it('typing in the sheet filters the languages by name, native name or code', async () => {
    render();
    await openSheet();
    const sheet = within(screen.getByRole('dialog', { name: 'Languages' }));
    await userEvent.type(sheet.getByRole('searchbox', { name: 'Search languages' }), 'span');
    expect(sheet.getAllByRole('checkbox')).toHaveLength(1);
    await userEvent.clear(sheet.getByRole('searchbox', { name: 'Search languages' }));
    await userEvent.type(sheet.getByRole('searchbox', { name: 'Search languages' }), 'ja');
    expect(sheet.getByRole('checkbox', { name: /Japanese/ })).toBeInTheDocument();
    await userEvent.clear(sheet.getByRole('searchbox', { name: 'Search languages' }));
    await userEvent.type(sheet.getByRole('searchbox', { name: 'Search languages' }), 'zzzz');
    expect(sheet.queryAllByRole('checkbox')).toHaveLength(0);
    expect(sheet.getByText('No language matches.')).toBeInTheDocument();
  });

  it('choosing languages filters the source list, and the button says what is chosen', async () => {
    render();
    await openSheet();
    const sheet = within(screen.getByRole('dialog', { name: 'Languages' }));
    await userEvent.click(sheet.getByRole('checkbox', { name: /Spanish/ }));
    expect(list().getAllByRole('listitem')).toHaveLength(1);
    expect(list().getByText('Source es')).toBeInTheDocument();
    await userEvent.click(sheet.getByRole('checkbox', { name: /French/ }));
    expect(list().getAllByRole('listitem')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: 'Languages: French +1' })).toBeInTheDocument();
  });

  it('Select all and Clear', async () => {
    render();
    await openSheet();
    const sheet = within(screen.getByRole('dialog', { name: 'Languages' }));
    await userEvent.click(sheet.getByRole('button', { name: 'Select all' }));
    expect(sheet.getAllByRole('checkbox').every((c) => (c as HTMLInputElement).checked)).toBe(true);
    expect(list().getAllByRole('listitem')).toHaveLength(40);
    await userEvent.click(sheet.getByRole('button', { name: 'Clear' }));
    expect(sheet.getAllByRole('checkbox').some((c) => (c as HTMLInputElement).checked)).toBe(false);
    expect(list().getAllByRole('listitem')).toHaveLength(40);
  });

  it('one chosen language filters like the old single choice, and unchecking it shows everything again', async () => {
    render();
    await openSheet();
    const sheet = within(screen.getByRole('dialog', { name: 'Languages' }));
    await userEvent.click(sheet.getByRole('checkbox', { name: /Spanish/ }));
    await userEvent.click(sheet.getByRole('checkbox', { name: /Spanish/ }));
    expect(list().getAllByRole('listitem')).toHaveLength(40);
  });

  it('the choice is remembered for that repository only', async () => {
    const first = render();
    await openSheet();
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Languages' })).getByRole('checkbox', { name: /Spanish/ }));
    first.unmount();
    cleanup();
    render();
    expect(await screen.findByRole('button', { name: 'Languages: Spanish' })).toBeInTheDocument();
    expect(await screen.findByText('Source es')).toBeInTheDocument();
    expect(screen.queryByText('Source en')).toBeNull();
    cleanup();
    render(many, { repoId: 2 });
    expect(await screen.findByRole('button', { name: 'Languages: All languages' })).toBeInTheDocument();
  });

  it('starts from the phone languages plus "all" when the repository offers them', async () => {
    const mixed = [...many, available({ pkgId: 'com.example.multi', name: 'Multi source', contentWarning: 'safe', sources: [{ key: 'm', name: 'Multi source', lang: 'all' }] })];
    render(mixed, { preferredLanguages: ['en-GB', 'fr-FR'] });
    expect(await screen.findByRole('button', { name: 'Languages: English +2' })).toBeInTheDocument();
    expect(list().getByText('Source en')).toBeInTheDocument();
    expect(list().getByText('Source fr')).toBeInTheDocument();
    expect(list().getByText('Multi source')).toBeInTheDocument();
    expect(list().queryByText('Source es')).toBeNull();
  });

  it('shows everything when none of the phone languages is offered', async () => {
    render(many, { preferredLanguages: ['xx-YY'] });
    expect(await screen.findByRole('button', { name: 'Languages: All languages' })).toBeInTheDocument();
  });

  it('a stored choice wins over the phone languages', async () => {
    localStorage.setItem('ostrel:repo-languages:1', JSON.stringify(['ja']));
    render(many, { preferredLanguages: ['en-US'] });
    expect(await screen.findByRole('button', { name: 'Languages: Japanese' })).toBeInTheDocument();
  });
});
