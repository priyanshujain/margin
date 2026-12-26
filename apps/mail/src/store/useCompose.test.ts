import { describe, expect, it, vi } from "vitest";
import { draftSave, send } from "../api/write";
import { useCompose } from "./useCompose";

vi.mock("../api/write", () => ({
  draftSave: vi.fn(async () => ({ id: "saved", encodedSize: 0, overLimit: false })),
  draftList: vi.fn(async () => []),
  send: vi.fn(),
}));

vi.mock("./useMail", () => ({ useMail: { getState: () => ({}) } }));

describe("a send that fails", () => {
  it("saves the message it puts aside when another card has opened meanwhile", async () => {
    const draft = { accountId: "a", to: [{ name: null, address: "x@example.invalid" }], subject: "Sent", bodyHtml: "<p>text</p>" };
    const card = { instance: 1, at: "card", kind: "new", title: "New message", draft, pristine: true } as never;
    const other = { instance: 2, draft: { ...draft, subject: "Other" } } as never;
    let fail = (_: Error) => {};
    vi.mocked(send).mockReturnValue(new Promise((_, reject) => (fail = reject)));
    useCompose.setState({ card });

    const posted = useCompose.getState().post("card", false);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    useCompose.setState({ card: other });
    fail(new Error("refused"));
    await posted;

    expect(draftSave).toHaveBeenCalledWith(draft);
    expect(useCompose.getState().card).toBe(other);
    expect(useCompose.getState().parked?.draft.id).toBe("saved");
  });
});
