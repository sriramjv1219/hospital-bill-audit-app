import "@/units/findings-report/boundary";

/*
 * "What to do next time" tips (BR13.3), each with the wording for a family whose patient has
 * passed away, which never refers to the patient's future care. Founder-owned wording (NFR17.2).
 */

export const TIPS: readonly { readonly text: string; readonly bereaved: string }[] = [
  {
    text: "Ask for an itemised bill before you pay the final bill.",
    bereaved: "When you deal with a hospital bill, you can ask for an itemised bill first.",
  },
  {
    text: "Keep every receipt for advances and payments in one place.",
    bereaved: "Keeping every receipt in one place can help you settle the bill.",
  },
  {
    text: "Ask for a written estimate when a stay is planned, and keep it.",
    bereaved: "If you help someone else with a planned stay, a written estimate can help later.",
  },
  {
    text: "Ask for the invoice or sticker for any implant used.",
    bereaved: "You can ask for the invoice or sticker for any implant on the bill.",
  },
];
