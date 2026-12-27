import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ChoiceCard from '../components/ChoiceCard';
import Badge from '../components/Badge';

// The shared choice card (docs/design/direction.md, section 6.20): a radio
// whose whole card is the label.

function renderCard(props = {}) {
  render(
    <ChoiceCard
      name="layout"
      value="cards"
      checked
      title="Cards"
      description="A hero card and a card grid."
      {...props}
    />
  );
}

describe('ChoiceCard', () => {
  it('is a radio inside its own label: the card is the control’s name and its target', () => {
    renderCard();
    const radio = screen.getByRole('radio', { name: /^Cards\s*A hero card and a card grid\.$/ });
    const card = radio.closest('label');
    expect(card).toHaveClass('rs-choice-card');
    expect(card).toContainElement(screen.getByText('A hero card and a card grid.'));
    expect(radio).toHaveAttribute('name', 'layout');
    expect(radio).toHaveAttribute('value', 'cards');
  });

  it('checks its radio and marks the card selected together', () => {
    renderCard({ checked: true });
    const radio = screen.getByRole('radio');
    expect(radio).toBeChecked();
    expect(radio.closest('.rs-choice-card')).toHaveClass('is-selected');
  });

  it('is controlled: choosing it calls onChange, and nothing is chosen without it', async () => {
    const onChange = vi.fn();
    render(
      <ChoiceCard
        name="layout"
        value="ledger"
        checked={false}
        onChange={onChange}
        title="Ledger"
        description="Dense tables."
      />
    );
    await userEvent.click(screen.getByText('Ledger'));
    expect(onChange).toHaveBeenCalledTimes(1);
    // Checked is the caller's to set, not the input's.
    expect(screen.getByRole('radio')).not.toBeChecked();
    expect(screen.getByRole('radio').closest('.rs-choice-card')).not.toHaveClass('is-selected');
  });

  it('keeps its figure from assistive technology: the name says what the picture shows', () => {
    renderCard({ figure: <span className="a-preview">□ □ □</span> });
    const figure = screen.getByText('□ □ □');
    expect(figure.closest('.rs-choice-card-figure')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('radio', { name: /^Cards\s*A hero card and a card grid\.$/ })).toBeInTheDocument();
  });

  it('carries an optional badge beside its title, inside the radio’s name', () => {
    renderCard({ badge: <Badge variant="gold">Default</Badge> });
    const head = screen.getByText('Cards').closest('.rs-choice-card-head');
    expect(within(head).getByText('Default')).toHaveClass('rs-badge--gold');
    expect(screen.getByRole('radio', { name: /^Cards\s*Default\s*A hero card and a card grid\.$/ })).toBeInTheDocument();
  });

  it('draws no figure, badge or description it was not given', () => {
    render(<ChoiceCard name="n" value="v" checked onChange={() => {}} title="Only a title" />);
    const card = screen.getByRole('radio').closest('.rs-choice-card');
    expect(card.querySelector('.rs-choice-card-figure')).toBeNull();
    expect(card.querySelector('.rs-badge')).toBeNull();
    expect(card.querySelector('.rs-choice-card-description')).toBeNull();
    expect(screen.getByRole('radio', { name: 'Only a title' })).toBeInTheDocument();
  });

  it('can be disabled, and then does not fire a change', async () => {
    const onChange = vi.fn();
    render(
      <ChoiceCard name="n" value="v" checked={false} disabled onChange={onChange} title="Closed" />
    );
    expect(screen.getByRole('radio')).toBeDisabled();
    await userEvent.click(screen.getByText('Closed'));
    expect(onChange).not.toHaveBeenCalled();
  });
});
