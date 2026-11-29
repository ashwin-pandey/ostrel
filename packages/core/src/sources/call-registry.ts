/**
 * The source calls that are queued or running, per package, so that revoking, disabling or uninstalling a package can
 * cancel them (security review S1-09). Shared by the invoker (which tracks) and the installer (which aborts).
 */
export type CallRegistry = {
  /** Registers a call; returns the function that forgets it again. */
  track(pkgRowId: number, controller: AbortController): () => void;
  /** Aborts the calls of one package, or of every package when no id is given. */
  abort(pkgRowId?: number): void;
};

export function createCallRegistry(): CallRegistry {
  const calls = new Map<number, Set<AbortController>>();
  return {
    track(pkgRowId, controller) {
      let set = calls.get(pkgRowId);
      if (!set) calls.set(pkgRowId, (set = new Set()));
      set.add(controller);
      return () => {
        set.delete(controller);
        if (set.size === 0 && calls.get(pkgRowId) === set) calls.delete(pkgRowId);
      };
    },
    abort(pkgRowId) {
      const targets = pkgRowId === undefined ? [...calls.values()] : [calls.get(pkgRowId) ?? new Set<AbortController>()];
      for (const set of targets) for (const c of [...set]) c.abort();
    },
  };
}
