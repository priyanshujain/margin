// The write half: local writes land in SQLite dirty and queued, and the push to the provider
// happens behind them.
//
// The queue is drained oldest first. Offline is not a failure, so the entry keeps its attempt count
// and waits for the network. A 412 is a lost race, so the entry is kept and surfaced but never
// retried with the etag dropped, because dropping it is exactly the clobber the check exists to
// prevent. Anything else counts an attempt, and past MAX_ATTEMPTS the entry stops being retried so
// one poisoned write cannot spin the queue forever.

use std::collections::{HashMap, HashSet};
use std::time::Instant;

use rusqlite::Connection;

use crate::dto::{EventDraft, Instance, Invite, Scope};
use margin_http::HttpError;
use crate::provider::{CalendarProvider, EventWrite, RemoteEvent, Version};
use crate::recur::EditPlan;
use crate::store::read;
use crate::store::write::{self, EventRow, OutboxRow, Tx};
use crate::store::Store;

use super::model;
use super::{with_conn, Outcome};

/// Enough attempts to ride out a transient rejection, few enough that a write the provider will
/// never accept stops being sent.
pub const MAX_ATTEMPTS: i64 = 5;
const BATCH: u32 = 20;

// -- local writes ------------------------------------------------------------------------------

#[cfg(test)]
pub fn create(conn: &Connection, draft: &EventDraft) -> Result<Instance, String> {
    create_with_invite(conn, draft, &Invite::default())
}

pub fn create_with_invite(
    conn: &Connection,
    draft: &EventDraft,
    invite: &Invite,
) -> Result<Instance, String> {
    let calendar = read::calendars(conn)?
        .into_iter()
        .find(|calendar| calendar.id == draft.calendar_id)
        .ok_or_else(|| format!("no such calendar: {}", draft.calendar_id))?;

    let zone = (!calendar.time_zone.is_empty()).then(|| calendar.time_zone.clone());
    let id = model::new_event_id();
    let mut row = model::draft_row(draft, &id, &calendar.account_id);
    row.start_tz = zone.clone();
    row.end_tz = zone.clone();

    let tx = Tx::begin(conn)?;
    write::upsert_event_dirty(conn, &row)?;
    queue(
        conn,
        "create",
        &draft.calendar_id,
        Some(&id),
        None,
        None,
        Some(EventWrite {
            attendees: (!invite.attendees.is_empty()).then(|| invite.attendees.clone()),
            add_meet: invite.add_meet.then_some(true),
            ..model::draft_write(draft, &id, zone.as_deref(), zone.as_deref())
        }),
        None,
    )?;
    tx.commit()?;

    let mut instance = model::pending_instance(
        &row,
        &calendar.color_hex,
        !model::writable(&calendar.access_role),
    );
    instance.pending = calendar.account_id != crate::local::ACCOUNT;
    Ok(instance)
}

