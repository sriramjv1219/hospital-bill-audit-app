# Entities — rules-access (U9)

rules-access owns the rule library and internal access (`inception/units-generation/unit-of-work.md`, U9). The rule library holds data only: check states and thresholds, reference lists, the standard catalogue and the labelling settings, each change approved and published as a library version (ADR-006). Internal access holds staff accounts, staff sessions and the access log. This file is the logical model of that data. It is technology-agnostic: the store is chosen with hosting (OQ2).

The unit holds no session-keyed data and no bill content. Nothing here is deleted when a family's session ends.

## Sources

- Unit definition and boundaries: `inception/units-generation/unit-of-work.md`, U9. Stories and their order: `inception/units-generation/unit-of-work-story-map.md` (US8.4, US10.2, US8.1, US8.2), with the state side of US8.3, US8.5, US10.1 and US4.13, and their acceptance criteria in `inception/user-stories/stories.md`.
- Behaviour and entities of RuleLibrary and InternalAccess: `inception/domain-design/components.md`; ADR-006, ADR-010 and ADR-012 in `inception/domain-design/decisions.md`.
- Interface C13, the staff API C2, the sign-in contract C4, `RuleSnapshot` (C6), the money and date rules and the error codes: `inception/contract-design/contract-summary.md`.
- Requirements FR8.16, FR14.1 to FR14.6, FR15.1, FR15.2, NFR6, NFR7, NFR15: `inception/requirements-analysis/requirements.md`.
- What bill-analysis reads from a snapshot: `construction/bill-analysis/functional-design/functional-spec.md` section 16 and `units/bill-analysis/model/snapshotContent.ts`.
- Shared shapes and rules already built: the contracts unit's `construction/contracts/functional-design/entities.md` and `rules.md` (BR1 to BR10).
- Answers Q1 to Q8 in `functional-design-questions.md` in this folder, confirmed through the consolidated summary.

## Entity model (source of truth)

Logical types used below: `text`, `whole-number`, `decimal`, `fraction` (0 to 1), `boolean`, `paise` (whole paise, INR), `calendar-date`, `instant` (UTC), `list<T>`, `map<K, V>`, and the contracts unit's typed IDs. A `Result` is the contracts unit's success or failure shape.

