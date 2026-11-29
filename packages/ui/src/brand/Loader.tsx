import { LogoShapes } from './Logo';

/**
 * The loading indicator: the split o turning once every 1.2 s (the pulse for reduced motion is in
 * theme/shell.css). Built once here and used everywhere; screens never draw their own spinner.
 */
export function Loader({ size = 48, label = 'Loading', decorative = false }: { size?: number; label?: string; /** Hidden from assistive technology: something around it already says what is busy. */ decorative?: boolean }) {
  return (
    <span {...(decorative ? { 'aria-hidden': true } : { role: 'status', 'aria-label': label })} className="ostrel-loader">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" width={size} height={size} aria-hidden="true">
        <g className="ostrel-loader-spin">
          <LogoShapes />
        </g>
      </svg>
    </span>
  );
}
