# Functional Design Questions — document-intake (U3)

document-intake receives the family's files: upload limits, resumable upload, document types, pages and page prompts, the "When are you checking?" answer, the document checklist, and deleting every original once it has been read (`inception/units-generation/unit-of-work.md`, U3). It owns eleven stories: US2.1, US2.3 to US2.11 and US7.5 (`unit-of-work-story-map.md`). Its interface (C8), its family routes (C1 `/uploads`, `/case/bill-stage`, `/checklist`) and the `BetaHandoverSink` it calls (C6) are fixed in `inception/contract-design/contract-summary.md`. It replaces the document-intake stand-in built with the contracts unit, and is built in Bolts 27 to 30 (`inception/delivery-planning/bolt-plan.md`).

Most of what this unit needs is settled upstream. Only the gaps below are asked.

## Already settled (not asked again)

- Limits: at most 20 files, 25,000,000 bytes per file and 60 pages per session. A refusal names the limit and every file already accepted stays. A file that would take the session past 60 pages is refused whole and deleted at once; pages are counted on the server after upload. Exactly 25,000,000 bytes and the 20th file are accepted (FR4.4, D-CD16, AC2.3.1 to AC2.3.5).
- Upload protocol: a file is announced with its size and SHA-256, sent in 4 MiB chunks, resumed from the server's received offset after a drop or reload, and completed by checking the SHA-256. Files already finished are never sent again (D-CD3, NFR11, AC2.10.1, AC2.10.4).
- "When are you checking?" (Still in hospital, At discharge, Already paid) is asked at the top of the upload screen, the first file cannot be added until it is answered, and it can be changed later (US2.11).
- A protected PDF's password is used once, never stored, logged or put in an error report (FR4.9, AC2.8.2).
- Every original is deleted once its content has been read, also when reading fails, and in any case at session end. Every derived page image, page part, decrypted copy, partial upload and chunk goes with it, and a refused or skipped file leaves no copy anywhere (FR2.3, AC7.5.1 to AC7.5.8).
- case-processing tells this unit to release each file after the read step, whatever its outcome (C8 `releaseOriginal`; components.md). Once a session's deletion has started, every write is refused with `SESSION_INVALID` (change note CN-6).
- Closed beta only: a file from a session with beta consent is handed to test-set-quality through `BetaHandoverSink` before deletion; a failed hand-over still deletes the original and raises an alert. The beta setting is off at launch, with a test that no upload path keeps an original after launch (FR2.11, ADR-014, D-CD10, R-03, AC9.5.3).
- Bill-analysis reads each page with the document type this unit gives it, detects duplicate pages in the bill model, and runs the document checks DOC-01 (summary bill) and DOC-02 (missing pages and page totals) (bill-analysis functional design, BR1.6, BR3.3, BR14.2, BR14.3).

## Q1. How a file's document type is first worked out

Every file needs a document type (for example final bill, interim bill, pharmacy bill, discharge summary, payment receipt) before it is read, because the bill reader is told the type (C3 `readPage` takes `documentType`), and the family must be able to correct it (FR4.5, AC2.4.1, AC2.4.2). A photo has no text we can look at before reading, and a photo that is not a hospital document (for example a street) must be flagged with "remove or keep" (AC2.4.3).

A. (Recommended) Two steps, with no extra outside service. At upload, a suggested type comes from the file itself: the words printed on a digital PDF (titles such as "Final Bill", "Interim Bill", "Discharge Summary", "Receipt", "Estimate") and the file name. A photo or scan with no such text starts as "Hospital bill (type not yet known)". After the file's first page is read, the type is refined from the title printed on that page, which case-processing passes back with the page quality. A legible page with no header, no lines, no totals and no discharge-summary details is flagged "This doesn't look like a hospital document". The family sees the type next to each file and can change it at any time. Reason: costs nothing extra, digital PDFs are typed at once, and photos are typed from what is printed on them.
B. The family picks the type for each file from a short list as they add it, with the suggestion from the PDF's words pre-selected when there is one. "Not a hospital document" is still flagged after reading. Reason: always right for photos, but one extra choice per file on a phone, and FR4.5 asks the system to classify.
C. The bill-reading service returns a document type with every page it reads. Reason: probably the most accurate on photos, but it changes the reader contract (C3) and the already built bill-analysis unit, and depends on the reader not yet chosen (OQ8).
X. Other (please specify)

[Answer]: A

## Q2. What a type change or a removal does after a file has been read

Bill-analysis keeps the type a file had when it was read (its `ExtractionResult`), and the original is deleted straight after reading, so the file can never be read again. Yet a corrected type must be used by every later check (AC2.4.2), and a file the family removes, or a "not a hospital document" the family removes, must stop counting.