```yaml
entities:
  # ======================================================================
  # Part 1: the rule library
  # ======================================================================
  - name: CheckDefinition
    description: "One revision of a check's setting: its state and thresholds. The check itself is code in bill-analysis; this is the data it reads. A check is named once in the contracts unit's check declarations (CheckDeclaration); a row exists for every declared check. A row never changes once approved; a new revision replaces it for later pins."
    kind: library-item
    identifier: "checkId + revision"
    attributes:
      - { name: checkId, type: CheckId, required: true, constraints: "must appear in the check declarations; a named key, not a secret" }
      - { name: revision, type: whole-number, required: true, min: 1, constraints: "1 for the first approved revision; each approved change to this check adds 1" }
      - { name: name, type: text, required: true, constraints: "the declared name, copied so the tools can show it" }
      - { name: family, type: text, required: true, constraints: "the declared family, for example calculation, duplicate, stay, drug-price" }
      - { name: state, type: text, required: true, allowed: [live, shadow, off] }
      - { name: thresholds, type: "map<text, whole-number | decimal | paise | text>", required: true, constraints: "only keys the check declares; each value inside its declared type, unit and range; empty when the check declares none" }
      - { name: promotionRecordId, type: PromotionId, required: false, constraints: "required when state is live; the promotion that allowed it; never set when state is shadow or off" }
      - { name: ended, type: boolean, required: true, default: false, constraints: "true on the revision that retires the check from its effectiveFrom day; a retired check is left out of snapshots from that day, and older labels still rebuild with it (BR4.3)" }
      - { name: source, type: text, required: true, max: 500 }
      - { name: effectiveFrom, type: calendar-date, required: true }
      - { name: version, type: whole-number, required: true, constraints: "the item revision shown to staff; equals revision" }
      - { name: owner, type: StaffId, required: true, constraints: "the builder or the founder (FR14.6)" }
      - { name: reviewDate, type: calendar-date, required: true }
      - { name: libraryVersion, type: whole-number, required: true, constraints: "the library version that published this revision" }
    relationships:
      - { to: PromotionRecord, cardinality: "0..1", direction: "outward", constraints: "owned by test-set-quality; referenced by ID only" }
      - { to: LibraryVersion, cardinality: "many-to-1", direction: "outward" }
      - { to: CheckDeclaration, cardinality: "1..1", direction: "outward", constraints: "by checkId; the declaration decides which thresholds are valid" }
    constraints:
      - "A check is never created as live, and never changed from not live to live except by promotion (BR4.1)."
      - "On a given day the revision with the latest effectiveFrom not after the day is the one in force; a tie goes to the higher revision number; if it is ended, the check is not in force (BR1.6)."

  - name: ReferenceItem
    description: "One revision of one value in a reference list: an NPPA ceiling price, a device cap, a GST rate on ceilings, an IRDAI List II to IV entry, a grievance timeline, an item profile restriction, a typical consumable quantity, an abbreviation, a keyword rule or an analysis setting. The snapshot groups items by list (BR5.4)."
    kind: library-item
    identifier: "list + key + revision"
    attributes:
      - { name: list, type: text, required: true, allowed: [nppa-ceiling, nppa-device-cap, gst-rate, irdai-list-ii, irdai-list-iii, irdai-list-iv, grievance-timeline, item-profile-restriction, typical-consumable-quantity, abbreviation, keyword-rule, analysis-setting], constraints: "the lists the snapshot publishes; a new list is a contract change note" }
      - { name: key, type: text, required: true, max: 64, constraints: "unique within the list; the key bill-analysis looks up, for example a catalogue entry ID or an abbreviation" }
      - { name: revision, type: whole-number, required: true, min: 1 }
      - { name: value, type: "map<text, text | whole-number | decimal | paise | list<text>>", required: true, constraints: "the shape the list requires (BR1.8); a price is whole paise; money is never a decimal" }
      - { name: unit, type: text, required: false, max: 32, constraints: "required for price lists, for example tablet, ml, vial" }
      - { name: source, type: text, required: true, max: 500 }
      - { name: effectiveFrom, type: calendar-date, required: true }
      - { name: ended, type: boolean, required: true, default: false, constraints: "true on the revision that ends the item from its effectiveFrom day (BR1.5)" }
      - { name: version, type: whole-number, required: true, constraints: "equals revision" }
      - { name: owner, type: StaffId, required: true, constraints: "the builder or the founder" }
      - { name: reviewDate, type: calendar-date, required: true }
      - { name: libraryVersion, type: whole-number, required: true }
    relationships:
      - { to: LibraryVersion, cardinality: "many-to-1", direction: "outward" }
    constraints:
      - "On a given day the revision with the latest effectiveFrom not after the day is the one in force (a tie goes to the higher revision number); if it is ended, the item is not (BR1.6)."
      - "An item is never deleted; it is ended with an ended revision (BR1.5). Its effective-to day is derived: the start of the next revision, or of the ended revision; it is shown in the tools and never stored."

  - name: CatalogueEntry
    description: "One revision of one entry in the standard catalogue of drugs, consumables, implants, fees, rooms, services and investigations. It is what bill-analysis reads as a CatalogueEntryAsRead."
    kind: library-item
    identifier: "catalogueEntryId + revision"
    attributes:
      - { name: catalogueEntryId, type: text, required: true, max: 64, constraints: "letters, digits, dot, underscore and hyphen; stable for the life of the entry" }
      - { name: revision, type: whole-number, required: true, min: 1 }
      - { name: kind, type: text, required: true, allowed: [drug, consumable, implant, fee, room, service, investigation, administrative, other] }
      - { name: standardName, type: text, required: true, max: 200 }
      - { name: category, type: text, required: true, constraints: "one of the 21 categories" }
      - { name: synonyms, type: "list<text>", required: true, constraints: "the known names and spellings (the aliases bill-analysis matches); at most 100" }
      - { name: hospitalCodes, type: "list<HospitalCode>", required: true, constraints: "item codes seen on bills, each with the hospital; at most 200" }
      - { name: genericName, type: text, required: false }
      - { name: strength, type: text, required: false }
      - { name: dosageForm, type: text, required: false }
      - { name: irdaiListRef, type: text, required: false, allowed: [I, II, III, IV], constraints: "an entry on List I is never used for mapping" }
      - { name: maxPerDay, type: whole-number, required: false, min: 1, max: 100 }
      - { name: deviceKind, type: text, required: false, constraints: "for implants" }
      - { name: capKey, type: text, required: false, constraints: "for implants; the key in the device caps list" }
      - { name: feeType, type: text, required: false }
      - { name: profileRestriction, type: "map<text, text>", required: false }
      - { name: source, type: text, required: true, max: 500 }
      - { name: effectiveFrom, type: calendar-date, required: true }
      - { name: ended, type: boolean, required: true, default: false, constraints: "true on the revision that ends the entry from its effectiveFrom day (BR1.5)" }
      - { name: version, type: whole-number, required: true, constraints: "equals revision" }
      - { name: owner, type: StaffId, required: true }
      - { name: reviewDate, type: calendar-date, required: true }
      - { name: libraryVersion, type: whole-number, required: true }
    relationships:
      - { to: LibraryVersion, cardinality: "many-to-1", direction: "outward" }
    constraints:
      - "On a given day the revision with the latest effectiveFrom not after the day is the one in force (a tie goes to the higher revision number); if it is ended, the entry is not (BR1.6)."
      - "The catalogue's provenance fields are the same five as every other item (BR1.1); the components catalogue lists only version, so source, dates, owner and review date are added here to meet FR14.2."

  - name: LabellingSettings
    description: "One revision of the labelling settings: which categories count as clinically sensitive for the Complex label, whether a medical-need finding is Complex, and the optional Complex value threshold. There is one settings item; it has revisions."
    kind: library-item
    identifier: "revision"
    attributes:
      - { name: revision, type: whole-number, required: true, min: 1 }
      - { name: complexCategories, type: "list<text>", required: true, constraints: "each one of the 21 categories; launch value is the ADR-010 list (ICU/HDU, OT & Procedure, Anaesthesia, Implants & Devices, Blood & Blood Products)" }
      - { name: medicalNecessityIsComplex, type: boolean, required: true, default: true, constraints: "a finding that questions medical need is Complex (ADR-010)" }
      - { name: complexValueThreshold, type: paise, required: false, constraints: "unset at launch; when set, it is at least 0" }
      - { name: source, type: text, required: true, max: 500 }
      - { name: effectiveFrom, type: calendar-date, required: true }
      - { name: version, type: whole-number, required: true }
      - { name: owner, type: StaffId, required: true }
      - { name: reviewDate, type: calendar-date, required: true }
      - { name: libraryVersion, type: whole-number, required: true }
    relationships:
      - { to: LibraryVersion, cardinality: "many-to-1", direction: "outward" }

  - name: RuleChange
    description: "One proposed change to the library, as a change set: any number of item edits, with why and the source. It is approved or refused as a whole, and an approved one publishes exactly one library version. The change log is the list of these records."
    kind: library-record
    identifier: changeId
    attributes:
      - { name: changeId, type: ChangeId, required: true, unique: true }
      - { name: edits, type: "list<ItemEdit>", required: true, constraints: "at least 1 and at most 50,000 (BR6.5); no two edits to the same target" }
      - { name: why, type: text, required: true, min: 1, max: 1000 }
      - { name: source, type: text, required: true, min: 1, max: 500, constraints: "where the new value comes from, for example a circular number; for a promotion, the promotion record" }
      - { name: proposedBy, type: StaffId, required: true, constraints: "always an active staff account; a declaration sync is made by the staff member who runs it or approves the change it rides in" }
      - { name: proposedAt, type: instant, required: true }
      - { name: status, type: text, required: true, allowed: [proposed, approved, withdrawn, stale] }
      - { name: approvedBy, type: StaffId, required: false, constraints: "present only when status is approved" }
      - { name: approvedAt, type: instant, required: false }
      - { name: selfApproved, type: boolean, required: true, default: false, constraints: "true when approvedBy equals proposedBy" }
      - { name: selfApprovalReason, type: text, required: false, max: 300, constraints: "required when selfApproved is true (BR3.3)" }
      - { name: kind, type: text, required: true, allowed: [edit, state-switch, promotion, import, declaration-sync], constraints: "how the change came about; for the log and the tools" }
      - { name: libraryVersion, type: whole-number, required: false, constraints: "the version this change published; present only when approved" }
      - { name: closedReason, type: text, required: false, allowed: [withdrawn, item-changed-since, invalid-since], constraints: "present when status is withdrawn or stale" }
    relationships:
      - { to: StaffAccount, cardinality: "many-to-1", direction: "outward", constraints: "proposedBy and approvedBy; owned by this unit's InternalAccess" }
      - { to: LibraryVersion, cardinality: "0..1", direction: "outward" }
    constraints:
      - "A change with any of who, what, why or source missing cannot be approved (BR2.2, BR3.4)."
      - "The record is never edited after it is approved, withdrawn or stale (BR2.7)."

  - name: ItemEdit
    description: "One edit inside a change set: add a new item, replace an item's value with a new revision, or end an item. It carries the revision it was written against, so an approval can tell if the item moved on."
    kind: value-object
    identifier: none
    attributes:
      - { name: targetType, type: text, required: true, allowed: [check, reference-item, catalogue-entry, labelling-settings] }
      - { name: targetKey, type: text, required: true, constraints: "the checkId, the list and key, the catalogueEntryId, or the word settings" }
      - { name: operation, type: text, required: true, allowed: [add, replace, end], constraints: "add only when the item has no revision; replace also revives an ended item" }
      - { name: beforeRevision, type: whole-number, required: false, constraints: "required for replace and end; absent for add; the highest revision number of the item that the editor saw (an ended revision counts)" }
      - { name: after, type: map, required: false, constraints: "the new item value with its provenance fields, including its own effectiveFrom day; required for add and replace; absent for end. A replace may start on the same day as the revision it corrects (a correction) or on a later day (a scheduled value)" }
      - { name: endOn, type: calendar-date, required: false, constraints: "required for end; becomes the effectiveFrom of the ended revision" }

  - name: LibraryVersion
    description: "One published, immutable state of the library. Exactly one per approved change. The number grows by one each time. A snapshot is built from a version as of a day."
    kind: library-record
    identifier: libraryVersionNumber
    attributes:
      - { name: number, type: whole-number, required: true, unique: true, min: 1, constraints: "1 for the first approved change; always the previous number plus one; the same number never means two things" }
      - { name: publishedAt, type: instant, required: true }
      - { name: changeId, type: ChangeId, required: true, unique: true, constraints: "the one change that published it (the components catalogue lists a changeIds list; Q1 A makes it one)" }
    relationships:
      - { to: RuleChange, cardinality: "1-to-1", direction: "outward" }

  - name: CheckDeclaration
    description: "A check declared in the contracts unit: its ID, family, name and each threshold it reads, with type, unit, allowed range and starting value. Read by bill-analysis, and by rules-access only to validate edits and to add or retire stored rows (BR4.2, BR4.3); written only by a change to the contracts unit, in the same commit as the check's code. Snapshot building never reads it."
    kind: declared-shape
    identifier: checkId
    attributes:
      - { name: checkId, type: CheckId, required: true, unique: true }
      - { name: family, type: text, required: true }
      - { name: name, type: text, required: true, max: 200 }
      - { name: thresholds, type: "list<ThresholdDeclaration>", required: true }
  - name: AnalysisSettingDeclaration
    description: "A setting bill-analysis reads from the reference lists (an analysis setting), with its type, unit, allowed range and starting value. Declared in the contracts unit with the check declarations, so rules-access can validate a value without importing bill-analysis."
    kind: declared-shape
    identifier: key
    attributes:
      - { name: key, type: text, required: true, unique: true, max: 64 }
      - { name: type, type: text, required: true, allowed: [whole-number, decimal, paise, text] }
      - { name: unit, type: text, required: false, max: 32 }
      - { name: min, type: decimal, required: false }
      - { name: max, type: decimal, required: false }
      - { name: startingValue, type: "whole-number | decimal | paise | text", required: true }
  - name: SharedVocabulary
    description: "The fixed lists both units must agree on: the 21 categories, the device kinds, the fee types, the catalogue entry kinds, and the reference list names. They move to the contracts unit (bill-analysis imports them from there), so rules-access validates against the same lists the reader uses."
    kind: declared-shape
    identifier: none
    attributes:
      - { name: categories, type: "list<text>", required: true, constraints: "exactly the 21 categories" }
      - { name: deviceKinds, type: "list<text>", required: true }
      - { name: feeTypes, type: "list<text>", required: true }
      - { name: catalogueKinds, type: "list<text>", required: true }
      - { name: snapshotContentShapes, type: text, required: true, constraints: "the schemas of the published catalogue and reference lists (CatalogueContent, ReferenceItems), declared once in contracts and parsed by both units" }
  - name: ThresholdDeclaration
    description: "One threshold a check reads, with the values that make sense for it."
    kind: value-object
    identifier: none
    attributes:
      - { name: key, type: text, required: true, max: 64 }
      - { name: type, type: text, required: true, allowed: [whole-number, decimal, paise, text] }
      - { name: unit, type: text, required: false, max: 32 }
      - { name: min, type: decimal, required: false }
      - { name: max, type: decimal, required: false }
      - { name: startingValue, type: "whole-number | decimal | paise | text", required: true, constraints: "the value of the shadow row the library adds when it first sees the check" }

  - name: HospitalCode
    description: "An item code seen on a bill at one hospital, for matching (as in bill-analysis CatalogueEntryAsRead)."
    kind: value-object
    identifier: none
    attributes:
      - { name: hospital, type: text, required: true, max: 200 }
      - { name: code, type: text, required: true, max: 64 }

  - name: ImportFile
    description: "A data file imported through the internal tools. It is turned into one change set; it is not kept after that, only the change set is."
    kind: file-shape
    identifier: none
    attributes:
      - { name: schemaVersion, type: whole-number, required: true, constraints: "must equal a version the importer knows" }
      - { name: defaults, type: ImportDefaults, required: false }
      - { name: targetType, type: text, required: true, allowed: [reference-item, catalogue-entry] }
      - { name: items, type: "list<map>", required: true, constraints: "each item carries the five provenance fields unless a default supplies source or owner; at most 50,000" }
  - name: ImportDefaults
    description: "Values a file sets once for every item that lacks its own: the list-level source and owner (Q2 A)."
    kind: value-object
    identifier: none
    attributes:
      - { name: source, type: text, required: false, max: 500 }
      - { name: owner, type: StaffId, required: false }

  - name: SnapshotFile
    description: "The rule snapshot exported for the offline accuracy runner. It carries its own schema version and a checksum, so a damaged or unknown file is refused."
    kind: file-shape
    identifier: none
    attributes:
      - { name: schemaVersion, type: whole-number, required: true }
      - { name: checksum, type: text, required: true, constraints: "SHA-256 over the snapshot body" }
      - { name: snapshot, type: RuleSnapshot, required: true, constraints: "the contracts unit's RuleSnapshot; label as in BR5.2" }

  # ======================================================================
  # Part 2: internal access
  # ======================================================================
  - name: StaffAccount
    description: "One staff member who may use the internal tools: the builder or the founder. Created only as in BR9; deactivated, never deleted."
    kind: library-record
    identifier: staffId
    attributes:
      - { name: staffId, type: StaffId, required: true, unique: true }
      - { name: displayName, type: text, required: true, max: 100 }
      - { name: roles, type: "list<text>", required: true, allowed: [ops, domain-admin, support], constraints: "at least one while the account is active" }
      - { name: signInMethodRef, type: text, required: true, unique: true, max: 200, constraints: "the identity provider's stable subject for this person, as returned in the verified identity (C4); never a password, never a secret" }
      - { name: active, type: boolean, required: true, default: true }
      - { name: createdAt, type: instant, required: true }
      - { name: createdBy, type: StaffId, required: false, constraints: "absent for the first ops account made by the set-up command" }
      - { name: deactivatedAt, type: instant, required: false }
    relationships:
      - { to: AccessLogEntry, cardinality: "1-to-many", direction: "inward", constraints: "entries stay after the account is deactivated" }
    constraints:
      - "At least one active account holds the ops role at all times (BR9.7)."

  - name: StaffSession
    description: "A signed-in staff session behind the hbc_staff cookie. Its length, idle limit and re-sign-in rules, and the second factor, are set in NFR Requirements; this design only needs a session to be valid or not."
    kind: library-record
    identifier: staffSessionId
    attributes:
      - { name: staffSessionId, type: StaffSessionId, required: true, unique: true, constraints: "a non-secret record ID, safe to show in the access log; not the cookie value" }
      - { name: tokenHash, type: text, required: true, unique: true, constraints: "SHA-256 of the cookie token, a random value of at least 128 bits; the token itself is never stored, logged or put in a URL (BR12.3)" }
      - { name: staffId, type: StaffId, required: true }
      - { name: startedAt, type: instant, required: true }
      - { name: expiresAt, type: instant, required: true }
      - { name: endedAt, type: instant, required: false }
    relationships:
      - { to: StaffAccount, cardinality: "many-to-1", direction: "outward" }

  - name: AccessLogEntry
    description: "One line of the access log: who did what to which record, and when. It holds IDs and words from fixed lists, never bill content, a name or an amount. Append-only."
    kind: library-record
    identifier: accessLogId
    attributes:
      - { name: accessLogId, type: AccessLogId, required: true, unique: true }
      - { name: staffId, type: StaffId, required: false, constraints: "absent only for a failed sign-in that matched no account, and for the set-up command's own entries (BR9.3, BR9.9)" }
      - { name: at, type: instant, required: true }
      - { name: action, type: text, required: true, allowed: [read, write, list, export, sign-in, sign-in-refused, sign-out, account-added, roles-changed, account-deactivated, account-activated, subject-replaced, role-denied], constraints: "a fixed list" }
      - { name: targetType, type: text, required: true, allowed: [test-bill, label, reconciliation, answer-key, accuracy-run, withdrawal, staff-account, staff-session, rule-snapshot, access-log, other], constraints: "a fixed list" }
      - { name: targetId, type: text, required: false, max: 80, constraints: "by action: an ID of the contracts unit's shapes (testBillId, staffId, staffSessionId, accuracyRunId and the like) for test-set and account actions; a snapshot label (number, dot, day) for export; absent for a refused sign-in and for reads of the log; never content" }
      - { name: outcome, type: text, required: true, allowed: [allowed, denied] }
    relationships:
      - { to: StaffAccount, cardinality: "many-to-1", direction: "outward" }
    constraints:
      - "An entry is never edited or deleted by the tools (BR11.4)."
      - "An action that must be logged is refused when its entry cannot be written (BR11.2)."

  # ======================================================================
  # Part 3: what the unit publishes
  # ======================================================================
  - name: PublishedSnapshot
    description: "The RuleSnapshot built for a pin: checks with state and thresholds, the reference lists, the catalogue and the labelling settings, as of one day of one library version. It is built, used and rebuilt, not stored; the label rebuilds the same content."
    kind: derived-shape
    identifier: "ruleLibraryVersion label"
    attributes:
      - { name: schemaVersion, type: whole-number, required: true, constraints: "1; set by rules-access; also set to 1 inside catalogue and referenceItems as the shared shapes require" }
      - { name: ruleLibraryVersion, type: text, required: true, constraints: "number, a dot, then the as-of day, for example 14.2026-04-01 (the version label shape does not allow an at sign)" }
      - { name: referenceDataVersions, type: "map<text, text>", required: true, constraints: "keyed by snapshot list name (nppa-ceiling, nppa-device-cap, gst-rate, irdai-lists, grievance-timeline, item-profile-restriction, typical-consumable-quantity, abbreviation, keyword-rule, analysis-setting, catalogue); the three IRDAI lists share the key irdai-lists; the value is the library version number at which that list last changed, up to the pinned version" }
      - { name: checks, type: "list<CheckSetting>", required: true, constraints: "every check in force on the day (an ended check is not); read from stored rows only" }
      - { name: referenceItems, type: map, required: true, constraints: "the lists in the shapes bill-analysis reads (ReferenceItems)" }
      - { name: catalogue, type: map, required: true, constraints: "the catalogue in the shape bill-analysis reads (CatalogueContent)" }
      - { name: labellingSettings, type: LabellingSettingsShape, required: true }
```

