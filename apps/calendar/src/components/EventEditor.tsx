// One event, created or edited. Summary, calendar, when, where and the description are writable.
// On a Google calendar guests can be added and a Meet link attached; there is no RSVP flow.
//
// The one genuinely subtle thing here is scope. Saving or deleting an occurrence of a recurring
// series does something different to the server depending on whether you meant this one, this one
// and everything after it, or the whole series, so the panel stops and asks. There is no default,
// because a default is exactly what gets missed.

import { useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { eventCreate, eventDelete, eventUpdate } from "../api/events";
import { useEscapeLayer } from "@margin/core/hooks";
import { primaryHeld } from "@margin/core/keys";
import type { Calendar, EventDraft, EventPatch, Instance, InstanceKey, Scope } from "../ipc";
import { useAccounts } from "../store/useAccounts";
import { useDefaultCalendar } from "../store/useDefaultCalendar";
import { useCalendarView } from "../store/useCalendarView";
import { useOverlays } from "../store/useOverlays";
import { notify } from "@margin/core/hooks";
import { parseDateOnly, toDateOnly, toOffsetIso } from "../time";
import "../styles/create.css";
import { ColorPicker } from "./ColorPicker";
import { parseDescription } from "./EventDetailsHtml";
import { Icon } from "@margin/core/ui";
import { RichText } from "./RichText";
import {
  allDayEndInput,
  allDayEndWire,
  attendeeTally,
  canWrite,
  defaultRange,
  fromDateTime,
  responseLabel,
  toTimeOnly,
  whenText,
} from "./overlayModel";
import { Confirm, Sheet } from "./overlayShell";
import { calSlot, eventTitle } from "./GridModel";
import { GuestField, type Guest } from "./GuestField";
import { OrganizerPicker, organizerEmail } from "./OrganizerPicker";
import { useEditor, type EditorSeed, type EditorTarget } from "./useEditor";

const FORM_ID = "event-editor-form";

const LINK = "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2";
const REPEAT = "M17 2l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3";
const LOCK = "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4";
const CLOCK = "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2";
const PEOPLE = "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v1M16 3.5a4 4 0 0 1 0 7.5M19 14a6 6 0 0 1 3 5.2V21";
const VIDEO = "M3 7h12v10H3zM15 10l6-3v10l-6-3";
const PIN = "M12 21s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12zM12 6.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z";
const DROP = "M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z";
const TEXT = "M4 6h16M4 11h16M4 16h10";

interface Form {
  summary: string;
  calendarId: string;
  allDay: boolean;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  location: string;
  description: string;
  /** Google's per-event colour id. Empty means the event takes its calendar's colour. */
  colorId: string;
  guests: Guest[];
  addMeet: boolean;
}

function guestsOf(instance: Instance, own: ReadonlySet<string>): Guest[] {
  const organizer = instance.organizer?.toLowerCase() ?? null;
  const owns =
    instance.attendees.length === 0 ||
    instance.attendees.some((a) => a.self && a.organizer) ||
    (organizer !== null && own.has(organizer));
  return instance.attendees.filter((a) => !a.organizer).map((a) => ({
    email: a.email,
    name: a.displayName,
    response: a.responseStatus,
    organizer: a.organizer,
    locked: !owns || a.organizer || a.self,
  }));
}

function sameGuests(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a.map((email) => email.toLowerCase()));
  const right = new Set(b.map((email) => email.toLowerCase()));
  return left.size === right.size && [...left].every((email) => right.has(email));
}

interface Times {
  startMs: number;
  endMs: number;
  start: string;
  end: string;
  valid: boolean;
}

