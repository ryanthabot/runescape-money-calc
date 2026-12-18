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
    const error = screen.getByText('Enter a valid price.');
    expect(input.getAttribute('aria-describedby')).toBe(`${hint.id} ${error.id}`);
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
});
