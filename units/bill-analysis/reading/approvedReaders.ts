import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import {
  ApprovedReaderList,
  type ApprovedReaderEntry,
} from "@/units/bill-analysis/model/approvedReader";
import APPROVED_READERS_FILE from "@/units/bill-analysis/reading/approved-readers.json";

/** Parses an approved-reader list strictly (NFR19.1); an unknown field refuses the whole list. */
export function parseApprovedReaders(raw: unknown): Result<ApprovedReaderList> {
  const parsed = ApprovedReaderList.safeParse(raw);
  return parsed.success
    ? ok(parsed.data)
    : fail("VALIDATION_FAILED", "approved-reader list does not match its shape");
}

/** The committed approved-reader list (`reading/approved-readers.json`), checked on load. */
export function loadApprovedReaders(): Result<ApprovedReaderList> {
  return parseApprovedReaders(APPROVED_READERS_FILE);
}

/** The entry for a reader name, if listed. */
export function findReader(
  list: ApprovedReaderList,
  name: string,
): ApprovedReaderEntry | undefined {
  return list.readers.find((reader) => reader.name === name);
}
