import React, { useState } from 'react';

function ArrayTabs({ tabs, defaultIndex = 0, selectedIndex, onChange, className = '' }) {
  const [internal, setInternal] = useState(defaultIndex);
  const active = selectedIndex != null ? selectedIndex : internal;
  const containerRef = React.useRef(null);
  const idPrefix = React.useId().replace(/:/g, '');
  const list = Array.isArray(tabs) ? tabs : [];
  const setActive = (i) => {
    if (selectedIndex == null) setInternal(i);
    if (onChange) onChange(i);
  };

  const onKeyDown = (e, i) => {
    const last = list.length - 1;
    let next = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = i === last ? 0 : i + 1;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = i === 0 ? last : i - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = last;
    if (next == null) return;
    e.preventDefault();
    setActive(next);
    const tabsEls = containerRef.current?.querySelectorAll?.('[role="tab"]');
    tabsEls?.[next]?.focus();
  };

  return (
    <div className={`tabs ${className}`.trim()} ref={containerRef}>
      <div role="tablist" className="tabs-list">
        {list.map((t, i) => {
          const selected = i === active;
          const tabId = `tab-${idPrefix}-${i}`;
          const panelId = `tabpanel-${idPrefix}-${i}`;
          return (
            <button
              key={i}
              type="button"
              role="tab"
              id={tabId}
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={selected ? 0 : -1}
              className={`tab ${selected ? 'tab--selected' : ''}`.trim()}
              onClick={() => setActive(i)}
              onKeyDown={(e) => onKeyDown(e, i)}
            >
              {t.label ?? t.title ?? t.name}
            </button>
          );
        })}
      </div>
      <div
        role="tabpanel"
        id={`tabpanel-${idPrefix}-${active}`}
        aria-labelledby={`tab-${idPrefix}-${active}`}
        className="tabs-panel"
      >
        {list[active]?.content ?? list[active]?.panel ?? list[active]?.body ?? list[active]?.children}
      </div>
    </div>
  );
}

function Tabs({ tabs, defaultIndex = 0, selectedIndex, onChange, className = '' }) {
  return (
    <ArrayTabs
      tabs={tabs}
      defaultIndex={defaultIndex}
      selectedIndex={selectedIndex}
      onChange={onChange}
      className={className}
    />
  );
}

export default Tabs;
export { Tabs };