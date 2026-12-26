import type { Person } from "./ipc";

export interface MailtoLink {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
}

export const recipients = (addresses: string[]): Person[] =>
  addresses.map((address) => ({ name: null, address }));

const escapeText = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const keepSpacing = (line: string): string =>
  line.replace(/\t/g, "    ").replace(/^ /, "&nbsp;").replace(/ {2}/g, " &nbsp;");

export const textToHtml = (text: string): string =>
  text
    ? text
        .split("\n")
        .map((line) => `<p style="margin:0;min-height:1.5em">${keepSpacing(escapeText(line))}</p>`)
        .join("")
    : "";

export const hasContent = (link: MailtoLink): boolean =>
  [link.to, link.cc, link.bcc, link.subject, link.body].some((field) => field.length > 0);
