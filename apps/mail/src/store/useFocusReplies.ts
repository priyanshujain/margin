import { create } from "zustand";
import { notify } from "@margin/core/hooks";
import { threadView } from "../api/threads";
import { draftDelete, draftList, draftSave } from "../api/write";
import { live, type Draft, type MessageView, type ThreadView } from "../ipc";
import { replyComposer, useCompose } from "./useCompose";
import { useSettings } from "./useSettings";

const SAVE_MS = 800;

interface Written {
  text: string;
  draft: Draft | null;
  dirty: boolean;
}

interface FocusRepliesState {
  written: Record<string, Written>;
  load: () => Promise<void>;
  write: (key: string, text: string) => void;
  settle: (key: string) => Promise<Draft | null>;
  forget: (key: string) => void;
}

export const latestMessage = (view: ThreadView | undefined): MessageView | undefined =>
  view?.messages.filter((m) => !m.draft).at(-1);

export const replyHtml = (text: string): string =>
  text
    .trim()
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .split(/\n{2,}/)
    .map((para) => `<p>${para.replace(/\n/g, "<br>")}</p>`)
    .join("");

/** Null when the draft holds formatting this plain text box would destroy. */
export function replyText(html: string): string | null {
  const text = html
    .replace(/<\/p><p>/g, "\n\n")
    .replace(/^<p>|<\/p>$/g, "")
    .replace(/<br>/g, "\n")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
  return text.trim() && replyHtml(text) === html ? text : null;
}

async function openingDraft(key: string): Promise<Draft> {
  if (!useSettings.getState().settings) await useSettings.getState().load();
  const view = await threadView(key);
  const last = latestMessage(view);
  if (!last) throw new Error("there is no message to reply to");
  const all = useSettings.getState().settings?.replyAllDefault ?? false;
  return replyComposer(view, last, "reply", all).draft;
}

const timers = new Map<string, number>();
const saves = new Map<string, Promise<void>>();

export const useFocusReplies = create<FocusRepliesState>((set, get) => {
  const put = (key: string, entry: Written) =>
    set((s) => ({ written: { ...s.written, [key]: entry } }));

  const save = async (key: string): Promise<void> => {
    const start = get().written[key];
    if (!start?.dirty || !live()) return;
    try {
      let draft = start.draft;
      if (start.text.trim()) {
        const next = { ...(draft ?? (await openingDraft(key))), bodyHtml: replyHtml(start.text) };
        const { id } = await draftSave(next);
        draft = { ...next, id };
        if (useCompose.getState().parkedReply?.draft.id === id) {
          useCompose.setState({ parkedReply: null, parkedReplyKey: null });
        }
      } else if (draft?.id) {
        await draftDelete(draft.id);
        draft = null;
      }
      const now = get().written[key];
      if (now) put(key, { text: now.text, draft, dirty: now.text !== start.text });
    } catch (e) {
      notify(`Could not save the reply: ${e}`);
    }
  };

  const flush = (key: string): Promise<void> => {
    window.clearTimeout(timers.get(key));
    timers.delete(key);
    const next = (saves.get(key) ?? Promise.resolve()).then(() => save(key));
    saves.set(key, next);
    return next;
  };

  return {
    written: {},

    load: async () => {
      if (!live()) return;
      await Promise.all(Object.keys(get().written).map(flush));
      try {
        const drafts = await draftList();
        const card = useCompose.getState().card?.draft.id;
        set((s) => {
          const written = Object.fromEntries(
            Object.entries(s.written).filter(([, entry]) => entry.dirty),
          );
          for (const draft of drafts) {
            const key = draft.threadKey;
            if (!key || written[key] || draft.id === card) continue;
            if (draft.to.length === 0 || (draft.attachments?.length ?? 0) > 0) continue;
            const text = replyText(draft.bodyHtml);
            if (text !== null) written[key] = { text, draft, dirty: false };
          }
          return { written };
        });
      } catch (e) {
        notify(`Could not load drafts: ${e}`);
      }
    },

    write: (key, text) => {
      put(key, { text, draft: get().written[key]?.draft ?? null, dirty: true });
      window.clearTimeout(timers.get(key));
      timers.set(key, window.setTimeout(() => void flush(key), SAVE_MS));
    },

    settle: async (key) => {
      await flush(key);
      const entry = get().written[key];
      return entry && !entry.dirty && entry.text.trim() ? entry.draft : null;
    },

    forget: (key) => {
      window.clearTimeout(timers.get(key));
      timers.delete(key);
      set((s) => {
        const written = { ...s.written };
        delete written[key];
        return { written };
      });
    },
  };
});
