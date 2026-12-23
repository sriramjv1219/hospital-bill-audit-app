"use client";

import { useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { API_PREFIX, pathFor } from "@/units/internal-ui/api/ApiClient";
import { t, tf } from "@/text/catalogue";

/*
 * Page pictures (internal-ui W12, W14; BR1.6; NFR8.1; performance-design section 3; code-generation
 * Step 33). Each is an `<img>` from the C2 page route with `loading="lazy"`: the route answers
 * `no-store`, writes one access-log entry per picture, and is never prefetched. There is no download
 * link. `PageViewer` shows one page at a time, with the previous and next pages as the only other
 * pictures on the screen, so only the shown page and its neighbours are loaded.
 */

/** Where a picture comes from: a bill's redacted pages, or a quarantined original's. */
export type PictureSource = "test-bill" | "quarantine";

/** The address of page `page` of the bill. */
export function pictureAddress(source: PictureSource, testBillId: string, page: number): string {
  const key =
    source === "quarantine"
      ? "GET /quarantine/{testBillId}/pages/{page}"
      : "GET /test-bills/{testBillId}/pages/{page}";
  return `${API_PREFIX}${pathFor(key, { testBillId, page })}`;
}

const ZOOMS = [100, 150, 200] as const;
/** The width class of each zoom: classes, not inline styles, under the strict style policy. */
const ZOOM_CLASS: Readonly<Record<number, string>> = {
  100: "w-full",
  150: "w-[150%]",
  200: "w-[200%]",
};

/** One page picture, with "Page <n> of <total>" as its text alternative. */
export function PagePicture({
  src,
  page,
  total,
  zoom = 100,
  small = false,
}: {
  readonly src: string;
  readonly page: number;
  readonly total: number;
  readonly zoom?: number;
  readonly small?: boolean;
}) {
  return (
    // A plain `<img>`: the page route is a private, never-cached API answer, which the image
    // optimiser must not fetch or keep (NFR8.1), and its size is not known before it loads.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={tf("internal.picture.alt", { page, total })}
      loading="lazy"
      decoding="async"
      draggable={false}
      data-testid={small ? "page-picture-neighbour" : "page-picture"}
      className={
        small
          ? "h-24 w-auto border border-border"
          : `max-w-none border border-border ${ZOOM_CLASS[zoom] ?? "w-full"}`
      }
    />
  );
}

/** The pages of a bill one at a time, with zoom, the neighbours, and arrow-key paging. */
export function PageViewer({
  source,
  testBillId,
  pages,
  shown,
  onShow,
}: {
  readonly source: PictureSource;
  readonly testBillId: string;
  readonly pages: readonly number[];
  /** The index in `pages` of the shown page. */
  readonly shown: number;
  readonly onShow: (index: number) => void;
}) {
  const [zoom, setZoom] = useState<number>(100);
  if (pages.length === 0) {
    return <p data-testid="page-viewer-empty">{t("internal.picture.none")}</p>;
  }
  const index = Math.min(Math.max(shown, 0), pages.length - 1);
  const total = pages.length;
  const at = (i: number) => pictureAddress(source, testBillId, pages[i]!);
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" && index > 0) onShow(index - 1);
    if (e.key === "ArrowRight" && index < total - 1) onShow(index + 1);
  };
  return (
    <div className="flex flex-col gap-2" data-testid="page-viewer">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" disabled={index === 0} onClick={() => onShow(index - 1)}>
          {t("internal.picture.previous")}
        </Button>
        <p aria-live="polite" data-testid="page-viewer-position">
          {tf("internal.picture.alt", { page: pages[index]!, total })}
        </p>
        <Button
          variant="secondary"
          disabled={index === total - 1}
          onClick={() => onShow(index + 1)}
        >
          {t("internal.picture.next")}
        </Button>
        <span className="ml-2">{t("internal.picture.zoom")}</span>
        {ZOOMS.map((z) => (
          <Button
            key={z}
            variant={z === zoom ? "primary" : "secondary"}
            aria-pressed={z === zoom}
            onClick={() => setZoom(z)}
          >
            {`${z}%`}
          </Button>
        ))}
      </div>
      <div
        className="max-h-[80vh] overflow-auto rounded-lg border border-border"
        tabIndex={0}
        role="group"
        aria-label={t("internal.picture.area")}
        onKeyDown={keys}
      >
        <PagePicture src={at(index)} page={pages[index]!} total={total} zoom={zoom} />
      </div>
      <div className="flex gap-2" aria-hidden="true">
        {index > 0 ? (
          <PagePicture src={at(index - 1)} page={pages[index - 1]!} total={total} small />
        ) : null}
        {index < total - 1 ? (
          <PagePicture src={at(index + 1)} page={pages[index + 1]!} total={total} small />
        ) : null}
      </div>
    </div>
  );
}