function formFor(
  instance: Instance | null,
  seed: EditorSeed,
  anchor: number,
  fallback: string,
  own: ReadonlySet<string>,
): Form {
  if (instance) {
    return {
      summary: instance.summary,
      calendarId: instance.calendarId,
      allDay: instance.allDay,
      startDate: toDateOnly(instance.startMs),
      startTime: toTimeOnly(instance.startMs),
      endDate: instance.allDay ? allDayEndInput(instance.endMs) : toDateOnly(instance.endMs),
      endTime: toTimeOnly(instance.endMs),
      location: instance.location ?? "",
      description: instance.description ?? "",
      colorId: instance.colorId ?? "",
      guests: guestsOf(instance, own),
      addMeet: false,
    };
  }
  const range = defaultRange(anchor);
  const startMs = seed.startMs ?? range.startMs;
  const endMs = seed.endMs ?? startMs + (range.endMs - range.startMs);
  const allDay = seed.allDay ?? false;
  return {
    summary: seed.summary ?? "",
    calendarId: seed.calendarId ?? fallback,
    allDay,
    startDate: toDateOnly(startMs),
    startTime: toTimeOnly(startMs),
    endDate: allDay ? allDayEndInput(endMs) : toDateOnly(endMs),
    endTime: toTimeOnly(endMs),
    location: seed.location ?? "",
    description: seed.description ?? "",
    colorId: seed.colorId ?? "",
    guests: seed.guests ?? [],
    addMeet: seed.addMeet ?? true,
  };
}

/** What the form means in wire terms, and whether it means anything at all. */
function timesOf(form: Form): Times {
  if (form.allDay) {
    const startMs = parseDateOnly(form.startDate);
    const endMs = parseDateOnly(form.endDate);
    const valid = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs;
    return { startMs, endMs, start: form.startDate, end: valid ? allDayEndWire(form.endDate) : "", valid };
  }
  const startMs = fromDateTime(form.startDate, form.startTime);
  const endMs = fromDateTime(form.endDate, form.endTime);
  const valid = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs;
  return {
    startMs,
    endMs,
    start: valid ? toOffsetIso(startMs) : "",
    end: valid ? toOffsetIso(endMs) : "",
    valid,
  };
}

/** Only what moved. An absent field means unchanged; an empty string clears the two that allow it. */
function patchOf(form: Form, times: Times, instance: Instance, invites: boolean): EventPatch {
  const patch: EventPatch = {};
  if (form.summary !== instance.summary) patch.summary = form.summary;
  if (form.location !== (instance.location ?? "")) patch.location = form.location;
  if (form.description !== (instance.description ?? "")) patch.description = form.description;
  if (form.calendarId !== instance.calendarId) patch.calendarId = form.calendarId;
  // The empty string is meaningful here: it is how the event is put back on its calendar's colour.
  if (form.colorId !== (instance.colorId ?? "")) patch.colorId = form.colorId;
  const existing = instance.attendees.map((a) => a.email);
  const host = instance.attendees.filter((a) => a.organizer).map((a) => a.email);
  const wanted = [...host, ...form.guests.map((g) => g.email)];
  if (invites && !sameGuests(existing, wanted)) patch.attendees = wanted;
  if (invites && form.addMeet && !instance.conference) patch.addMeet = true;

  // The panel holds the inclusive last day of an all-day event, so compare like with like.
  const wasEnd = instance.allDay ? parseDateOnly(allDayEndInput(instance.endMs)) : instance.endMs;
  if (form.allDay !== instance.allDay || times.startMs !== instance.startMs || times.endMs !== wasEnd) {
    patch.allDay = form.allDay;
    patch.start = times.start;
    patch.end = times.end;
  }
  return patch;
}

const targetId = (target: EditorTarget): string =>
  target.mode === "create" ? "create" : `edit ${target.key.eventId} ${target.key.originalStart ?? ""}`;

export interface EventEditorProps {
  /** Where a new event lands when nothing seeded a calendar. */
  defaultCalendarId?: string;
}

/**
 * Nothing is resident: the panel below only exists while the overlay is open, which is what keeps
 * its form state from surviving into the next event you open.
 */
export function EventEditor({ defaultCalendarId }: EventEditorProps) {
  const open = useOverlays((s) => s.open);
  const target = useEditor((s) => s.target);
  if (open !== "editor") return null;
  const resolved: EditorTarget = target ?? { mode: "create", seed: {} };
  return (
    <EditorPanel
      key={targetId(resolved)}
      target={resolved}
      defaultCalendarId={defaultCalendarId}
    />
  );
}

interface EditorPanelProps {
  target: EditorTarget;
  defaultCalendarId?: string;
}

