import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import Stat from '../components/Stat';

describe('Stat', () => {
  it('renders label, value and hint', () => {
    render(<Stat label="Tracked" value="42" hint="sample" />);
    expect(screen.getByText('Tracked')).toBeInTheDocument();
    expect(screen.getByText('42')).toBeInTheDocument();
    expect(screen.getByText('sample')).toBeInTheDocument();
  });
});