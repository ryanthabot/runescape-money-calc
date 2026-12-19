import { useContext, useId, useState } from 'react';
import { parseGp } from '../money';
import { FieldContext } from './FormControls';

// A price field that accepts the short forms players actually type: 500,
// 1,234,567, 500k, 2.5m, 1b. The typed text stays visible; while it does not
// parse, an inline message explains the format and no value is reported, so the
// page sends no filter until the field is valid again.
//
// Outside a Field it manages its own wiring: an explicit `aria-label` or the
// label that wraps it names it, and the message is its description. Inside a
// Field it also reads the field's context: the field's label names it (so the
// message, which the wrapping label contains, is never part of its name) and
// the field's hint or error describes it.
function MoneyInput({
  id,
  className = '',
  placeholder = 'any',
  defaultValue = '',
  onValueChange,
  'aria-label': ariaLabel,
}) {
  const autoId = useId();
  const field = useContext(FieldContext);
  const inputId = id || field?.inputId || autoId;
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

  const describedBy = [field?.describedBy, error ? errorId : null].filter(Boolean).join(' ');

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
        aria-labelledby={field?.labelId}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={describedBy || undefined}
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
