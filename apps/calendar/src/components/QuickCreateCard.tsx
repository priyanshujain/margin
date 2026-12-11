// The quick create card: everything a dragged range needs to become an event, and a door out to
// the full editor for everything else.
//
// The dragged range is the event's time. The title is only a title: natural language belongs to
// Cmd-K, and here it once moved events to days the user was not looking at.

import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type Ref } from "react";
import { eventCreate } from "../api/events";
import { PRIMARY_LABEL, primaryHeld } from "@margin/core/keys";
import { defaultCalendar, formatDuration, shortDate, writable } from "../palette/parse";
import { useAccounts } from "../store/useAccounts";
import { useDefaultCalendar } from "../store/useDefaultCalendar";
import { useCalendarView } from "../store/useCalendarView";
import { notify } from "@margin/core/hooks";
import { startOfDay, toDateOnly } from "../time";
import { ColorPicker, type ColorChoice } from "./ColorPicker";
import { MIN_EVENT_MINUTES, calSlot } from "./GridModel";
import { useGrid } from "./GridStore";
import { fromDateTime, toTimeOnly } from "./overlayModel";
import {
  allDaySlot,
  draftOf,
  minutesOf,
  timedSlot,
  withEnd,
  withStart,
  type Side,
  type Slot,
} from "./QuickCreateModel";
import { GuestField, type Guest } from "./GuestField";
import { OrganizerPicker, organizerEmail } from "./OrganizerPicker";
import { useEditor } from "./useEditor";

export interface QuickCreateCardProps {
  ref?: Ref<HTMLFormElement>;
  /** Where the anchor decided the card goes, relative to the range box it hangs off. */
  style?: CSSProperties;
  side: Side;
  /** False until the card has been measured, so it never flashes at the wrong corner. */
  placed: boolean;
  /** Local midnight of the column the range was dragged on. */
  dayStart: number;
  slot: Slot;
  onSlot: (slot: Slot) => void;
  /** The range as dragged. The all-day toggle returns to it when switched off. */
  dragged: Slot;
  onClose: () => void;
}

