import { expect, test, type Page } from "@playwright/test";
import { listReady, MIDDAY, openApp } from "./app";

const link = (fields: Record<string, unknown>) => ({
  to: [],
  cc: [],
  bcc: [],
  subject: "",
  body: "",
  ...fields,
});

const arrive = (page: Page, ...links: ReturnType<typeof link>[]) =>
  page.evaluate((waiting) => {
    localStorage.setItem("marginmail-dev-mailto", JSON.stringify(waiting));
    window.dispatchEvent(new CustomEvent("mailto-open"));
  }, links);

test("a link that launched the app fills the card, with its body as text", async ({ page }) => {
  const waiting = [
    link({ to: ["a@x.com"], bcc: ["b@x.com"], subject: "Hello", body: "<b>one</b>\ntwo" }),
  ];
  await openApp(page, { now: MIDDAY(), storage: { "marginmail-dev-mailto": JSON.stringify(waiting) } });

  const card = page.locator(".compose");
  await expect(card.locator(".compose-subject")).toHaveValue("Hello");
  await expect(card.locator(".chip", { hasText: "a@x.com" })).toBeVisible();
  await expect(card.locator(".chip", { hasText: "b@x.com" })).toBeVisible();
  await expect(card.locator(".editor-body p").first()).toHaveText("<b>one</b>");
  await expect(card.locator(".editor-body b")).toHaveCount(0);
});

test("a second link and an unfinished message are both kept in Drafts", async ({ page }) => {
  await openApp(page, { now: MIDDAY() });
  await listReady(page);
  await page.keyboard.press("c");
  await page.locator(".compose-subject").fill("Half written");

  await arrive(page, link({ subject: "First link" }), link({ subject: "Second link" }));

  await expect(page.locator(".compose-subject")).toHaveValue("Second link");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Save draft and close" }).click();
  await expect(page.locator(".compose")).toHaveCount(0);

  const subjects = await page.evaluate(async () => {
    const path = "/src/api/write.ts";
    const { draftList } = await import(path);
    return (await draftList()).map((draft: { subject: string }) => draft.subject);
  });
  expect(subjects).toEqual(expect.arrayContaining(["Half written", "First link", "Second link"]));
});

test("undoing a send keeps the message a link opened meanwhile", async ({ page }) => {
  await openApp(page);
  await listReady(page);
  await arrive(page, link({ to: ["a@x.com"], subject: "Being sent" }));
  await expect(page.locator(".compose-subject")).toHaveValue("Being sent");
  await page.keyboard.press("Meta+Enter");
  await expect(page.locator(".compose")).toHaveCount(0);

  await arrive(page, link({ subject: "From a link" }));
  await expect(page.locator(".compose-subject")).toHaveValue("From a link");
  await page.getByRole("button", { name: "Undo z" }).click();
  await expect(page.locator(".compose-subject")).toHaveValue("Being sent");

  const subjects = await page.evaluate(async () => {
    const path = "/src/api/write.ts";
    const { draftList } = await import(path);
    return (await draftList()).map((draft: { subject: string }) => draft.subject);
  });
  expect(subjects).toContain("From a link");
});

test("a link waits for an account to be connected", async ({ page }) => {
  await openApp(page, {
    firstRun: true,
    storage: { "marginmail-dev-mailto": JSON.stringify([link({ subject: "Later" })]) },
  });

  await expect(page.getByText("Connect an account and the message from that link will open")).toBeVisible();
  await expect(page.locator(".compose")).toHaveCount(0);
});
