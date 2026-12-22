import Badge from './Badge';
import WikiLink from './WikiLink';

// A method's or a guide's requirements as chips: one Badge per requirement,
// saying its type and its label, and the label is the requirement's wiki link
// when the API resolved one (`wiki: { url }`). Methods and Guides list them
// from here, so both read the same. Without a URL the label stays text.
// Styling lives in components.css (`.rs-requirements`), tokens only.
function RequirementChips({ requirements, className = '' }) {
  const list = Array.isArray(requirements) ? requirements : [];
  if (list.length === 0) return null;
  return (
    <ul className={`rs-requirements ${className}`.trim()}>
      {list.map((requirement, index) => (
        <li key={index}>
          <Badge>
            <span>
              {requirement.type ? `${requirement.type} · ` : ''}
              {requirement.wiki ? (
                <WikiLink href={requirement.wiki.url} label={requirement.label} iconSize={12} />
              ) : (
                requirement.label
              )}
            </span>
          </Badge>
        </li>
      ))}
    </ul>
  );
}

export default RequirementChips;
