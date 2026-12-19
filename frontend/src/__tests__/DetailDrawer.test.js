import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as api from '../api';
vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import DetailDrawer from '../components/DetailDrawer';
import WikiLink from '../components/WikiLink';

const WIKI_URL = 'https://runescape.wiki/w/Abyssal%20whip';
const ITEM = { id: 4151, name: 'Abyssal whip', icon: null };

const BASE_PROPS = {
  item: ITEM,
  label: 'Abyssal whip details',
  subtitle: <span className="members-badge is-members">Members</span>,
  stats: [
    { label: 'GE price', value: '100 gp' },
    { label: 'Profit per cast', value: '+90 gp', className: 'trend-positive' }
  ],
  links: <WikiLink href={WIKI_URL} />,
  historyTitle: 'Price history (last 90 days)',
  historyItemId: 4151
};

function renderDrawer(props = {}) {
  const onClose = vi.fn();
  const view = render(<DetailDrawer {...BASE_PROPS} onClose={onClose} {...props} />);
  return { onClose, view };
}

beforeEach(() => {
  api.getItemHistory.mockResolvedValue({ data: { points: [] } });
});

describe('DetailDrawer', () => {
  it('renders the dialog frame: aria-label, item header, subtitle and close button', () => {
    const { view } = renderDrawer();
    const drawer = screen.getByRole('dialog', { name: 'Abyssal whip details' });
    expect(drawer).toHaveClass('detail-drawer');
    expect(within(drawer).getByRole('heading', { name: 'Abyssal whip' })).toHaveClass('drawer-name');
    expect(within(drawer).getByText('Members')).toHaveClass('members-badge');
    expect(within(drawer).getByRole('button', { name: 'Close details' })).toHaveClass('drawer-close');
    expect(view.container.querySelector('.drawer-backdrop')).toBeInTheDocument();
  });

  it('renders one stat row per entry, with the tone class only where given', () => {
    renderDrawer();
    const drawer = screen.getByRole('dialog', { name: 'Abyssal whip details' });
    const rows = within(drawer).getAllByRole('term');
    expect(rows.map((dt) => dt.textContent)).toEqual(['GE price', 'Profit per cast']);
    const plain = within(drawer).getByText('100 gp');
    expect(plain).not.toHaveAttribute('class');
    expect(within(drawer).getByText('+90 gp')).toHaveClass('trend-positive');
  });

  it('renders the note, the wiki links and the history section, and fetches the chart by id', () => {
    renderDrawer({
      note: 'Finite stock numbers show the shop\'s restock per 4 hours.',
      links: (
        <div className="drawer-links">
          <WikiLink href={WIKI_URL} />
          <WikiLink href={WIKI_URL} label="View this shop on wiki" />
        </div>
      )
    });
    const drawer = screen.getByRole('dialog', { name: 'Abyssal whip details' });
    expect(within(drawer).getByText("Finite stock numbers show the shop's restock per 4 hours.")).toBeInTheDocument();
    expect(within(drawer).getByRole('link', { name: 'View on wiki' })).toHaveAttribute('href', WIKI_URL);
    expect(within(drawer).getByRole('link', { name: 'View this shop on wiki' })).toBeInTheDocument();
    expect(within(drawer).getByRole('heading', { name: 'Price history (last 90 days)' })).toHaveClass(
      'drawer-section-title'
    );
    expect(api.getItemHistory).toHaveBeenCalledWith(4151);
  });

  it('renders without the optional slots', () => {
    renderDrawer({ note: undefined, links: undefined, historyItemId: undefined, historyTitle: undefined });
    const drawer = screen.getByRole('dialog', { name: 'Abyssal whip details' });
    expect(drawer.querySelector('.drawer-note')).toBeNull();
    expect(drawer.querySelector('.drawer-links')).toBeNull();
    expect(within(drawer).queryByRole('heading', { name: /history/i })).toBeNull();
    expect(api.getItemHistory).not.toHaveBeenCalled();
  });

  it('closes on Escape', async () => {
    const user = userEvent.setup();
    const { onClose } = renderDrawer();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on a click on the backdrop, but not on a click inside the drawer', async () => {
    const { onClose, view } = renderDrawer();
    fireEvent.click(view.container.querySelector('.drawer-backdrop'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('dialog', { name: 'Abyssal whip details' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on the close button', async () => {
    const user = userEvent.setup();
    const { onClose } = renderDrawer();
    await user.click(screen.getByRole('button', { name: 'Close details' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('moves focus to the close button on mount and hands it back on unmount', async () => {
    const user = userEvent.setup();
    const opener = document.createElement('button');
    opener.textContent = 'Open details';
    document.body.appendChild(opener);
    opener.focus();

    const { onClose, view } = renderDrawer();
    expect(screen.getByRole('button', { name: 'Close details' })).toHaveFocus();

    // The page answers onClose by taking the drawer down; the drawer hands
    // focus back to the element that had it before it opened.
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(opener).toHaveFocus();

    opener.remove();
  });

  it('keeps the Escape effect across parent re-renders without moving focus', async () => {
    const user = userEvent.setup();
    const firstOnClose = vi.fn();
    const secondOnClose = vi.fn();
    const { rerender } = render(
      <DetailDrawer {...BASE_PROPS} onClose={firstOnClose} stats={[{ label: 'GE price', value: '100 gp' }]} />
    );
    expect(screen.getByRole('button', { name: 'Close details' })).toHaveFocus();

    // A parent re-render (a new onClose identity, as pages create one every
    // render) must not re-run the mount effect: focus stays where the user
    // put it, and Escape still closes — through the latest onClose.
    screen.getByRole('link', { name: 'View on wiki' }).focus();
    rerender(
      <DetailDrawer {...BASE_PROPS} onClose={secondOnClose} stats={[{ label: 'GE price', value: '101 gp' }]} />
    );
    expect(screen.getByRole('button', { name: 'Close details' })).not.toHaveFocus();
    expect(screen.getByRole('link', { name: 'View on wiki' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(secondOnClose).toHaveBeenCalledTimes(1);
    expect(firstOnClose).not.toHaveBeenCalled();
  });
});
