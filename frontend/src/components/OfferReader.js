import { useCallback, useEffect, useRef, useState } from 'react';
import { getApiErrorMessage, ingestOffer, readOffer } from '../api';
import { bridgePngToBlob, cropToPng, decodeImage } from '../offerCapture';
import Badge from './Badge';
import Chip from './Chip';
import ErrorState from './ErrorState';
import { Field, Select, TextInput } from './FormControls';
import ItemIcon, { itemIconUrl } from './ItemIcon';
import Modal from './Modal';
import Money from './Money';
import MoneyInput from './MoneyInput';
import Note from './Note';
import PendingFigure from './PendingFigure';
import { ScanIcon } from './icons';
import { formatNumber } from '../money';
import { buildTradedAt, localDate, localTime } from '../tradeDates';
import '../styles/OfferReader.css';

// The offer reader's page (Vision Goal 9, issue #1355): one press on the
// Trades page turns an open Grand Exchange offer into one logged trade.
// Composed of the shared parts only, per docs/design/direction.md (section
// 6.25): the dialog frame, the form controls, the shared MoneyInput (the
// player's corrections are money text — a page parses none of it), the shared
// figures and states.
//
// The hard constraints, and how the component holds them:
//
// - **Opt-in.** Nothing is captured until the player presses Start capture —
//   no polling, no timer watching the game, one capture per press. The
//   countdown exists so the player can bring the game forward in those three
//   seconds; cancelling it captures nothing.
// - **The image stays in memory.** The captures, the decoded bitmaps and the
//   crop live in this component's state and refs only — no storage, no file,
//   no byte in a log line. Every object URL is created here so the
//   cleanup can revoke each one, and every bitmap is closed, when the dialog
//   closes. Only the crop of the box the player drew is ever sent, and only
//   to the app's own backend (`POST /api/trades/offer-reader`).
// - **Honest.** The confirm form holds exactly the fields the reader answered
//   — never a figure of the page's own. A read below confidence answers
//   { ok: false, reason }: the reason is shown, nothing is recorded, and the
//   crop stays on screen so the box can be adjusted and read again. The one
//   field the player supplies is when the offer was placed (the ingest's
//   dedupe key needs it; the offer screen does not carry it), and it defaults
//   to the instant the image was captured or chosen — frozen for the session,
//   not re-ticking, so re-reading the same open offer lands on the same key
//   and `duplicate: true` says it was already logged.
// - **No automation of the game.** The app looks only at the pixels the
//   player chose to show it, once per press.

// The server's cap for quantity and price_each (middleware/validate.js).
const MAX_INT = 1000000000;

// A click smaller than this is a click, not a drag — and a box smaller than
// this is not a crop worth sending to the OCR.
const MIN_BOX = 4;

// Keyboard steps in native pixels: the box is cut at the capture's own
// resolution, so its steps are native too.
const BOX_STEP = 8;

const COUNT_FROM = 3;

// The capture's bound. The read and the save run through the shared axios
// client, whose own 30 s timeout (frontend/src/api.js) settles them; the
// bridge's ipcRenderer.invoke carries no timeout, and its handler's one
// unguarded step — Electron's desktopCapturer.getSources — can hang forever
// (a documented Windows failure mode). The capture races the same 30 s, and
// a spent bound resolves the failure shape the page already reads
// ({ ok: false, reason }): the reason stands as a Note and the dialog is
// freed (issue #1447). A late answer after the bound is dropped — the race
// has settled, nothing is listening, and no byte of it is kept.
const CAPTURE_TIMEOUT_MS = 30000;
const CAPTURE_TIMEOUT_NOTE = `The screen capture did not answer within ${
  CAPTURE_TIMEOUT_MS / 1000
} seconds. Choose a screenshot file below.`;

const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

const normalizeRect = (a, b) => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y)
});

// Where a keyboard-only crop starts: the middle third across, the middle
// quarter down — near the centre of the screen, where the game draws an
// offer, and big enough to grab with the resize steps.
const defaultBox = (source) => ({
  x: Math.round(source.width / 6),
  y: Math.round(source.height / 8),
  width: Math.max(MIN_BOX, Math.round(source.width / 3)),
  height: Math.max(MIN_BOX, Math.round(source.height / 4))
});

