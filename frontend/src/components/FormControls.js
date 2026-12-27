import { createContext, useContext, useId } from 'react';
import { AlertIcon, ChevronDownIcon } from './icons';

// Form controls: Field, TextInput, TextArea, Select, Checkbox and Fieldset,
// all controlled. Styling lives in components.css, tokens only.
//
// Field owns one control's label, hint and error. Its id comes from useId (or
// the caller's `id`) and reaches the control through context, so TextInput,
// TextArea and Select wire id, aria-describedby and aria-invalid themselves.
// The label is tied to the control by that id and sits above it rather than
// wrapping it, so nothing that shares the control's row can leak into the
// label's name: a control that reports its own message (MoneyInput), an
// `action` beside the control (a Copy or a Reset button) or a `meta` chip at
// the end of the label's row (the kind of an assumption). Clicking the label
// still focuses the control.
//
// Fieldset groups controls under one label with an optional action; the label
// names the group for assistive technology and never includes the action.
// Stacked, it keeps the field's own order — the label over its controls and
// the hint under them, saying what they do. `inline` puts that label at the
// head of the row of controls instead, for a dense toolbar's row of chips,
// and the hint then closes the group on a line of its own.
//
// `size="sm"` gives a control the short height for dense toolbars.

const FieldContext = createContext(null);

function Field({ id, label, hint, error, action, meta, children, className = '' }) {
  const ownId = useId();
  const inputId = id || ownId;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const invalid = error != null;
  const describedBy = [hint != null && hintId, invalid && errorId].filter(Boolean).join(' ');
  return (
    <div className={`ds-field${invalid ? ' ds-field--invalid' : ''} ${className}`.trim()}>
      <div className="ds-field-head">
        <label className="ds-field-label-text" htmlFor={inputId}>
          {label}
        </label>
        {meta != null && <span className="ds-field-meta">{meta}</span>}
      </div>
      <FieldContext.Provider value={{ inputId, describedBy: describedBy || undefined, invalid }}>
        {action != null ? (
          <div className="ds-field-row">
            {children}
            {action}
          </div>
        ) : (
          children
        )}
      </FieldContext.Provider>
      {hint != null && (
        <p className="ds-field-hint" id={hintId}>
          {hint}
        </p>
      )}
      {invalid && (
        <p className="ds-field-error" id={errorId} role="alert">
          <AlertIcon size={14} className="ds-field-error-icon" />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}

const withSize = (base, size, className) =>
  `${base}${size === 'sm' ? ' ds-sm' : ''} ${className}`.trim();

function TextInput({ icon, value, onChange, className = '', size, ...rest }) {
  const field = useContext(FieldContext);
  const input = (
    <input
      type="text"
      className={withSize('ds-input', size, className)}
      id={field?.inputId}
      aria-describedby={field?.describedBy}
      aria-invalid={field?.invalid ? 'true' : undefined}
      {...rest}
      value={value}
      onChange={onChange}
    />
  );
  if (icon == null) return input;
  return (
    <span className="ds-text-input">
      <span className="ds-text-input-icon">{icon}</span>
      {input}
    </span>
  );
}

// A multi-line text control with the TextInput's shape and wiring.
function TextArea({ value, onChange, className = '', size, rows, ...rest }) {
  const field = useContext(FieldContext);
  return (
    <textarea
      className={withSize('ds-input ds-textarea', size, className)}
      id={field?.inputId}
      aria-describedby={field?.describedBy}
      aria-invalid={field?.invalid ? 'true' : undefined}
      rows={rows}
      {...rest}
      value={value}
      onChange={onChange}
    />
  );
}

function Select({ options = [], value, onChange, className = '', size, ...rest }) {
  const field = useContext(FieldContext);
  return (
    <span className="ds-select-wrap">
      <select
        className={withSize('ds-select', size, className)}
        id={field?.inputId}
        aria-describedby={field?.describedBy}
        aria-invalid={field?.invalid ? 'true' : undefined}
        {...rest}
        value={value}
        onChange={onChange}
      >
        {options.map((option) => {
          const opt = typeof option === 'string' ? { value: option, label: option } : option;
          return (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          );
        })}
      </select>
      <ChevronDownIcon size={14} className="ds-select-chevron" />
    </span>
  );
}

function Checkbox({ label, description, checked, onChange, className = '', ...rest }) {
  const id = useId();
  const descriptionId = description != null ? `${id}-description` : undefined;
  return (
    <div className={`ds-checkbox ${className}`.trim()}>
      <input
        type="checkbox"
        id={id}
        checked={checked}
        onChange={onChange}
        aria-describedby={descriptionId}
        {...rest}
      />
      <label className="ds-checkbox-label" htmlFor={id}>
        {label}
      </label>
      {description != null && (
        <span className="ds-checkbox-description" id={descriptionId}>
          {description}
        </span>
      )}
    </div>
  );
}

function Fieldset({ label, action, hint, inline = false, children, className = '' }) {
  const id = useId();
  const labelText = label != null ? (
    <span className="ds-fieldset-label" id={id}>
      {label}
    </span>
  ) : null;
  const actionNode = action != null ? <div className="ds-fieldset-action">{action}</div> : null;
  return (
    <div
      className={`ds-fieldset${inline ? ' ds-fieldset--inline' : ''} ${className}`.trim()}
      role="group"
      aria-labelledby={label != null ? id : undefined}
    >
      {inline ? (
        <>
          {labelText}
          {children}
          {actionNode}
          {hint != null && <p className="ds-fieldset-hint">{hint}</p>}
        </>
      ) : (
        <>
          {(label != null || action != null) && (
            <div className="ds-fieldset-head">
              {labelText}
              {actionNode}
            </div>
          )}
          {children}
          {hint != null && <p className="ds-fieldset-hint">{hint}</p>}
        </>
      )}
    </div>
  );
}

export { FieldContext, Field, TextInput, TextArea, Select, Checkbox, Fieldset };
