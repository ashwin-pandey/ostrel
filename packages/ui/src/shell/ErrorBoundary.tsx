import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ErrorScreen } from './ErrorScreen';

type Props = { children: ReactNode };
type State = { failed: boolean };

/**
 * Catches a crash in any screen and shows a retryable error instead of a blank page.
 * The message of the error is never shown: it may contain text that came from a source.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('screen crashed', error, info.componentStack);
  }

  private retry = () => this.setState({ failed: false });

  override render(): ReactNode {
    if (this.state.failed) {
      return <ErrorScreen title="Something went wrong" detail="This screen could not be shown." onRetry={this.retry} />;
    }
    return this.props.children;
  }
}
