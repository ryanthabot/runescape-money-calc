import { parseGp } from '../money';

// A gp filter field that accepts the shorthand players type ("500k", "2.5m",
// "1b") while keeping the text exactly as typed. The page hears about a value
// only when it parses: onGpChange gets a plain number, or null for empty or
// invalid text, so an invalid entry never reaches the API.
function validationMessage(text, min) {
  if (!text.trim()) return null;
  try {
    const gp = parseGp(text);
    if (min !== undefined && gp < min) {
      return `Enter at least ${min.toLocaleString()} gp.`;
    }
    return null;
  } catch (err) {
    return err.message;
  }
}

function MoneyInput({
  id,
  label,
  value,
  onChange,
  onGpChange,
  placeholder = 'any',
  min,
  className = ''
}) {
  const message = validationMessage(value, min);
  const messageId = `${id}-message`;

  const handleChange = (event) => {
    const text = event.target.value;
    onChange(text);
    if (!onGpChange) return;
    if (!text.trim()) {
      onGpChange(null);
      return;
    }
    try {
      const gp = parseGp(text);
      onGpChange(min !== undefined && gp < min ? null : gp);
    } catch {
      onGpChange(null);
    }
  };

  return (
    <div className={`filter-field money-field${className ? ` ${className}` : ''}`}>
      <label className="filter-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        className="money-input"
        value={value}
        onChange={handleChange}
        placeholder={placeholder}
        aria-invalid={message ? 'true' : undefined}
        aria-describedby={message ? messageId : undefined}
      />
      {message && (
        <span id={messageId} className="field-error" role="alert">
          {message}
        </span>
      )}
    </div>
  );
}

export default MoneyInput;
