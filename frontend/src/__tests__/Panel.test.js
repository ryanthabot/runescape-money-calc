import { describe, it, expect } from 'vitest';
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

  it('carries panel--wide and only that modifier class', () => {
    render(
      <Panel title="Wide" wide>
        Body
      </Panel>
    );
    const panel = screen.getByText('Wide').closest('.panel');
    expect(panel).toHaveClass('panel--wide');
    expect(panel).not.toHaveClass('panel-wide');
    expect(panel).not.toHaveClass('wide');
  });

  it('ignores the dropped body and actionLabel aliases', () => {
    render(
      <Panel title="Panel" body="Stale body" actionLabel="Go" onAction={() => {}}>
        Real body
      </Panel>
    );
    expect(screen.queryByText('Stale body')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Go' })).toBeNull();
    expect(screen.getByText('Real body')).toBeInTheDocument();
    expect(screen.getByText('Panel').closest('.panel')).not.toHaveClass('panel--wide');
  });

  it('names an untitled panel for assistive technology from its label', () => {
    const { container } = render(<Panel label="Filters">Body</Panel>);
    const panel = container.querySelector('.panel');
    expect(panel).toHaveAttribute('aria-label', 'Filters');
    expect(panel.querySelector('header')).toBeNull();
  });

  it('a titled panel is named by its title, never by a label as well', () => {
    const { container } = render(<Panel title="Most traded" label="Ignored">Body</Panel>);
    expect(container.querySelector('.panel')).not.toHaveAttribute('aria-label');
    expect(screen.getByRole('heading', { name: 'Most traded' })).toBeInTheDocument();
  });

  it('carries panel--hero when it is the tile that leads a page, and only when asked', () => {
    const { container } = render(<Panel hero title="Instant buy">Body</Panel>);
    expect(screen.getByText('Instant buy').closest('.panel')).toHaveClass('panel--hero');
    expect(container.querySelector('.panel')).not.toHaveAttribute('aria-label');
  });
});
