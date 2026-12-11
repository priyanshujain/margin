import { useMemo } from "react";
import { vars } from "./GridModel";
import { LOCAL_ACCOUNT, SUBSCRIBED_ACCOUNT, type Account, type Calendar } from "../ipc";

export interface OrganizerPickerProps {
  calendars: readonly Calendar[];
  accounts: readonly Account[];
  value: string;
  color: string;
  label?: string;
  onChange: (calendarId: string) => void;
  disabled?: boolean;
  size?: "card" | "sheet";
}

export function accountLabel(accounts: readonly Account[], accountId: string): string {
  if (accountId === LOCAL_ACCOUNT) return "On this device";
  if (accountId === SUBSCRIBED_ACCOUNT) return "Subscribed";
  return accounts.find((a) => a.id === accountId)?.email ?? accountId;
}

export function organizerEmail(accounts: readonly Account[], calendar: Calendar | null): string | null {
  if (!calendar) return null;
  return accounts.find((a) => a.id === calendar.accountId)?.email ?? null;
}

export function OrganizerPicker({ calendars, accounts, value, color, label = "Organizer", onChange, disabled, size = "sheet" }: OrganizerPickerProps) {
  const groups = useMemo(() => {
    const out = new Map<string, Calendar[]>();
    for (const c of calendars) out.set(c.accountId, [...(out.get(c.accountId) ?? []), c]);
    return [...out.entries()];
  }, [calendars]);

  const chosen = calendars.find((c) => c.id === value) ?? null;
  const who = chosen ? accountLabel(accounts, chosen.accountId) : "Nothing you can write to";
  const name = chosen?.summary || "Untitled";
  const fixed = disabled || calendars.length < 2;

  return (
    <label className="organizer" data-size={size} data-fixed={fixed ? "" : undefined}>
      <span className="organizer-dot" style={vars({ "--cal": color })} />
      <span className="organizer-label">{label}</span>
      <span className="organizer-text">
        <span className="organizer-who">{who}</span>
        {chosen && name !== who && <span className="organizer-calendar">{name}</span>}
      </span>
      {!fixed && <span className="organizer-chevron" aria-hidden="true" />}
      <select
        className="organizer-select"
        aria-label="Organizer and calendar"
        value={value}
        disabled={fixed}
        onChange={(e) => onChange(e.target.value)}
      >
        {calendars.length === 0 && <option value="">Nothing you can write to</option>}
        {groups.map(([accountId, list]) => (
          <optgroup key={accountId} label={accountLabel(accounts, accountId)}>
            {list.map((c) => (
              <option key={c.id} value={c.id}>
                {c.summary || "Untitled"}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}
