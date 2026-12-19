import { createContext, useContext, useId } from 'react';
import { AlertIcon, ChevronDownIcon } from './icons';

// Form controls: Field, TextInput, Select and Checkbox, all controlled.
// Field owns one control's label, hint and error. Its id comes from useId and
// reaches the control through context, so TextInput and Select wire
// aria-describedby and aria-invalid themselves and the error reads as an
// alert. The label wraps the control — the pattern every page stylesheet
// already uses — so controls that manage their own aria wiring (MoneyInput)
// drop in unchanged; inside a Field, MoneyInput also takes the field's label
// as its name, so its own inline error never becomes part of that name.
// `size="sm"` gives a control the short height for dense toolbars. Styling
// lives in components.css, tokens only.

const FieldContext = createContext(null);

function Field({ label, hint, error, children, className = '' }) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const labelId = `${id}-label`;
  const invalid = error != null;
  const describedBy = [hint != null && hintId, invalid && errorId].filter(Boolean).join(' ');
  return (
    <div className={`ds-field${invalid ? ' ds-field--invalid' : ''} ${className}`.trim()}>
      <label className="ds-field-label">
        <span className="ds-field-label-text" id={labelId}>
          {label}
        </span>
        <FieldContext.Provider
          value={{ inputId: id, labelId, describedBy: describedBy || undefined, invalid }}
        >
          {children}
        </FieldContext.Provider>
      </label>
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

export { Field, TextInput, Select, Checkbox, FieldContext };
