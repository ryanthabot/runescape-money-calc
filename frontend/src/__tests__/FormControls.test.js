import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Field, TextInput, Select, Checkbox } from '../components/FormControls';
import MoneyInput from '../components/MoneyInput';

describe('FormControls', () => {
  it('wires the label to the control and stays controlled', async () => {
    const onChange = vi.fn();
    render(
      <Field label="Item name">
        <TextInput value="" onChange={onChange} />
      </Field>
    );
    const input = screen.getByLabelText('Item name');
    await userEvent.type(input, 'a');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('wires hint and error ids into aria-describedby and sets aria-invalid', () => {
    render(
      <Field label="Min price" hint="Like 500k." error="Enter a valid price.">
        <TextInput value="" onChange={() => {}} />
      </Field>
    );
    const input = screen.getByLabelText('Min price');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    const hint = screen.getByText('Like 500k.');
    const error = screen.getByRole('alert');
    expect(input.getAttribute('aria-describedby')).toBe(`${hint.id} ${error.id}`);
  });

  it('marks the whole field invalid while there is an error, and not before', () => {
    const { rerender } = render(
      <Field label="Min price" error="Enter a valid price.">
        <TextInput value="" onChange={() => {}} />
      </Field>
    );
    const field = screen.getByLabelText('Min price').closest('.ds-field');
    expect(field).toHaveClass('ds-field--invalid');
    rerender(
      <Field label="Min price">
        <TextInput value="" onChange={() => {}} />
      </Field>
    );
    expect(screen.getByLabelText('Min price').closest('.ds-field')).not.toHaveClass('ds-field--invalid');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('describes only the hint while there is no error', () => {
    render(
      <Field label="Min price" hint="Like 500k.">
        <TextInput value="" onChange={() => {}} />
      </Field>
    );
    const input = screen.getByLabelText('Min price');
    expect(input).not.toHaveAttribute('aria-invalid');
    const hint = screen.getByText('Like 500k.');
    expect(input.getAttribute('aria-describedby')).toBe(hint.id);
  });

  it('renders the error as an alert', () => {
    render(
      <Field label="Min price" error="Enter a valid price.">
        <TextInput value="" onChange={() => {}} />
      </Field>
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid price.');
  });

  it('TextInput takes a leading icon', () => {
    render(
      <Field label="Item name">
        <TextInput
          icon={<span data-testid="lead-icon" />}
          value=""
          onChange={() => {}}
        />
      </Field>
    );
    expect(screen.getByTestId('lead-icon')).toBeInTheDocument();
    expect(screen.getByLabelText('Item name')).toBeInTheDocument();
  });

  it('Select is controlled and renders string and pair options', async () => {
    const onChange = vi.fn();
    render(
      <Field label="Category">
        <Select
          value="Armour"
          onChange={onChange}
          options={['Weapons', 'Armour', { value: 'mats', label: 'Materials' }]}
        />
      </Field>
    );
    const select = screen.getByLabelText('Category');
    expect(select).toHaveValue('Armour');
    expect(screen.getByRole('option', { name: 'Materials' })).toBeInTheDocument();
    await userEvent.selectOptions(select, 'Weapons');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('Select keeps its own class and adds the chevron beside it', () => {
    const { container } = render(<Select className="mine" value="" onChange={() => {}} options={['A']} />);
    const select = screen.getByRole('combobox');
    expect(select).toHaveClass('ds-select');
    expect(select).toHaveClass('mine');
    // One decorative chevron after the select: the icon set's, not the browser's.
    const chevron = container.querySelector('.ds-select-chevron');
    expect(chevron).toBeInTheDocument();
    expect(chevron).toHaveAttribute('aria-hidden', 'true');
    expect(select.nextElementSibling).toBe(chevron);
  });

  it('size="sm" gives a text input and a select the short control class', () => {
    render(
      <>
        <Field label="A">
          <TextInput size="sm" value="" onChange={() => {}} />
        </Field>
        <Field label="B">
          <Select size="sm" value="" onChange={() => {}} options={['A']} />
        </Field>
        <Field label="C">
          <TextInput value="" onChange={() => {}} />
        </Field>
      </>
    );
    expect(screen.getByLabelText('A')).toHaveClass('ds-input', 'ds-sm');
    expect(screen.getByLabelText('B')).toHaveClass('ds-select', 'ds-sm');
    expect(screen.getByLabelText('C')).not.toHaveClass('ds-sm');
  });

  it('an extra class is added to the control class, never replaces it', () => {
    render(<Field label="A"><TextInput className="mine" value="" onChange={() => {}} /></Field>);
    expect(screen.getByLabelText('A')).toHaveClass('ds-input', 'mine');
  });

  it('Checkbox is controlled and describes itself', async () => {
    const onChange = vi.fn();
    render(
      <Checkbox
        label="Members only"
        description="Hide free-to-play items."
        checked={false}
        onChange={onChange}
      />
    );
    const box = screen.getByRole('checkbox', { name: 'Members only' });
    expect(box).not.toBeChecked();
    const description = screen.getByText('Hide free-to-play items.');
    expect(box.getAttribute('aria-describedby')).toBe(description.id);
    await userEvent.click(box);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('a Field wraps MoneyInput without changes', () => {
    render(
      <Field label="Min price">
        <MoneyInput onValueChange={() => {}} />
      </Field>
    );
    expect(screen.getByLabelText('Min price')).toBeInTheDocument();
  });

  it('names a MoneyInput by the field label alone, with its own message as a description', async () => {
    render(
      <Field label="Max price">
        <MoneyInput className="ds-input" onValueChange={() => {}} />
      </Field>
    );
    const input = screen.getByLabelText('Max price');
    expect(input).toHaveAccessibleName('Max price');

    // The message renders inside the wrapping label: it must describe the
    // control, never become part of its name.
    await userEvent.type(input, 'abc');
    const message = screen.getByRole('alert');
    expect(message).toHaveTextContent(/Enter gp as a number, like 500, 500k or 2\.5m/i);
    expect(input).toHaveAccessibleName('Max price');
    expect(input).toHaveAccessibleDescription(message.textContent);
    expect(input.getAttribute('aria-describedby')).toBe(message.id);
  });

  it('a MoneyInput in a field with a hint describes itself by both', () => {
    render(
      <Field label="Max price" hint="Like 500k or 2.5m.">
        <MoneyInput className="ds-input" onValueChange={() => {}} />
      </Field>
    );
    const input = screen.getByLabelText('Max price');
    const hint = screen.getByText('Like 500k or 2.5m.');
    expect(input).toHaveAccessibleName('Max price');
    expect(input.getAttribute('aria-describedby')).toBe(hint.id);
  });

  it('a MoneyInput outside a Field still names itself from an aria-label or a wrapping label', () => {
    render(
      <>
        <MoneyInput aria-label="Min profit" onValueChange={() => {}} />
        <label>
          Min volume
          <MoneyInput onValueChange={() => {}} />
        </label>
      </>
    );
    expect(screen.getByLabelText('Min profit')).not.toHaveAttribute('aria-labelledby');
    expect(screen.getByLabelText('Min volume')).not.toHaveAttribute('aria-labelledby');
  });
});
