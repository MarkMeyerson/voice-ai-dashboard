# Supabase auth email templates

These are copies. Supabase sends what is saved in the dashboard, so after a change here, paste it
there: Authentication > Emails > Templates. Saving takes effect at once for the whole project.

| Dashboard template | File | Subject |
|---|---|---|
| Reset password | `recovery.html` | `Reset your VoiceDesk password` |
| Magic link | `magic-link.html` | `Your VoiceDesk sign-in link` |

Rules for these templates:
- Link to `/auth/confirm` with `{{ .TokenHash }}`. Do not use `{{ .ConfirmationURL }}`: it is used up by
  the first program that opens it, including a mail scanner, and it does not reach our reset form.
- Links always point at the Site URL (the live site). To test a preview deployment, replace the
  host in the link by hand and keep everything after it.
- `next` is not used by the current page, which decides by `type`. It is kept so the same link
  also works on the version of the site before the button page.
