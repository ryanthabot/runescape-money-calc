// Error state: a message and a Retry control. Errors offer a retry.
function ErrorState({ message, onRetry, retryLabel, retryText, buttonLabel, children, className = '' }) {
  const label = retryLabel || retryText || buttonLabel || 'Retry';
  const handleRetry = () => {
    if (onRetry) onRetry();
  };
  return (
    <div className={`error-state ${className}`.trim()} role="alert">
      {message != null && <p className="error-state-message">{message}</p>}
      <button
        type="button"
        className="error-state-retry"
        onClick={handleRetry}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            handleRetry();
          }
        }}
      >
        {label}
      </button>
      {children}
    </div>
  );
}

export default ErrorState;
export { ErrorState };