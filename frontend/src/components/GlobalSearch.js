import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getApiErrorMessage, searchAll } from '../api';
import Badge from './Badge';
import { isModalOpen } from './Modal';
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

// No answer for the text typed (and none is wanted for an empty query).
const NO_ANSWER = Object.freeze({ term: null, state: 'idle', data: null, message: null });

// Flattens an answer's three lists into display groups and, beside them, one
// keyboard order (each option carries its index in it).
function groupResults(results) {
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
    // How the item matched, said where the name is: an item found by a short
    // name (community or the player's own, the answer's matched_by) wears the
    // neutral badge "Nickname"; a name match is the ordinary case and says
    // nothing.
    badge: item.matched_by === 'nickname' ? 'Nickname' : null,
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
}

// Ctrl+K palette over items, methods and guides. Mounted once in the shell;
// Dashboard owns the open state so its sidebar button and the shortcut share
// it. The palette itself is a component that exists only while it is open, so
// every opening starts from a fresh one: an empty query, no results, the
// highlight on the first option. Nothing has to be reset when it opens.
function GlobalSearch({ open, onOpenChange }) {
  // Ctrl+K (Cmd+K too) opens the palette from any page - but not while a
  // modal dialog is open: nothing may take focus above one, and the palette
  // would start exactly the two-dialogs fight the dialog guards could not
  // arbitrate. Closing it again with the shortcut is the palette's own
  // listener, so the key never toggles twice.
  useEffect(() => {
    if (open) return undefined;
    const onKeyDown = (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key !== 'k' && event.key !== 'K') return;
      if (isModalOpen()) return;
      event.preventDefault();
      onOpenChange(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  return open ? <GlobalSearchDialog onOpenChange={onOpenChange} /> : null;
}

function GlobalSearchDialog({ onOpenChange }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  // One answer per query: an answer that belongs to older text is kept but
  // never shown, so a slow request cannot replace newer results and a new
  // query reads as searching from its first keystroke.
  const [answer, setAnswer] = useState(NO_ANSWER);
  // The highlight belongs to one answer: a new answer starts again at the top.
  const [highlight, setHighlight] = useState(() => ({ answer: NO_ANSWER, index: 0 }));

  const inputRef = useRef(null);
  const previouslyFocusedRef = useRef(null);

  const close = useCallback(() => {
    onOpenChange(false);
    const target = previouslyFocusedRef.current;
    previouslyFocusedRef.current = null;
    if (target && document.contains(target)) target.focus();
  }, [onOpenChange]);

  // On open: remember the focused element (Esc and the shortcut hand focus
  // back to it) and move focus into the input. The guard keeps the original
  // element across StrictMode's double effect run, where the second run would
  // otherwise remember the already-focused input.
  useEffect(() => {
    if (document.activeElement !== inputRef.current) {
      previouslyFocusedRef.current = document.activeElement;
    }
    inputRef.current?.focus();
  }, []);

  // Esc, and the shortcut again, close from anywhere in the palette.
  useEffect(() => {
    const onKeyDown = (event) => {
      const shortcut =
        (event.ctrlKey || event.metaKey) && !event.altKey && (event.key === 'k' || event.key === 'K');
      if (event.key !== 'Escape' && !shortcut) return;
      event.preventDefault();
      close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [close]);

  // Debounced query: one request per settled text. The answer it stores names
  // that text, which is what keeps it from being shown under other text.
  const term = query.trim();
  useEffect(() => {
    if (!term) return undefined;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const response = await searchAll(term);
        if (!cancelled) setAnswer({ term, state: 'ready', data: response.data, message: null });
      } catch (err) {
        if (!cancelled) {
          setAnswer({
            term,
            state: 'error',
            data: null,
            message: getApiErrorMessage(err, 'Search failed. Please try again.')
          });
        }
      }
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [term]);

  // The answer shown is the one for the text typed; loading is every other
  // moment while there is text, so "no matches" never flashes in the debounce.
  const current = answer.term === term ? answer : NO_ANSWER;
  if (highlight.answer !== current) {
    setHighlight({ answer: current, index: 0 });
  }

  // Flatten the groups into one keyboard order while keeping them for display.
  const { groups, options } = useMemo(
    () => groupResults(current.state === 'ready' ? current.data : null),
    [current]
  );

  const activeIndex = options.length === 0 ? 0 : Math.min(highlight.index, options.length - 1);
  const activeOption = options[activeIndex] || null;

  // The highlighted row stays visible while arrowing through a long list.
  useEffect(() => {
    if (!activeOption) return;
    const element = document.getElementById(activeOption.optionId);
    // jsdom (component tests) does not implement scrollIntoView.
    if (element && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest' });
    }
  }, [activeOption]);

  const selectOption = useCallback(
    (option) => {
      if (!option) return;
      close();
      navigate(option.to);
    },
    [close, navigate]
  );

  const highlightIndex = (index) => setHighlight({ answer: current, index });

  const handleInputKeyDown = (event) => {
    const count = options.length;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (count) highlightIndex((activeIndex + 1) % count);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (count) highlightIndex((activeIndex - 1 + count) % count);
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
    const currentRank = currentIndex === -1 ? 0 : currentIndex;

    let next;
    if (event.shiftKey) {
      next = currentRank === 0 ? total - 1 : currentRank - 1;
    } else if (currentRank === 0) {
      next = optionElements.length ? activeIndex + 1 : 0;
    } else {
      next = (currentRank + 1) % total;
    }
    order[next % total].focus();
  };

  const handleBackdropMouseDown = (event) => {
    if (event.target === event.currentTarget) {
      // The default mousedown would move focus to <body> and blur the
      // trigger the close just restored (#1230), so it is cancelled.
      event.preventDefault();
      close();
    }
  };

  const showHint = term === '';
  const loading = !showHint && current.state === 'idle';
  const error = current.state === 'error' ? current.message : null;
  const showNoMatches = !showHint && current.state === 'ready' && options.length === 0;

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
            No items, methods or guides match “{term}”.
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
                    onFocus={() => highlightIndex(option.index)}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      selectOption(option);
                    }}
                    onMouseEnter={() => highlightIndex(option.index)}
                  >
                    <span className="global-search-option-label">{option.label}</span>
                    {option.badge && <Badge>{option.badge}</Badge>}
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
