import { InboxIcon } from './icons';

// Designed empty state: ghost icon in a stamped circle, a title, a hint and
// an optional action. Emptiness is an invitation to act, not an apology.
function EmptyState({ icon: Icon = InboxIcon, title, hint, actionLabel, onAction, actionDisabled = false, children }) {
  return (
    <div className="empty-state">
      <div className="empty-state-icon">
        <Icon size={28} />
      </div>
      {title && <h3 className="empty-state-title">{title}</h3>}
      {hint && <p className="empty-state-hint">{hint}</p>}
      {actionLabel && onAction && (
        <button type="button" className="empty-state-action" onClick={onAction} disabled={actionDisabled}>
          {actionLabel}
        </button>
      )}
      {children}
    </div>
  );
}

export default EmptyState;
