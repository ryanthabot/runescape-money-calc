import { ExternalLinkIcon } from './icons';
import '../../../shared/wikiUrl.js';

const _WikiUrl = typeof self !== 'undefined' ? self.WikiUrl : undefined;
const isWikiPageUrl = (value) =>
  _WikiUrl ? _WikiUrl.isWikiPageUrl(value) : false;

// The one outbound link to runescape.wiki. It always opens in a new browsing
// context (the Electron shell hands external links to the system browser) and
// never gives the target an opener reference back to the app. With no URL it
// renders nothing, so callers can pass an optional field straight through —
// and with a URL that is not a runescape.wiki page it renders nothing too.
//
// An icon-only use (a glyph beside an item's name, where the name itself
// opens the item's page) passes an empty `label` with its own `aria-label`
// and `title` through `rest`: the glyph alone names nothing.
function WikiLink({
  href,
  label = 'View on wiki',
  className = '',
  iconSize = 14,
  showIcon = true,
  onClick,
  ...rest
}) {
  if (!href) return null;
  if (!isWikiPageUrl(href)) return null;

  return (
    <a
      className={`wiki-link ${className}`.trim()}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={onClick}
      {...rest}
    >
      {label}
      {showIcon && <ExternalLinkIcon size={iconSize} className="wiki-link-icon" />}
    </a>
  );
}

export default WikiLink;
