import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import Panel from '../components/Panel';

describe('Panel', () => {
  it('renders title, action and body, and wide', () => {
    render(
      <Panel title="Panel" action={<button>Action</button>} wide>
        Body
      </Panel>
    );
    expect(screen.getByText('Panel')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Action' })).toBeInTheDocument();
    expect(screen.getByText('Body')).toBeInTheDocument();
    // wide class applied
    expect(screen.getByText('Panel').closest('.panel')).toHaveClass('panel--wide');
  });
});