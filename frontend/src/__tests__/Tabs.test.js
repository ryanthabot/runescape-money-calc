import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Tabs from '../components/Tabs';

describe('Tabs', () => {
  it('follows the keyboard pattern and keeps one tab stop', async () => {
    render(
      <Tabs
        tabs={[
          { label: 'One', content: 'Content one' },
          { label: 'Two', content: 'Content two' },
          { label: 'Three', content: 'Content three' },
        ]}
      />
    );
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(3);
    expect(tabs[0]).toHaveAttribute('tabindex', '0');
    expect(tabs[1]).toHaveAttribute('tabindex', '-1');

    tabs[0].focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Two' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Content two')).toBeInTheDocument();

    await userEvent.keyboard('{Home}');
    expect(screen.getByRole('tab', { name: 'One' })).toHaveAttribute('aria-selected', 'true');

    await userEvent.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Three' })).toHaveAttribute('aria-selected', 'true');
  });

  it('keeps ids distinct across instances', () => {
    render(
      <>
        <Tabs tabs={[{ label: 'A', content: 'Panel A' }, { label: 'B', content: 'Panel B' }]} />
        <Tabs tabs={[{ label: 'C', content: 'Panel C' }, { label: 'D', content: 'Panel D' }]} />
      </>
    );
    const tabs = screen.getAllByRole('tab');
    const ids = tabs.map((t) => t.id);
    expect(new Set(ids).size).toBe(4);
    const panels = screen.getAllByRole('tabpanel');
    panels.forEach((panel) => {
      const labelId = panel.getAttribute('aria-labelledby');
      expect(labelId).toBeTruthy();
      const tab = document.getElementById(labelId);
      expect(tab).not.toBeNull();
      expect(tab.getAttribute('aria-selected')).toBe('true');
    });
  });

  it('ignores the dropped title/body aliases', () => {
    render(<Tabs tabs={[{ title: 'X', body: 'Y' }]} />);
    expect(screen.queryByRole('tab', { name: 'X' })).toBeNull();
    expect(screen.queryByText('Y')).toBeNull();
  });

  it('fills the height its container gives it when asked: the list stays and the panel is the part that scrolls', () => {
    const { container, rerender } = render(<Tabs fill tabs={[{ label: 'A', content: 'Panel A' }]} />);
    const root = container.querySelector('.tabs');
    expect(root).toHaveClass('tabs--fill');
    expect(root.querySelector('.tabs-list')).not.toHaveClass('tabs--fill');
    expect(root.querySelector('.tabs-panel')).toHaveTextContent('Panel A');

    // An ordinary column unless asked.
    rerender(<Tabs tabs={[{ label: 'A', content: 'Panel A' }]} />);
    expect(container.querySelector('.tabs')).not.toHaveClass('tabs--fill');
  });
});