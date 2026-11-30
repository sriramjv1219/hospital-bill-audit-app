/**
 * The client-safe part of the contracts unit: every shared type, re-exported with
 * `export type` only. It never imports `contracts/server` at runtime, so client screens
 * may import it (NFR7.6).
 */
export type * from "@/contracts/types/errors";
export type * from "@/contracts/types/ids";
export type * from "@/contracts/types/shapes";
export type * from "@/contracts/types/interfaces/c6";
export type * from "@/contracts/types/interfaces/units";
