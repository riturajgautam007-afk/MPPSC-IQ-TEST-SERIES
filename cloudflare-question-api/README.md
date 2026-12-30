# MPPSC IQ Question API (separate from the live Mini App)

This folder is a new, isolated Cloudflare Workers + D1 backend. It does not modify the existing Telegram Mini App files.

## Deploy
1. In Cloudflare, create a D1 database named `mppsc-iq-question-bank`.
2. Replace `REPLACE_WITH_D1_DATABASE_ID` in wrangler.toml with the database ID.
3. From this folder run `npx wrangler d1 execute mppsc-iq-question-bank --remote --file=./schema.sql`.
4. Set the Worker secret: `npx wrangler secret put ADMIN_KEY` (use a long random value; never commit it).
5. Deploy: `npx wrangler deploy`.

## API
- `GET /health` public health check.
- `GET /api/questions?unit=2&limit=200` public active questions.
- Admin requests require `X-Admin-Key`.
- `GET /api/admin/questions?unit=2` list.
- `POST /api/admin/questions` create.
- `PUT /api/admin/questions/:id` update.
- `DELETE /api/admin/questions/:id` soft-delete.

Question payload: `{unit,topic,question_hi,question_en,options:[A,B,C,D],correct_index,explanation_hi,explanation_en}`. correct_index is 0-based.

The live Mini App is intentionally not connected or edited in this phase. Once the API is deployed and verified, its integration can be planned as a separate, explicitly approved change.

Cloudflare Pages/Workers build trigger: backup-app branch deployment check.
