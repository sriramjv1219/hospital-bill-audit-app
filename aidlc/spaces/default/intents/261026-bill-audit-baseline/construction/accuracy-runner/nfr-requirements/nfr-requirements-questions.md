# NFR Requirements Questions — accuracy-runner (U12)

accuracy-runner is the offline command-line tool that measures how well bills are read and how often each check's findings are right, on the Labelled Test Set. It writes one strict result file of bill IDs and scores, which is carried to the internal tools and imported by test-set-quality (`inception/units-generation/unit-of-work.md`, U12; contract C5). It is tagged a packaging unit, so this stage writes security requirements and tech-stack decisions only.

Most targets are already set upstream. Only the gaps below are asked.

## Already settled (not asked again)

- Accuracy targets: lines read correctly at least 95% of the time on digital PDFs and 90% on good-quality photos; "Likely error" findings correct at least 90% of the time and "Worth asking" at least 75% (NFR4). Reading is measured on at least 100 PDF bills and 100 photographed bills (D-US11). A check may go live only after it has been measured on at least 10 bills where its error is present and 30 where it is not, and meets its precision target (FR16.12).
- The runner runs on a machine outside the AI coding assistant's reach, and only bill IDs and scores leave that machine (D-UG6). The result file is one strict JSON file; the import refuses any field the schema does not list or an unknown `schemaVersion` (D-CD7, contract C5, `contracts/server/schemas/shapes.ts`).
- Accuracy runs happen before a check goes live and on every change to the reader, its model files, its settings, prompts or check logic, not on every merge (`team.md`, NFR16, bill-analysis NFR16.1).
- Real bills never sit in git or in any folder the assistant can open. Accuracy runs use only reading services that passed the data-processor check, and no real bill is read before the founder's data-residency decision (FR16.13, NFR9, `team.md`, bill-analysis security-design section 1).
- The reader is the free self-hosted reader chosen by the reader trial, in its own process with no network, with program and model files pinned by checksum (bill-analysis TS-1, TS-2, TS-8). The runner reads pages through bill-analysis's adapter and runs checks with `runChecksOnLabelled`, which needs no session (contract C10).
- The rule snapshot comes from the snapshot file exported by rules-access, which needs ops with a fresh second factor and is checked by schema version and checksum (rules-access NFR7.5, NFR7.12; contract C13).
- Code tests use synthetic bills only (`team.md`, NFR20).

Applied directly as design decisions (one sensible resolution each, listed in the artifacts):
- "A line read correctly" means every cell of the labelled line is read exactly, as the reader trial already measures it (`scripts/lib/reader-accuracy.ts`). The photo figure covers good-quality photos only; poor photos are still read and counted in the coverage breakdown by capture quality.
- The runner's input is a local test-set folder: one subfolder per bill with its pages and its label file (the answer key for reading, and the confirmed bill in the LabelledBill shape for checks), plus a manifest listing the bills in the current set. In this build the folder is made by the synthetic bill generator; test-set-quality (U10) will produce the same format for real bills. A bill not in the manifest is never run, so a withdrawn bill drops out of the next run (FR16.9).
- The runner records its own code version (the git commit) in the run, and refuses to run on real bills from a checkout with uncommitted changes, so a result always matches released code.
- The runner never prints or logs bill content: its output to the screen is counts, figures and IDs only. `serviceApproved` in the result file is taken from bill-analysis's approved-reader list, never typed by hand.
- A full run of 500 bills (about 7,500 pages) should finish overnight, within 8 hours on the builder's machine. [assumption: checked on the first full synthetic run]

## Q1. Where the offline runner runs

The team rule says real bills must never be in any folder the AI coding assistant can open (`team.md`, FR16.13). The assistant runs as the builder's own computer account, so any folder that account can read is within its reach. The runner and the test-set folder therefore need a home the assistant cannot read.

A. (Recommended) A separate standard user account on the builder's Mac, used only for accuracy runs. The test-set folder belongs to that account and no other account can read it; the disk is already encrypted (FileVault). The AI assistant is never installed or started in that account. The runner's code is a separate clone of the repository at a release tag. Reason: free, needs no second machine, and the operating system's own file permissions keep the assistant's account out.
B. A separate physical machine (an old laptop, for example) that holds the test set and runs the runner, with no AI assistant installed. Reason: the strongest separation, but it needs a second machine to keep updated and safe.
C. An encrypted disk image in the builder's own account, opened only during a run. Reason: simple, but while the image is open the assistant's account can read it, so it does not meet the team rule.
X. Other (please specify)

[Answer]: X. Other: "I cant do a seperate user account in this mac because of some reasons... Can you do a folder in this computer only just above the code repo?"

## Q1a. Follow-up: a folder just above the code repository

A separate account is not possible on this Mac (answer to Q1). A folder just above the repository (`02.medical-bill-audit-tol/accuracy-test-set/`) is in your own account, so the AI coding assistant can open it like any other folder you can. That is fine for synthetic bills, but for real bills it breaks the team rule that real bills are never in any folder the assistant can open (`team.md`, FR16.13). Real-bill runs already wait for your data-residency decision and for test-set-quality (U10), so this only has to be settled before the first real bill.

