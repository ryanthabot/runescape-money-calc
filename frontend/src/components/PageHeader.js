import WikiAttribution from './WikiAttribution';
import '../styles/PageHeader.css';

// The page header of docs/design/direction.md (section 2.2): the title, a
// one-line subtitle saying what the page answers, the wiki's licence line
// under it (`attribution` when anything on the page is wiki-derived), and the
// page's actions at the right — one primary button at most, which the caller
// decides. `.page-header` and `.page-title` are the shell's (Dashboard.css).
function PageHeader({ title, subtitle, attribution = false, actions }) {
  return (
    <header className="page-header">
      <div className="page-heading">
        <h2 className="page-title">{title}</h2>
        {subtitle != null && <p className="page-lede">{subtitle}</p>}
        {attribution && <WikiAttribution />}
      </div>
      {actions != null && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export default PageHeader;
