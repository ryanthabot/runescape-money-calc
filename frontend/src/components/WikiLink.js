import { ExternalLinkIcon } from './icons';
import { isWikiPageUrl } from '../isWikiPage';

// The one outbound link to runescape.wiki. It always opens in a new browsing
// context (the Electron shell hands external links to the system browser) and
// never gives the target an opener reference back to the app. With no URL it
// renders nothing, so callers can pass an optional field straight through —
// and with a URL that is not a runescape.wiki page it renders nothing too.
//
// The caller's attributes spread before the component's own `target`, `rel`
// and `onClick`, so those always win: no caller can trade away the new
// browsing context or the no-opener promise (WikiLink.test.js pins it).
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
      {...rest}
      target="_blank"
      rel="noopener noreferrer"
      onClick={onClick}
    >
      {label}
      {showIcon && <ExternalLinkIcon size={iconSize} className="wiki-link-icon" />}
    </a>
  );
}

export default WikiLink;
