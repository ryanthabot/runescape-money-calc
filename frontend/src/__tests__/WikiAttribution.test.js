import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import WikiAttribution from '../components/WikiAttribution';

describe('WikiAttribution', () => {
  it('renders the exact licence line', () => {
    render(<WikiAttribution />);
    expect(screen.getByText('Data from the RuneScape Wiki')).toBeInTheDocument();
  });
});
