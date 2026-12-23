// A scripted ApiClient for the internal-ui page tests (code-generation Steps 20 to 27): each
// operation key answers from its handler; every call is recorded. Synthetic data only.
import type {
  ApiClient,
  CallFailure,
  CallOptions,
  CallResult,
} from "@/units/internal-ui/api/ApiClient";
import type { OperationKey } from "@/units/internal-ui/api/operationKeys";

export type Handler = (options: CallOptions, n: number) => CallResult | Promise<CallResult>;

export interface FakeClient {
  readonly client: ApiClient;
  readonly calls: { key: OperationKey; options: CallOptions }[];
  callsOf(key: OperationKey): CallOptions[];
}

/** A client whose calls answer from `handlers`; an unlisted key fails the test. */
export function fakeClient(handlers: Partial<Record<OperationKey, Handler>>): FakeClient {
  const calls: { key: OperationKey; options: CallOptions }[] = [];
  const counts = new Map<string, number>();
  const client = {
    call: async (key: OperationKey, options: CallOptions = {}) => {
      calls.push({ key, options });
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      const handler = handlers[key];
      if (!handler) throw new Error(`unexpected call ${key}`);
      return handler(options, n);
    },
  } as unknown as ApiClient;
  return {
    client,
    calls,
    callsOf: (key) => calls.filter((c) => c.key === key).map((c) => c.options),
  };
}

export const ready = (data: unknown, status = 200, headers = new Headers()): CallResult => ({
  ok: true,
  status,
  data,
  headers,
});

export const refused = (over: Partial<CallFailure>): CallFailure => ({
  ok: false,
  status: 422,
  code: "VALIDATION_FAILED",
  kind: "refused",
  ...over,
});

export const OPS_ID = "stf_SyntheticSetupOwner001";
export const ADMIN_ID = "stf_SyntheticFounderOwn002";