function EditorPanel({ target, defaultCalendarId }: EditorPanelProps) {
  const dismiss = useEditor((s) => s.close);
  const calendars = useAccounts((s) => s.calendars);
  const instances = useCalendarView((s) => s.instances);
  const anchor = useCalendarView((s) => s.anchor);

  const key: InstanceKey | null = target.mode === "edit" ? target.key : null;

  const instance = useMemo(
    () =>
      key
        ? (instances.find((i) => i.eventId === key.eventId && i.originalStart === key.originalStart) ?? null)
        : null,
    [instances, key],
  );

  const writable = useMemo(
    () => calendars.filter((c) => canWrite(c.accessRole) || c.id === instance?.calendarId),
    [calendars, instance],
  );

  const preferred = useDefaultCalendar((s) => s.id);
  const fallback =
    defaultCalendarId ??
    writable.find((c) => c.id === preferred)?.id ??
    writable.find((c) => c.primary)?.id ??
    writable[0]?.id ??
    "";

  const accounts = useAccounts((s) => s.accounts);
  const [form, setForm] = useState<Form>(() =>
    formFor(
      instance,
      target.mode === "create" ? target.seed : {},
      anchor,
      fallback,
      new Set(accounts.map((a) => a.email.toLowerCase())),
    ),
  );
  const latest = useRef(form);
  const [ask, setAsk] = useState<{ action: "save" | "delete" } | null>(null);
  const [busy, setBusy] = useState(false);
  const [titleError, setTitleError] = useState(false);
  const titleInput = useRef<HTMLInputElement | null>(null);
  const formElement = useRef<HTMLFormElement | null>(null);

  // The swatch for "same as calendar" previews the calendar it would follow, drawn in the slot
  // that calendar's dot is drawn in everywhere else rather than in the hex Google stores.
  const chosen = calendars.find((c) => c.id === form.calendarId) ?? null;
  const invites =
    !!chosen &&
    accounts.find((a) => a.id === chosen.accountId)?.provider === "google" &&
    (!instance || instance.calendarId === form.calendarId);
  const calendarColor = chosen
    ? `var(--hue-${calSlot(chosen.colorHex, chosen.id)})`
    : "var(--line-strong)";
  const hostAttendee = instance?.attendees.find((a) => a.organizer) ?? null;
  const hostEmail = hostAttendee?.email ?? organizerEmail(accounts, chosen);
  const organizer: Guest | null = hostEmail
    ? { email: hostEmail, name: hostAttendee?.displayName ?? null, response: hostAttendee?.responseStatus }
    : null;
  const hasGuests = (instance?.attendees.length ?? 0) > 0;
  const hostCalendar = calendars.find((c) => c.id === instance?.calendarId) ?? null;
  const organizers = hasGuests && hostCalendar ? writable.filter((c) => c.accountId === hostCalendar.accountId) : writable;

  const pickOrganizer = (calendarId: string) => {
    const next = calendars.find((c) => c.id === calendarId) ?? null;
    const email = organizerEmail(accounts, next)?.toLowerCase();
    set("calendarId", calendarId);
    if (email) set("guests", latest.current.guests.filter((g) => g.email.toLowerCase() !== email));
  };

  const conference = instance?.conference?.uri
    ? {
        uri: instance.conference.uri,
        label: instance.conference.label || instance.conference.uri,
        name: instance.conference.kind === "hangoutsMeet" ? "Google Meet" : "call",
      }
    : null;
  const recurring = instance?.recurring ?? false;
  const readOnly = instance?.readOnly ?? false;
  const times = timesOf(form);
  const scopeStep = ask !== null && recurring;

  useEscapeLayer(scopeStep, () => setAsk(null));

  const set = <K extends keyof Form>(field: K, value: Form[K]) => {
    latest.current = { ...latest.current, [field]: value };
    setForm(latest.current);
  };

  const close = () => {
    setAsk(null);
    dismiss();
  };

  async function run(action: "save" | "delete", scope: Scope) {
    setBusy(true);
    try {
      if (action === "delete") {
        if (!key) {
          close();
          return;
        }
        await eventDelete(key, scope);
        notify("Event deleted");
      } else if (key && instance) {
        const now = latest.current;
        const patch = patchOf(now, timesOf(now), instance, invites);
        if (Object.keys(patch).length > 0) await eventUpdate(key, patch, scope);
      } else {
        const now = latest.current;
        const when = timesOf(now);
        const draft: EventDraft = {
          calendarId: now.calendarId,
          summary: now.summary.trim(),
          description: now.description || null,
          location: now.location || null,
          start: when.start,
          end: when.end,
          allDay: now.allDay,
          // Absent rather than empty when it follows the calendar, which is what the wire reads
          // as no override.
          ...(now.colorId ? { colorId: now.colorId } : {}),
        };
        const host = organizerEmail(accounts, calendars.find((c) => c.id === now.calendarId) ?? null)?.toLowerCase();
        const attendees = invites ? now.guests.map((g) => g.email).filter((email) => email.toLowerCase() !== host) : [];
        const addMeet = invites && now.addMeet;
        await eventCreate(draft, attendees.length > 0 || addMeet ? { attendees, addMeet } : undefined);
      }
      void useCalendarView.getState().load();
      close();
    } catch (e) {
      notify(action === "delete" ? `Could not delete the event: ${e}` : `Could not save the event: ${e}`);
      setAsk(null);
    } finally {
      setBusy(false);
    }
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const now = latest.current;
    if (!now.summary.trim()) {
      setTitleError(true);
      titleInput.current?.focus();
      return;
    }
    if (!timesOf(now).valid || !now.calendarId || busy) return;
    if (recurring) setAsk({ action: "save" });
    else void run("save", "this");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    e.stopPropagation();
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    if (primaryHeld(e)) {
      e.preventDefault();
      formElement.current?.requestSubmit();
      return;
    }
    const field = e.target as HTMLElement;
    if (field.tagName === "TEXTAREA" || field.tagName === "BUTTON") return;
    e.preventDefault();
  };

  if (scopeStep && ask) {
    const action = ask.action;
    return (
      <Sheet
        open
        title={action === "delete" ? "Delete which?" : "Save which?"}
        size="wide"
        onClose={close}
        foot={
          <button type="button" className="button" data-size="md" onClick={() => setAsk(null)}>
            Back
          </button>
        }
      >
        <p className="panel-note">
          {instance?.summary || "This event"} repeats. Choose what this{" "}
          {action === "delete" ? "deletion" : "change"} applies to.
        </p>
        <div className="scope-list">
          {SCOPES.map(([scope, name, note]) => (
            <button
              key={scope}
              type="button"
              className="scope-option"
              data-variant={action === "delete" ? "danger" : undefined}
              disabled={busy}
              onClick={() => void run(action, scope)}
            >
              <span className="scope-name">{name}</span>
              <span className="scope-note">{note}</span>
            </button>
          ))}
        </div>
      </Sheet>
    );
  }

  if (ask) {
    return (
      <Sheet open title="Delete event" onClose={close}>
        <Confirm
          title={`Delete ${instance?.summary || "this event"}?`}
          body={<p>It goes from this calendar for everyone it was shared with.</p>}
          confirmLabel="Delete"
          busy={busy}
          onConfirm={() => void run("delete", "this")}
          onCancel={() => setAsk(null)}
        />
      </Sheet>
    );
  }

  if (target.mode === "edit" && !instance) {
    return (
      <Sheet
        open
        title="Event"
        onClose={close}
        foot={
          <button type="button" className="button" data-size="md" data-autofocus="" onClick={close}>
            Close
          </button>
        }
      >
        <p className="panel-note">That event is no longer in the range you are looking at.</p>
      </Sheet>
    );
  }

  if (readOnly && instance) {
    return (
      <Sheet
        open
        title="Event"
        size="wide"
        onClose={close}
        foot={
          <button type="button" className="button" data-size="md" data-autofocus="" onClick={close}>
            Close
          </button>
        }
      >
        <ReadOnlyEvent instance={instance} calendars={calendars} />
      </Sheet>
    );
  }

  return (
    <Sheet
      open
      title={target.mode === "create" ? "New event" : "Edit event"}
      size="wide"
      onClose={close}
      foot={
        <>
          {target.mode === "edit" && (
            <button
              type="button"
              className="button" data-size="md"
              data-variant="danger"
              data-side="lead"
              disabled={busy}
              onClick={() => setAsk({ action: "delete" })}
            >
              Delete
            </button>
          )}
          <button type="button" className="button" data-size="md" onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            form={FORM_ID}
            className="button" data-size="md"
            data-variant="primary"
            disabled={busy || !times.valid || !form.calendarId}
          >
            {target.mode === "create" ? "Create" : "Save"}
          </button>
        </>
      }
    >
      <form id={FORM_ID} ref={formElement} className="editor" onSubmit={onSubmit} onKeyDown={onKeyDown}>
        <div className="editor-head">
          <input
            ref={titleInput}
            className="editor-title"
            value={form.summary}
            placeholder="Add a title"
            aria-label="Title"
            aria-invalid={titleError || undefined}
            aria-describedby={titleError ? "editor-title-error" : undefined}
            data-invalid={titleError ? "" : undefined}
            data-autofocus=""
            autoComplete="off"
            onChange={(e) => {
              set("summary", e.target.value);
              if (e.target.value.trim()) setTitleError(false);
            }}
          />
          {titleError && (
            <span className="field-hint" data-error="" id="editor-title-error" role="alert">
              Give the event a title first.
            </span>
          )}
        </div>

        <div className="editor-row">
          <span className="editor-icon" title="When">
            <Icon d={CLOCK} size={16} />
          </span>
          <div className="editor-body">
            <div className="field-row">
              <input
                type="date"
                className="field-input"
                aria-label="Start date"
                value={form.startDate}
                onChange={(e) => set("startDate", e.target.value)}
              />
              {!form.allDay && (
                <input
                  type="time"
                  className="field-input"
                  aria-label="Start time"
                  value={form.startTime}
                  onChange={(e) => set("startTime", e.target.value)}
                />
              )}
              <span className="field-to">to</span>
              <input
                type="date"
                className="field-input"
                aria-label="End date"
                value={form.endDate}
                onChange={(e) => set("endDate", e.target.value)}
              />
              {!form.allDay && (
                <input
                  type="time"
                  className="field-input"
                  aria-label="End time"
                  value={form.endTime}
                  onChange={(e) => set("endTime", e.target.value)}
                />
              )}
            </div>
            <label className="field-check">
              <input type="checkbox" checked={form.allDay} onChange={(e) => set("allDay", e.target.checked)} />
              All day
            </label>
            {!times.valid && (
              <span className="field-hint" data-error="">
                That ends before it starts.
              </span>
            )}
            {recurring && (
              <span className="field-hint">
                <Icon d={REPEAT} size={13} />
                Repeats, so saving will ask what the change applies to.
              </span>
            )}
          </div>
        </div>

        <div className="editor-row">
          <span className="editor-icon" title="Organizer and guests">
            <Icon d={PEOPLE} size={16} />
          </span>
          <div className="editor-body">
            <OrganizerPicker
              calendars={organizers}
              accounts={accounts}
              value={form.calendarId}
              color={calendarColor}
              label={hasGuests ? "Calendar" : "Organizer"}
              onChange={pickOrganizer}
            />
            {(invites || form.guests.length > 0) && (
              <GuestField
                guests={form.guests}
                organizer={organizer}
                onChange={(guests) => set("guests", guests)}
                readOnly={!invites}
              />
            )}
            {instance && instance.attendees.length > 0 && (
              <span className="field-hint">{attendeeTally(instance.attendees)}</span>
            )}
          </div>
        </div>

        {(conference || invites) && (
          <div className="editor-row">
            <span className="editor-icon" title="Video call">
              <Icon d={VIDEO} size={16} />
            </span>
            <div className="editor-body">
              {conference ? (
                <div className="editor-meet">
                  <button
                    type="button"
                    className="button"
                    data-size="md"
                    data-variant="primary"
                    onClick={() => openUrl(conference.uri).catch(() => {})}
                  >
                    Join {conference.name}
                  </button>
                  <span className="editor-meet-link">{conference.label}</span>
                </div>
              ) : (
                <label className="field-check">
                  <input
                    type="checkbox"
                    checked={form.addMeet}
                    onChange={(e) => set("addMeet", e.target.checked)}
                  />
                  Add Google Meet video call
                </label>
              )}
            </div>
          </div>
        )}

        <div className="editor-row">
          <span className="editor-icon" title="Location">
            <Icon d={PIN} size={16} />
          </span>
          <div className="editor-body">
            <input
              className="field-input"
              value={form.location}
              placeholder="Add location"
              aria-label="Location"
              onChange={(e) => set("location", e.target.value)}
            />
          </div>
        </div>

        <div className="editor-row">
          <span className="editor-icon" title="Description">
            <Icon d={TEXT} size={16} />
          </span>
          <div className="editor-body">
            <textarea
              className="field-textarea"
              rows={4}
              value={form.description}
              placeholder="Add description"
              aria-label="Description"
              onChange={(e) => set("description", e.target.value)}
            />
          </div>
        </div>

        <div className="editor-row" data-secondary="">
          <span className="editor-icon" title="Colour">
            <Icon d={DROP} size={16} />
          </span>
          <div className="editor-body editor-meta">
            <ColorPicker
              value={form.colorId || null}
              onChange={(colorId) => set("colorId", colorId ?? "")}
              calendarColor={calendarColor}
            />
          </div>
        </div>
      </form>
    </Sheet>
  );
}

