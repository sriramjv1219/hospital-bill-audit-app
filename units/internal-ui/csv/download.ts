/*
 * Saving text as a file from the browser (internal-ui security-design section 8; code-generation
 * Steps 22 and 25): a Blob, a temporary object URL and a click on a link that is never put on the
 * page; the URL is revoked straight after, so nothing stays in memory or history.
 */

/** What the download needs; tests pass fakes. */
export interface DownloadDeps {
  readonly createUrl?: (blob: Blob) => string;
  readonly revokeUrl?: (url: string) => void;
  readonly click?: (href: string, filename: string) => void;
}

/** Offers `text` as a file named `filename`. */
export function downloadText(
  text: string,
  filename: string,
  type: string,
  deps: DownloadDeps = {},
): void {
  downloadBlob(new Blob([text], { type }), filename, deps);
}

/** Offers bytes already in memory (an export part, Step 43) as a file named `filename`. */
export function downloadBlob(blob: Blob, filename: string, deps: DownloadDeps = {}): void {
  const createUrl = deps.createUrl ?? ((b: Blob) => URL.createObjectURL(b));
  const revokeUrl = deps.revokeUrl ?? ((u: string) => URL.revokeObjectURL(u));
  const click =
    deps.click ??
    ((href: string, name: string) => {
      const link = document.createElement("a");
      link.href = href;
      link.download = name;
      link.rel = "noopener";
      link.click();
    });
  const url = createUrl(blob);
  try {
    click(url, filename);
  } finally {
    revokeUrl(url);
  }
}
