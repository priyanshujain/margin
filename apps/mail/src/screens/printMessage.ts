import { call, type MessageView, type Person } from "../ipc";
import { imageKey, useImages } from "../store/useImages";
import "./print.css";

const SHEET = `
  :host { display: block; color: var(--message-ink); background: var(--message-paper); font: 13px/1.5 Arial, sans-serif; }
  header { margin-bottom: 16px; padding-bottom: 8px; border-bottom: 1px solid var(--message-line); }
  h1 { margin: 0 0 8px; font-size: 18px; }
  img, table { max-width: 100%; }
  img { height: auto; }
  blockquote { margin: 0 0 12px; padding-left: 14px; border-left: 2px solid var(--message-line); }
  pre { white-space: pre-wrap; }
`;

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const addresses = (people: Person[]) =>
  people.map((person) => escape(person.name ? `${person.name} <${person.address}>` : person.address)).join(", ");

export async function printMessage(accountId: string, message: MessageView, subject: string): Promise<void> {
  const images = useImages.getState().entries[imageKey(accountId, message.id)];
  const current = images?.allowed && images.html === message.html && images.quotedHtml === message.quotedHtml;
  const content = (current && images.content) || message;
  const lines = [
    `From: ${addresses([message.from])}`,
    `To: ${addresses(message.to)}`,
    message.cc.length ? `Cc: ${addresses(message.cc)}` : "",
    `Date: ${escape(new Date(message.dateMs).toLocaleString())}`,
    message.attachments.length ? `Attachments: ${escape(message.attachments.map((file) => file.filename).join(", "))}` : "",
  ].filter(Boolean);

  document.getElementById("print-root")?.remove();
  const root = document.createElement("div");
  root.id = "print-root";
  const shadow = root.attachShadow({ mode: "open" });
  shadow.innerHTML = `<style>${SHEET}</style><header><h1>${escape(subject)}</h1>${lines.map((line) => `<div>${line}</div>`).join("")}</header>${content.html}${content.quotedHtml ?? ""}`;
  document.body.append(root);
  await Promise.all([...shadow.querySelectorAll("img")].map((image) => image.decode().catch(() => undefined)));
  await call<void>("print_window");
}