const DIRECTION_OPTIONS = [
  { value: 'buy', label: 'Buy' },
  { value: 'sell', label: 'Sell' }
];

// The confirm form as the read leaves it: the item cannot be re-picked (what
// the reader resolved is what it read; a wrong read is answered by the reason
// path, not by guessing a different item), the rest is the player's to fix.
function formForRead(fields, placed) {
  return {
    direction: fields.direction === 'sell' ? 'sell' : 'buy',
    quantity: fields.quantity == null ? '' : String(fields.quantity),
    priceEach: typeof fields.price_each === 'number' && fields.price_each > 0 ? fields.price_each : null,
    priceStatus: typeof fields.price_each === 'number' && fields.price_each > 0 ? 'valid' : 'empty',
    date: placed.date,
    time: placed.time
  };
}

// The confirm form's errors, in the Trades dialog's words: the messages say
// what to do, where the server's would only say what it refused.
function validateForm(form) {
  const errors = {};
  const quantityText = form.quantity.trim();
  const quantity = /^\d+$/.test(quantityText) ? Number(quantityText) : null;
  if (quantityText === '') errors.quantity = 'Enter how many were offered.';
  else if (quantity === null) errors.quantity = 'Quantity must be a whole number.';
  else if (quantity < 1) errors.quantity = 'Quantity must be 1 or more.';
  else if (quantity > MAX_INT) errors.quantity = `Quantity must be at most ${formatNumber(MAX_INT)}.`;
  if (form.priceStatus === 'empty') errors.priceEach = 'Enter the price asked for each one.';
  else if (form.priceStatus === 'valid') {
    if (form.priceEach <= 0) errors.priceEach = 'The price must be more than 0 gp.';
    else if (form.priceEach > MAX_INT) errors.priceEach = `The price must be at most ${formatNumber(MAX_INT)} gp.`;
    else if (quantity !== null && !Number.isSafeInteger(quantity * form.priceEach)) {
      errors.priceEach = 'Quantity × price is too large a total.';
    }
  }
  if (!form.date) errors.date = 'Choose the day the offer was placed.';
  return errors;
}

const FORM_FIELDS = [
  ['offer-reader-quantity', 'quantity'],
  ['offer-reader-price', 'priceEach'],
  ['offer-reader-date', 'date']
];

// A required field's label: the asterisk is for the eye only (6.10).
const requiredLabel = (text) => (
  <>
    {text} <span aria-hidden="true">*</span>
  </>
);

// The chip a read field wears: the figure's kind, per the vision's honest
// numbers. The form's opening note spells the whole rule out in words.
const readBadge = <Badge>read</Badge>;