## Entity summary

The library has four kinds of item (check settings, reference items, catalogue entries and the one labelling-settings item) and two records about changes (the change set and the library version). Items are written once and never edited: a change adds a new revision or ends an item (a reference item or catalogue entry; a check is retired through the declarations and the labelling settings are only replaced). Internal access has the staff account, the staff session and the access log. Three shapes are published or read rather than stored: the check declarations (from the contracts unit), the import file, and the rule snapshot with its file form.

Additions to the entities in `components.md`, with reasons:

- Every item has a stable key and a revision, so history can be kept and an old version rebuilt (BR5.1).
- `CheckDefinition` gains `ended`, and `CatalogueEntry` gains the five provenance fields; the catalogue listed only `version` and FR14.2 needs all five.
- `RuleChange` becomes a change set (`edits` list, `kind`, `status`, `selfApprovalReason`); `LibraryVersion` holds one `changeId`.
- `StaffSession` and the access-log `outcome` field are new.

## Assumptions & Open Questions

- The store technology and how large lists (catalogue, price lists) are held for fast snapshot building are chosen with hosting and NFR Design (OQ2).
- How long access-log entries are kept is decided with NFR Requirements; this model keeps them and never deletes them.
- The staff session's length, idle limit and the second factor are set in NFR Requirements (D-US4).
- The limit of 50,000 edits per change set and the import file size are starting values for NFR Design to confirm against the chosen store.
- Staff and account data hold the names and identity subjects of two people only; no family data is held in this unit.

