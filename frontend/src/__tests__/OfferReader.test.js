import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

// The browser-image seam is mocked, not the browser: jsdom has neither
// createImageBitmap nor a canvas, so the component tests hand the dialog a
// fake bitmap and a fake crop Blob and assert what it sends. The real seam
// runs for the Playwright spec.
vi.mock('../offerCapture', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, decodeImage: vi.fn(), cropToPng: vi.fn() };
});

import * as api from '../api';
import { decodeImage, cropToPng } from '../offerCapture';
import OfferReader from '../components/OfferReader';

// One capture of one display, the shape the bridge (issue #1354) answers.
const SCREEN_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const SCREENS = {
  ok: true,
  screens: [{ id: 'screen-1', name: 'Display 1', width: 800, height: 500, png: SCREEN_PNG }]
};

const READ_FIELDS = {
  api_item_id: '4151',
  item_name: 'Abyssal whip',
  direction: 'sell',
  quantity: 5,
  price_each: 137000000
};
const READ_OK = { ok: true, fields: READ_FIELDS, confidence: 96, details: { total: 685000000 } };

const PNG_FILE = () => new File([SCREEN_PNG], 'offer.png', { type: 'image/png' });

// The countdown's length, as the dialog draws it.
const COUNT_FROM = 3;

// Object URLs: jsdom has none, so the dialog's bookkeeping is made visible —
// every URL the component creates is recorded here, and the release test
// asserts each one comes back. The stub is installed for the file's lifetime
// and never removed: vitest runs afterEach hooks last-registered-first, so a
// restore here would run before Testing Library's cleanup unmount — and that
// unmount legitimately calls revokeObjectURL back.
const createdUrls = [];
let urlCounter = 0;
const createdBitmaps = [];
beforeAll(() => {
  Object.defineProperty(URL, 'createObjectURL', {
    value: vi.fn(() => {
      urlCounter += 1;
      const url = `blob:offer-${urlCounter}`;
      createdUrls.push(url);
      return url;
    }),
    configurable: true
  });
  Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true });
});

let revokeObjectURL;
beforeEach(() => {
  createdUrls.length = 0;
  urlCounter = 0;
  createdBitmaps.length = 0;
  URL.createObjectURL.mockClear();
  revokeObjectURL = URL.revokeObjectURL;
  revokeObjectURL.mockClear();
  decodeImage.mockImplementation(async () => {
    const bitmap = { width: 800, height: 500, close: vi.fn() };
    createdBitmaps.push(bitmap);
    return bitmap;
  });
  cropToPng.mockImplementation(async () => new Blob(['crop-bytes'], { type: 'image/png' }));
});

afterEach(() => {
  vi.useRealTimers();
  delete window.rsDesktop;
});

// The reader without a bridge — the browser dev server's shape — opened onto
// its file path, then a PNG chosen and the crop stage reached.
async function renderOnCropStage() {
  const onClose = vi.fn();
  const onLogged = vi.fn();
  const view = render(<OfferReader onClose={onClose} onLogged={onLogged} />);
  const input = screen.getByLabelText(/Screenshot file/);
  await userEvent.upload(input, PNG_FILE());
  const stage = await screen.findByRole('group', { name: /draw the crop box/i });
  return { onClose, onLogged, stage, view };
}

// The keyboard-only crop: focus the stage, one arrow press — the first press
// places the default box, so the whole flow works without a pointer.
function cropWithKeyboard(stage) {
  fireEvent.focus(stage);
  fireEvent.keyDown(stage, { key: 'ArrowLeft' });
}

