import { Component, type ReactNode } from 'react';
import { logNote } from '../lib/diagnostics';

interface Props {
  /** What it is, for the log. */
  name: string;
  children: ReactNode;
  /** Another value (another page): tried again. */
  at?: unknown;
  /** Something over the page (player, reader): leaves it. */
  onClose?: () => void;
  /** Small extras (pop-ups): just gone, the rest goes on. */
  quiet?: boolean;
}

/**
 * Keeps one broken part from taking the whole app down: without it, React removes everything and the window stays
 * empty until Lumina is started again.
 */
export class Safe extends Component<Props, { error: Error | null; at: unknown }> {
  state = { error: null as Error | null, at: this.props.at };

  static getDerivedStateFromError(e: unknown) {
    return { error: e instanceof Error ? e : new Error(String(e)) };
  }
  static getDerivedStateFromProps(p: Props, s: { at: unknown }) {
    return p.at !== s.at ? { error: null, at: p.at } : null;
  }
  componentDidCatch(e: unknown, info: { componentStack?: string | null }) {
    logNote('error', `${this.props.name} broke:`, e, (info.componentStack ?? '').split('\n').slice(1, 4).join(' ').replace(/\s+/g, ' '));
  }
  render() {
    const { name, children, onClose, quiet } = this.props;
    if (!this.state.error) return children;
    if (quiet) return null;
    const again = () => this.setState({ error: null });
    return (
      <div className={onClose || name === 'Lumina' ? 'safe over' : 'safe'} role="alert">
        <div className="empty glass">
          <h3>Something went wrong here</h3>
          <p className="muted">Your library and progress are safe. {onClose ? 'Close this and open it again.' : 'Try again, or go on with something else.'}</p>
          <div className="row-actions">
            <button className="btn primary" onClick={name === 'Lumina' ? () => location.reload() : again}>
              Try again
            </button>
            {onClose && (
              <button className="btn glass" onClick={onClose}>
                Close
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
