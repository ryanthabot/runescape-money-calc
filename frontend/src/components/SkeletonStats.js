// Loading state shaped like a strip of Stats: one block per figure, each a
// label bar, a tall figure bar and a short hint bar, lit by the shared
// skeleton shimmer (styles/index.css). The page arranges the blocks like the
// strip they replace (SkeletonStats.css gives the default row).
import '../styles/SkeletonStats.css';

function SkeletonStats({ count = 2, label = 'Loading…' }) {
  return (
    <div className="skeleton-stats" role="status" aria-label={label}>
      {Array.from({ length: count }, (_, index) => (
        <div className="skeleton-stat" key={index} aria-hidden="true">
          <span className="skeleton-line skeleton-stat-label" />
          <span className="skeleton-line skeleton-stat-figure" />
          <span className="skeleton-line skeleton-stat-hint" />
        </div>
      ))}
    </div>
  );
}

export default SkeletonStats;
