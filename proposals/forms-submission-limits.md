---
title: Submission limits for forms
type: feature-plan
status: proposed
authors:
  - Storm (@Stormster)
discussion: https://github.com/emdash-cms/emdash/discussions/4166
created: 2026-10-26
---

# Submission limits for forms

## Problem and user case

Organizers use forms to take signups for things with a fixed number of places: a camp with 30 beds, a workshop with 12 seats, an event with a capacity cap. The forms plugin (`@emdash-cms/plugin-forms`) accepts every valid submission, so it can't stop at 30. Organizers have to watch the inbox, then pause the form by hand. By then they may have accepted more people than they can take.

Hiding the submit button isn't enough. Signups for a camp often open at a set time, and many visitors submit within the same second. When two visitors submit for the last place at the same moment, both get in unless the server enforces the limit.

## Proposed behavior

An organizer sets **Maximum submissions** on a form. Each submission in the form's inbox takes one place. When every place is taken, the form closes: visitors see a message saying it's full instead of the form, and the server rejects any further submissions.

Worked example: a form has a limit of 30 and 29 submissions. Two visitors submit at the same moment. One gets the normal confirmation. The other sees "This form is full", and nothing they entered is saved. The inbox shows 30 submissions. If signups open with 30 places and 50 visitors submit within the same second, 30 are accepted and 20 see the full message. If one of the 30 fails after taking its place, for example because its file upload fails, that place is given back and goes to the next visitor.

In the form editor's settings:

- **Maximum submissions** is a number field. Empty means no limit, which is the default and how existing forms keep working. Next to it the editor shows how many places are taken, for example "12 of 30 places taken".
- **Message when full** is the text visitors see once the form is full. It defaults to "This form is full."
- **Show remaining places** shows visitors how many places are left, for example "3 places left", above the form. It is off by default.
- If the form also deletes old submissions automatically (retention), the editor notes: "Deleting old submissions frees their places."
- If more places are taken than there are submissions in the inbox, the editor shows both numbers and a **Recount places** button that sets places taken to the inbox count.

What counts as a place:

- Each submission in the inbox takes one place, including read and archived submissions.
- Deleting a submission frees its place. Retention cleanup deletes submissions too, so it also frees places.
- Submissions that never reach the inbox don't take a place: spam caught by the honeypot or Turnstile, submissions that fail validation or the file checks, and submissions whose file upload or save fails.

Changing the limit:

- Raising the limit, or clearing it, reopens a full form straight away.
- Lowering the limit below the number of places taken closes the form. Existing submissions are kept.
- Duplicating a form copies its limit. The copy starts with no submissions, so all its places are free.

On the site:

- A full form shows the organizer's message where the form would be. It does not disappear the way a paused form does.
- A visitor who opened the page while places were left, and submits after the form filled up, gets the same message in the form's error area. Nothing they entered is saved.
- The forms list in the admin shows "12 / 30" in the Submissions column for forms with a limit.

## Goals

