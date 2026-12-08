---
"@honeybbq/teamspeak": major
---

Fix TeamSpeak 6 S3 icon paths and separate bare asset file names from transport-specific paths:

- **Breaking (`@honeybbq/teamspeak`)**: `iconFileName(id)` now returns the bare file name `icon_<id>` without a leading slash, matching `avatarFileName(uid)` and the entry names returned by `listFiles(client, asChannelID(0), "/icons")`. Callers that passed `iconFileName(id)` directly to low-level classic file commands should prepend `/` (or use `classicIconPath`, `uploadIcon`, `downloadIcon`, and `removeIcon` from `@honeybbq/teamspeak/file/classic`, which handle the classic `/icon_<id>` wire path internally).
- **S3 icons (`@honeybbq/teamspeak/file/s3`, `@experimental`)**: `uploadS3Icon`, `downloadS3Icon`, and `removeS3Icon` now address `/icons/icon_<id>` in channel 0 instead of `/icon_<id>`, matching the official TeamSpeak 6 client's S3 storage layout. Any icons previously uploaded to `/icon_<id>` under earlier beta releases can be inspected or cleaned up with `listS3Files(client, asChannelID(0))` and `deleteS3File(client, asChannelID(0), "/icon_<id>")`.
- **S3 path helpers (`@honeybbq/teamspeak/file/s3`, `@experimental`)**: Add `s3AvatarPath(uid)` (`/<avatarFileName(uid)>`) and `s3IconPath(id)` (`/icons/<iconFileName(id)>`) for composing channel-0 asset paths with `initS3FileUpload`, `initS3FileDownload`, `listS3Files`, and `deleteS3File`. Reported by ZoftTy (#230).
