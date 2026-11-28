import { BookOpen, Plus } from 'lucide-react';
import { useNavigate } from 'react-router';
import { routes } from '../../routes';

/** First run (mock 01): the app ships no sources and suggests none, so no names and no addresses here. */
export function EmptyLibrary() {
  const navigate = useNavigate();
  return (
    <main className="screen">
      <h1 className="large-title">Library</h1>
      <div className="empty">
        <div className="empty__icon">
          <BookOpen size={40} strokeWidth={1.5} aria-hidden="true" />
        </div>
        <h2>No sources yet</h2>
        <p>This app doesn&apos;t include any sources. You add your own, from a repository you choose.</p>
        <button type="button" className="btn btn--primary btn--block" onClick={() => navigate(routes.browse)}>
          <Plus size={18} strokeWidth={1.5} aria-hidden="true" />
          Add a repository
        </button>
      </div>
    </main>
  );
}