function OfferReader({ onClose, onLogged }) {
  // The stage machine: 'capture' (choose how the pixels arrive), 'crop'
  // (draw the box), 'confirm' (check the read and log it). The read and the
  // ingest are request states beside it, keyed by the request.
  const [stage, setStage] = useState('capture');
  const [sources, setSources] = useState(null); // [{ name, width, height, blob, url }]
  const [activeIndex, setActiveIndex] = useState(0);
  const [box, setBox] = useState(null); // native pixels
  const [anchorArmed, setAnchorArmed] = useState(false); // two-click crop: first corner placed
  const [countdown, setCountdown] = useState(null);
  const [captureNote, setCaptureNote] = useState(null); // the bridge's reason, as a Note
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState(null);
  const [read, setRead] = useState(null); // { fields, confidence, details }
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [ingestError, setIngestError] = useState(null);
  // The capture call in flight: it holds the dialog busy, so Escape, the
  // backdrop and Cancel never close it mid-request (6.25).
  const [capturing, setCapturing] = useState(false);
  // The loaded preview's own pixel size, set by its load event — the honest
  // mapping the crop box and the pointer share (see nativeSize).
  const [previewSize, setPreviewSize] = useState(null);

  // The image life: every object URL and every decoded bitmap is recorded
  // here, and the unmount cleanup gives each one back — the dialog closes,
  // the memory goes. Nothing else in the flow outlives this component.
  const urlsRef = useRef([]);
  const bitmapsRef = useRef(new Map());
  const sourcesRef = useRef(null);
  // True while mounted; cleared by the cleanup above. Every await in the
  // flow checks it on landing: a capture or a decode that arrives after the
  // dialog closed is released at once — the bitmap closed here, the URL
  // never created — and nothing is set, because the cleanup has already run.
  const aliveRef = useRef(true);
  // The offer's default instant, frozen when the pixels arrive — the dedupe
  // key's one page-supplied part. A ref, not state: it never renders, it
  // just seeds the form.
  const placedRef = useRef(null);
  // The read attempt in flight, so a stale answer can never land on a
  // different box's read.
  const readAttemptRef = useRef(0);
  const fileInputRef = useRef(null);
  const imageRef = useRef(null);
  const dragRef = useRef(null);
  const anchorRef = useRef(null);

  // The desktop bridge (issue #1354). Absent — the browser dev server, an
  // older shell — the file path is the flow.
  const hasBridge =
    typeof window !== 'undefined' &&
    window.rsDesktop != null &&
    typeof window.rsDesktop.captureOfferScreens === 'function';

  // The mounted guard, set up and torn down by the same effect as the
  // release below. The setup RESTORES the flag as well as arming it: a
  // development mount runs this effect twice (StrictMode's mount, cleanup,
  // mount) and shares the ref across both, so a teardown-only flag would
  // leave every later await reading "closed" on a live dialog.
  useEffect(() => {
    aliveRef.current = true;
    // The collections are stable refs, captured here so the cleanup reads
    // exactly what this mount recorded.
    const urls = urlsRef.current;
    const bitmaps = bitmapsRef.current;
    return () => {
      aliveRef.current = false;
      for (const url of urls) URL.revokeObjectURL(url);
      for (const bitmap of bitmaps.values()) bitmap.close?.();
      bitmaps.clear();
      urls.length = 0;
    };
  }, []);

  // Decode (once) the bitmap a crop draws from, keyed by the capture's index.
  // A decode that lands after the dialog closed is closed on arrival and
  // never stored — answers null, which callers treat as "stop".
  const ensureBitmap = useCallback(async (list, index) => {
    const existing = bitmapsRef.current.get(index);
    if (existing) return existing;
    const bitmap = await decodeImage(list[index].blob);
    if (!aliveRef.current) {
      bitmap.close?.();
      return null;
    }
    bitmapsRef.current.set(index, bitmap);
    return bitmap;
  }, []);

  // One source — a bridge capture or a chosen file — becomes the crop step:
  // its preview URL, its size, and the frozen instant the confirm form
  // defaults to. Nothing is sent, written or logged here.
  const openSources = useCallback(
    async (entries) => {
      const prepared = entries.map((entry) => {
        const url = URL.createObjectURL(entry.blob);
        urlsRef.current.push(url);
        return { ...entry, url };
      });
      sourcesRef.current = prepared;
      placedRef.current = { date: localDate(new Date()), time: localTime(new Date()) };
      setSources(prepared);
      setActiveIndex(0);
      setBox(null);
      setAnchorArmed(false);
      setReadError(null);
      setPreviewSize(null);
      setStage('crop');
      anchorRef.current = null;
      dragRef.current = null;
      try {
        const bitmap = await ensureBitmap(prepared, 0);
        // A late arrival (the dialog closed while the decode ran) was closed
        // by ensureBitmap itself: nothing is set.
        if (!aliveRef.current || !bitmap) return;
        if (!prepared[0].width || !prepared[0].height) {
          const sized = prepared.map((entry, index) =>
            index === 0 ? { ...entry, width: bitmap.width, height: bitmap.height } : entry
          );
          sourcesRef.current = sized;
          setSources(sized);
        }
      } catch {
        if (aliveRef.current) setReadError('The screenshot could not be decoded as a PNG.');
      }
    },
    [ensureBitmap]
  );

  const runCapture = useCallback(async () => {
    const bridge = window.rsDesktop;
    if (!bridge || typeof bridge.captureOfferScreens !== 'function') {
      setCaptureNote('Screen capture is unavailable in this window. Choose a screenshot file below.');
      return;
    }
    setCapturing(true);
    try {
      // Whatever lands first: the bridge's answer, or the spent bound in the
      // failure shape the page already reads. A hung getSources can no
      // longer hold the dialog busy past the bound.
      let bound;
      const answer = await Promise.race([
        bridge.captureOfferScreens(),
        new Promise((resolve) => {
          bound = setTimeout(
            () => resolve({ ok: false, reason: CAPTURE_TIMEOUT_NOTE }),
            CAPTURE_TIMEOUT_MS
          );
        })
      ]);
      clearTimeout(bound);
      // Closed while the capture ran: the answer carries bytes we never
      // asked to keep — drop it here, create no URL, set nothing.
      if (!aliveRef.current) return;
      if (answer && answer.ok && Array.isArray(answer.screens) && answer.screens.length > 0) {
        const prepared = answer.screens.map((screen) => ({
          name: screen.name || 'Display',
          width: screen.width,
          height: screen.height,
          // The bridge's payload type is its own decision (issue #1354): the
          // page normalises every shape it could hand over.
          blob: screen.blob || bridgePngToBlob(screen.png)
        }));
        await openSources(prepared);
      } else {
        setCaptureNote(
          answer && typeof answer.reason === 'string' && answer.reason !== ''
            ? answer.reason
            : 'The screen could not be captured. Choose a screenshot file below.'
        );
      }
    } catch (error) {
      if (!aliveRef.current) return;
      setCaptureNote(
        (error && error.message) || 'The screen could not be captured. Choose a screenshot file below.'
      );
    } finally {
      setCapturing(false);
    }
  }, [openSources]);

  // The countdown: one tick a second, then the one capture. The setter runs
  // in the timer's callback, never in an effect body; Cancel (the footer's
  // button while it runs) drops the countdown and captures nothing.
  useEffect(() => {
    if (countdown === null) return undefined;
    const id = setTimeout(() => {
      if (countdown <= 1) {
        setCountdown(null);
        void runCapture();
      } else {
        setCountdown(countdown - 1);
      }
    }, 1000);
    return () => clearTimeout(id);
  }, [countdown, runCapture]);

  const startCountdown = () => {
    setCaptureNote(null);
    setCountdown(COUNT_FROM);
  };
  const cancelCountdown = () => setCountdown(null);

  const chooseFile = (event) => {
    const input = event.target;
    const file = input.files && input.files[0];
    if (!file) return;
    // The reader reads image/png only (the route answers 415 for anything
    // else). Some tools save a .png without the type, so the extension stands
    // in when the type is missing.
    if (!((file.type === 'image/png') || (!file.type && /\.png$/i.test(file.name)))) {
      setCaptureNote('Choose a PNG screenshot — the offer reader reads image/png only.');
      input.value = '';
      return;
    }
    setCaptureNote(null);
    input.value = '';
    void openSources([{ name: file.name, blob: file }]);
  };

  const chooseDisplay = async (index) => {
    setActiveIndex(index);
    setBox(null);
    setAnchorArmed(false);
    setPreviewSize(null);
    anchorRef.current = null;
    dragRef.current = null;
    try {
      const bitmap = await ensureBitmap(sourcesRef.current, index);
      // A late arrival was closed by ensureBitmap; a live one sizes the
      // display when the bridge named no size for it.
      if (!aliveRef.current || !bitmap) return;
      const list = sourcesRef.current;
      if (list && list[index] && (!list[index].width || !list[index].height)) {
        const sized = list.map((entry, i) =>
          i === index ? { ...entry, width: bitmap.width, height: bitmap.height } : entry
        );
        sourcesRef.current = sized;
        setSources(sized);
      }
    } catch {
      if (aliveRef.current) setReadError('The screenshot could not be decoded as a PNG.');
    }
  };

  // ---- The crop box --------------------------------------------------------

  // The capture's true pixel size, in the order the mapping trusts it: the
  // size the preview reported when it loaded its image — the honest natural
  // pixels, whatever the bridge claimed — falling back to the bridge's own
  // dimensions before the image has loaded (and in tests, where images do
  // not load). `previewSize` is state, set by the image's own load event, so
  // nothing reads a ref during render.
  const nativeSize = (source) => {
    const width = (previewSize && previewSize.width) || (source && source.width) || 0;
    const height = (previewSize && previewSize.height) || (source && source.height) || 0;
    return { width, height };
  };

  // A pointer event's position in the capture's native pixels, through the
  // preview's own scale — so the crop is cut where the player pointed,
  // whatever size the preview is drawn at.
  const pointFromEvent = (event) => {
    const el = imageRef.current;
    const source = sources && sources[activeIndex];
    if (!el || !source) return null;
    const native = nativeSize(source);
    if (!native.width || !native.height) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const scale = native.width / rect.width;
    return {
      x: clamp(Math.round((event.clientX - rect.left) * scale), 0, native.width),
      y: clamp(Math.round((event.clientY - rect.top) * scale), 0, native.height)
    };
  };

  const onStagePointerDown = (event) => {
    if (event.button !== 0) return;
    const point = pointFromEvent(event);
    if (!point) return;
    if (anchorRef.current) {
      // The second click: corner to corner, done.
      const next = normalizeRect(anchorRef.current, point);
      if (next.width >= MIN_BOX && next.height >= MIN_BOX) setBox(next);
      anchorRef.current = null;
      setAnchorArmed(false);
      return;
    }
    dragRef.current = { startX: point.x, startY: point.y, moved: false };
    // Best-effort: capturing keeps move events flowing over the stage during
    // a drag. An environment without an active pointer (jsdom) throws — the
    // drag still works, it just tracks moves over the stage itself.
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      /* no active pointer: nothing to capture */
    }
  };

  const onStagePointerMove = (event) => {
    const point = pointFromEvent(event);
    if (!point) return;
    if (dragRef.current) {
      const next = normalizeRect({ x: dragRef.current.startX, y: dragRef.current.startY }, point);
      dragRef.current.moved = next.width >= MIN_BOX && next.height >= MIN_BOX;
      setBox(next);
    } else if (anchorRef.current) {
      // The armed anchor's box follows the pointer until the second click.
      setBox(normalizeRect(anchorRef.current, point));
    }
  };

  const onStagePointerUp = (event) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch {
      /* no active pointer: nothing to release */
    }
    if (drag.moved) return; // a real drag: the box it drew stands
    // A click, not a drag: arm the two-click anchor. (The second click
    // completes at its pointerdown.)
    anchorRef.current = { x: drag.startX, y: drag.startY };
    setAnchorArmed(true);
  };

  const onStagePointerCancel = () => {
    dragRef.current = null;
    anchorRef.current = null;
    setAnchorArmed(false);
  };

  const onStageKeyDown = (event) => {
    const source = sources && sources[activeIndex];
    const native = source ? nativeSize(source) : null;
    if (!source || !native.width) return;
    if (event.key === 'Escape') {
      // When the stage has something to cancel — an armed second corner or a
      // drag in flight — it consumes the Escape: stopPropagation, or the
      // dialog's own Escape on the backdrop ancestor would close the dialog
      // and throw the capture away. With nothing pending the key bubbles,
      // and the dialog closes as usual.
      if (anchorRef.current || dragRef.current) {
        event.preventDefault();
        event.stopPropagation();
        anchorRef.current = null;
        dragRef.current = null;
        setAnchorArmed(false);
      }
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    setBox((current) => {
      const base = current ?? defaultBox(native);
      if (event.shiftKey) {
        // Resize: a horizontal arrow moves the left edge, a vertical one the
        // top edge; the box never shrinks past the minimum nor leaves the
        // capture.
        let { x, y, width, height } = base;
        if (dx !== 0) {
          const nextX = dx < 0 ? Math.min(base.x + BOX_STEP, base.x + base.width - MIN_BOX) : base.x;
          width =
            dx < 0
              ? base.width - (nextX - base.x)
              : Math.min(base.width + BOX_STEP, native.width - base.x);
          x = nextX;
        }
        if (dy !== 0) {
          const nextY = dy < 0 ? Math.min(base.y + BOX_STEP, base.y + base.height - MIN_BOX) : base.y;
          height =
            dy < 0
              ? base.height - (nextY - base.y)
              : Math.min(base.height + BOX_STEP, native.height - base.y);
          y = nextY;
        }
        return { x, y, width, height };
      }
      return {
        ...base,
        x: clamp(base.x + dx * BOX_STEP, 0, native.width - base.width),
        y: clamp(base.y + dy * BOX_STEP, 0, native.height - base.height)
      };
    });
  };

  // ---- The read and the confirm -------------------------------------------

  const handleRead = async () => {
    const source = sources && sources[activeIndex];
    if (!source || !box || box.width < MIN_BOX || box.height < MIN_BOX || reading) return;
    const attempt = readAttemptRef.current + 1;
    readAttemptRef.current = attempt;
    setReading(true);
    setReadError(null);
    try {
      const bitmap = await ensureBitmap(sourcesRef.current, activeIndex);
      // A late arrival was closed by ensureBitmap itself; stop here.
      if (!aliveRef.current || !bitmap) return;
      // The only bytes this flow ever sends: the crop of the box the player
      // drew, at the capture's native pixels, to the app's own backend. It is
      // created, sent and dropped — held by nothing.
      const crop = await cropToPng(bitmap, box);
      const response = await readOffer(crop);
      if (!aliveRef.current || readAttemptRef.current !== attempt) return; // closed, or a stale answer
      const answer = response.data;
      if (answer && answer.ok && answer.fields) {
        setRead(answer);
        setForm(formForRead(answer.fields, placedRef.current));
        setErrors({});
        setIngestError(null);
        setStage('confirm');
      } else {
        setReadError(
          answer && typeof answer.reason === 'string' && answer.reason !== ''
            ? answer.reason
            : 'The offer could not be read.'
        );
      }
    } catch (error) {
      if (!aliveRef.current || readAttemptRef.current !== attempt) return;
      setReadError(getApiErrorMessage(error, 'The offer could not be read.'));
    } finally {
      if (readAttemptRef.current === attempt) setReading(false);
    }
  };

  const set = (field, value) => {
    setForm((previous) => ({ ...previous, [field]: value }));
    setErrors((previous) => (previous[field] ? { ...previous, [field]: null } : previous));
  };

  const onPriceChange = (value, status) => {
    setForm((previous) => ({ ...previous, priceEach: value, priceStatus: status }));
    setErrors((previous) => (previous.priceEach ? { ...previous, priceEach: null } : previous));
  };

  const handleLog = async (event) => {
    event?.preventDefault();
    if (saving || !read) return;
    const found = validateForm(form);
    setErrors(found);
    const firstInvalid = FORM_FIELDS.find(([, field]) => found[field])?.[0];
    if (firstInvalid) {
      setTimeout(() => document.getElementById(firstInvalid)?.focus(), 0);
      return;
    }
    // Exactly the fields the reader answered, plus the instant the player
    // supplied. Nothing here is computed on the page's own behalf.
    const payload = {
      api_item_id: read.fields.api_item_id,
      item_name: read.fields.item_name,
      direction: form.direction,
      quantity: Number(form.quantity.trim()),
      price_each: form.priceEach,
      offer_placed_at: buildTradedAt(form.date, form.time)
    };
    setSaving(true);
    setIngestError(null);
    try {
      const response = await ingestOffer(payload);
      // The page closes the dialog and words the outcome — recorded once, or
      // already logged (the dedupe's answer: the same offer adds nothing).
      onLogged({ trade: response.data.trade, duplicate: response.data.duplicate === true });
    } catch (error) {
      setIngestError(getApiErrorMessage(error, 'Unable to record the offer.'));
    } finally {
      setSaving(false);
    }
  };

  // ---- The render ----------------------------------------------------------

  const source = sources ? sources[activeIndex] : null;
  // The capture call joins the read and the save: while any runs, the dialog
  // holds busy — Escape and the backdrop never close it mid-request.
  const busy = reading || saving || capturing;

  let body = null;
  if (stage === 'capture') {
    body = (
      <div className="offer-reader-capture">
        {hasBridge ? (
          <>
            <Note>
              Bring the offer forward, then press Start capture. After a short count the app reads the
              screen once — nothing is captured before or after. The screenshot stays in this window;
              only the crop you confirm is sent, to the app&apos;s own backend.
            </Note>
            {countdown !== null && (
              <p className="offer-reader-count" role="status" aria-live="polite">
                Capturing in {countdown}…
              </p>
            )}
          </>
        ) : (
          <Note>
            Screen capture needs the desktop app. Choose a screenshot file below — a PNG of one Grand
            Exchange offer slot — and the reader works the same way: the file stays in this window, and
            only the crop you confirm is sent, to the app&apos;s own backend.
          </Note>
        )}
        {captureNote && (
          <Note icon={<ScanIcon size={16} />}>{captureNote}</Note>
        )}
        <Field
          id="offer-reader-file"
          label={hasBridge ? 'Screenshot file' : 'Screenshot file (PNG)'}
          hint="A PNG of one offer slot — print-screen crops work."
        >
          <input
            ref={fileInputRef}
            id="offer-reader-file"
            type="file"
            accept="image/png,.png"
            onChange={chooseFile}
            className="ds-input offer-reader-file-input"
          />
        </Field>
      </div>
    );
  } else if (stage === 'crop') {
    // The overlay is placed in percentages of the capture's true pixel size,
    // so it tracks the preview at any drawn size.
    const native = source ? nativeSize(source) : { width: 0, height: 0 };
    body = (
      <div className="offer-reader-crop">
        {sources.length > 1 && (
          <div className="offer-reader-displays" role="group" aria-label="Captured displays">
            {sources.map((entry, index) => (
              <Chip key={entry.url} pressed={index === activeIndex} onClick={() => chooseDisplay(index)}>
                {entry.name}
              </Chip>
            ))}
          </div>
        )}
        <p id="offer-reader-crop-help" className="offer-reader-help">
          Draw a box around ONE offer slot: drag it, click two corners, or press the arrow keys to move
          the box and Shift with an arrow to resize it.
        </p>
        <div
          className="offer-reader-stage"
          role="group"
          aria-label={`Screenshot of ${source ? source.name : 'the display'} — draw the crop box here`}
          aria-describedby="offer-reader-crop-help"
          tabIndex={0}
          onKeyDown={onStageKeyDown}
          onPointerDown={onStagePointerDown}
          onPointerMove={onStagePointerMove}
          onPointerUp={onStagePointerUp}
          onPointerCancel={onStagePointerCancel}
        >
          {source && (
            <img
              ref={imageRef}
              src={source.url}
              alt=""
              draggable={false}
              className="offer-reader-image"
              onLoad={(event) =>
                setPreviewSize({
                  width: event.currentTarget.naturalWidth,
                  height: event.currentTarget.naturalHeight
                })
              }
            />
          )}
          {box && (
            <span
              className="offer-reader-box"
              aria-hidden="true"
              style={{
                left: `${(box.x / (native.width || 1)) * 100}%`,
                top: `${(box.y / (native.height || 1)) * 100}%`,
                width: `${(box.width / (native.width || 1)) * 100}%`,
                height: `${(box.height / (native.height || 1)) * 100}%`
              }}
            />
          )}
        </div>
        <p className="offer-reader-rect" aria-live="polite">
          {anchorArmed
            ? 'First corner placed — click the opposite corner, or press Escape to cancel.'
            : box
              ? `Crop ${formatNumber(box.width)} × ${formatNumber(box.height)} px at (${formatNumber(box.x)}, ${formatNumber(box.y)}).`
              : 'No crop yet — draw a box around one offer slot.'}
        </p>
        {readError && (
          <ErrorState message="Could not read this offer.">
            <p className="error-state-detail">{readError}</p>
          </ErrorState>
        )}
        {reading && (
          <div className="offer-reader-reading">
            <PendingFigure label="Reading the offer" />
            <PendingFigure label="Reading the offer" short />
            <Note icon={<ScanIcon size={16} />}>Reading the offer…</Note>
          </div>
        )}
      </div>
    );
  } else if (stage === 'confirm' && read && form) {
    body = (
      <div className="offer-reader-confirm">
        <Note>
          Every figure below was read from your screenshot. Correct anything that looks wrong — nothing
          the reader did not read is filled in, and only what you confirm is recorded.
        </Note>
        {typeof read.details?.total === 'number' && read.details.total > 0 && (
          <Note>
            The panel&apos;s own total, <Money value={read.details.total} />, matches quantity × price.
          </Note>
        )}
        {ingestError && <ErrorState message={ingestError} onRetry={handleLog} />}
        <form id="offer-reader-form" className="offer-reader-form" noValidate onSubmit={handleLog}>
          <Field id="offer-reader-item" label="Item" meta={readBadge}>
            <TextInput
              readOnly
              icon={<ItemIcon src={itemIconUrl(read.fields.item_name)} name={read.fields.item_name} />}
              value={read.fields.item_name}
            />
          </Field>
          <div className="offer-reader-form-grid">
            <Field id="offer-reader-side" label="Side" meta={readBadge}>
              <Select
                options={DIRECTION_OPTIONS}
                value={form.direction}
                onChange={(event) => set('direction', event.target.value)}
              />
            </Field>
            <Field id="offer-reader-quantity" label={requiredLabel('Quantity')} error={errors.quantity} meta={readBadge}>
              <TextInput
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                value={form.quantity}
                onChange={(event) => set('quantity', event.target.value)}
                required
              />
            </Field>
            <Field
              id="offer-reader-price"
              label={requiredLabel('Price each (gp)')}
              hint="Short forms work: 500k, 2.5m, 1b."
              meta={readBadge}
            >
              <MoneyInput
                className="ds-input"
                defaultValue={form.priceEach != null ? formatNumber(form.priceEach) : ''}
                errorText={errors.priceEach ?? null}
                onValueChange={onPriceChange}
              />
            </Field>
          </div>
          <div className="offer-reader-form-when">
            <Field
              id="offer-reader-date"
              label={requiredLabel('Placed on')}
              error={errors.date}
              meta={<Badge variant="gold">your entry</Badge>}
              hint="The offer screen does not carry this — you supply it. It is what tells the same offer apart from a new one."
            >
              <TextInput
                type="date"
                value={form.date}
                onChange={(event) => set('date', event.target.value)}
                required
              />
            </Field>
            <Field id="offer-reader-time" label="Time">
              <TextInput
                type="time"
                value={form.time}
                onChange={(event) => set('time', event.target.value)}
              />
            </Field>
          </div>
        </form>
      </div>
    );
  }

  const footer = (
    <>
      <button type="button" className="ds-btn" onClick={onClose} disabled={busy}>
        Cancel
      </button>
      {stage === 'capture' &&
        (hasBridge ? (
          countdown === null ? (
            <button type="button" className="ds-btn ds-btn--primary" onClick={startCountdown}>
              <ScanIcon size={16} />
              Start capture
            </button>
          ) : (
            <button type="button" className="ds-btn ds-btn--primary" onClick={cancelCountdown}>
              Cancel capture
            </button>
          )
        ) : (
          <button
            type="button"
            className="ds-btn ds-btn--primary"
            onClick={() => fileInputRef.current?.click()}
          >
            Choose file…
          </button>
        ))}
      {stage === 'crop' && (
        <button
          type="button"
          className="ds-btn ds-btn--primary"
          onClick={handleRead}
          disabled={!box || box.width < MIN_BOX || box.height < MIN_BOX || reading}
        >
          Read this offer
        </button>
      )}
      {stage === 'confirm' && (
        <button
          type="submit"
          form="offer-reader-form"
          className="ds-btn ds-btn--primary"
          disabled={busy}
        >
          {saving && <span className="ds-btn-spinner" aria-hidden="true" />}
          {saving ? 'Logging…' : 'Log offer'}
        </button>
      )}
    </>
  );

  return (
    <Modal
      size="lg"
      title={stage === 'confirm' ? 'Confirm the offer' : 'Read an offer'}
      icon={<ScanIcon size={20} />}
      onClose={onClose}
      busy={busy}
      footer={footer}
    >
      {body}
    </Modal>
  );
}

export default OfferReader;
