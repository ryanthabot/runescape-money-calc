import { createContext, useContext, useState, useEffect } from 'react';

const ThemeContext = createContext();

// The two themes the app has. The sidebar's switch flips between them; the
// Settings page names each one (docs/design/direction.md, section 6.20).
export const THEMES = Object.freeze(['light', 'dark']);
export const THEME_STORAGE_KEY = 'runescape-calc-theme';

export function ThemeProvider({ children }) {
  const [theme, setThemeState] = useState(() => {
    // Check localStorage for saved preference
    const savedTheme = localStorage.getItem(THEME_STORAGE_KEY);
    return savedTheme || 'dark';
  });

  useEffect(() => {
    // Save theme preference to localStorage
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    // Update document attribute for CSS
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Set one theme by name. A name that is not a theme changes nothing, so a
  // stored value or a link can never blank the attribute.
  const setTheme = (next) => {
    if (!THEMES.includes(next)) return;
    setThemeState(next);
  };

  const toggleTheme = () => {
    setThemeState(prevTheme => (prevTheme === 'light' ? 'dark' : 'light'));
  };

  return (
    <ThemeContext.Provider value={{ theme, setTheme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (context === undefined) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}
