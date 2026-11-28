/** A titled empty tab. Later tasks replace each one with its real screen. */
export function TabScreen({ title, message }: { title: string; message: string }) {
  return (
    <main className="screen">
      <h1 className="large-title">{title}</h1>
      <p className="screen__hint">{message}</p>
    </main>
  );
}