/// Performs the plans `recur` handed back: the optimistic local write, then the queued request.
pub fn apply_plans(conn: &Connection, rows: &[EventRow], plans: &[EditPlan]) -> Result<(), String> {
    let tx = Tx::begin(conn)?;
    for plan in plans {
        match plan {
            EditPlan::PatchInstance {
                calendar_id,
                event_id,
                original_start,
                patch,
            } => {
                // Only an occurrence that is already an exception has a row to write to. The rest
                // exist solely as a rule until the provider materialises them, which it does at
                // push time, so the local half of the write waits for the next sync.
                let existing = exception(rows, calendar_id, event_id, original_start.as_deref());
                if let Some(row) = existing {
                    let mut updated = row.clone();
                    model::apply_patch(&mut updated, patch);
                    write::upsert_event_dirty(conn, &updated)?;
                }
                let master = read::event(conn, calendar_id, event_id)?;
                // A local series has no provider to materialise the occurrence, so it is done here.
                if existing.is_none()
                    && crate::local::is_local(conn, calendar_id)?
                    && let (Some(master), Some(original)) = (&master, original_start.as_deref())
                {
                    let mut row = model::local_exception(master, original)?;
                    model::apply_patch(&mut row, patch);
                    write::upsert_event(conn, &row)?;
                    continue;
                }
                let shape = existing.or(master.as_ref());
                queue(
                    conn,
                    "patch",
                    calendar_id,
                    Some(event_id),
                    original_start.as_deref(),
                    Some(Scope::This),
                    Some(write_for(patch, shape)),
                    existing.and_then(|row| row.etag.as_deref()),
                )?;
            }
            EditPlan::PatchMaster {
                calendar_id,
                event_id,
                patch,
            } => {
                let existing = read::event(conn, calendar_id, event_id)?;
                if let Some(row) = &existing {
                    let mut updated = row.clone();
                    model::apply_patch(&mut updated, patch);
                    write::upsert_event_dirty(conn, &updated)?;
                }
                queue(
                    conn,
                    "patch",
                    calendar_id,
                    Some(event_id),
                    None,
                    Some(Scope::All),
                    Some(write_for(patch, existing.as_ref())),
                    existing.as_ref().and_then(|row| row.etag.as_deref()),
                )?;
            }
            EditPlan::Split {
                calendar_id,
                event_id,
                until,
                draft,
            } => {
                let master = truncate(conn, calendar_id, event_id, until, Scope::Following)?;
                let calendar = calendar_of(conn, &draft.calendar_id);
                let zone = calendar
                    .as_ref()
                    .map(|calendar| calendar.time_zone.clone())
                    .filter(|zone| !zone.is_empty());

                let id = model::new_event_id();
                let account_id = master
                    .as_ref()
                    .map(|row| row.account_id.clone())
                    .or_else(|| calendar.map(|calendar| calendar.account_id))
                    .unwrap_or_default();
                let mut row = model::draft_row(draft, &id, &account_id);
                // The tail inherits the head's zones. `EventDraft` carries an offset and no zone,
                // and an offset alone lets the provider file the new series under the calendar's
                // zone, which puts the two halves an hour apart at the next DST transition.
                row.start_tz = master
                    .as_ref()
                    .and_then(|master| master.start_tz.clone())
                    .or_else(|| zone.clone());
                row.end_tz = master
                    .as_ref()
                    .and_then(|master| master.end_tz.clone())
                    .or(zone);
                write::upsert_event_dirty(conn, &row)?;
                queue(
                    conn,
                    "create",
                    &draft.calendar_id,
                    Some(&id),
                    None,
                    Some(Scope::Following),
                    Some(model::draft_write(
                        draft,
                        &id,
                        row.start_tz.as_deref(),
                        row.end_tz.as_deref(),
                    )),
                    None,
                )?;
            }
            EditPlan::CancelInstance {
                calendar_id,
                event_id,
                original_start,
            } => {
                let existing = exception(rows, calendar_id, event_id, original_start.as_deref());
                if let Some(row) = existing {
                    let mut updated = row.clone();
                    updated.status = "cancelled".to_string();
                    write::upsert_event_dirty(conn, &updated)?;
                } else if let (Some(master), Some(original)) =
                    (read::event(conn, calendar_id, event_id)?, original_start.as_deref())
                {
                    // An occurrence that is only a rule has no row to cancel, so the rule drops it.
                    let mut updated = master;
                    updated.recurrence = crate::recur::exclude_occurrence(&updated.recurrence, original)?;
                    write::upsert_event_dirty(conn, &updated)?;
                }
                queue(
                    conn,
                    "delete",
                    calendar_id,
                    Some(event_id),
                    original_start.as_deref(),
                    Some(Scope::This),
                    None,
                    existing.and_then(|row| row.etag.as_deref()),
                )?;
            }
            EditPlan::TruncateMaster {
                calendar_id,
                event_id,
                until,
            } => {
                truncate(conn, calendar_id, event_id, until, Scope::Following)?;
            }
            EditPlan::DeleteMaster {
                calendar_id,
                event_id,
            } => {
                let existing = read::event(conn, calendar_id, event_id)?;
                write::delete_event(conn, calendar_id, event_id)?;
                if crate::local::is_local(conn, calendar_id)? {
                    write::delete_exceptions(conn, calendar_id, event_id)?;
                }
                queue(
                    conn,
                    "delete",
                    calendar_id,
                    Some(event_id),
                    None,
                    Some(Scope::All),
                    None,
                    existing.as_ref().and_then(|row| row.etag.as_deref()),
                )?;
            }
        }
    }
    tx.commit()
}