A. (Recommended) This unit keeps each file's current type and whether the family removed it. When case-processing rebuilds the bill model, it passes that list to bill-analysis, which uses it instead of the type recorded at reading; a removed file gives no bill content. No re-reading is needed, so the original is still deleted right after reading. This needs one additive change to bill-analysis's `buildBillModel` input, recorded as a change note and built in a document-intake Bolt. Reason: the correction always takes effect, and no original is kept longer.
B. Keep each original until the family has confirmed the case details, so a type change can re-read the file. Reason: the reading matches the type exactly, but originals stay much longer than "once its content is extracted" (FR2.3) allows.
C. A type cannot change after reading; the family removes the file and uploads it again with the right type. Reason: no change to bill-analysis, but it breaks AC2.4.2 and pays for a second reading.
X. Other (please specify)

[Answer]: A

## Q3. Where a PDF is split into pages, counted and unlocked

The 60-page limit is counted on the server after upload (AC2.3.5), the bill reader takes one page at a time (C3), and a protected PDF must be opened with the password the family types (FR4.9). A PDF from a family is untrusted input. An isolated renderer was already built for the test set (`renderer/`: a separate locked-down process with no network).

A. (Recommended) Inside that isolated renderer. It checks that the file really is a PDF, unlocks it with the password when needed, counts its pages and cuts it into one-page PDF parts, so a digital PDF keeps its printed text for the reader. A photo or screenshot is one page as it is. The page parts are derived copies and are deleted with the original. Reason: untrusted PDFs are never opened where session data lives, and digital PDFs keep their text, which matters for the 95% reading target on digital PDFs (NFR4).
B. Inside the isolated renderer, as in A, but every page is turned into an image, PDFs included. Reason: one page format for the reader, but a digital PDF loses its text layer and may read less accurately.
C. In the app's own server process with a PDF library. Reason: simplest, but untrusted PDFs are opened in the process that holds every session's data.
X. Other (please specify)

[Answer]: A

## Q4. How several photos become one document, and in what order

Several files can make up one document (AC2.1.2), for example eight photos of one long bill. Bill-analysis joins files that share a bill number, or that this unit ordered as one document (bill-analysis BR3.3). Pages that arrive out of order must be put in order and the order used shown (AC2.5.4).

A. (Recommended) Photos taken in one camera run ("Take the next page", AC2.2.2), or several photos chosen together in one file-picker choice, become one document in the order taken or chosen. Each PDF is its own document. Once pages are read, their printed "Page 3 of 7" markers put the pages of a document in order, and the screen shows the order used. Bill-analysis still joins documents that share a bill number. Reason: matches how families photograph a long bill, with no sorting screen to learn.
B. Every file is its own document; only a shared bill number joins them. Reason: no grouping at all, but photos of later pages that do not repeat the bill number stay apart.
C. The family groups photos into documents themselves, by dragging them together on the upload screen. Reason: exact, but harder on a phone and for screen-reader users.
X. Other (please specify)

[Answer]: A

## Q5. Where the page prompts come from

The checklist answers page prompts for the upload screen: missing page, duplicate page, out of order, unreadable, not a hospital document and summary bill (C1 `Checklist.pagePrompts`). Some of these this unit can see itself (an identical file chosen twice), some come from reading (legibility, "Page 3 of 7"), and some only exist once bill-analysis has built the bill model (a near-duplicate page, a summary bill).

A. (Recommended) This unit is the one place that holds page prompts. It raises its own (an identical file chosen twice is recognised when announced, told "already uploaded", not stored again and not counted against the limits); case-processing passes the reading results (legibility, "Page n of m") after the read step, and the bill model's duplicate-page and summary-bill results after the bill-model step, through one additive C8 operation. Reason: the upload screen reads one answer, and the prompts cannot disagree with each other.
B. This unit holds the upload and reading prompts; the screen reads duplicate pages and the summary-bill prompt from bill-analysis directly. Reason: no new operation, but the screen joins two sources, and the checklist would not always show every prompt.
X. Other (please specify)

[Answer]: A

## Q6. How many wrong passwords before a protected PDF can be skipped

After the maximum number of wrong passwords, the family is offered to skip that file, and other files stay (AC2.8.3; the number is set here). Skipping deletes the file and any decrypted copy (AC2.8.4).

A. (Recommended) 5 wrong attempts per file, counted for the session; after the fifth, the password box is replaced by "Skip this file". Reason: enough for typos (hospital and lab PDFs often use a date of birth or phone number as the password), and it stops endless guessing.
B. 3 wrong attempts. Reason: stricter, but a family member copying a password from a message may hit it quickly.
C. 10 wrong attempts. Reason: most forgiving, with no real security gain over A.
X. Other (please specify)

[Answer]: A

## Q7. What the document checklist asks for at each stage

The checklist marks each expected document present, missing or optional, and follows the "When are you checking?" answer: during the stay only the current interim bill is checked; at discharge it asks for the earlier interim bills so the carry-forward check (DUP-07) has both (FR4.10, AC2.9.1 to AC2.9.3).

