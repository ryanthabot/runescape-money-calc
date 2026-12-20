import WikiAttribution from './WikiAttribution';
import '../styles/PageHeader.css';

// The page header of docs/design/direction.md (section 2.2): the title, a
// one-line subtitle saying what the page answers, the wiki's licence line
// under it (`attribution` when anything on the page is wiki-derived), the
// page's actions at the right — one primary button at most, which the caller
// decides — and, under the licence line, the page's own chips and status
// lines (`meta`: the age of its figures, how many rows it holds). `.page-header`
// and `.page-title` are the shell's (Dashboard.css).
function PageHeader({ title, subtitle, attribution = false, meta, actions }) {
  return (
    <header className="page-header">
      <div className="page-heading">
        <h2 className="page-title">{title}</h2>
        {subtitle != null && <p className="page-lede">{subtitle}</p>}
        {attribution && <WikiAttribution />}
        {meta != null && <div className="page-meta">{meta}</div>}
      </div>
      {actions != null && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export default PageHeader;
