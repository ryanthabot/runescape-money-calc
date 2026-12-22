import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import { downloadBlob } from '../download';

// jsdom has no object URLs, and a click on an anchor there is a navigation
// it does not implement: both are stood in, and restored after each test.
let originals;
beforeAll(() => {
  originals = {
    create: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
    revoke: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
  };
});

function installObjectUrls() {
  Object.defineProperty(URL, 'createObjectURL', { value: vi.fn(() => 'blob:trades'), configurable: true, writable: true });
  Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true, writable: true });
}

function restoreObjectUrls() {
  for (const [name, descriptor] of [['createObjectURL', originals.create], ['revokeObjectURL', originals.revoke]]) {
    if (descriptor) Object.defineProperty(URL, name, descriptor);
    else delete URL[name];
  }
}

describe('downloadBlob', () => {
  let click;

  beforeEach(() => {
    installObjectUrls();
    click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  afterEach(() => {
    click.mockRestore();
    restoreObjectUrls();
  });

  it('hands the blob to the browser as a file of the given name, without navigating', () => {
    const blob = new Blob(['id,direction\n1,buy\n'], { type: 'text/csv' });
    downloadBlob(blob, 'trades.csv');

    expect(URL.createObjectURL).toHaveBeenCalledWith(blob);
    expect(click).toHaveBeenCalledTimes(1);
    // The anchor carried the download attribute and the object address, and
    // is gone again: nothing stays in the page to navigate to.
    const link = click.mock.instances[0];
    expect(link).toHaveAttribute('download', 'trades.csv');
    expect(link.getAttribute('href')).toBe('blob:trades');
    expect(link.isConnected).toBe(false);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:trades');
  });
});
