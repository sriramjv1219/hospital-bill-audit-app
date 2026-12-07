/**
 * The version of the synthetic test-set generator (accuracy-runner TS-6; security-design.md section
 * 2.1; code-generation Q1 A). It must change whenever the generator's output changes: a test pins the
 * SHA-256 of a fixed sample of bills for this version, so any change to the output fails that test
 * until this string is raised and the pinned hashes are updated. An image holds only the generator
 * version of its own commit, and bills made by any other version are refused with `unknown-generator`.
 */
export const GENERATOR_VERSION = "accuracy-gen-1";