/// Rewrites the master's rule to stop at `until` and queues that patch. Returns the row it found,
/// which is where a split gets the account for the new master.
fn truncate(
    conn: &Connection,
    calendar_id: &str,
    event_id: &str,
    until: &str,
    scope: Scope,
) -> Result<Option<EventRow>, String> {
    let existing = read::event(conn, calendar_id, event_id)?;
    let recurrence = existing
        .as_ref()
        .map(|row| crate::recur::truncate_recurrence(&row.recurrence, until))
        .unwrap_or_default();
    if let Some(row) = &existing {
        let mut updated = row.clone();
        updated.recurrence = recurrence.clone();
        write::upsert_event_dirty(conn, &updated)?;
    }
    queue(
        conn,
        "patch",
        calendar_id,
        Some(event_id),
        None,
        Some(scope),
        Some(model::recurrence_write(&recurrence)),
        existing.as_ref().and_then(|row| row.etag.as_deref()),
    )?;
    Ok(existing)
}

fn exception<'a>(
    rows: &'a [EventRow],
    calendar_id: &str,
    event_id: &str,
    original_start: Option<&str>,
) -> Option<&'a EventRow> {
    rows.iter().find(|row| {
        row.calendar_id == calendar_id
            && row.recurring_event_id.as_deref() == Some(event_id)
            && row.original_start.as_deref() == original_start
    })
}

fn calendar_of(conn: &Connection, calendar_id: &str) -> Option<crate::dto::Calendar> {
    read::calendars(conn)
        .ok()?
        .into_iter()
        .find(|calendar| calendar.id == calendar_id)
}

/// A patch keeps the shape of the row it is patching: its all-day flag and its zones, neither of
/// which the patch itself is obliged to restate.
fn write_for(patch: &crate::dto::EventPatch, row: Option<&EventRow>) -> EventWrite {
    model::patch_write(
        patch,
        row.map(|row| row.all_day).unwrap_or(false),
        row.and_then(|row| row.start_tz.as_deref()),
        row.and_then(|row| row.end_tz.as_deref()),
    )
}

fn scope_name(scope: Scope) -> &'static str {
    match scope {
        Scope::This => "this",
        Scope::Following => "following",
        Scope::All => "all",
    }
}

#[allow(clippy::too_many_arguments)]
fn queue(
    conn: &Connection,
    op: &str,
    calendar_id: &str,
    event_id: Option<&str>,
    original_start: Option<&str>,
    scope: Option<Scope>,
    payload: Option<EventWrite>,
    etag: Option<&str>,
) -> Result<(), String> {
    // A write to a local calendar is final once the row is down. Nothing is left to send.
    if crate::local::is_local(conn, calendar_id)? {
        if let Some(event_id) = event_id {
            write::clear_dirty(conn, calendar_id, event_id)?;
        }
        return Ok(());
    }
    let payload = payload
        .map(|write| serde_json::to_string(&write))
        .transpose()
        .map_err(|e| e.to_string())?;
    write::enqueue(
        conn,
        &OutboxRow {
            op: op.to_string(),
            calendar_id: calendar_id.to_string(),
            event_id: event_id.map(str::to_string),
            original_start: original_start.map(str::to_string),
            scope: scope.map(|scope| scope_name(scope).to_string()),
            payload,
            etag: etag.map(str::to_string),
            ..Default::default()
        },
    )?;
    Ok(())
}

