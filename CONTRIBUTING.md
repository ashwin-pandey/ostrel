# Contributing to Ostrel

Ostrel is a reader that ships **no sources and no default repository**. To keep it that way:

- Pull requests that add a source package, a source or site name, or a repository index URL are closed without review.
- Test fixtures and examples may only use the reserved domain `example.invalid`.
- The CI guardrail (`pnpm guard`) fails the build on bundled sources, repository URLs and hard-coded trusted keys.
- Every change starts with a failing test, and `pnpm build`, `pnpm test`, `pnpm lint` and `pnpm guard` must pass.
- Commits are small and follow `type(scope): summary`. Do not add co-author or attribution trailers.

Read the project overview in the workspace documentation before large changes.
