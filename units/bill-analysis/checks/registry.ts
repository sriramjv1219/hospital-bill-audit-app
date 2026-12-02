import "server-only";
import type { CheckCode } from "@/units/bill-analysis/checks/checkIds";
import type { CheckFn } from "@/units/bill-analysis/checks/check";
import {
  cal01,
  cal02,
  cal03,
  cal04,
  cal06,
  cal07,
} from "@/units/bill-analysis/checks/calc/calculation";
import {
  doc01,
  doc02,
  doc03,
  doc04,
  doc05,
  doc06,
  doc07,
  doc08,
} from "@/units/bill-analysis/checks/document/documentChecks";
import {
  dup01,
  dup03,
  dup04,
  dup05,
  dup06,
  dup07,
} from "@/units/bill-analysis/checks/dup/duplicates";
import { pkg01, pkg02, pkg03 } from "@/units/bill-analysis/checks/package/packages";
import { con04, imp02, rx01, rx02, rx03 } from "@/units/bill-analysis/checks/price/prices";
import { cln01, con03 } from "@/units/bill-analysis/checks/shadow/shadowChecks";
import { los01, los03, rm02 } from "@/units/bill-analysis/checks/stay/stay";

/** The code of every check (entities.md CheckDefinitionInCode; the 33 of Functional Design Q8 A). */
export const CHECKS: Readonly<Record<CheckCode, CheckFn>> = Object.freeze({
  "CAL-01": cal01,
  "CAL-02": cal02,
  "CAL-03": cal03,
  "CAL-04": cal04,
  "CAL-06": cal06,
  "CAL-07": cal07,
  "DUP-01": dup01,
  "DUP-03": dup03,
  "DUP-04": dup04,
  "DUP-05": dup05,
  "DUP-06": dup06,
  "DUP-07": dup07,
  "LOS-01": los01,
  "LOS-03": los03,
  "RM-02": rm02,
  "RX-01": rx01,
  "RX-02": rx02,
  "RX-03": rx03,
  "CON-03": con03,
  "CON-04": con04,
  "IMP-02": imp02,
  "PKG-01": pkg01,
  "PKG-02": pkg02,
  "PKG-03": pkg03,
  "DOC-01": doc01,
  "DOC-02": doc02,
  "DOC-03": doc03,
  "DOC-04": doc04,
  "DOC-05": doc05,
  "DOC-06": doc06,
  "DOC-07": doc07,
  "DOC-08": doc08,
  "CLN-01": cln01,
} satisfies Record<CheckCode, CheckFn>);