// -- the drain ---------------------------------------------------------------------------------

pub async fn drain(store: &Store, provider: &impl CalendarProvider, deadline: Instant) -> Outcome {
    let mut outcome = Outcome::default();
    let accounts = match with_conn(store, calendar_accounts) {
        Ok(accounts) => accounts,
        Err(error) => {
            outcome.error = Some(error);
            return outcome;
        }
    };

    // One attempt per entry per drain. Without this a queue that is making progress would burn a
    // failing entry's whole attempt budget in a single pass.
    let mut attempted: HashSet<i64> = HashSet::new();

    while Instant::now() < deadline {
        let queued = match with_conn(store, |conn| write::peek_outbox(conn, BATCH)) {
            Ok(queued) => queued,
            Err(error) => {
                outcome.error = Some(error);
                return outcome;
            }
        };
        let mut pending: Vec<OutboxRow> = Vec::new();
        for row in queued {
            if attempted.contains(&row.id) {
                continue;
            }
            if row.attempts >= MAX_ATTEMPTS {
                let reason = row.last_error.clone().unwrap_or_else(|| "it kept failing".to_string());
                give_up(store, &row, &reason, &mut outcome);
                continue;
            }
            pending.push(row);
        }
        if pending.is_empty() {
            break;
        }

        for row in pending {
            if Instant::now() >= deadline {
                return outcome;
            }
            attempted.insert(row.id);

            let Some(account_id) = accounts.get(&row.calendar_id) else {
                // The calendar is gone, so the write has nowhere to land and nothing to retry
                // against.
                margin_log::note("push", &format!("{} dropped: {} has no account", describe_row(&row), row.calendar_id));
                let _ = with_conn(store, |conn| write::dequeue(conn, row.id));
                continue;
            };

            if with_conn(store, |conn| waiting_for_resync(conn, &row)).unwrap_or(false) {
                continue;
            }

            match push_one(store, provider, account_id, &row).await {
                Ok(()) => {
                    margin_log::note("push", &format!("{} ok", describe_row(&row)));
                    let _ = with_conn(store, |conn| write::dequeue(conn, row.id));
                    outcome.changed = true;
                    // A push can rewrite the entries behind it, so the rest of the batch is stale.
                    break;
                }
                Err(HttpError::Offline(_) | HttpError::Dropped(_)) => {
                    // Not a failure, so no attempt is counted and nothing is surfaced. The queue is
                    // the reason this app works on a plane.
                    outcome.offline = true;
                    return outcome;
                }
                Err(error) => {
                    let message = super::describe(&error);
                    margin_log::note(
                        "push",
                        &format!("{} failed, attempt {}: {message}", describe_row(&row), row.attempts + 1),
                    );
                    if row.attempts + 1 >= MAX_ATTEMPTS {
                        give_up(store, &row, &message, &mut outcome);
                    } else {
                        let _ = with_conn(store, |conn| {
                            write::mark_attempt_failed(conn, row.id, &message)
                        });
                        outcome.error.get_or_insert(message);
                    }
                }
            }
        }
    }

    outcome
}

/// While a calendar is read again from scratch its rows are briefly missing, and an occurrence
/// write that needs its master would burn its attempts on that gap. It waits for the resync instead.
fn waiting_for_resync(conn: &Connection, row: &OutboxRow) -> Result<bool, String> {
    let (Some(_), Some(event_id)) = (row.original_start.as_deref(), row.event_id.as_deref()) else {
        return Ok(false);
    };
    if read::event(conn, &row.calendar_id, event_id)?.is_some() {
        return Ok(false);
    }
    Ok(read::sync_targets(conn)?
        .into_iter()
        .any(|target| target.calendar_id == row.calendar_id && target.sync_token.is_none()))
}

