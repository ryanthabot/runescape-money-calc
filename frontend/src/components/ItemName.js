import WikiLink from './WikiLink';

// An item's name, linked to its canonical wiki page when the API resolved one
// from the official item mapping. The click never reaches the row's own
// handler (opening a drawer, selecting a result): the link is the target, not
// the row. Without a URL it is plain text, so stored items that the catalogue
// no longer knows still render.
function ItemName({ name, wikiUrl, className = '' }) {
  if (!wikiUrl) return <span className={className}>{name}</span>;

  return (
    <WikiLink
      href={wikiUrl}
      label={name}
      className={className}
      showIcon={false}
      onClick={(event) => event.stopPropagation()}
    />
  );
}

export default ItemName;
