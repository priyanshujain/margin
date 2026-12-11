import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import { useEscapeLayer } from "@margin/core/hooks";
import { peopleList } from "../api/people";
import type { Attendee, Person } from "../ipc";
import { responseLabel } from "./overlayModel";

export interface Guest {
  email: string;
  name?: string | null;
  response?: Attendee["responseStatus"];
  organizer?: boolean;
  locked?: boolean;
}

export interface GuestFieldProps {
  guests: Guest[];
  organizer?: Guest | null;
  onChange: (guests: Guest[]) => void;
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  size?: "card" | "sheet";
}

const EMAIL = /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>().]{2,}$/;

export const isEmail = (text: string) => EMAIL.test(text);

const MAX_SUGGESTIONS = 6;

function matches(people: Person[], query: string, taken: Set<string>): Person[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const starts: Person[] = [];
  const contains: Person[] = [];
  for (const p of people) {
    if (taken.has(p.email.toLowerCase())) continue;
    const email = p.email.toLowerCase();
    const name = (p.name ?? "").toLowerCase();
    if (email.startsWith(q) || name.startsWith(q) || name.split(/\s+/).some((w) => w.startsWith(q))) starts.push(p);
    else if (email.includes(q) || name.includes(q)) contains.push(p);
  }
  return [...starts, ...contains].slice(0, MAX_SUGGESTIONS);
}

function chipTitle(g: Guest): string {
  const parts = [g.name ? `${g.name} <${g.email}>` : g.email];
  if (g.organizer) parts.push("organizer");
  if (g.response) parts.push(responseLabel(g.response));
  return parts.join(" · ");
}