// The countdown, tick by tick. Each advance is its own act: React flushes the
// effect that schedules the next tick at the act's exit, so a single large
// advance would fire only the first tick's timer and the chain would stall.
async function runCountdown() {
  for (let tick = 0; tick < COUNT_FROM; tick += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
  }
  // The capture answers in a promise: one more flush for its continuation.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe('OfferReader', () => {
  describe('the desktop capture path', () => {
    it('runs the countdown, then captures exactly once and shows the previews', async () => {
      vi.useFakeTimers();
      window.rsDesktop = { captureOfferScreens: vi.fn().mockResolvedValue(SCREENS) };
      render(<OfferReader onClose={vi.fn()} onLogged={vi.fn()} />);

      const start = screen.getByRole('button', { name: /Start capture/i });
      expect(start).toBeEnabled();
      fireEvent.click(start);

      // Opt-in by construction: nothing is captured until the count ends.
      expect(window.rsDesktop.captureOfferScreens).not.toHaveBeenCalled();
      expect(screen.getByRole('status')).toHaveTextContent('Capturing in 3…');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(screen.getByRole('status')).toHaveTextContent('Capturing in 2…');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(screen.getByRole('status')).toHaveTextContent('Capturing in 1…');
      expect(window.rsDesktop.captureOfferScreens).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByRole('group', { name: /draw the crop box/i })).toBeInTheDocument();
      expect(window.rsDesktop.captureOfferScreens).toHaveBeenCalledTimes(1);
    });

    it('cancels the countdown and captures nothing', async () => {
      vi.useFakeTimers();
      window.rsDesktop = { captureOfferScreens: vi.fn() };
      render(<OfferReader onClose={vi.fn()} onLogged={vi.fn()} />);

      fireEvent.click(screen.getByRole('button', { name: /Start capture/i }));
      expect(screen.getByRole('status')).toHaveTextContent('Capturing in 3…');

      fireEvent.click(screen.getByRole('button', { name: /Cancel capture/i }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(screen.queryByRole('status')).toBeNull();
      expect(window.rsDesktop.captureOfferScreens).not.toHaveBeenCalled();
    });

    it('answers { ok: false } with the reason as a Note and keeps the file path', async () => {
      vi.useFakeTimers();
      window.rsDesktop = {
        captureOfferScreens: vi.fn().mockResolvedValue({ ok: false, reason: 'The screen could not be read.' })
      };
      render(<OfferReader onClose={vi.fn()} onLogged={vi.fn()} />);

      fireEvent.click(screen.getByRole('button', { name: /Start capture/i }));
      await runCountdown();
      // The bridge answered { ok: false }: the reason stands as a Note, and
      // the file path is right there — the player is not stuck.
      expect(screen.getByText(/The screen could not be read\./)).toBeInTheDocument();
      expect(screen.getByLabelText(/Screenshot file/)).toBeInTheDocument();
      expect(window.rsDesktop.captureOfferScreens).toHaveBeenCalledTimes(1);
    });

    it('a bridge that never answers gives up at the read/save bound and frees the dialog', async () => {
      vi.useFakeTimers();
      // desktopCapturer.getSources can hang forever (a documented Windows
      // failure mode): the bridge call never settles, and ipcRenderer.invoke
      // carries no timeout of its own.
      window.rsDesktop = { captureOfferScreens: vi.fn(() => new Promise(() => {})) };
      const onClose = vi.fn();
      render(<OfferReader onClose={onClose} onLogged={vi.fn()} />);

      fireEvent.click(screen.getByRole('button', { name: /Start capture/i }));
      await runCountdown();
      expect(window.rsDesktop.captureOfferScreens).toHaveBeenCalledTimes(1);

      // While the call is out the dialog holds busy (6.25) — Cancel, Escape
      // and the close button are all gated on it. That prevention is safe
      // only while the call is bounded.
      const dialog = screen.getByRole('dialog', { name: /Read an offer/i });
      fireEvent.keyDown(dialog, { key: 'Escape' });
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();

      // The capture gives up at the same 30 s the read and the save carry:
      // the reason stands as a Note (the failure path the page already has)
      // and every close path is live again.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(screen.getByText(/did not answer/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
      fireEvent.keyDown(dialog, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('a bridge that answers inside the bound is never preempted by it', async () => {
      vi.useFakeTimers();
      let resolveCapture;
      window.rsDesktop = {
        captureOfferScreens: vi.fn(
          () =>
            new Promise((resolve) => {
              resolveCapture = resolve;
            })
        )
      };
      render(<OfferReader onClose={vi.fn()} onLogged={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: /Start capture/i }));
      await runCountdown();

      // The answer lands five seconds in — well inside the 30 s bound.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
        resolveCapture(SCREENS);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByRole('group', { name: /draw the crop box/i })).toBeInTheDocument();

      // Waiting out the rest of the bound changes nothing: the settled
      // answer stands, no failure note.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(screen.getByRole('group', { name: /draw the crop box/i })).toBeInTheDocument();
      expect(screen.queryByText(/did not answer/)).toBeNull();
    });

    it('a bridge payload of base64 or typed-array bytes both reach the crop stage', async () => {
      vi.useFakeTimers();
      window.rsDesktop = {
        captureOfferScreens: vi
          .fn()
          .mockResolvedValueOnce({
            ok: true,
            screens: [{ id: 'a', name: 'Display A', width: 800, height: 500, png: SCREEN_PNG }]
          })
          .mockResolvedValueOnce({
            ok: true,
            screens: [{ id: 'b', name: 'Display B', width: 800, height: 500, png: btoa('png-bytes') }]
          })
      };
      const first = render(<OfferReader onClose={vi.fn()} onLogged={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: /Start capture/i }));
      await runCountdown();
      expect(screen.getByRole('group', { name: /Display A/ })).toBeInTheDocument();
      first.unmount();

      const second = render(<OfferReader onClose={vi.fn()} onLogged={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: /Start capture/i }));
      await runCountdown();
      expect(second.getByRole('group', { name: /Display B/ })).toBeInTheDocument();
    });
  });

  describe('the file path', () => {
    it('opens on the file picker when the bridge is absent, and sends nothing on a choice', async () => {
      const { stage } = await renderOnCropStage();
      expect(screen.queryByRole('button', { name: /Start capture/i })).toBeNull();
      // A chosen file is not a read: no bytes leave the window on selection.
      expect(api.readOffer).not.toHaveBeenCalled();
      expect(api.ingestOffer).not.toHaveBeenCalled();
      expect(screen.getByText(/No crop yet/)).toBeInTheDocument();
      expect(stage).toBeInTheDocument();
    });

    it('refuses a file that is not a PNG', async () => {
      render(<OfferReader onClose={vi.fn()} onLogged={vi.fn()} />);
      const input = screen.getByLabelText(/Screenshot file/);
      // Not userEvent.upload here: it filters against the accept attribute and
      // never fires change for a mismatched file — the chooser's own guard.
      // The dialog still carries its own, for a tool that saves a .png under
      // a foreign type, and that is what this proves.
      fireEvent.change(input, { target: { files: [new File(['nope'], 'page.jpg', { type: 'image/jpeg' })] } });
      expect(screen.getByText(/image\/png only/)).toBeInTheDocument();
      expect(screen.queryByRole('group', { name: /draw the crop box/i })).toBeNull();
    });
  });

  describe('the crop', () => {
    it('crops keyboard-only: the first arrow places a box, arrows move it at native pixels', async () => {
      const { stage } = await renderOnCropStage();
      cropWithKeyboard(stage);

      // The default box was placed, then ArrowLeft moved it 8 native px west:
      // x = round(800/6) - 8 = 125, y = round(500/8) = 63, a third across and
      // a quarter down.
      expect(screen.getByText(/Crop 267 × 125 px at \(125, 63\)/)).toBeInTheDocument();

      fireEvent.keyDown(stage, { key: 'ArrowRight', shiftKey: true });
      // Shift+ArrowRight widens the box by 8 native px.
      expect(screen.getByText(/Crop 275 × 125 px at \(125, 63\)/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Read this offer/i })).toBeEnabled();
    });

    it('sends only the crop, as image/png, cut at the capture’s native pixels', async () => {
      const { stage } = await renderOnCropStage();
      cropWithKeyboard(stage);

      api.readOffer.mockResolvedValueOnce({ data: { ok: false, reason: 'not an offer' } });
      fireEvent.click(screen.getByRole('button', { name: /Read this offer/i }));
      await waitFor(() => expect(api.readOffer).toHaveBeenCalledTimes(1));

      expect(cropToPng).toHaveBeenCalledTimes(1);
      const [, rect] = cropToPng.mock.calls[0];
      expect(rect).toEqual({ x: 125, y: 63, width: 267, height: 125 });

      const [blob, config] = api.readOffer.mock.calls[0];
      // The component's own contract: exactly the crop Blob, and the header
      // the api layer pins for it (readOfferRequest pins that header against
      // the real module).
      expect(blob).toBeInstanceOf(Blob);
      expect(config).toBeUndefined();
      expect(stage).toBeInTheDocument();
    });

    it('Escape with an armed corner cancels the anchor and never closes the dialog', async () => {
      const { onClose, stage } = await renderOnCropStage();
      // A drawn box first, so the cancellation is provably not the box's end.
      cropWithKeyboard(stage);

      // Arm the two-click anchor with a click: the preview's box is stubbed so
      // the pointer math has a size to work with (jsdom lays nothing out).
      const rect = { width: 100, height: 100, top: 0, left: 0, x: 0, y: 0, right: 100, bottom: 100 };
      const rectSpy = vi
        .spyOn(Element.prototype, 'getBoundingClientRect')
        .mockImplementation(() => rect);
      try {
        fireEvent.pointerDown(stage, { button: 0, clientX: 10, clientY: 10 });
        fireEvent.pointerUp(stage, { clientX: 10, clientY: 10 });
        expect(screen.getByText(/First corner placed/)).toBeInTheDocument();

        // The stage consumes the Escape: the anchor is cancelled, the drawn
        // box stands, and the dialog's own Escape never fires.
        fireEvent.keyDown(stage, { key: 'Escape' });
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.queryByText(/First corner placed/)).toBeNull();
        expect(screen.getByText(/Crop 267 × 125 px at \(125, 63\)/)).toBeInTheDocument();
      } finally {
        rectSpy.mockRestore();
      }
    });

    it('Escape with nothing pending still closes the dialog', async () => {
      const { onClose, stage } = await renderOnCropStage();
      fireEvent.keyDown(stage, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  describe('the confirm form', () => {
    async function renderOnConfirm() {
      vi.useFakeTimers({ now: new Date('2026-12-28T10:15:00'), shouldAdvanceTime: true });
      const view = await renderOnCropStage();
      cropWithKeyboard(view.stage);
      api.readOffer.mockResolvedValueOnce({ data: READ_OK });
      fireEvent.click(screen.getByRole('button', { name: /Read this offer/i }));
      await screen.findByRole('dialog', { name: /Confirm the offer/i });
      return view;
    }

    it('pre-fills every figure the reader answered and posts exactly the fields plus offer_placed_at', async () => {
      const { onLogged } = await renderOnConfirm();

      expect(screen.getByLabelText(/^Item/)).toHaveValue('Abyssal whip');
      expect(screen.getByLabelText(/^Side/)).toHaveValue('sell');
      expect(screen.getByLabelText(/^Quantity/)).toHaveValue(5);
      expect(screen.getByLabelText(/^Price each/)).toHaveValue('137,000,000');
      // The player's one input: when the offer was placed, defaulting to the
      // frozen capture instant — the dedupe key's page-supplied part.
      expect(screen.getByLabelText(/^Placed on/)).toHaveValue('2026-12-28');
      expect(screen.getByLabelText(/^Time/)).toHaveValue('10:15');
      // Every read figure names its kind; the time names the player's.
      expect(screen.getAllByText('read').length).toBeGreaterThanOrEqual(4);
      expect(screen.getByText('your entry')).toBeInTheDocument();

      api.ingestOffer.mockResolvedValueOnce({
        data: {
          duplicate: false,
          trade: { id: 9, item_name: 'Abyssal whip', direction: 'sell', quantity: 5, price_each: 137000000, traded_at: '2026-12-28T10:15:00' }
        }
      });
      fireEvent.click(screen.getByRole('button', { name: /Log offer/i }));

      await waitFor(() => expect(onLogged).toHaveBeenCalledTimes(1));
      expect(onLogged).toHaveBeenCalledWith({ trade: expect.objectContaining({ id: 9 }), duplicate: false });
      expect(api.ingestOffer).toHaveBeenCalledWith({
        api_item_id: '4151',
        item_name: 'Abyssal whip',
        direction: 'sell',
        quantity: 5,
        price_each: 137000000,
        offer_placed_at: '2026-12-28T10:15:00'
      });
    });

    it('refuses to log a corrected field that is not a whole number', async () => {
      await renderOnConfirm();
      const quantity = screen.getByLabelText(/^Quantity/);
      await userEvent.clear(quantity);
      await userEvent.type(quantity, '2.5');
      fireEvent.click(screen.getByRole('button', { name: /Log offer/i }));
      expect(await screen.findByText(/Quantity must be a whole number\./)).toBeInTheDocument();
      expect(api.ingestOffer).not.toHaveBeenCalled();
    });

    it('a duplicate answer closes with the duplicate flag and posts nothing further', async () => {
      const { onLogged } = await renderOnConfirm();
      api.ingestOffer.mockResolvedValueOnce({
        data: { message: 'Offer already recorded', duplicate: true, trade: { id: 4 } }
      });
      fireEvent.click(screen.getByRole('button', { name: /Log offer/i }));
      await waitFor(() => expect(onLogged).toHaveBeenCalledTimes(1));
      expect(onLogged).toHaveBeenCalledWith({ trade: expect.objectContaining({ id: 4 }), duplicate: true });
      // The dedupe's answer is the end of it: exactly one ingest, nothing more.
      expect(api.ingestOffer).toHaveBeenCalledTimes(1);
    });

    it('a refused log keeps the form and offers the Retry', async () => {
      await renderOnConfirm();
      api.ingestOffer.mockRejectedValueOnce({
        response: { data: { error: { message: 'quantity * price_each must be at most 9007199254740991' } } }
      });
      fireEvent.click(screen.getByRole('button', { name: /Log offer/i }));
      expect(await screen.findByText(/quantity \* price_each/)).toBeInTheDocument();
      // The edit is kept.
      expect(screen.getByLabelText(/^Quantity/)).toHaveValue(5);
      api.ingestOffer.mockResolvedValueOnce({ data: { duplicate: false, trade: { id: 5 } } });
      fireEvent.click(screen.getByRole('button', { name: /Retry/i }));
      await waitFor(() => expect(api.ingestOffer).toHaveBeenCalledTimes(2));
    });
  });

  describe('a read below confidence', () => {
    it('shows the reason, records nothing, and keeps the crop on screen to adjust', async () => {
      const { stage } = await renderOnCropStage();
      cropWithKeyboard(stage);
      api.readOffer.mockResolvedValueOnce({
        data: { ok: false, reason: 'the total disagrees with quantity × price' }
      });
      fireEvent.click(screen.getByRole('button', { name: /Read this offer/i }));

      expect(await screen.findByText(/Could not read this offer/)).toBeInTheDocument();
      expect(screen.getByText(/the total disagrees with quantity × price/)).toBeInTheDocument();
      expect(api.ingestOffer).not.toHaveBeenCalled();
      // The crop step stands: the box, its line, and the read again.
      expect(screen.getByText(/Crop 267 × 125 px at \(125, 63\)/)).toBeInTheDocument();
      expect(stage).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Read this offer/i })).toBeEnabled();
    });

    it('a failed read request (415) shows the backend’s message and posts nothing', async () => {
      const { stage } = await renderOnCropStage();
      cropWithKeyboard(stage);
      api.readOffer.mockRejectedValueOnce({
        response: { data: { error: { message: 'the request body is not a PNG image' } } }
      });
      fireEvent.click(screen.getByRole('button', { name: /Read this offer/i }));
      expect(await screen.findByText(/not a PNG image/)).toBeInTheDocument();
      expect(api.ingestOffer).not.toHaveBeenCalled();
      expect(stage).toBeInTheDocument();
    });
  });

  describe('closing the dialog', () => {
    it('releases every buffer: the URLs are revoked and the bitmaps closed', async () => {
      const onClose = vi.fn();
      const view = render(<OfferReader onClose={onClose} onLogged={vi.fn()} />);
      await userEvent.upload(screen.getByLabelText(/Screenshot file/), PNG_FILE());
      await screen.findByRole('group', { name: /draw the crop box/i });
      expect(createdUrls).toHaveLength(1);

      // The dialog asks the page to close; the page unmounts it — and the
      // unmount gives every capture and decoded bitmap back.
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(onClose).toHaveBeenCalledTimes(1);
      view.unmount();
      expect(revokeObjectURL).toHaveBeenCalledWith(createdUrls[0]);
      expect(revokeObjectURL).toHaveBeenCalledTimes(createdUrls.length);
      expect(createdBitmaps[0].close).toHaveBeenCalled();
    });

    it('reopening after a close starts clean at the capture step', async () => {
      const first = render(<OfferReader onClose={vi.fn()} onLogged={vi.fn()} />);
      await userEvent.upload(screen.getByLabelText(/Screenshot file/), PNG_FILE());
      await screen.findByRole('group', { name: /draw the crop box/i });
      first.unmount();

      render(<OfferReader onClose={vi.fn()} onLogged={vi.fn()} />);
      expect(screen.getByLabelText(/Screenshot file/)).toBeInTheDocument();
      expect(screen.queryByRole('group', { name: /draw the crop box/i })).toBeNull();
    });
  });

  describe('a capture or a decode landing after the dialog closed', () => {
    it('a bridge capture that lands after close creates no URL and sets nothing', async () => {
      vi.useFakeTimers();
      let resolveCapture;
      window.rsDesktop = {
        captureOfferScreens: vi.fn(
          () =>
            new Promise((resolve) => {
              resolveCapture = resolve;
            })
        )
      };
      const view = render(<OfferReader onClose={vi.fn()} onLogged={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: /Start capture/i }));
      await runCountdown();
      expect(window.rsDesktop.captureOfferScreens).toHaveBeenCalledTimes(1);

      // The page unmounts the dialog while the capture is still out.
      view.unmount();
      const createdBefore = createdUrls.length;
      await act(async () => {
        resolveCapture({
          ok: true,
          screens: [{ id: 'late', name: 'Late display', width: 800, height: 500, png: SCREEN_PNG }]
        });
        await vi.advanceTimersByTimeAsync(0);
      });
      // The late answer carries bytes this window never asked to keep: the
      // alive guard drops it — no URL created, nothing to revoke.
      expect(createdUrls.length).toBe(createdBefore);
      expect(URL.createObjectURL).not.toHaveBeenCalled();
    });

    it('a decode that lands after close is closed on arrival', async () => {
      let resolveDecode;
      decodeImage.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveDecode = resolve;
          })
      );
      const view = render(<OfferReader onClose={vi.fn()} onLogged={vi.fn()} />);
      await userEvent.upload(screen.getByLabelText(/Screenshot file/), PNG_FILE());
      // The file is chosen, the URL is created (synchronously), the decode is
      // still out. The page unmounts the dialog; the decode then lands.
      view.unmount();
      const late = { width: 800, height: 500, close: vi.fn() };
      await act(async () => {
        resolveDecode(late);
        await Promise.resolve();
      });
      // The cleanup already ran: the alive guard closes the bitmap where it
      // lands, and it is never stored.
      expect(late.close).toHaveBeenCalled();
    });
  });

  describe('privacy', () => {
    it('writes nothing anywhere but memory: no storage, no database, no download, no log line', async () => {
      const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {});
      // jsdom has no indexedDB at all: define one, so the claim fails closed —
      // if the flow ever reached for it, this spy would see it.
      const openDb = vi.fn();
      const originalIndexedDB = window.indexedDB;
      Object.defineProperty(window, 'indexedDB', {
        value: { open: openDb },
        configurable: true
      });
      const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      const consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map((method) =>
        vi.spyOn(console, method).mockImplementation(() => {})
      );
      try {
        const { stage } = await renderOnCropStage();
        cropWithKeyboard(stage);
        api.readOffer.mockResolvedValueOnce({ data: READ_OK });
        fireEvent.click(screen.getByRole('button', { name: /Read this offer/i }));
        await screen.findByRole('dialog', { name: /Confirm the offer/i });

        expect(setItem).not.toHaveBeenCalled();
        expect(openDb).not.toHaveBeenCalled();
        expect(anchorClick).not.toHaveBeenCalled();
        for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
        // The confirm step holds only the fields: the crop bytes were created,
        // sent and dropped — nothing kept beside them.
        expect(cropToPng).toHaveBeenCalledTimes(1);
        expect(api.readOffer).toHaveBeenCalledTimes(1);
        expect(stage).not.toBeInTheDocument();
      } finally {
        setItem.mockRestore();
        anchorClick.mockRestore();
        for (const spy of consoleSpies) spy.mockRestore();
        if (originalIndexedDB === undefined) {
          delete window.indexedDB;
        } else {
          Object.defineProperty(window, 'indexedDB', {
            value: originalIndexedDB,
            configurable: true
          });
        }
      }
    });

    // The source-level guard, in moneyGuard.test.js's style: the reader's two
    // files cannot reach for storage, a download, a data URL or a log line at
    // all — the claim fails closed, not on whatever the runtime happens to
    // expose.
    describe('the reader’s sources', () => {
      const readerSources = ['../components/OfferReader.js', '../offerCapture.js'].map((relative) => [
        relative,
        fs.readFileSync(path.join(__dirname, relative), 'utf8')
      ]);

      const forbidden = [
        [/console\./, 'logs nothing (a log line must never carry bytes)'],
        [/localStorage/, 'never touches localStorage'],
        [/sessionStorage/, 'never touches sessionStorage'],
        [/indexedDB/i, 'never touches IndexedDB'],
        [/\bdownload/i, 'never builds a download'],
        [/createElement\(\s*['"]a['"]\s*\)/, 'never builds an anchor'],
        [/toDataURL/, 'never encodes a data URL']
      ];

      for (const [relative, source] of readerSources) {
        it(`${relative} exists to be guarded`, () => {
          expect(source.length).toBeGreaterThan(0);
        });
        for (const [pattern, why] of forbidden) {
          it(`${relative} ${why}`, () => {
            expect(pattern.test(source)).toBe(false);
          });
        }
      }
    });
  });
});
