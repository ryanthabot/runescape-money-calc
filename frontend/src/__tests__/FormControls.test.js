import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Field, TextInput, TextArea, Select, Checkbox, Fieldset } from '../components/FormControls';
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

  it('a Field names a MoneyInput by its label', () => {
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

    // The message describes the control; it is never part of its name.
    await userEvent.type(input, 'abc');
    const message = screen.getByRole('alert');
    expect(message).toHaveTextContent(/Enter gp as a number, like 500, 500k or 2\.5m/i);
    expect(input).toHaveAccessibleName('Max price');
    expect(input).toHaveAccessibleDescription(message.textContent);
    expect(input.getAttribute('aria-describedby')).toBe(message.id);
  });

  it('a MoneyInput in a field with a hint takes the hint as its description', () => {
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

describe('FormControls: the field row, the meta chip, the textarea and the fieldset', () => {
  it('ties the label to the control by its id, with the action beside the control and outside the label', async () => {
    const onAction = vi.fn();
    const { container } = render(
      <Field
        label="Share link"
        action={
          <button type="button" onClick={onAction}>
            Copy
          </button>
        }
      >
        <TextInput defaultValue="rs" onChange={() => {}} readOnly />
      </Field>
    );
    const input = screen.getByLabelText('Share link');
    expect(input).toHaveAccessibleName('Share link');
    const label = screen.getByText('Share link');
    expect(label).toHaveAttribute('for', input.id);
    expect(label.tagName).toBe('LABEL');

    const action = screen.getByRole('button', { name: 'Copy' });
    expect(label).not.toContainElement(action);
    expect(action.closest('.ds-field-row')).toBe(input.closest('.ds-field-row'));
    expect(screen.queryByRole('alert')).toBeNull();
    await userEvent.click(action);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(container.querySelector('label button')).toBeNull();
  });

  it('a meta chip sits at the end of the label row and is no part of the control’s name', () => {
    render(
      <Field label="Charge cost" meta={<span>user-entered</span>}>
        <TextInput value="" onChange={() => {}} />
      </Field>
    );
    expect(screen.getByLabelText('Charge cost')).toHaveAccessibleName('Charge cost');
    expect(screen.getByText('user-entered').closest('.ds-field-meta')).not.toBeNull();
    expect(screen.getByText('Charge cost')).not.toContainElement(screen.getByText('user-entered'));
  });

  it('an id names the control, so a page can tie its own things to it', () => {
    render(
      <Field id="charge-cost" label="Charge cost" hint="Like 20.">
        <TextInput value="" onChange={() => {}} />
      </Field>
    );
    const input = screen.getByLabelText('Charge cost');
    expect(input).toHaveAttribute('id', 'charge-cost');
    expect(input).toHaveAttribute('aria-describedby', 'charge-cost-hint');
  });

  it('TextArea is a multi-line control with the same wiring as TextInput', () => {
    const onChange = vi.fn();
    render(
      <Field label="Description" hint="Optional.">
        <TextArea value="a" onChange={onChange} rows={4} maxLength={50} />
      </Field>
    );
    const area = screen.getByLabelText('Description');
    expect(area.tagName).toBe('TEXTAREA');
    expect(area).toHaveClass('ds-input', 'ds-textarea');
    expect(area).toHaveAttribute('rows', '4');
    expect(area).toHaveAttribute('maxlength', '50');
    expect(area).toHaveAttribute('aria-describedby', screen.getByText('Optional.').id);
  });

  it('MoneyInput inside a Field takes the field’s id and hint, and its own message never joins its name', async () => {
    render(
      <Field label="Charge cost" hint="Like 20.">
        <MoneyInput onValueChange={() => {}} allowDecimals />
      </Field>
    );
    const input = screen.getByLabelText('Charge cost');
    expect(input.id).toBe(screen.getByText('Charge cost').getAttribute('for'));
    expect(input).toHaveAttribute('aria-describedby', screen.getByText('Like 20.').id);

    await userEvent.type(input, 'x');
    // The message is an alert of its own and the control's only description;
    // the label still names the control, and nothing else does.
    expect(screen.getByRole('alert')).toHaveTextContent(/500, 500k or 2\.5m/i);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Charge cost')).toBe(input);
    expect(input.getAttribute('aria-describedby')).toMatch(/-error$/);
  });

  it('a Field error marks a MoneyInput too', () => {
    render(
      <Field label="Charge cost" error="Out of range.">
        <MoneyInput onValueChange={() => {}} />
      </Field>
    );
    expect(screen.getByLabelText('Charge cost')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Out of range.');
  });

  it('Fieldset names the group by its label alone, with its action beside the label', () => {
    const onAction = vi.fn();
    render(
      <Fieldset
        label="Inputs (2)"
        hint="What one iteration consumes."
        action={
          <button type="button" onClick={onAction}>
            Add item
          </button>
        }
      >
        <Field label="Quantity">
          <TextInput value="" onChange={() => {}} />
        </Field>
      </Fieldset>
    );
    const group = screen.getByRole('group', { name: 'Inputs (2)' });
    const add = screen.getByRole('button', { name: 'Add item' });
    expect(group).toContainElement(add);
    expect(screen.getByText('Inputs (2)')).not.toContainElement(add);
    expect(within(group).getByText('What one iteration consumes.')).toBeInTheDocument();
  });

  // The field's own order, for a group too (the Settings page's groups, section
  // 6.20 of the direction): the label over its controls, the hint under them.
  it('Fieldset keeps its hint under its controls when stacked, and closing the row when inline', () => {
    const { rerender } = render(
      <Fieldset label="Layout" hint="How every page arranges its content.">
        <Field label="A control">
          <TextInput value="" onChange={() => {}} />
        </Field>
      </Fieldset>
    );
    const stacked = screen.getByRole('group', { name: 'Layout' });
    const hint = within(stacked).getByText('How every page arranges its content.');
    // compareDocumentPosition: the hint follows the control (DOCUMENT_POSITION_FOLLOWING = 4).
    expect(
      within(stacked).getByLabelText('A control').compareDocumentPosition(hint) & 4
    ).toBeTruthy();
    expect(stacked.lastElementChild).toBe(hint);

    rerender(
      <Fieldset inline label="Signals" hint="An item shows when it carries any chosen signal.">
        <Checkbox label="Surge" />
      </Fieldset>
    );
    const inline = screen.getByRole('group', { name: 'Signals' });
    expect(inline.firstElementChild).toHaveClass('ds-fieldset-label');
    expect(inline.lastElementChild).toHaveTextContent('An item shows when it carries any chosen signal.');
  });
});
