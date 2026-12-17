import { useId, useState } from 'react';
import { parseGp } from '../money';

// A price field that accepts the short forms players actually type: 500,
// 1,234,567, 500k, 2.5m, 1b. The typed text stays visible; while it does not
// parse, an inline message explains the format and no value is reported, so the
// page sends no filter until the field is valid again.
function MoneyInput({
  id,
  className = '',
  placeholder = 'any',
  defaultValue = '',
  onValueChange,
  'aria-label': ariaLabel,
}) {
  const autoId = useId();
  const inputId = id || autoId;
  const errorId = `${inputId}-error`;
  const [text, setText] = useState(defaultValue);
  const [error, setError] = useState(null);

  const handleChange = (event) => {
    const next = event.target.value;
    setText(next);
    try {
      const gp = parseGp(next);
      setError(null);
      onValueChange?.(gp);
    } catch (parseError) {
      setError(parseError.message);
      onValueChange?.(null);
    }
  };

  return (
    <>
      <input
        id={inputId}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        className={className || undefined}
        placeholder={placeholder}
        value={text}
        onChange={handleChange}
        aria-label={ariaLabel}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={error ? errorId : undefined}
      />
      {error && (
        <span id={errorId} className="money-input-error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}

export default MoneyInput;
