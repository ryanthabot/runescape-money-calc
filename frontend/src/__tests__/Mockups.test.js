import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ThemeProvider } from '../context/ThemeContext';
import Mockups from '../mockups/Mockups';

const DIRECTIONS = ['a', 'b', 'c'];
const SCREENS = ['home', 'item', 'methods', 'portfolio'];
const HEADING_BY_SCREEN = {
  home: 'Market',
  item: 'Abyssal whip',
  methods: 'Methods',
  portfolio: 'Portfolio',
};

function renderMockups(path = '/mockups/a/home') {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/mockups/:direction/:screen" element={<Mockups />} />
          <Route path="/mockups/:direction" element={<Mockups />} />
          <Route path="/mockups" element={<Mockups />} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>
  );
}

describe('Mockups', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  it('renders the switchers for all three directions and four screens', () => {
    renderMockups();
    expect(screen.getByText('Design mockups')).toBeInTheDocument();
    ['A · Ledger', 'B · Cards', 'C · Panels'].forEach((label) => {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument();
    });
    ['Home / Market', 'Item page', 'Methods', 'Portfolio'].forEach((label) => {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument();
    });
  });

  it('renders each direction and screen without crashing', () => {
    for (const direction of DIRECTIONS) {
      for (const screenId of SCREENS) {
        const { unmount } = renderMockups(`/mockups/${direction}/${screenId}`);
        expect(
          screen.getByRole('heading', { level: 2, name: HEADING_BY_SCREEN[screenId] })
        ).toBeInTheDocument();
        unmount();
      }
    }
  });

  it('changes the active direction and screen when clicked', async () => {
    renderMockups('/mockups/a/home');
    const user = userEvent.setup();

    await user.click(screen.getByRole('link', { name: 'B · Cards' }));
    expect(screen.getByRole('link', { name: 'B · Cards' })).toHaveClass('active');

    await user.click(screen.getByRole('link', { name: 'Item page' }));
    expect(screen.getByRole('link', { name: 'Item page' })).toHaveClass('active');
    expect(screen.getByRole('heading', { level: 2, name: 'Abyssal whip' })).toBeInTheDocument();
  });
});