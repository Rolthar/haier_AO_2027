/**
 * A stand-in for the `playcanvas` module, just big enough to run `haier-bridge.mjs` in the mock
 * game and the tests without the engine: an event emitter `Script` base class with `this.app`,
 * and an app whose `graphicsDevice.canvas` is a real canvas. Not PlayCanvas; do not ship it.
 */
class Events {
  constructor() {
    this.handlers = new Map();
  }

  on(name, fn) {
    const list = this.handlers.get(name) ?? [];
    list.push({ fn, once: false });
    this.handlers.set(name, list);
    return this;
  }

  once(name, fn) {
    const list = this.handlers.get(name) ?? [];
    list.push({ fn, once: true });
    this.handlers.set(name, list);
    return this;
  }

  off(name, fn) {
    const list = this.handlers.get(name) ?? [];
    this.handlers.set(
      name,
      list.filter((h) => h.fn !== fn),
    );
    return this;
  }

  fire(name, ...args) {
    const list = this.handlers.get(name) ?? [];
    this.handlers.set(
      name,
      list.filter((h) => !h.once),
    );
    for (const h of list) h.fn(...args);
    return this;
  }
}

export class Script extends Events {
  constructor(args) {
    super();
    this.app = args.app;
    this.entity = args.entity ?? null;
  }
}

export function createFakeApp(canvas) {
  const app = new Events();
  app.graphicsDevice = { canvas };
  return app;
}
