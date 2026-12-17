// Metric tile / panel stat. The caller formats the value (money module); this
// component only lays it out.
function Stat({ label, value, hint, className = '' }) {
  return (
    <div className={`stat ${className}`.trim()}>
      {label != null && <span className="stat-label">{label}</span>}
      <span className="stat-value">{value}</span>
      {hint != null && <span className="stat-hint">{hint}</span>}
    </div>
  );
}

export default Stat;
export { Stat };