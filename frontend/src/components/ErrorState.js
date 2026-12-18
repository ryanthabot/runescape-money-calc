import { AlertIcon } from './icons';

// Error state: what went wrong, in the app's ink, on a quiet red plate, with a
// Retry control. Errors offer a retry; children (a detail, a link) follow the
// message.
function ErrorState({ message, onRetry, children, className = '' }) {
  return (
    <div className={`error-state ${className}`.trim()} role="alert">
      <AlertIcon size={18} className="error-state-icon" />
      <div className="error-state-body">
        {message != null && <p className="error-state-message">{message}</p>}
        {children}
      </div>
      <button type="button" className="ds-btn ds-btn--sm error-state-retry" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

export default ErrorState;
export { ErrorState };
