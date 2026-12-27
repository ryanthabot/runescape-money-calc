import { useEffect, useRef } from 'react';

/**
 * Gives the focus back to a row's own control when an in-place edit ends
 * (saved or cancelled): the input the player was in unmounts, and the focus
 * would fall to the document.
 *
 * `editingId` names the row being edited, or null for none. When it returns
 * to null, the element carrying `data-return-focus="<id>"` inside `rootRef`
 * takes the focus — the row's Edit button, rendered again as the edit ends.
 * An edit that switches straight to another row returns nothing: the new
 * row's input takes the focus as it mounts. This only touches the document,
 * so it is an effect that sets no state.
 */
export function useEditFocus(editingId, rootRef) {
  const edited = useRef(null);

  useEffect(() => {
    if (editingId != null) {
      edited.current = editingId;
      return;
    }
    if (edited.current == null) return;
    const id = edited.current;
    edited.current = null;
    const control = rootRef.current?.querySelector(`[data-return-focus="${id}"]`);
    if (control) control.focus();
  }, [editingId, rootRef]);
}
