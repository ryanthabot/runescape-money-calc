import { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MoneyInput from '../components/MoneyInput';

// Controlled harness: records the text the field holds and the last gp value
// it emitted, so a test can see exactly what a page would send to the API.
function Harness({ min }) {
  const [text, setText] = useState('');
  const [gp, setGp] = useState('unset');
  return (
    <>
      <MoneyInput
        id="amount"
        label="Amount"
        value={text}
        onChange={setText}
        onGpChange={setGp}
        min={min}
      />
      <output data-testid="gp">{String(gp)}</output>
    </>
  );
}

describe('MoneyInput', () => {
  it('keeps the typed shorthand visible and emits the parsed number', async () => {
    render(<Harness />);
    const input = screen.getByLabelText('Amount');
    await userEvent.type(input, '2.5m');

    expect(input).toHaveValue('2.5m');
    expect(screen.getByTestId('gp')).toHaveTextContent('2500000');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('accepts a grouped price with a gp suffix', async () => {
    render(<Harness />);
    await userEvent.type(screen.getByLabelText('Amount'), '1,234,567 gp');
    expect(screen.getByTestId('gp')).toHaveTextContent('1234567');
  });

  it('shows an inline message for unparseable text and emits nothing', async () => {
    render(<Harness />);
    const input = screen.getByLabelText('Amount');
    await userEvent.type(input, 'abc');

    expect(input).toHaveValue('abc');
    expect(screen.getByRole('alert')).toHaveTextContent('is not a gp amount');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('gp')).toHaveTextContent('null');
  });

  it('enforces the minimum and clears the message once valid', async () => {
    render(<Harness min={1} />);
    const input = screen.getByLabelText('Amount');

    await userEvent.type(input, '0');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter at least 1 gp.');
    expect(screen.getByTestId('gp')).toHaveTextContent('null');

    await userEvent.clear(input);
    await userEvent.type(input, '500k');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('gp')).toHaveTextContent('500000');
  });

  it('emits null for an empty field', async () => {
    render(<Harness />);
    const input = screen.getByLabelText('Amount');
    await userEvent.type(input, '500');
    await userEvent.clear(input);

    expect(screen.getByTestId('gp')).toHaveTextContent('null');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