export function GuestField({
  guests,
  organizer = null,
  onChange,
  disabled,
  readOnly,
  placeholder = "Add guests",
  size = "sheet",
}: GuestFieldProps) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const input = useRef<HTMLInputElement | null>(null);
  const listId = useId();

  useEffect(() => {
    if (readOnly) return;
    let live = true;
    peopleList()
      .then((list) => live && setPeople(list))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [readOnly]);

  const organizerKey = organizer?.email.toLowerCase() ?? null;
  const taken = useMemo(() => {
    const set = new Set(guests.map((g) => g.email.toLowerCase()));
    if (organizerKey) set.add(organizerKey);
    return set;
  }, [guests, organizerKey]);
  const suggestions = useMemo(() => matches(people, text, taken), [people, text, taken]);
  const open = !dismissed && suggestions.length > 0;

  useEscapeLayer(open, () => setDismissed(true));

  function add(found: Guest[]) {
    const seen = new Set(taken);
    const fresh = found.filter((g) => {
      const key = g.email.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (fresh.length > 0) onChange([...guests, ...fresh]);
  }

  function reset() {
    setText("");
    setError(null);
    setActive(0);
    setDismissed(false);
  }

  function pick(person: Person) {
    add([{ email: person.email, name: person.name }]);
    reset();
    input.current?.focus();
  }

  function commitText(): boolean {
    const email = text.trim().replace(/[,;]+$/, "");
    if (!email) return true;
    if (!isEmail(email)) {
      setError(`“${email}” is not an email address`);
      return false;
    }
    if (email.toLowerCase() === organizerKey) {
      setError(`${email} is already the organizer`);
      return false;
    }
    const known = people.find((p) => p.email.toLowerCase() === email.toLowerCase());
    add([{ email, name: known?.name ?? null }]);
    reset();
    return true;
  }

  function remove(email: string) {
    onChange(guests.filter((g) => g.email !== email));
    input.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    const key = e.key;
    if (open && (key === "ArrowDown" || key === "ArrowUp")) {
      e.preventDefault();
      const step = key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i + step + suggestions.length) % suggestions.length);
      return;
    }
    if (key === "Enter") {
      if (e.metaKey || e.ctrlKey) {
        if (text.trim() && !commitText()) e.preventDefault();
        return;
      }
      e.preventDefault();
      if (open) pick(suggestions[active] ?? suggestions[0]);
      else commitText();
      return;
    }
    if (key === "Tab" && !e.shiftKey && text.trim()) {
      if (open) {
        e.preventDefault();
        pick(suggestions[active] ?? suggestions[0]);
      } else if (!commitText()) {
        e.preventDefault();
      }
      return;
    }
    if (key === "," || key === ";") {
      e.preventDefault();
      if (open && !isEmail(text.trim())) pick(suggestions[active] ?? suggestions[0]);
      else commitText();
      return;
    }
    if (key === " ") {
      if (isEmail(text.trim())) {
        e.preventDefault();
        commitText();
      } else if (!open && text.trim()) {
        e.preventDefault();
        commitText();
      }
      return;
    }
    if (key === "Backspace" && text === "") {
      const last = [...guests].reverse().find((g) => !g.locked);
      if (last) {
        e.preventDefault();
        onChange(guests.filter((g) => g !== last));
      }
    }
  }

  function onPaste(e: ClipboardEvent<HTMLInputElement>) {
    const pasted = e.clipboardData.getData("text");
    const parts = pasted.split(/[\s,;]+/).map((p) => p.replace(/^<|>$/g, "")).filter(Boolean);
    if (parts.length < 2) return;
    e.preventDefault();
    const good = parts.filter((p) => isEmail(p) && p.toLowerCase() !== organizerKey);
    const bad = parts.filter((p) => !isEmail(p));
    const hosting = parts.some((p) => p.toLowerCase() === organizerKey);
    add(good.map((email) => ({ email })));
    setText(bad.join(" "));
    setError(
      bad.length > 0
        ? `Not email addresses: ${bad.join(", ")}`
        : hosting
          ? `${organizer?.email} is already the organizer`
          : null,
    );
  }

  return (
    <div className="guests" data-size={size} data-disabled={disabled ? "" : undefined}>
      <div
        className="guests-box"
        data-invalid={error ? "" : undefined}
        data-readonly={readOnly ? "" : undefined}
        onMouseDown={(e) => {
          if (readOnly || e.target !== e.currentTarget) return;
          e.preventDefault();
          input.current?.focus();
        }}
      >
        {organizer && (
          <span className="guest-chip" data-organizer="" data-fixed="" title={chipTitle({ ...organizer, organizer: true })}>
            {organizer.response && <span className="guest-chip-dot" />}
            <span className="guest-chip-name">{organizer.name || organizer.email}</span>
            <span className="guest-chip-tag">organizer</span>
          </span>
        )}
        {guests.map((g) => (
          <span
            key={g.email}
            className="guest-chip"
            data-response={g.response}
            data-organizer={g.organizer ? "" : undefined}
            title={chipTitle(g)}
          >
            {g.response && <span className="guest-chip-dot" />}
            <span className="guest-chip-name">{g.name || g.email}</span>
            {!g.locked && !readOnly && (
              <button
                type="button"
                className="guest-chip-remove"
                aria-label={`Remove ${g.name || g.email}`}
                tabIndex={-1}
                disabled={disabled}
                onClick={() => remove(g.email)}
              >
                <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
                </svg>
              </button>
            )}
          </span>
        ))}
        {!readOnly && (
          <input
            ref={input}
            className="guests-input"
            value={text}
            placeholder={placeholder}
            aria-label="Guests"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={listId}
            aria-invalid={error ? true : undefined}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
              setActive(0);
              setDismissed(false);
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={() => {
              setDismissed(true);
              if (text.trim() && isEmail(text.trim())) commitText();
            }}
          />
        )}
      </div>
      {open && (
        <ul className="guests-menu" id={listId} role="listbox">
          {suggestions.map((p, i) => (
            <li
              key={p.email}
              role="option"
              aria-selected={i === active}
              className="guests-option"
              data-active={i === active ? "" : undefined}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(p);
              }}
              onMouseEnter={() => setActive(i)}
            >
              <span className="guests-option-name">{p.name || p.email}</span>
              {p.name && <span className="guests-option-email">{p.email}</span>}
            </li>
          ))}
        </ul>
      )}
      {error && (
        <span className="guests-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
