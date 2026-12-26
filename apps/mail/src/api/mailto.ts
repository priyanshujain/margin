import { call } from "../ipc";
import type { MailtoLink } from "../mailto";

export const mailtoTake = () => call<MailtoLink[]>("mailto_take");