/// Drops a write the provider will not take and puts the event back to what the provider has: a
/// create that never landed is removed, anything else is marked clean and its calendar read again.
fn give_up(store: &Store, row: &OutboxRow, reason: &str, outcome: &mut Outcome) {
    let summary = with_conn(store, |conn| {
        let event = match row.event_id.as_deref() {
            Some(id) => read::event(conn, &row.calendar_id, id)?,
            None => None,
        };
        let tx = Tx::begin(conn)?;
        write::dequeue(conn, row.id)?;
        if let Some(id) = row.event_id.as_deref() {
            if row.op == "create" {
                write::delete_event(conn, &row.calendar_id, id)?;
            } else {
                write::clear_dirty(conn, &row.calendar_id, id)?;
                write::reset_sync_token(conn, &row.calendar_id)?;
            }
        }
        tx.commit()?;
        Ok(event.map(|e| e.summary).filter(|s| !s.is_empty()))
    });
    margin_log::note("push", &format!("{} dropped: {reason}", describe_row(row)));
    let name = summary.ok().flatten().unwrap_or_else(|| "an event".to_string());
    let line = format!("Could not save your change to “{name}”: {reason}");
    if !outcome.dropped.contains(&line) {
        outcome.dropped.push(line);
    }
    outcome.changed = true;
}

fn describe_row(row: &OutboxRow) -> String {
    format!(
        "{} {} {}",
        row.op,
        row.calendar_id,
        row.event_id.as_deref().unwrap_or("-")
    )
}

async fn push_one(
    store: &Store,
    provider: &impl CalendarProvider,
    account_id: &str,
    row: &OutboxRow,
) -> Result<(), HttpError> {
    match row.op.as_str() {
        "create" => {
            let write = payload(row)?;
            match provider.create(account_id, &row.calendar_id, &write).await {
                Ok(raw) => land(store, &row.calendar_id, account_id, &raw),
                // The id was chosen locally, so a retry of a create whose response never arrived
                // collides with itself. The event is there, which is what was wanted.
                Err(HttpError::Conflict) => clear(store, row),
                Err(error) => Err(error),
            }
        }
        "patch" => {
            let write = payload(row)?;
            let Some((event_id, version)) = resolve(provider, account_id, row).await? else {
                return detach(store, provider, account_id, row, &write).await;
            };
            let raw = provider
                .update(account_id, &row.calendar_id, &event_id, &write, version.as_ref())
                .await?;
            land(store, &row.calendar_id, account_id, &raw)?;
            clear(store, row)
        }
        "delete" => {
            let Some((event_id, version)) = resolve(provider, account_id, row).await? else {
                exclude(store, provider, account_id, row).await?;
                return clear(store, row);
            };
            provider
                .delete(account_id, &row.calendar_id, &event_id, version.as_ref())
                .await?;
            with_conn(store, |conn| {
                write::delete_event(conn, &row.calendar_id, &event_id)
            })
            .map_err(HttpError::Other)?;
            clear(store, row)
        }
        other => Err(HttpError::Other(format!("unknown queued write: {other}"))),
    }
}

/// `EditPlan::PatchInstance` carries the original start rather than an instance id because the id
/// is the provider's to give. This is where it is asked for, at push time, rather than assembled by
/// hand. None means the provider has no such instance, which for Google past its expansion limit is
/// every occurrence.
async fn resolve(
    provider: &impl CalendarProvider,
    account_id: &str,
    row: &OutboxRow,
) -> Result<Option<(String, Option<Version>)>, HttpError> {
    let event_id = row
        .event_id
        .clone()
        .ok_or_else(|| HttpError::Other("a queued write with no event".to_string()))?;
    let queued = row.etag.clone().map(Version);
    let Some(original_start) = row.original_start.as_deref() else {
        return Ok(Some((event_id, queued)));
    };
    let instance = provider
        .occurrence(account_id, &row.calendar_id, &event_id, original_start)
        .await?;
    Ok(instance.map(|instance| {
        let version = queued.or(instance.version);
        (instance.id, version)
    }))
}

