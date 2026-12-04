import type { useGT } from "gt-react";

type Translator = ReturnType<typeof useGT>;

export function conditionWatchSourceLabel(source: string, gt: Translator): string {
  switch (source) {
    case "email":
      return gt("Email");
    case "whatsapp":
      return gt("WhatsApp");
    case "imessage":
      return gt("iMessage");
    case "call":
    case "call-digest":
      return gt("Call");
    case "recording":
      return gt("Recording");
    case "calendar_event":
      return gt("Calendar");
    case "apple-note":
    case "note":
      return gt("Note");
    case "contact":
      return gt("Contact");
    case "x-bookmark":
      return gt("X");
    case "bank_tx":
      return gt("Bank");
    default:
      return source;
  }
}
