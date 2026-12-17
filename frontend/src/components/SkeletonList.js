import React from 'react';

// Pulsing skeleton rows for list-shaped loading states. `rows` skeleton
// cards; each card has a leading avatar block (where item icons sit) and two
// text lines of different widths so it reads as a list at a glance.
function SkeletonList({ rows = 6, label = 'Loading…' }) {
  return (
    <div className="skeleton-list" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div className="skeleton-row" key={i} aria-hidden="true">
          <span className="skeleton-avatar" />
          <span className="skeleton-lines">
            <span className="skeleton-line skeleton-line-title" />
            <span className="skeleton-line skeleton-line-meta" />
          </span>
        </div>
      ))}
    </div>
  );
}

export default SkeletonList;