/// Drops the occurrence from the master's rule with an EXDATE and lands the master that comes back.
async fn exclude(
    store: &Store,
    provider: &impl CalendarProvider,
    account_id: &str,
    row: &OutboxRow,
) -> Result<(), HttpError> {
    let (master, original_start) = occurrence_of(store, row)?;
    let recurrence = crate::recur::exclude_occurrence(&master.recurrence, &original_start)
        .map_err(HttpError::Other)?;
    let raw = provider
        .update(
            account_id,
            &row.calendar_id,
            &master.id,
            &model::recurrence_write(&recurrence),
            None,
        )
        .await?;
    land(store, &row.calendar_id, account_id, &raw)
}

/// An edit to an occurrence the provider will not hand out becomes a one-off in its place: the occurrence
/// is excluded from the series and a standalone event carrying the edit is created at its spot.
/// Excluding first makes a retry safe: the EXDATE is idempotent and the insert has not happened.
async fn detach(
    store: &Store,
    provider: &impl CalendarProvider,
    account_id: &str,
    row: &OutboxRow,
    patch: &EventWrite,
) -> Result<(), HttpError> {
    let (master, original_start) = occurrence_of(store, row)?;
    let mut write = model::occurrence_write(&master, &original_start).map_err(HttpError::Other)?;
    exclude(store, provider, account_id, row).await?;
    write.overlay(patch);
    let raw = provider.create(account_id, &row.calendar_id, &write).await?;
    land(store, &row.calendar_id, account_id, &raw)?;
    with_conn(store, |conn| write::retarget(conn, row, &raw.id)).map_err(HttpError::Other)
}

fn occurrence_of(store: &Store, row: &OutboxRow) -> Result<(EventRow, String), HttpError> {
    let event_id = row.event_id.as_deref().unwrap_or_default();
    let original_start = row.original_start.clone().unwrap_or_default();
    let master = with_conn(store, |conn| read::event(conn, &row.calendar_id, event_id))
        .map_err(HttpError::Other)?
        .ok_or_else(|| {
            HttpError::Other(format!(
                "that occurrence of {event_id} is no longer in the series"
            ))
        })?;
    Ok((master, original_start))
}

fn payload(row: &OutboxRow) -> Result<EventWrite, HttpError> {
    let raw = row
        .payload
        .as_deref()
        .ok_or_else(|| HttpError::Other(format!("the queued {} carries no body", row.op)))?;
    serde_json::from_str(raw).map_err(|e| HttpError::Other(e.to_string()))
}

/// The response is the truth, so it replaces the optimistic row rather than merely clearing its
/// dirty flag: the provider fills in the version, the id normalisation and anything it rewrote.
fn land(
    store: &Store,
    calendar_id: &str,
    account_id: &str,
    raw: &RemoteEvent,
) -> Result<(), HttpError> {
    let row = model::event_row(raw, calendar_id, account_id);
    with_conn(store, |conn| write::upsert_event(conn, &row)).map_err(HttpError::Other)
}

fn clear(store: &Store, row: &OutboxRow) -> Result<(), HttpError> {
    let Some(event_id) = row.event_id.as_deref() else {
        return Ok(());
    };
    with_conn(store, |conn| {
        write::clear_dirty(conn, &row.calendar_id, event_id)
    })
    .map_err(HttpError::Other)
}

fn calendar_accounts(conn: &Connection) -> Result<HashMap<String, String>, String> {
    Ok(read::calendars(conn)?
        .into_iter()
        .map(|calendar| (calendar.id, calendar.account_id))
        .collect())
}
