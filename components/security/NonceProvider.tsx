"use client";

import { useState } from "react";
import { setNonce } from "get-nonce";

/*
 * Gives the page's nonce to `get-nonce` (internal-ui code-generation Step 16, Q1; family-ui CN-FU9,
 * code generation Step 4): the Radix dialogs' scroll lock (react-remove-scroll, through
 * react-style-singleton) reads it when it adds its one `<style>` element, so the strict
 * `style-src 'self' 'nonce-…'` keeps that element. The internal and family layouts read the nonce
 * from the request's `x-nonce` header and pass it here. It sets the nonce once, during the first
 * render that has one, before any dialog can open; a later render with another value does not
 * replace it. Draws nothing.
 */
export function NonceProvider({ nonce }: { readonly nonce: string | undefined }) {
  // The nonce already given, kept as state (the derived-state pattern): set during the render, so
  // it is in place before any dialog's effect adds its `<style>`.
  const [applied, setApplied] = useState<string | undefined>(undefined);
  if (nonce && applied === undefined) {
    setNonce(nonce);
    setApplied(nonce);
  }
  return null;
}
