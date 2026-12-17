import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ItemIcon from '../components/ItemIcon';

const RUNE_SWORD = 'https://runescape.wiki/w/Special:FilePath/Rune_sword.png';
const DRAGON_SCIMITAR = 'https://runescape.wiki/w/Special:FilePath/Dragon_scimitar.png';

describe('ItemIcon', () => {
  it('renders an img with the given src and alt', () => {
    render(<ItemIcon src={RUNE_SWORD} name="Rune sword" alt="Rune sword sprite" />);
    const img = screen.getByRole('img', { name: 'Rune sword sprite' });
    expect(img).toHaveAttribute('src', RUNE_SWORD);
  });

  it('renders the fallback tile with the uppercased first letter when there is no src', () => {
    render(<ItemIcon name="rune sword" />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByText('R')).toBeInTheDocument();
  });

  it('falls back to "?" when there is no src and no name', () => {
    render(<ItemIcon />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByText('?')).toBeInTheDocument();
  });

  it('swaps to the fallback tile when the image errors', () => {
    render(<ItemIcon src={RUNE_SWORD} name="Rune sword" alt="Rune sword sprite" />);
    fireEvent.error(screen.getByRole('img', { name: 'Rune sword sprite' }));
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByText('R')).toBeInTheDocument();
  });

  it('shows the image again when a new src arrives after a failure', () => {
    const { rerender } = render(
      <ItemIcon src={RUNE_SWORD} name="Rune sword" alt="Rune sword sprite" />
    );
    fireEvent.error(screen.getByRole('img', { name: 'Rune sword sprite' }));
    expect(screen.getByText('R')).toBeInTheDocument();

    rerender(
      <ItemIcon src={DRAGON_SCIMITAR} name="Dragon scimitar" alt="Dragon scimitar sprite" />
    );
    const img = screen.getByRole('img', { name: 'Dragon scimitar sprite' });
    expect(img).toHaveAttribute('src', DRAGON_SCIMITAR);
    expect(screen.queryByText('R')).not.toBeInTheDocument();
  });
});
