/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 17: one read per page, held in React state only, reloaded by
// "Try again", and a late answer never overwrites a newer one.
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ApiClient, CallOptions, CallResult } from "@/units/internal-ui/api/ApiClient";
import type { OperationKey } from "@/units/internal-ui/api/operationKeys";
import { useApiData } from "@/units/internal-ui/api/useApiData";

function recordingClient(answer: (n: number) => Promise<CallResult>) {
  const calls: { key: OperationKey; options: CallOptions }[] = [];
  const client = {
    call: (key: OperationKey, options: CallOptions) => {
      calls.push({ key, options });
      return answer(calls.length);
    },
  } as unknown as ApiClient;
  return { client, calls };
}

const ready = (data: unknown): CallResult => ({
  ok: true,
  status: 200,
  data,
  headers: new Headers(),
});

describe("useApiData", () => {
  it("starts loading and then shows the data", async () => {
    const { client, calls } = recordingClient(async () => ready({ rows: [1] }));
    const { result } = renderHook(() => useApiData("GET /rules/checks", {}, client));
    expect(result.current.status).toBe("loading");
    await waitFor(() =>
      expect(result.current).toMatchObject({ status: "ready", data: { rows: [1] } }),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.options.signal).toBeInstanceOf(AbortSignal);
  });

  it("shows a failure", async () => {
    const { client } = recordingClient(async () => ({
      ok: false,
      status: 503,
      code: "STORE_UNAVAILABLE",
      kind: "unavailable",
    }));
    const { result } = renderHook(() => useApiData("GET /rules/checks", {}, client));
    await waitFor(() =>
      expect(result.current).toMatchObject({
        status: "error",
        error: { code: "STORE_UNAVAILABLE" },
      }),
    );
  });

  it("loads again on reload", async () => {
    const { client, calls } = recordingClient(async (n) => ready({ n }));
    const { result } = renderHook(() => useApiData("GET /rules/checks", {}, client));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    act(() => result.current.reload());
    // The last data stays on screen while the same read runs again.
    expect(result.current).toMatchObject({ status: "ready", data: { n: 1 } });
    await waitFor(() => expect(result.current).toMatchObject({ data: { n: 2 } }));
    expect(calls).toHaveLength(2);
  });

  it("does not load again for a new options object with the same values", async () => {
    const { client, calls } = recordingClient(async () => ready({}));
    const { result, rerender } = renderHook(
      ({ limit }: { limit: number }) =>
        useApiData("GET /rules/checks", { query: { limit } }, client),
      { initialProps: { limit: 5 } },
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));
    rerender({ limit: 5 });
    expect(calls).toHaveLength(1);
    rerender({ limit: 6 });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.options.query).toEqual({ limit: 6 });
  });

  it("aborts the older load and ignores its late answer", async () => {
    let release: ((r: CallResult) => void) | undefined;
    const { client, calls } = recordingClient((n) =>
      n === 1 ? new Promise((resolve) => (release = resolve)) : Promise.resolve(ready({ n })),
    );
    const { result, rerender } = renderHook(
      ({ limit }: { limit: number }) =>
        useApiData("GET /rules/checks", { query: { limit } }, client),
      { initialProps: { limit: 1 } },
    );
    rerender({ limit: 2 });
    await waitFor(() => expect(result.current).toMatchObject({ data: { n: 2 } }));
    expect(calls[0]!.options.signal!.aborted).toBe(true);
    await act(async () => release!(ready({ n: 1 })));
    expect(result.current).toMatchObject({ data: { n: 2 } });
  });

  it("aborts when the page is left", async () => {
    const { client, calls } = recordingClient(() => new Promise(() => undefined));
    const { unmount } = renderHook(() => useApiData("GET /rules/checks", {}, client));
    unmount();
    expect(calls[0]!.options.signal!.aborted).toBe(true);
  });

  it("writes nothing to browser storage", async () => {
    const { client } = recordingClient(async () => ready({ canary: "SYNTHETIC-CANARY" }));
    const { result } = renderHook(() => useApiData("GET /rules/checks", {}, client));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });
});
