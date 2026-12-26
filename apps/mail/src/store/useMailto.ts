import { create } from "zustand";
import { notify } from "@margin/core/hooks";
import { mailtoTake } from "../api/mailto";
import type { MailtoLink } from "../mailto";
import { useCompose } from "./useCompose";
import { useOverlays } from "./useOverlays";

interface MailtoState {
  waiting: MailtoLink[];
  collect: () => Promise<void>;
  deliver: () => Promise<void>;
}

let delivering = false;

export const useMailto = create<MailtoState>((set, get) => ({
  waiting: [],
  collect: async () => {
    const links = await mailtoTake().catch((error) => {
      notify(`Could not open the email link: ${error}`);
      return [];
    });
    if (links.length > 0) set((state) => ({ waiting: [...state.waiting, ...links] }));
  },
  deliver: async () => {
    if (delivering) return;
    delivering = true;
    try {
      while (get().waiting.length > 0) {
        useOverlays.getState().close();
        if (!(await useCompose.getState().composeLink(get().waiting[0]))) return;
        set((state) => ({ waiting: state.waiting.slice(1) }));
      }
    } finally {
      delivering = false;
    }
  },
}));
