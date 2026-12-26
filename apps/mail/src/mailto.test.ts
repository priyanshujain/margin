import { describe, expect, it } from "vitest";
import { textToHtml } from "./mailto";

const line = (text: string) => `<p style="margin:0;min-height:1.5em">${text}</p>`;

describe("textToHtml", () => {
  it("shows markup from a link as text and keeps its lines and indentation", () => {
    expect(textToHtml('<img src=x onerror="alert(1)">\n\n  a &amp; b')).toBe(
      line('&lt;img src=x onerror="alert(1)"&gt;') + line("") + line("&nbsp; a &amp;amp; b"),
    );
  });
});