A. (Recommended) Use the folder above the repository for synthetic bills now. The runner refuses any bill whose manifest marks it as real until a home outside the assistant's reach is recorded in the runner's settings; that home (a separate machine, or another option) is chosen before the first real bill. Reason: Bolt 14 needs only synthetic bills, and the team rule stays intact.
B. Use the same folder for real bills too, and change the team rule to allow it, protected by the assistant's own block-list settings and by never running an assistant session while that folder holds real bills. Reason: no second place to set up, but the assistant could still read the folder through commands, so real bills would be within its reach.
X. Other (please specify)

[Answer]: A

## Q2. How a check's finding counts as correct

Precision ("Likely error" at least 90% correct, "Worth asking" at least 75%) and the missed-issue rate depend on how a finding is matched to the labels. A finding can be matched by bill only (the check fired on a bill whose labels say that issue is present) or by line (it must also point to the labelled lines).

A. (Recommended) Match by line for checks that point to bill lines: a finding is correct only if it names at least one of the lines labelled with that issue on that bill. Match by bill for checks about the bill as a whole (for example a missing document or a total that does not add up). A labelled issue that no correct finding covers counts as missed. Reason: a check that fires on the right bill but the wrong line would send a family to ask about the wrong charge, so it should not count as right.
B. Match by bill for every check. Reason: simpler to label and to score, but it can count a finding as right when it points at the wrong line.
C. Match by line and amount for every check: the finding must name the labelled lines and the labelled amount at issue (within ₹1.00). Reason: the strictest measure, but labellers must record an amount for every issue, including whole-bill issues where no single amount applies.
X. Other (please specify)

[Answer]: A

## Q3. A detailed report kept on the offline machine

The result file holds only IDs and scores. To improve reading and checks, the builder also needs to see which lines were misread and which findings were wrong. That detail contains bill content, so it can never leave the offline machine.

A. (Recommended) The runner also writes a detailed report into the run's folder on the offline machine: misread lines (expected text against read text), wrong and missed findings, per bill. It stays there with the test set, is never copied off the machine, and is deleted with the bill when a contributor withdraws it. Reason: without it, a low score says only that something is wrong, not what to fix.
B. Write the detailed report for synthetic bills only; for real bills write only the result file. Reason: no extra copy of real-bill content, but real-bill problems can only be studied by hand.
C. No detailed report at all. Reason: the least data kept, but the figures cannot be investigated.
X. Other (please specify)

[Answer]: A

## Q4. Proof that a result file was not changed after the run

The result file decides whether a check may go live (FR16.12). It is carried by hand from the offline machine to the internal tools. The import already refuses any unknown field or version, but an edited score inside a valid file would pass.

A. (Recommended) When a run ends, the runner prints the file's SHA-256 fingerprint and keeps it in a run log on the offline machine. The import records the fingerprint of the file it received, and promotion to live shows it, so the two can be compared at any time. Reason: free, needs no change to the agreed file format, and with only two trusted people a signature key would be held by the same people anyway.
B. The runner signs the file with a key kept on the offline machine, and the import checks the signature against a public key in the app's settings. Reason: stronger proof of origin, but it adds a field to the agreed file format (a contract change note) and a key to look after.
C. Rely on the strict format check alone. Reason: nothing extra to build, but an edited score could not be detected later.
X. Other (please specify)

[Answer]: A

## Q5. Network access during a run

The bill reader already runs in its own process with no network (bill-analysis NFR7.5). The runner itself needs no network either: the bills, the labels and the rule snapshot are all local files.

A. (Recommended) The whole run happens in a container with networking switched off. The test-set folder and the snapshot file are mounted read-only, and only the run's output folder can be written. Docker is already used for the reader. Reason: free, and it makes "only the result file leaves this machine" something the setup enforces, not just a promise.
B. Run the runner as a plain program in the accuracy account, relying on the reader's own isolation. Reason: simpler to start, but nothing stops the runner's code, or a library it uses, from sending data out.
C. Disconnect the machine from the network by hand before each run. Reason: no setup, but it depends on remembering every time and does not limit which folders the runner can write.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

Answers to be used for the accuracy-runner NFR requirements:
- Q1 and Q1a, where it runs: a separate account is not possible on this Mac, so the runner and its test-set folder sit just above the code repository (`02.medical-bill-audit-tol/accuracy-test-set/`), for synthetic bills only. The runner refuses any bill marked as real until a home outside the AI assistant's reach is chosen and recorded in its settings, before the first real bill (Q1 Other, Q1a A).
- Q2, how a finding counts as correct: by line for checks that point to bill lines (it must name at least one labelled line for that issue), by bill for whole-bill checks; a labelled issue no correct finding covers counts as missed (A).
- Q3, detail report: every run also writes a detailed report (misread lines, wrong and missed findings per bill) into the run's folder; it never leaves that folder and is deleted with a bill when it is withdrawn (A).
- Q4, proof the result file was not changed: the runner prints the file's SHA-256 fingerprint and keeps it in a local run log; the import records the fingerprint it received and promotion shows it (A).
- Q5, network: the run happens in a container with networking off; the test-set folder and snapshot file are mounted read-only, and only the run's output folder can be written (A).

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