const SCOPES: [Scope, string, string][] = [
  ["this", "This event", "Only the occurrence you opened."],
  ["following", "This and following", "This one and every later occurrence. Earlier ones keep what they had."],
  ["all", "All events", "The whole series, including the occurrences already past."],
];

const nameOf = (calendars: readonly Calendar[], id: string): string =>
  calendars.find((c) => c.id === id)?.summary || "Unknown calendar";

/** The guests and call already on the event. No RSVP, no availability finder. */
function Guests({ instance }: { instance: Instance }) {
  const tally = attendeeTally(instance.attendees);
  const uri = instance.conference?.uri ?? null;
  const label = instance.conference?.label || instance.conference?.kind || "Join";
  if (!tally && !uri) return null;
  return (
    <>
      {uri && (
        <div className="field">
          <span className="field-label">Conference</span>
          <button
            type="button"
            className="button" data-size="md"
            data-variant="ghost"
            data-align="lead"
            onClick={() => openUrl(uri).catch(() => {})}
          >
            <Icon d={LINK} size={14} />
            {label}
          </button>
        </div>
      )}
      {tally && (
        <div className="field">
          <span className="field-label">Attendees</span>
          <span className="field-hint">{tally}</span>
          <ul className="guest-list">
            {instance.attendees.map((a) => (
              <li className="guest" key={a.email} data-response={a.responseStatus}>
                <span className="guest-dot" />
                <span className="guest-name">{a.displayName || a.email}</span>
                {a.organizer && <span className="guest-tag">organiser</span>}
                {a.optional && <span className="guest-tag">optional</span>}
                <span className="guest-response">{responseLabel(a.responseStatus)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function ReadOnlyEvent({ instance, calendars }: { instance: Instance; calendars: readonly Calendar[] }) {
  // Google's description field is HTML, so printing it as text shows the reader the markup. The
  // editable path below keeps the raw string in its textarea on purpose: rendering it there and
  // patching it back would rewrite formatting nobody touched.
  const description = useMemo(() => parseDescription(instance.description), [instance.description]);
  return (
    <>
      <p className="panel-note" data-icon="">
        <Icon d={LOCK} size={13} />
        This calendar is read only, so nothing here can be changed.
      </p>
      <div className="field">
        <span className="field-label">Summary</span>
        <span className="field-static">{eventTitle(instance)}</span>
      </div>
      <div className="field">
        <span className="field-label">When</span>
        <span className="field-static">{whenText(instance)}</span>
      </div>
      <div className="field">
        <span className="field-label">Calendar</span>
        <span className="field-static">{nameOf(calendars, instance.calendarId)}</span>
      </div>
      {instance.location && (
        <div className="field">
          <span className="field-label">Location</span>
          <span className="field-static">{instance.location}</span>
        </div>
      )}
      {description.nodes.length > 0 && (
        <div className="field">
          <span className="field-label">Description</span>
          <div className="rich" data-plain={description.plain ? "" : undefined}>
            <RichText nodes={description.nodes} />
          </div>
        </div>
      )}
      <Guests instance={instance} />
    </>
  );
}

export default EventEditor;