export function QuickCreateCard({
  ref,
  style,
  side,
  placed,
  dayStart,
  slot,
  onSlot,
  dragged,
  onClose,
}: QuickCreateCardProps) {
  const calendars = useAccounts((s) => s.calendars);
  const preferred = useDefaultCalendar((s) => s.id);
  const saving = useGrid((s) => s.saving);

  const [text, setText] = useState("");
  const [where, setWhere] = useState("");
  const [note, setNote] = useState("");
  const [color, setColor] = useState<ColorChoice>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [guests, setGuestState] = useState<Guest[]>([]);
  const latestGuests = useRef<Guest[]>([]);
  const [meet, setMeet] = useState(true);
  const [titleError, setTitleError] = useState(false);
  const accounts = useAccounts((s) => s.accounts);
  const title = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    title.current?.focus();
  }, []);

  const options = useMemo(() => calendars.filter(writable), [calendars]);
  const wanted = picked ?? defaultCalendar(calendars, preferred)?.id ?? null;
  const target = options.find((c) => c.id === wanted) ?? null;

  const invites = !!target && accounts.find((a) => a.id === target.accountId)?.provider === "google";
  const setGuests = (next: Guest[]) => {
    latestGuests.current = next;
    setGuestState(next);
  };
  const addMeet = invites && meet;
  const hostEmail = organizerEmail(accounts, target);
  const organizer: Guest | null = hostEmail ? { email: hostEmail } : null;

  function pickOrganizer(calendarId: string) {
    setPicked(calendarId);
    const email = organizerEmail(accounts, options.find((c) => c.id === calendarId) ?? null)?.toLowerCase();
    if (email) setGuests(latestGuests.current.filter((g) => g.email.toLowerCase() !== email));
  }
  const summary = text.trim();
  const location = where.trim() || null;
  const description = note.trim() || null;
  const calendarColor = target
    ? `var(--hue-${calSlot(target.colorHex, target.id)})`
    : "var(--line-strong)";
  const minutes = minutesOf(slot);
  const elsewhere = startOfDay(slot.startMs) !== dayStart;
  const ready = target !== null && !saving;

  const warning = target ? null : "No calendar here can be written to.";

  function toggleAllDay() {
    onSlot(slot.allDay ? timedSlot(slot, dragged) : allDaySlot(slot));
  }

  async function create() {
    if (!target || !ready) return;
    if (!summary) {
      setTitleError(true);
      title.current?.focus();
      return;
    }
    const host = hostEmail?.toLowerCase();
    const attendees = invites
      ? latestGuests.current.map((g) => g.email).filter((email) => email.toLowerCase() !== host)
      : [];
    useGrid.getState().setSaving(true);
    try {
      await eventCreate(
        draftOf(slot, {
          calendarId: target.id,
          summary,
          location,
          description,
          colorId: color,
        }),
        attendees.length > 0 || addMeet ? { attendees, addMeet } : undefined,
      );
      onClose();
      void useCalendarView.getState().load();
    } catch (e) {
      // Nothing was written optimistically, so the revert is simply that the card stays as it was,
      // with the text still in it, rather than being torn down over a failure.
      notify(`Could not create “${summary}”: ${e}`);
      title.current?.focus();
    } finally {
      useGrid.getState().setSaving(false);
    }
  }

  /**
   * Anything the card does not do lives in the editor, seeded with what has been said so far.
   */
  function expand() {
    onClose();
    useEditor.getState().create({
      startMs: slot.startMs,
      endMs: slot.endMs,
      allDay: slot.allDay,
      calendarId: target?.id,
      summary,
      location: location ?? undefined,
      description: description || undefined,
      colorId: color ?? undefined,
      guests: invites ? latestGuests.current : undefined,
      addMeet: invites ? meet : undefined,
    });
  }

  function onKeyDown(e: KeyboardEvent<HTMLFormElement>) {
    e.stopPropagation();
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    if (primaryHeld(e)) {
      e.preventDefault();
      expand();
      return;
    }
    const field = e.target as HTMLElement;
    if (field === title.current || field.tagName === "TEXTAREA" || field.tagName === "BUTTON") return;
    e.preventDefault();
  }

  return (
    <form
      ref={ref}
      className="quick-create-card"
      data-no-drag=""
      data-side={side}
      data-placed={placed ? "" : undefined}
      style={style}
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      <input
        ref={title}
        className="quick-create-title"
        value={text}
        placeholder="Add a title"
        aria-label="Title"
        aria-invalid={titleError || undefined}
        aria-describedby={titleError ? "quick-create-title-error" : undefined}
        data-invalid={titleError ? "" : undefined}
        autoComplete="off"
        spellCheck={false}
        disabled={saving}
        onChange={(e) => {
          setText(e.target.value);
          if (e.target.value.trim()) setTitleError(false);
        }}
      />
      {titleError && (
        <p className="quick-create-error" id="quick-create-title-error" role="alert">
          Give the event a title first.
        </p>
      )}

      <div className="quick-create-when">
        {slot.allDay ? (
          <span className="quick-create-day" data-moved={elsewhere ? "" : undefined}>
            {shortDate(slot.startMs)}
          </span>
        ) : (
          <>
            <input
              type="time"
              className="quick-create-time"
              value={toTimeOnly(slot.startMs)}
              step={300}
              aria-label="Starts"
              disabled={saving}
              onChange={(e) =>
                onSlot(
                  withStart(
                    slot,
                    fromDateTime(toDateOnly(slot.startMs), e.target.value),
                    MIN_EVENT_MINUTES,
                  ),
                )
              }
            />
            <span className="quick-create-to">to</span>
            <input
              type="time"
              className="quick-create-time"
              value={toTimeOnly(slot.endMs)}
              step={300}
              aria-label="Ends"
              disabled={saving}
              onChange={(e) =>
                onSlot(
                  withEnd(
                    slot,
                    fromDateTime(toDateOnly(slot.startMs), e.target.value),
                    MIN_EVENT_MINUTES,
                  ),
                )
              }
            />
            <span className="quick-create-length">{formatDuration(minutes)}</span>
            {elsewhere && <span className="quick-create-day" data-moved="">{shortDate(slot.startMs)}</span>}
          </>
        )}
        <button
          type="button"
          className="quick-create-toggle"
          data-on={slot.allDay ? "" : undefined}
          aria-pressed={slot.allDay}
          disabled={saving}
          onClick={toggleAllDay}
        >
          All day
        </button>
      </div>

      <OrganizerPicker
        calendars={options}
        accounts={accounts}
        value={target?.id ?? ""}
        color={calendarColor}
        onChange={pickOrganizer}
        disabled={saving}
        size="card"
      />

      {invites && (
        <div className="quick-create-guests">
          <GuestField guests={guests} organizer={organizer} onChange={setGuests} disabled={saving} size="card" />
          <label className="quick-create-meet" data-on={meet ? "" : undefined}>
            <input
              type="checkbox"
              checked={meet}
              disabled={saving}
              onChange={(e) => setMeet(e.target.checked)}
            />
            Google Meet
          </label>
        </div>
      )}

      <input
        className="quick-create-place"
        value={where}
        placeholder="Add location"
        aria-label="Location"
        autoComplete="off"
        disabled={saving}
        onChange={(e) => setWhere(e.target.value)}
      />

      <textarea
        className="quick-create-note"
        value={note}
        rows={2}
        placeholder="Add description"
        aria-label="Description"
        disabled={saving}
        onChange={(e) => setNote(e.target.value)}
      />

      <div className="quick-create-meta">
        <ColorPicker value={color} onChange={setColor} calendarColor={calendarColor} disabled={saving} />
      </div>

      {warning && <p className="quick-create-warning">{warning}</p>}

      <div className="quick-create-foot">
        <button type="button" className="quick-create-link" disabled={saving} onClick={expand}>
          More
          <kbd className="quick-create-key">{PRIMARY_LABEL}↩</kbd>
        </button>
        <button type="button" className="quick-create-button" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="quick-create-button" data-variant="primary" disabled={!ready}>
          {saving ? "Creating" : "Create"}
          <kbd className="quick-create-key">↩</kbd>
        </button>
      </div>
    </form>
  );
}

export default QuickCreateCard;
