import { vi } from 'vitest';

// jsdom has no IntersectionObserver, so a component that observes a scroll
// sentinel (DataTable's infinite scroll) never fires in component tests.
// Stand this in with vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
// every instance is recorded, and a test fires the callback the way the
// browser would deliver a visible sentinel:
//
//   act(() => MockIntersectionObserver.instances[0].callback([{ isIntersecting: true }]));
//
// Reset the static `instances` in a beforeEach, and unstub in an afterEach.
export class MockIntersectionObserver {
  static instances = [];

  constructor(callback, options) {
    this.callback = callback;
    this.options = options;
    this.observed = [];
    this.disconnect = vi.fn();
    MockIntersectionObserver.instances.push(this);
  }

  observe(target) {
    this.observed.push(target);
  }
}
