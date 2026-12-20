import { forwardRef, useContext, useId, useState } from 'react';
import { parseGp } from '../money';
import { FieldContext } from './FormControls';

// A price field that accepts the short forms players actually type: 500,
// 1,234,567, 500k, 2.5m, 1b. The typed text stays visible; while it does not
// parse, an inline message explains the format and no value is reported, so
// the page sends no filter until the field is valid again.
//
// `onValueChange(value, status)` reports every edit: `value` is the parsed gp
// (a number, or null for empty or unparseable text) and `status` says which —
// 'empty', 'valid' or 'invalid' — so a page can treat a cleared field
// differently from a wrong one. Pass `allowDecimals` when the field takes a
// rate or an assumption rather than an amount of coins (`19.5` stays `19.5`).
// `errorText` reports a problem the page itself found with an otherwise valid
// value — a bound, say — through the same inline message and aria wiring as a
// parse error; a parse error wins while both stand.
//
// Inside a Field the control takes the field's id and description unless the
// caller names its own, so the field's label finds it without wrapping it: the
// control's own message is never part of its name.
const MoneyInput = forwardRef(function MoneyInput(
  {
    id,
    className = '',
    placeholder = 'any',
    defaultValue = '',
    allowDecimals = false,
    errorText = null,
    onValueChange,
    'aria-label': ariaLabel,
    'aria-describedby': ariaDescribedby,
  },
  ref
) {
  const field = useContext(FieldContext);
  const autoId = useId();
  const inputId = id || field?.inputId || autoId;
  const errorId = `${inputId}-error`;
  const [text, setText] = useState(defaultValue);
  const [error, setError] = useState(null);

  const handleChange = (event) => {
    const next = event.target.value;
    setText(next);
    try {
      const gp = parseGp(next, { decimals: allowDecimals });
      setError(null);
      onValueChange?.(gp, gp === null ? 'empty' : 'valid');
    } catch (parseError) {
      setError(parseError.message);
      onValueChange?.(null, 'invalid');
    }
  };

  const message = error || errorText;
  // The control's own message replaces the field's hint as the control's
  // description while it stands: the hint would name a figure not in use.
  const describedBy =
    [message ? errorId : null, ariaDescribedby, message ? null : field?.describedBy]
      .filter(Boolean)
      .join(' ') || undefined;
  const invalid = Boolean(message) || Boolean(field?.invalid);

  return (
    <>
      <input
        ref={ref}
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
        aria-invalid={invalid ? 'true' : undefined}
        aria-describedby={describedBy}
      />
      {message && (
        <span id={errorId} className="money-input-error" role="alert">
          {message}
        </span>
      )}
    </>
  );
});

export default MoneyInput;
