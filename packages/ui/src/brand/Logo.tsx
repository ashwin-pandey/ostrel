/**
 * The Ostrel mark: a true circle split by a vertical gutter. LOCKED (decision D7, docs/logo/v1):
 * do not redraw or recolour without the user's approval. Colours come from the tokens
 * `--logo-left` (rust) and `--logo-right` (sun); the fallbacks are the locked light values.
 */
export const LOGO_PATHS = {
  left: 'M44 11.22A37 37 0 0 0 44 84.78V70.65A23 23 0 0 1 44 25.35Z',
  right: 'M52 11.22A37 37 0 0 1 52 84.78V70.65A23 23 0 0 0 52 25.35Z',
} as const;

export const LOGO_FILL = { left: 'var(--logo-left, #D9522B)', right: 'var(--logo-right, #FFC11F)' } as const;

/** The two halves, for reuse inside other SVGs (the loader). */
export function LogoShapes() {
  return (
    <>
      <path d={LOGO_PATHS.left} fill={LOGO_FILL.left} />
      <path d={LOGO_PATHS.right} fill={LOGO_FILL.right} />
    </>
  );
}

export function Logo({ size = 96, title }: { size?: number; title?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 96 96"
      width={size}
      height={size}
      {...(title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true })}
    >
      <LogoShapes />
    </svg>
  );
}
