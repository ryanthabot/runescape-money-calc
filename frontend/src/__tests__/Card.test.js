import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Card from '../components/Card';

describe('Card', () => {
  it('renders title, action and body', () => {
    const onAction = vi.fn();
    render(<Card title="Title" action={<button onClick={onAction}>Action</button>}>Body</Card>);
    expect(screen.getByText('Title')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Action' })).toBeInTheDocument();
    expect(screen.getByText('Body')).toBeInTheDocument();
  });
});