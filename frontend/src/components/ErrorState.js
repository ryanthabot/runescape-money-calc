// Error state: a message and a Retry control. Errors offer a retry.
function ErrorState({ message, onRetry, children, className = '' }) {
  return (
    <div className={`error-state ${className}`.trim()} role="alert">
      {message != null && <p className="error-state-message">{message}</p>}
      <button type="button" className="error-state-retry" onClick={onRetry}>
        Retry
      </button>
      {children}
    </div>
  );
}

export default ErrorState;
export { ErrorState };
