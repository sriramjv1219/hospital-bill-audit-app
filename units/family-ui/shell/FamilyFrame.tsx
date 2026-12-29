"use client";
// The family frame (frontend-components section 2): the skip link, the header with the step for
// the current address, `<main id="content">` and the footer around every family screen. It holds
// no data. The step comes from the address: Upload on /upload, Review on /progress and /confirm,
// Report from /report on, and none on /, /consent and the full-screen desk summary (OQ-FU9).
import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import type { Step } from "@/units/family-ui/parts/ProgressSteps";
import { FamilyFooter } from "./FamilyFooter";
import { FamilyHeader } from "./FamilyHeader";
import { SkipLink } from "./SkipLink";

/** The step shown for a family address, or none. */
export function stepOf(pathname: string): Step | undefined {
  if (pathname === "/upload") return "upload";
  if (pathname === "/progress" || pathname === "/confirm") return "review";
  if (pathname === "/report/desk-summary") return undefined;
  if (pathname === "/report" || pathname.startsWith("/report/") || pathname === "/finish") {
    return "report";
  }
  return undefined;
}

/** The props of the frame. */
export interface FamilyFrameProps {
  readonly children: ReactNode;
  readonly discard?: ReactNode;
  readonly note?: string;
}

/** The frame around every family screen. */
export function FamilyFrame({ children, discard, note }: FamilyFrameProps) {
  const pathname = usePathname();
  return (
    <>
      <SkipLink />
      <FamilyHeader step={stepOf(pathname)} discard={discard} note={note} />
      <main
        id="content"
        tabIndex={-1}
        className="mx-auto max-w-[640px] px-4 py-6 focus:outline-none lg:px-8"
      >
        {children}
      </main>
      <FamilyFooter />
    </>
  );
}
