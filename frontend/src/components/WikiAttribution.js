// The CC BY-NC-SA attribution the RuneScape Wiki's licence requires on every
// view that shows wiki-derived data. One line, exactly as agreed.
function WikiAttribution({ className = '' }) {
  return (
    <p className={`wiki-attribution ${className}`.trim()}>
      Data from the RuneScape Wiki
    </p>
  );
}

export default WikiAttribution;
