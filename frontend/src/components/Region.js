import { useId } from 'react';
import Badge from './Badge';

// A named band of a page that sits directly on the page's own surface: a
// tracked label, then what it holds (a strip of Stats, a table). Where
// Section frames a region in its layout's container, Region only names one
// that is not framed — a summary strip — so no frame ever sits inside a
// frame. `kind` is a Badge beside the name saying what its figures are
// ("reported trades"); `action` sits at the right of the name: a chip, a
// control, or the age of the figures. The name is an h3, under the page's
// title, and names the band for assistive technology.
function Region({ title, kind, action, className = '', children }) {
  const titleId = useId();
  return (
    <section className={`rs-region ${className}`.trim()} aria-labelledby={titleId}>
      <div className="rs-region-head">
        <div className="rs-region-name">
          <h3 className="rs-region-title" id={titleId}>
            {title}
          </h3>
          {kind != null && <Badge>{kind}</Badge>}
        </div>
        {action != null && <div className="rs-region-action">{action}</div>}
      </div>
      {children}
    </section>
  );
}

export default Region;
export { Region };
