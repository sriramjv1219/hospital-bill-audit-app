// Records the spec each route handler was built with, so a test can prove from the handler itself
// that the seven W26 routes carry no `rateLimit` hook (NFR7.6). Used through
// `jest.mock` with `jest.requireActual("./boundaryCapture").mockModule()`;
// the real wrapper still builds and runs every handler.
type Spec = {
  readonly rateLimit?: unknown;
  readonly changesState: boolean;
  readonly gates?: string;
};
type Handler = (...args: never[]) => unknown;

const SPECS = new WeakMap<Handler, Spec>();

/** The boundary module with `boundary` wrapped to record each spec. */
export function mockModule() {
  const actual = jest.requireActual("@/contracts/server/routes/boundary");
  return {
    ...actual,
    boundary: (spec: Spec, run: unknown) => {
      const handler = actual.boundary(spec, run) as Handler;
      SPECS.set(handler, spec);
      return handler;
    },
  };
}

/** The spec a handler was built with; throws when the handler was not built by `boundary()`. */
export function specOf(handler: Handler): Spec {
  const spec = SPECS.get(handler);
  if (!spec) throw new Error("handler not built with boundary()");
  return spec;
}
