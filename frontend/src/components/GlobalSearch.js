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
  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [activeIndex, setActiveIndex] = useState(0);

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

  // On open: remember the focused element (Esc hands focus back to it), clear
  // the previous session and move focus into the input. The guard keeps the
  // original element across StrictMode's double effect run, where the second
  // run would otherwise remember the already-focused input.
  useEffect(() => {
    if (!open) return;
    if (document.activeElement !== inputRef.current) {
      previouslyFocusedRef.current = document.activeElement;
    }
    requestIdRef.current += 1; // invalidate anything still in flight
    setQuery('');
    setResults(null);
    setError(null);
    setLoading(false);
    setActiveIndex(0);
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
  useEffect(() => {
    if (!open) return undefined;
    const term = query.trim();
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;

    if (!term) {
      setResults(null);
      setError(null);
      setLoading(false);
      return undefined;
    }

    // Loading starts with the keystroke, not with the request, so the
    // "no matches" state never flashes during the debounce.
    setLoading(true);
    setError(null);

    const timer = setTimeout(async () => {
      try {
        const response = await searchAll(term);
        if (requestId !== requestIdRef.current) return;
        setResults(response.data);
        setActiveIndex(0);
      } catch (err) {
        if (requestId !== requestIdRef.current) return;
        setError(getApiErrorMessage(err, 'Search failed. Please try again.'));
        setResults(null);
      } finally {
        if (requestId === requestIdRef.current) setLoading(false);
      }
    }, DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [open, query]);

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

  // Keep the highlight inside the list as results change.
  useEffect(() => {
    setActiveIndex((index) => (options.length === 0 ? 0 : Math.min(index, options.length - 1)));
  }, [options.length]);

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
    }
  };

  // Tab cycles through the dialog's own controls - the input, then the result
  // options in list order - and wraps, so it neither leaves the modal nor does
  // nothing. From the input, forward Tab enters the list at the active option.
  const handleDialogKeyDown = (event) => {
    if (event.key !== 'Tab') return;
    event.preventDefault();

    const optionElements = options
      .map((option) => document.getElementById(option.optionId))
      .filter(Boolean);
    const order = [inputRef.current, ...optionElements].filter(Boolean);
    if (order.length === 0) return;

    const total = order.length;
    const currentIndex = order.indexOf(document.activeElement);
    const current = currentIndex === -1 ? 0 : currentIndex;

    let next;
    if (event.shiftKey) {
      next = current === 0 ? total - 1 : current - 1;
    } else if (current === 0) {
      next = optionElements.length ? activeIndex + 1 : 0;
    } else {
      next = (current + 1) % total;
    }
    order[next % total].focus();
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
      <div
        className="global-search"
        role="dialog"
        aria-modal="true"
        aria-label="Global search"
        onKeyDown={handleDialogKeyDown}
      >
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
                    tabIndex={-1}
                    aria-selected={option.index === activeIndex}
                    className={`global-search-option${option.index === activeIndex ? ' active' : ''}`}
                    onFocus={() => setActiveIndex(option.index)}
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
