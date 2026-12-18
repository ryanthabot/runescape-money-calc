import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { searchAll, getApiErrorMessage } from '../api';
import { SearchIcon } from './icons';
import '../styles/GlobalSearch.css';

// A short pause after the last keystroke before the query goes to the backend.
const DEBOUNCE_MS = 250;

const METHOD_SOURCE_LABELS = {
  seed: 'Built-in',
  custom: 'Your method',
  'wiki-recipe': 'Wiki recipe',
  'wiki-mmg': 'Wiki guide'
};

// Ctrl+K palette over items, methods and guides. Mounted once in the shell;
// Dashboard owns the open state so its sidebar button and the shortcut share it.
function GlobalSearch({ open, onOpenChange }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [sessionOpen, setSessionOpen] = useState(open);

  // Opening starts a fresh session. Resetting during render (instead of in an
  // effect) means the first render of the opened palette is already empty.
  if (sessionOpen !== open) {
    setSessionOpen(open);
    if (open) {
      setQuery('');
      setActiveIndex(0);
    }
  }

  const term = query.trim();
  // Results belong to one open session and one search term: a new term starts
  // loading on the very render that shows it, and a late answer for an older
  // term is dropped below by the request id.
  const searchKey = `${open ? 'open' : 'closed'}\u0000${term}`;
  const [searchState, setSearchState] = useState({
    key: searchKey,
    loading: false,
    results: null,
    error: null
  });
  if (searchState.key !== searchKey) {
    setSearchState({ key: searchKey, loading: term !== '', results: null, error: null });
  }
  const { results, loading, error } = searchState;

  const inputRef = useRef(null);
  const previouslyFocusedRef = useRef(null);
  // Monotonic request id: a response is dropped unless it belongs to the
  // latest query, so a slow older request can never replace newer results.
  const requestIdRef = useRef(0);

  const close = useCallback(() => {
    onOpenChange(false);
    const target = previouslyFocusedRef.current;
    previouslyFocusedRef.current = null;
    if (target && document.contains(target)) target.focus();
  }, [onOpenChange]);

  // Ctrl+K (Cmd+K too) opens or closes the palette from any page.
  useEffect(() => {
    const onKeyDown = (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key !== 'k' && event.key !== 'K') return;
      event.preventDefault();
      if (open) {
        close();
      } else {
        onOpenChange(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, close, onOpenChange]);

  // On open: remember the focused element (Esc hands focus back to it), drop
  // anything still in flight and move focus into the input. The state reset
  // itself happens during render above; this only touches refs and the DOM.
  // The guard keeps the original element across StrictMode's double effect
  // run, where the second run would otherwise remember the already-focused
  // input.
  useEffect(() => {
    if (!open) return;
    if (document.activeElement !== inputRef.current) {
      previouslyFocusedRef.current = document.activeElement;
    }
    requestIdRef.current += 1; // invalidate anything still in flight
    inputRef.current?.focus();
  }, [open]);

  // Esc closes from anywhere in the palette.
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, close]);

  // Debounced query. The request id bumps on every keystroke, not just when a
  // request starts, so an in-flight answer for older text is already stale.
  // Loading and the empty-term reset are derived above, during render.
  useEffect(() => {
    if (!open) return undefined;
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    if (!term) return undefined;

    const timer = setTimeout(async () => {
      try {
        const response = await searchAll(term);
        if (requestId !== requestIdRef.current) return;
        setSearchState({ key: searchKey, loading: false, results: response.data, error: null });
        setActiveIndex(0);
      } catch (err) {
        if (requestId !== requestIdRef.current) return;
        setSearchState({
          key: searchKey,
          loading: false,
          results: null,
          error: getApiErrorMessage(err, 'Search failed. Please try again.')
        });
      }
    }, DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [open, term, searchKey]);

  // Flatten the groups into one keyboard order while keeping them for display.
  const { groups, options } = useMemo(() => {
    if (!results) return { groups: [], options: [] };
    const built = [];
    let index = 0;
    const addGroup = (key, label, entries) => {
      const groupOptions = entries.map((entry) => {
        const option = { ...entry, index, optionId: `global-search-option-${index}` };
        index += 1;
        return option;
      });
      if (groupOptions.length) built.push({ key, label, options: groupOptions });
    };

    addGroup('items', 'Items', (results.items || []).map((item) => ({
      key: `item-${item.id}`,
      label: item.name,
      to: `/search?item=${item.id}`
    })));
    addGroup('methods', 'Methods', (results.methods || []).map((method) => ({
      key: `method-${method.id}`,
      label: method.name,
      meta: [method.skill, METHOD_SOURCE_LABELS[method.source] || method.source]
        .filter(Boolean)
        .join(' · '),
      to: `/methods?method=${method.id}`
    })));
    addGroup('guides', 'Guides', (results.guides || []).map((guide) => ({
      key: `guide-${guide.id}`,
      label: guide.name,
      to: `/guides?guide=${guide.id}`
    })));

    return { groups: built, options: built.flatMap((group) => group.options) };
  }, [results]);

  // Keep the highlight inside the list as results change: clamped during
  // render, so the rendered row and the highlight never disagree.
  const clampedIndex = options.length === 0 ? 0 : Math.min(activeIndex, options.length - 1);
  if (clampedIndex !== activeIndex) {
    setActiveIndex(clampedIndex);
  }

  const activeOption = options[activeIndex] || null;

  // The highlighted row stays visible while arrowing through a long list.
  useEffect(() => {
    if (!open || !activeOption) return;
    const element = document.getElementById(activeOption.optionId);
    // jsdom (component tests) does not implement scrollIntoView.
    if (element && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeOption]);

  const selectOption = useCallback((option) => {
    if (!option) return;
    close();
    navigate(option.to);
  }, [close, navigate]);

  const handleInputKeyDown = (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((index) => (options.length ? (index + 1) % options.length : 0));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index) =>
        options.length ? (index - 1 + options.length) % options.length : 0
      );
    } else if (event.key === 'Enter') {
      event.preventDefault();
      selectOption(activeOption);
    } else if (event.key === 'Tab') {
      // The input is the only tab stop in the dialog; Esc is the way out.
      event.preventDefault();
    }
  };

  const handleBackdropMouseDown = (event) => {
    if (event.target === event.currentTarget) close();
  };

  if (!open) return null;

  const trimmed = query.trim();
  const showHint = trimmed === '';
  const showNoMatches = !showHint && !loading && !error && options.length === 0;

  return (
    <div className="global-search-backdrop" onMouseDown={handleBackdropMouseDown}>
      <div className="global-search" role="dialog" aria-modal="true" aria-label="Global search">
        <div className="global-search-input-row">
          <SearchIcon size={18} className="global-search-input-icon" />
          <input
            ref={inputRef}
            type="text"
            className="global-search-input"
            role="combobox"
            aria-label="Search items, methods and guides"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={options.length ? 'global-search-listbox' : undefined}
            aria-activedescendant={activeOption ? activeOption.optionId : undefined}
            placeholder="Search items, methods and guides…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleInputKeyDown}
          />
          <kbd className="global-search-key" aria-hidden="true">Esc</kbd>
        </div>

        {showHint && (
          <p className="global-search-status">
            Type to search the item catalogue, methods and wiki guides.
          </p>
        )}
        {loading && (
          <p className="global-search-status" role="status">Searching…</p>
        )}
        {error && (
          <p className="global-search-status global-search-error" role="alert">{error}</p>
        )}
        {showNoMatches && (
          <p className="global-search-status">
            No items, methods or guides match “{trimmed}”.
          </p>
        )}

        {options.length > 0 && (
          <div
            id="global-search-listbox"
            className="global-search-listbox"
            role="listbox"
            aria-label="Search results"
          >
            {groups.map((group) => (
              <div
                key={group.key}
                className="global-search-group"
                role="group"
                aria-labelledby={`global-search-group-${group.key}`}
              >
                <div
                  id={`global-search-group-${group.key}`}
                  className="global-search-group-label"
                  role="presentation"
                >
                  {group.label}
                </div>
                {group.options.map((option) => (
                  <div
                    key={option.key}
                    id={option.optionId}
                    role="option"
                    aria-selected={option.index === activeIndex}
                    className={`global-search-option${option.index === activeIndex ? ' active' : ''}`}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      selectOption(option);
                    }}
                    onMouseEnter={() => setActiveIndex(option.index)}
                  >
                    <span className="global-search-option-label">{option.label}</span>
                    {option.meta && (
                      <span className="global-search-option-meta">{option.meta}</span>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}

        <div className="global-search-footer" aria-hidden="true">
          <span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
          <span><kbd>Enter</kbd> open</span>
          <span><kbd>Esc</kbd> close</span>
        </div>
      </div>
    </div>
  );
}

export default GlobalSearch;
