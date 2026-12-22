# Test fixtures

Synthetic answers in the shape of the Cookidoo API and of Cookidoo's FCM pushes. Shapes follow
`docs/raw-api-requests/` and `tests/` of [miaucl/cookidoo-api](https://github.com/miaucl/cookidoo-api)
0.19.0 and the payload table of [surfingbytes/thermomix-ha](https://github.com/surfingbytes/thermomix-ha)
0.1.1 (both MIT). Names, IDs and values are made up; the `author`/`authorId` UUIDs are fake and
serve the diagnostics leak test.

`search.json` follows an answer of the live recipe search (2026-12-22), with made-up values.

Tester diagnostics files become further fixtures here, named `diag-<github-issue>.json`.

`push-*.json` are synthetic, key names from thermomix-ha and cookidoo-api `cooking_activity_from_push`.
