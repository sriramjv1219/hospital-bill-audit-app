/**
 * @jest-environment jsdom
 */
// family-ui code generation Steps 15 and 16 (BR11.4): `hbc:frame` after the first frame and
// `hbc:data-shown` after the data, each set once per mount, in order, with no data in the name.
import { act, render } from "@testing-library/react";
import { DATA_MARK, FRAME_MARK, useScreenMarks } from "@/units/family-ui/journey/useScreenMarks";

function Screen({ data }: { data: boolean }) {
  useScreenMarks(data);
  return null;
}

let marks: string[];
let frames: FrameRequestCallback[];

beforeEach(() => {
  marks = [];
  frames = [];
  Object.defineProperty(performance, "mark", {
    configurable: true,
    writable: true,
    value: (name: string) => {
      marks.push(name);
    },
  });
  window.requestAnimationFrame = (cb) => {
    frames.push(cb);
    return frames.length;
  };
  window.cancelAnimationFrame = jest.fn();
});
afterEach(() => jest.restoreAllMocks());

const flushFrame = () =>
  act(() => {
    for (const cb of frames.splice(0)) cb(0);
  });

describe("useScreenMarks", () => {
  it("sets the frame mark only after the first frame", () => {
    render(<Screen data={false} />);
    expect(marks).toEqual([]);
    flushFrame();
    expect(marks).toEqual([FRAME_MARK]);
  });

  it("sets the data mark after the data arrives, once", () => {
    const { rerender } = render(<Screen data={false} />);
    flushFrame();
    rerender(<Screen data />);
    rerender(<Screen data />);
    rerender(<Screen data={false} />);
    rerender(<Screen data />);
    expect(marks).toEqual([FRAME_MARK, DATA_MARK]);
  });

  it("waits for the frame when the data is there from the start", () => {
    render(<Screen data />);
    expect(marks).toEqual([]);
    flushFrame();
    expect(marks).toEqual([FRAME_MARK, DATA_MARK]);
  });

  it("sets each mark once per mount, again for a new mount", () => {
    const first = render(<Screen data />);
    flushFrame();
    first.unmount();
    render(<Screen data />);
    flushFrame();
    expect(marks).toEqual([FRAME_MARK, DATA_MARK, FRAME_MARK, DATA_MARK]);
  });

  it("cancels the frame request when unmounted before the frame", () => {
    const { unmount } = render(<Screen data />);
    unmount();
    expect(window.cancelAnimationFrame).toHaveBeenCalled();
    expect(marks).toEqual([]);
  });

  it("names the marks without any data", () => {
    expect(FRAME_MARK).toBe("hbc:frame");
    expect(DATA_MARK).toBe("hbc:data-shown");
    for (const name of [FRAME_MARK, DATA_MARK]) expect(name).toMatch(/^hbc:[a-z-]+$/);
  });

  it("marks at once without requestAnimationFrame", () => {
    const raf = window.requestAnimationFrame;
    // @ts-expect-error: a browser without requestAnimationFrame
    delete window.requestAnimationFrame;
    render(<Screen data />);
    expect(marks).toEqual([FRAME_MARK, DATA_MARK]);
    window.requestAnimationFrame = raf;
  });

  it("never sets the data mark while the screen has no data", () => {
    const { rerender } = render(<Screen data={false} />);
    flushFrame();
    rerender(<Screen data={false} />);
    rerender(<Screen data={false} />);
    expect(marks).toEqual([FRAME_MARK]);
  });

  it("sets the frame mark once however often the screen re-renders", () => {
    const { rerender } = render(<Screen data={false} />);
    flushFrame();
    rerender(<Screen data={false} />);
    flushFrame();
    expect(marks.filter((m) => m === FRAME_MARK)).toHaveLength(1);
  });

  it("never sets the data mark before the frame, even when the data arrives first", () => {
    const { rerender } = render(<Screen data={false} />);
    rerender(<Screen data />);
    expect(marks).toEqual([]);
    flushFrame();
    expect(marks).toEqual([FRAME_MARK, DATA_MARK]);
  });

  it("does nothing, without failing, where the browser has no performance marks", () => {
    Object.defineProperty(performance, "mark", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    expect(() => {
      render(<Screen data />);
      flushFrame();
    }).not.toThrow();
    expect(marks).toEqual([]);
  });
});
