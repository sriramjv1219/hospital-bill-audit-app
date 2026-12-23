"use client";

import { setNonce } from "get-nonce";

/*
 * Gives the page's nonce to `get-nonce` (internal-ui code-generation Step 16, Q1): the Radix dialogs'
 * scroll lock (react-remove-scroll, through react-style-singleton) reads it when it adds its one
 * `<style>` element, so the strict `style-src 'self' 'nonce-…'` keeps that element. The internal
 * layout reads the nonce from the request's `x-nonce` header and passes it here. Draws nothing.
 */
export function NonceProvider({ nonce }: { readonly nonce: string | undefined }) {
  if (nonce) setNonce(nonce);
  return null;
}
