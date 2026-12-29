"use client";
// The family frame (frontend-components section 2): the skip link, the header with the step for
// the current address, `<main id="content">` and the footer around every family screen. It holds
// no data. The step comes from the address: Upload on /upload, Review on /progress and /confirm,
// Report from /report on, and none on /, /consent and the full-screen desk summary (OQ-FU9).
import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useJourneyOptional } from "@/units/family-ui/journey/JourneyProvider";
import type { Step } from "@/units/family-ui/parts/ProgressSteps";
import { FamilyFooter } from "./FamilyFooter";
import { FamilyHeader } from "./FamilyHeader";
import { SkipLink } from "./SkipLink";

/**
 * The step shown for a family address, or none. `/upload` in adding mode (a full report exists,
 * BR4.14) stays at Report.
 */
export function stepOf(pathname: string, adding = false): Step | undefined {
  if (pathname === "/upload") return adding ? "report" : "upload";
  if (pathname === "/progress" || pathname === "/confirm") return "review";
  if (pathname === "/report/desk-summary") return undefined;
  if (pathname === "/report" || pathname.startsWith("/report/") || pathname === "/finish") {
    return "report";
  }
  return undefined;
}

/** True for the addresses drawn in the 1200 px report container from 1024 px (frontend-components M6, M9). */
export function isWideAddress(pathname: string): boolean {
  return pathname === "/report" || pathname === "/report/letters";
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
  const journey = useJourneyOptional();
  const adding = journey?.state.job?.reportReady === true;
  return (
    <>
      <SkipLink />
      <FamilyHeader step={stepOf(pathname, adding)} discard={discard} note={note} />
      <main
        id="content"
        tabIndex={-1}
        className={`mx-auto ${isWideAddress(pathname) ? "max-w-[640px] lg:max-w-[1200px]" : "max-w-[640px]"} px-4 py-6 focus:outline-none lg:px-8`}
      >
        {children}
      </main>
      <FamilyFooter />
    </>
  );
}
