# Notes inbox

A tiny inbox for quick notes. It holds only a few notes; you empty it one note at a time.

**App:** https://milanbehnam.github.io/notes-inbox/ (GitHub Pages, from `docs/`)
**API:** AWS Lambda + DynamoDB in eu-central-1 (`src/`, `template.yaml`), only callable from the Pages origin.
**Key:** in `.notes-key` locally (asked once per device). Gitignored, never commit it.

## Rules

- **Write screen:** text, type, Save. Nothing else. ⌘/Ctrl+Enter saves.
- **Limits:** if the note's type is at its own limit, the oldest note of that type moves to *forgotten*;
  otherwise, if the inbox is at `total`, the oldest note moves to *forgotten*.
- **Forgotten:** one slot only. When a new note is pushed out, the previous forgotten note is deleted for good.
- **Review:** one note at a time, oldest first. **Done**, **Discard**, or **Hold**. The forgotten note comes last.
- **Hold:** one note at most. It sits outside the inbox (doesn't count toward limits, never pushed out) and
  shows as a line at the top of review; tap it for **Done**, **Discard**, or **Back to inbox** (original time, same limits).
- **Archive:** Done and Discarded notes stay 24 hours (DynamoDB TTL), with **Restore**.
  Restore keeps the original time and follows the same limits.

## Change types and limits

Edit `CONFIG` in `template.yaml`, then deploy:

```json
{ "total": 5,
  "types": ["link", "idea", "wishlist", "reminder", "book", "quote", "todo", "question", "other"],
  "limits": { "idea": 3, "link": 2 } }
```

Removing a type keeps the notes that already have it. Editing the variable in the AWS console also works,
but the next deploy overwrites it with the value in `template.yaml`.

## Commands

```bash
git push                                                          # front end: Pages republishes docs/
sam deploy --parameter-overrides "SecretKey=$(cat .notes-key)"   # back end: deploy / update
node test.mjs                                                     # inbox rules check
node dev.mjs                                                      # local at http://localhost:8787, in-memory, key: dev-key-for-local-only
sam delete --stack-name notes-inbox                               # remove everything from AWS (deletes all notes)
```

To change the key: put a new one (16+ characters) in `.notes-key` and deploy. Every device will ask again.

## Cost

Within AWS always-free limits: Lambda (1M requests/month), DynamoDB provisioned at 5/5 units
(free up to 25/25 per region, shared with your other tables there), Function URL (no charge).