## Stored to published mapping (field by field, including abbreviations, keyword rules and grievance timelines)

The published catalogue and reference lists are parsed by the shared shapes in the contracts unit (`CatalogueContent`, `ReferenceItems`), which both units use. Stored names map to published names as follows.

| Stored (CatalogueEntry) | Published (CatalogueEntryAsRead) |
|---|---|
| catalogueEntryId | entryId |
| standardName | name |
| synonyms | aliases |
| hospitalCodes | hospitalCodes |
| category, kind | category, kind |
| irdaiListRef | irdaiList |
| maxPerDay | maxPerDay |
| genericName, strength, dosageForm | drug (the shared drug identity) |
| deviceKind, capKey | implant.deviceKind, implant.capKey |
| feeType | feeType |
| (ReferenceItem list abbreviation) | abbreviations (short form to expansion) |
| (ReferenceItem list keyword-rule) | keywordRules (category, keywords, sectionHeadings) |
| (ReferenceItem list grievance-timeline) | referenceItems.grievanceTimelines (step, days) |
| profileRestriction | profileRestriction |

Reference items are grouped by list: the lists nppa-ceiling, nppa-device-cap, gst-rate, item-profile-restriction and typical-consumable-quantity become the matching parts of `referenceItems`, the three IRDAI lists become `irdaiLists.II`, `III` and `IV`, the `analysis-setting` items become `analysisSettings`, and the grievance-timeline items become the new optional `grievanceTimelines` list. The `abbreviation` items become `catalogue.abbreviations` and the `keyword-rule` items become `catalogue.keywordRules`; they are not part of `referenceItems`. The published `categories` array is the shared vocabulary's 21 categories, not a stored item. Both `catalogue` and `referenceItems` carry `schemaVersion` 1.