A. (Recommended) A fixed table per stage, held in this unit:
   - Still in hospital: missing until uploaded, the current interim bill; optional, pharmacy bills, the estimate or package letter, and deposit receipts.
   - At discharge: missing until uploaded, the final bill and the discharge summary; optional (shown as "if you received any"), earlier interim bills, pharmacy bills, implant invoices or stickers, the estimate or package letter, and payment receipts.
   - Already paid: as at discharge, with payment receipts missing until uploaded.
   - In every stage, once a summary-only bill is found, the itemised bill is added as missing (DOC-01).
   Documents that depend on what the bill contains (an implant invoice when an implant is billed, the pharmacy breakup when drug lines lack details) are asked for by name by the document checks in the report (DOC-05, DOC-06). Reason: simple, predictable, and the report already names the specific missing proof.
B. As A, but the checklist also turns optional items into missing ones from the bill model's contents (for example an implant line makes the implant invoice missing), passed back by case-processing. Reason: more precise checklist, but more moving parts, and it repeats what the document checks already say.
X. Other (please specify)

[Answer]: A

## Q8. The back-stop for originals left behind

Originals are deleted after reading and at session end. If the app or worker stops halfway (a crash, a deploy), an original or a partial upload could be left behind with no session to end it (AC7.5.5).

A. (Recommended) A clean-up job on the worker, every 5 minutes, deletes every stored original, page part and partial upload whose session has ended or is unknown. It asks session-privacy whether a session is still live through a small interface declared in the contracts unit, so this unit does not depend on session-privacy directly. As a last guard, anything older than 24 hours is deleted whatever the answer, with an alert. Reason: nothing outlives its session for more than a few minutes, even after a crash.
B. A time-only clean-up: delete anything untouched for 2 hours. Reason: no new interface, but an original can outlive its session by up to 2 hours, and a slow family's upload could be deleted mid-session.
C. No clean-up job; rely on deletion after reading and at session end. Reason: simplest, but a crash between upload and session end leaves originals behind.
X. Other (please specify)

[Answer]: A

## Q9. Which file formats are accepted

FR4.2 accepts digital and scanned PDFs, phone photos and screenshots; anything else is refused with a message naming the accepted formats (AC2.1.4). iPhones save photos as HEIC by default, though most browsers convert them to JPEG when uploading.

A. (Recommended) PDF, JPEG, PNG, WebP and HEIC/HEIF, recognised from the file's own first bytes, never from its name or the type the browser claims. HEIC/HEIF is converted to an image the reader accepts inside the isolated renderer. Anything else (for example .docx or a ZIP) is refused at once with "Save it as a PDF or a photo and try again". Reason: covers every phone, and checking the bytes stops a renamed file getting in.
B. PDF, JPEG and PNG only; HEIC and WebP are refused with the same message. Reason: no conversion step, but some iPhone and screenshot uploads are refused.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

- Q1 A: a file's type is suggested at upload from a digital PDF's printed words and the file name; a photo or scan starts as "Hospital bill (type not yet known)" and is refined from the title printed on its first page once read. A legible page with no header, lines, totals or discharge-summary details is flagged "This doesn't look like a hospital document". The family can change the type at any time.
- Q2 A: document-intake keeps each file's current type and whether it was removed; case-processing passes that list to bill-analysis when it rebuilds the bill model, and bill-analysis uses it instead of the type recorded at reading. No re-reading; the original is still deleted right after reading. One additive change to bill-analysis's `buildBillModel` input, under a change note, built in a document-intake Bolt.
- Q3 A: PDFs are checked, unlocked, counted and cut into one-page PDF parts inside the isolated renderer (no network, separate process); photos and screenshots are one page each; page parts are deleted with the original.
- Q4 A: photos from one camera run, or chosen together in one picker choice, form one document in that order; each PDF is its own document; printed "Page n of m" markers then fix the order, which is shown; shared bill numbers still join documents in bill-analysis.
- Q5 A: document-intake is the one holder of page prompts. An identical file chosen twice is caught at announce ("already uploaded", not stored, not counted). case-processing passes reading results (legibility, "Page n of m", printed title) after the read step, and the bill model's duplicate-page and summary-bill results after the bill-model step, through one additive C8 operation.
- Q6 A: 5 wrong password attempts per file per session, then "Skip this file"; skipping deletes the file and any decrypted copy.
- Q7 A: a fixed checklist table per bill stage held in document-intake (as written in Q7); bill-specific proof is asked for by the document checks in the report.
- Q8 A: a worker clean-up job every 5 minutes deletes originals, page parts and partial uploads whose session has ended or is unknown, asking session-privacy through a small interface declared in the contracts unit; anything older than 24 hours is deleted regardless, with an alert.
- Q9 A: PDF, JPEG, PNG, WebP and HEIC/HEIF accepted, recognised from the file's first bytes; HEIC/HEIF converted inside the isolated renderer; anything else refused with "Save it as a PDF or a photo and try again".

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
