# MPPSC IQ Question API

Separate Cloudflare Workers + D1 backend. The Telegram Mini App is not changed by this backend deployment.

## Two independent question banks

- Unit Wise: `questions`
- More Unit Wise: `more_questions`

Both banks support unit-wise list, single add, bulk import (1–500), edit, and soft delete. Each bank has separate rows and IDs.

## Endpoints

- `GET /health`
- Unit Wise public: `GET /api/questions?unit=2&limit=200`
- More Unit Wise public: `GET /api/more-questions?unit=2&limit=200`
- Unit Wise admin: `GET|POST /api/admin/questions`, `POST /api/admin/questions/bulk`, `PUT|DELETE /api/admin/questions/:id`
- More Unit Wise admin: `GET|POST /api/admin/more-questions`, `POST /api/admin/more-questions/bulk`, `PUT|DELETE /api/admin/more-questions/:id`

Admin requests require the Worker secret header `X-Admin-Key`. Never expose this key in browser JavaScript or commit it to the repository.

## Payload

`{unit,topic,question_hi,question_en,options:[A,B,C,D],correct_index,explanation_hi,explanation_en}`

`correct_index` is zero-based (A=0, B=1, C=2, D=3). Bulk requests use `{questions:[...]}`. Validation runs on the entire batch before inserts. Delete is a soft delete (`is_active=0`).

## Database safety

The existing `questions` table is retained. The separate `more_questions` table is created with `CREATE TABLE IF NOT EXISTS`; no existing rows are deleted or rewritten.