- Never accept more submissions than the limit, including when many visitors submit at the same moment, on every supported database. The exceptions, each limited to a short window, are described under [Errors and edge cases](#errors-and-edge-cases).
- When more visitors submit at once than there are places, accept as many as there are places, less any accepted submission that fails afterwards.
- Tell visitors plainly when a form is full, both on page load and at submit time.
- Give organizers a setting they can predict without reading documentation: one number, and a count of places taken.
- Leave existing forms, forms without a limit, and the existing `submissionCount` unchanged.
- Add no database queries to public page renders.

## Non-goals

- Waitlists, or moving people up when someone cancels.
- Different limits per option, such as per session or per ticket type.
- Submissions that take more than one place, such as a "number of attendees" field.
- One submission per person or per email address.
- Opening or closing a form on a schedule.
- Holding a place while a visitor fills the form in.
- Payments.

## Interfaces and compatibility

### Settings

`FormSettings` gains three optional fields: `maxSubmissions` (an integer of at least 1, or absent for no limit), `fullMessage` (a string), and `showRemaining` (a boolean, default `false`). The create and update route schemas accept them. Because the update route merges settings over the stored ones, the update schema accepts `maxSubmissions: null` to clear a limit, the same way an empty string clears `redirectUrl` today. A form without `maxSubmissions` behaves exactly as it does today. No migration is needed, because settings live in the form's existing storage document.

### Places taken

The form document gains a `placesTaken` number. Only forms with a limit maintain it, and only the limit uses it. `submissionCount` stays as it is: recounted from the stored submissions after every save, delete and retention cleanup, and shown in the admin as the number of submissions.

The limit needs its own number because a count of stored submissions can't enforce it. A submission that has passed the limit check but isn't saved yet doesn't appear in a count, so two visitors can both pass a check against 29 of 30. Checking after the save instead, and deleting your own submission when the count is over the limit, never overshoots, but visitors submitting together see each other's not-yet-deleted submissions and back out together: a rush for 30 places can accept far fewer than 30. `placesTaken` counts a submission from the moment it passes the check, so a single guarded update decides each place.

`placesTaken` is never correctly lower than the number of stored submissions, because a submission takes its place before it is saved and gives it back only if it wasn't saved. That makes raising it safe at any time. Whenever the plugin recounts `submissionCount` for a form with a limit (after a save, a delete or retention cleanup), it also raises `placesTaken` to that count if it is lower. This corrects every drift in the direction that could let a form overshoot, without the organizer doing anything.

`placesTaken` is set in these cases:

- **Creating a form with a limit** sets it to 0.
- **Duplicating a form** sets the copy's `placesTaken` to 0, like its `submissionCount`.
- **Setting a limit** on a form that had none counts the stored submissions first, then writes `maxSubmissions` and `placesTaken` in one `updateIf`, so the limit never applies against a missing or stale value.
- **Recount places** sets it to the count of stored submissions. This lowers it when a place leaked (see [Process stopped after taking a place](#errors-and-edge-cases)).
- **Clearing the limit** stops maintaining it. Setting a limit again recounts it.

### Submit route

For a form with a limit, the submit handler takes a place after the paused check, spam protection, validation, and the file type and size checks, and before uploading files or saving the submission.

1. **Early check.** If the form read at the start of the request already has `placesTaken` at or above `maxSubmissions`, the handler rejects the submission without writing anything. The check doesn't use `submissionCount`: two recounts that finish out of order can leave it one too high until the next recount, and a full-looking `submissionCount` would then turn visitors away while places are free.
2. **Take a place.** One guarded `updateIf` on the form adds 1 to `placesTaken` only while the form is `active` and `placesTaken` is below `maxSubmissions`. `updateIf` runs the guard and the increment as a single `UPDATE … WHERE` statement, so concurrent submissions can't both take the last place.
3. **When the guard fails,** the handler reads the form again to choose the response: `FORM_PAUSED` if it was paused, not found if it was deleted, otherwise `FORM_FULL`.
4. **Give a place back** by subtracting 1 when the upload or the save throws. Once the save has succeeded, the handler keeps the place, even if a later step such as the `submissionCount` write fails.
5. **After the save,** the handler recounts `submissionCount` as it does today and raises `placesTaken` to that count if it is lower.

A form without a limit skips these steps and behaves as it does today. Notifications, the autoresponder and the webhook run after the save, as today, so a rejected submission sends none of them.

### Deletes and retention cleanup

For a form with a limit, deleting a submission subtracts 1 from `placesTaken` when the delete removed a row, and retention cleanup subtracts the number of rows each batch removed. If subtracting would take `placesTaken` below 0, the handler sets it to 0. Both then recount `submissionCount` as they do today and raise `placesTaken` to that count if it is lower.

### Errors, public route, embed and admin

- **New error code.** A full form returns `FORM_FULL` with HTTP 409 and the form's `fullMessage`. `FORM_PAUSED` (410) is unchanged.
- **Public definition route.** The route that serves a form to the site embed adds a `full` flag (`placesTaken` at or above `maxSubmissions`), `fullMessage` when the form is full, and `remaining` when `showRemaining` is on. All three come from the form document the route already reads, so public pages make no extra queries. The public definition validator gains the same fields.
- **Embed and client.** `FormEmbed.astro` renders `fullMessage` instead of the form when `full` is set, and shows the remaining count when it is present. The client script currently shows a generic error for any rejected submission. It gains a case that reads the error code and shows the `FORM_FULL` message in the existing status region.
- **Admin.** The form editor's Settings section gains the three fields and the "places taken" figure. When the editor opens a form with a limit, it counts the stored submissions and shows **Recount places** if `placesTaken` is higher. The forms list shows "taken / limit". New admin strings go through Lingui, like the rest of the form editor. The site embed's text stays in English, as its existing text does. New layout uses logical (RTL-safe) classes, as the plugin already does.

### Rolling back

Older plugin versions ignore the new settings fields and `placesTaken`, so after a downgrade forms accept submissions without a limit and keep working. The stored limit stays in the form's settings and applies again after upgrading. Submissions accepted while downgraded don't raise `placesTaken`. Submissions that take a place before the first recount after upgrading are checked against the lower value and can be accepted; that recount raises `placesTaken` to the stored count, and the guard rejects later submissions. While downgraded the form enforced no limit at all, so it may already hold more submissions than its limit.

## Errors and edge cases

- **Last place and rushes.** Concurrent submissions resolve in the guarded update, so at most as many succeed as there are places left. The others get `FORM_FULL` before uploading files or saving anything. A submission that takes a place and then fails gives it back, and a later visitor can take it.
- **Cached pages.** A page cached while places were left still shows the form and the old remaining count. The submit check is authoritative: a late visitor gets the full message at submit time.
- **Process stopped after taking a place.** If the process stops after taking a place and before saving or giving it back, for example when a Worker is killed, that place stays taken. The form then fills one place early, never late. The editor shows the difference, and **Recount places** fixes it.
- **Delete overlapping a save.** If a delete or retention cleanup lands between a save's recount and its raise, the raise can put back the places the delete freed, leaving `placesTaken` higher than the inbox by up to the number of submissions deleted. The form fills that many places early and turns visitors away while it has room. The editor shows the difference, and **Recount places** fixes it. Retention cleanup runs weekly, so the overlap needs a submission arriving during that run.
- **Save reported as failed but committed.** If the database commits the save but the handler sees an error, for example a lost response on D1, the handler gives the place back while the submission is stored. The next recount after a save, delete or cleanup raises `placesTaken` again. Until then, the form can accept one more than its limit.
- **Recount places while visitors submit.** **Recount places** can't see a submission that has taken a place but isn't saved yet. Pressing it while such a submission is in progress can leave `placesTaken` one lower per submission in progress, and the form can accept that many more than its limit before the next recount raises it. The note next to the button says to use it when the form isn't receiving submissions.
- **Limit changed during a submission.** The handler checks against the limit it read when the request started. A submission already in progress when an organizer lowers the limit can still take a place under the old limit. A submission already in progress when an organizer sets a limit on a form that had none doesn't take a place, and its own recount doesn't raise `placesTaken`, because it read the form before the limit existed. `placesTaken` stays one too low until the next submission's recount raises it, and the form can accept one more than its limit in that window.
- **Paused during a submission.** For a form with a limit, the guard also requires the form to be `active`, so a submission that started before an organizer paused the form gets `FORM_PAUSED` when it tries to take a place.
- **Retries on PostgreSQL.** At the default READ COMMITTED isolation, PostgreSQL re-checks the guard for the submission that loses a race, which then gets `FORM_FULL`. At a stricter isolation level the losing statement fails with a serialization error instead; it never takes a place, and the handler retries the guarded update once. If the retry also fails, the visitor gets HTTP 503 with a message to try again.
- **Spam.** The honeypot returns a silent success before taking a place, so bots never use places.
- **Paused and full.** A paused form stays hidden on the site whatever its count. Resuming a full form shows the full message.
- **Invalid limits.** A limit of 0 or less, or a non-integer, fails validation with the existing `VALIDATION_ERROR`. Clearing the field removes the limit.

## Verification

- Concurrency tests on real plugin storage (SQLite): at 29 of 30, two overlapping submissions produce one acceptance and one `FORM_FULL`; at 0 of 30, 50 overlapping submissions produce exactly 30 acceptances. In both, `placesTaken` and the stored submissions end equal.
- Tests that a failed upload and a failed save each give their place back, that a failure after a successful save keeps the place, that a rejected file type or size uses no place, that a honeypot hit doesn't take one, and that a submission to a form paused mid-request gets `FORM_PAUSED`.
- Tests that deleting a submission and retention cleanup free places without going below 0, and that a recount after each raises a `placesTaken` that was too low.
- Tests that creating a form with a limit starts `placesTaken` at 0, that duplicating a form resets it to 0, that setting a limit on a form with submissions starts it at the inbox count, and that **Recount places** fixes a leaked place.
- Tests for raising, lowering, and clearing the limit (`null`), and the paused-and-full combination.
- A test that a form whose `placesTaken` is lower than its stored submissions, as after a downgrade, rejects submissions once the first recount has raised it.
- Tests that forms without a limit write no `placesTaken` and that `submissionCount` behaves as it does today.
- A test that the public definition route returns `full`, `fullMessage` and `remaining` from the form it already reads, with no extra query.
- Embed render tests for the full message and the remaining count, and a client test for the `FORM_FULL` message.
- Admin tests for the new settings, the "taken / limit" column, and the recount note and button.
- A manual pass on a local site: fill a form to its limit with simultaneous submissions, and check the editor, the embed, and the error message at phone width, with the admin in a right-to-left language, and with a screen reader.

## Open questions

- Should a full form return 409, or 410 like a paused form?
- Should "Show remaining places" show the exact number at all times, or only when few places are left?
- Should archived submissions keep taking a place, or should archiving free it?
- Should **Recount places** stay a button the organizer presses, or should the editor lower `placesTaken` automatically when the form has had no submissions for a while?
