import React, { useState } from 'react';

function focusTab(container, index) {
  const tabs = container?.querySelectorAll?.('[role="tab"]');
  tabs?.[index]?.focus();
}

function ArrayTabs({ tabs, defaultIndex = 0, selectedIndex, onChange, onTabChange, onSelect, className = '' }) {
  const [internal, setInternal] = useState(defaultIndex);
  const active = selectedIndex != null ? selectedIndex : internal;
  const containerRef = React.useRef(null);
  const list = Array.isArray(tabs) ? tabs : [];
  const setActive = (i) => {
    if (selectedIndex == null) setInternal(i);
    if (onChange) onChange(i);
    if (onTabChange) onTabChange(i);
    if (onSelect) onSelect(i);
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
    focusTab(containerRef.current, next);
  };

  return (
    <div className={`tabs ${className}`.trim()} ref={containerRef}>
      <div role="tablist" className="tabs-list">
        {list.map((t, i) => {
          const selected = i === active;
          const label = t.label ?? t.title ?? t.name ?? t.text ?? `Tab ${i + 1}`;
          return (
            <button
              key={t.id ?? i}
              type="button"
              role="tab"
              id={`tab-${t.id ?? i}`}
              aria-selected={selected}
              aria-controls={`tabpanel-${t.id ?? i}`}
              tabIndex={selected ? 0 : -1}
              className={`tab ${selected ? 'tab--selected' : ''}`.trim()}
              onClick={() => setActive(i)}
              onKeyDown={(e) => onKeyDown(e, i)}
            >
              {label}
            </button>
          );
        })}
      </div>
      <div
        role="tabpanel"
        id={`tabpanel-${list[active]?.id ?? active}`}
        aria-labelledby={`tab-${list[active]?.id ?? active}`}
        className="tabs-panel"
      >
        {list[active]?.content ?? list[active]?.panel ?? list[active]?.body ?? list[active]?.children}
      </div>
    </div>
  );
}

function TabList({ children, active, setActive }) {
  const tabs = React.Children.toArray(children).filter((c) => c && c.type === Tab);
  return (
    <div role="tablist" className="tabs-list">
      {tabs.map((child, i) =>
        React.cloneElement(child, { index: i, active, setActive, tabsCount: tabs.length })
      )}
    </div>
  );
}

function Tab({ children, index, active, setActive, tabsCount, ...rest }) {
  const selected = index === active;
  const onKeyDown = (e) => {
    const last = (tabsCount || 1) - 1;
    let next = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = index === last ? 0 : index + 1;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = index === 0 ? last : index - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = last;
    if (next == null) return;
    e.preventDefault();
    setActive(next);
    const list = e.currentTarget.parentElement;
    const buttons = list?.querySelectorAll?.('[role="tab"]');
    buttons?.[next]?.focus();
  };
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      className={`tab ${selected ? 'tab--selected' : ''}`.trim()}
      onClick={() => setActive(index)}
      onKeyDown={onKeyDown}
      {...rest}
    >
      {children}
    </button>
  );
}

function TabPanel({ children, index, active }) {
  if (index !== active) return null;
  return (
    <div role="tabpanel" className="tabs-panel">
      {children}
    </div>
  );
}

function Tabs(props) {
  const [active, setActiveState] = useState(props.defaultIndex ?? 0);
  const arraySource = props.tabs || props.items || props.pages || props.panes || props.tabData;
  if (Array.isArray(arraySource)) {
    return <ArrayTabs {...props} />;
  }

  const setActive = (i) => {
    setActiveState(i);
    if (props.onChange) props.onChange(i);
    if (props.onTabChange) props.onTabChange(i);
    if (props.onSelect) props.onSelect(i);
  };
  const currentActive = props.selectedIndex != null ? props.selectedIndex : active;

  let panelCounter = 0;
  const children = React.Children.map(props.children, (child) => {
    if (!child) return child;
    if (child.type === TabList) return React.cloneElement(child, { active: currentActive, setActive });
    if (child.type === TabPanel) {
      const idx = panelCounter++;
      return React.cloneElement(child, { index: idx, active: currentActive });
    }
    return child;
  });
  return (
    <div className={`tabs ${props.className || ''}`.trim()}>
      {children}
    </div>
  );
}

Tab.displayName = 'Tab';
TabList.displayName = 'TabList';
TabPanel.displayName = 'TabPanel';

Tabs.Tab = Tab;
Tabs.TabList = TabList;
Tabs.TabPanel = TabPanel;

export default Tabs;
export { Tabs, Tab, TabList, TabPanel };