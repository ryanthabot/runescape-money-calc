// Copy text to the clipboard for the player: the async Clipboard API first,
// and where it is missing or refused (an older engine, a context the browser
// does not consider secure) the legacy hidden-textarea fallback. Resolves to
// true when the text is on the clipboard and false when it is not, so a page
// can say so instead of claiming a copy that never happened.
export async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (err) {
    console.warn('Clipboard API failed, falling back:', err);
  }
  try {
    const field = document.createElement('textarea');
    field.value = text;
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.appendChild(field);
    field.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(field);
    return copied;
  } catch (err) {
    console.error('Copy failed:', err);
    return false;
  }
}
