# Where the voice protocol puts a command's answer

Measured against TS3 3.13.8 and TS6 6.0.0-beta13.1 as Server Admin. The two
answer identically, command for command. Re-run the measurement with
`scripts/probe-response-shapes.mts`.

## Three shapes

ServerQuery answers a query with nameless data rows followed by `error`. The
voice protocol — the one a real TeamSpeak client speaks, and this SDK — uses
three shapes:

1. **Nameless rows**, as ServerQuery does: `channellist`, `clientinfo`,
   `serverinfo` and the like.
2. **A named notification before the `error`**: `servergrouplist` answers with
   `notifyservergrouplist`, `clientgetuidfromclid` with
   `notifyclientuidfromclid`. Most administrative lists work this way.
3. **A named notification after the `error`**: `ftinitupload` succeeds, and
   only then does `notifystartupload` arrive with the transfer key. It echoes
   the request's `clientftfid`, which is the only link between the two. A
   refusal arrives the same way, as `notifystatusfiletransfer` with a non-zero
   `status`.

Notifications carry no `return_code`, so nothing on the wire says which command
one answers. The two stream notifications that answer `setupstream` and
`requeststreaminfo` are the exceptions and echo it, as do the answers to the
TeamSpeak 6 S3 file transfer commands (below). For stable core commands, that
pairing is recorded in `src/core/command/responses.ts`, which the client consults
for every command it sends (including raw lines passed to `exec`). Experimental
subpaths (`@honeybbq/teamspeak/file/s3` and `@honeybbq/teamspeak/stream`) own
their own command/notification tables (`S3CommandName`/`S3NotificationName`,
`StreamCommandName`/`StreamNotificationName`) and attach their response rules
per request via the package-internal `withVoiceResponse` symbol, which
`Client.send` captures before running `commandMiddleware`.

The same notification can also arrive unprompted — `notifyservergrouplist`
after someone else edits a group, `notifychannelcreated` for every channel
anyone creates — so it is still dispatched as an event, and `channelcreate`
keeps only the row whose `invokerid` is this client.

### Answers that are also sent unprompted

`notifyclientupdated` goes out whenever any client changes state, the client's
own mute broadcast included, `notifyconnectioninfo` for any client asked about,
and `notifychanneledited` whenever any channel is edited. A command answered by
one of them can therefore receive a row meant for someone else: measured on both
servers, a `clientgetvariables clid=<other>` sent while a third client changed
its mute state came back with that client's row in front of the answer.

The answer echoes the key the request carried, so the table names it and a row
that carries the key with another value is not an answer. For
`channelgetdescription` (`cid`) that is the `echoKey`: a row without the key is
taken, and so is every row when the request did not carry it. For
`clientgetvariables` and `getconnectioninfo` (`clid`) the row is matched on the
key wherever it falls against the command's `error`, as the servers may send the
`error` first (TeamSpeak 6, with other commands in flight). The other entries are either not sent
unprompted, or send no key the request could echo: `servergetvariables`,
`serverrequestconnectioninfo` and the group lists answer with rows that name no
request value.

### A correction

An earlier version of this document said the voice protocol answers these
commands with `ok` and no data, and the SDK returned empty lists to match. The
data was there. The client routed every `notify*` line to its event handlers,
so the rows never reached the command waiting for them, and a raw dump of
nameless rows showed exactly what that bug predicted. `createServerGroup`
returned the first group on the server rather than the new one for a related
reason: the answer is the whole group list.

## Instance-level commands

`hostinfo`, `instanceinfo`, `bindinglist`, `serveridgetbyport` and
`permidgetbyname` answer error 2568 even for Server Admin. They need
`b_serverinstance_*` permissions, which no virtual-server group holds by
default and which only a ServerQuery admin can grant. Once granted they work
over the voice protocol with nameless rows.

`messageadd`, `customset`, `customdelete`, `apikeydel` and `queryloginadd` answer with
nothing; `custominfo` and `customsearch` answer with nameless rows, and `banfind`
(TS6 only) with `notifybanfind`.
`queryloginadd`, `querylogindel`, `queryloginlist`, `login`, `logout` and `use` are
ServerQuery-only: a voice connection gets error 2 (not implemented) for them.

The instance-level commands `serverlist`, `servercreate`, `serverdelete`,
`serverstart`, `serversnapshotcreate`, `serversnapshotdeploy`, `gm`,
`servergroupautoaddperm` and `servergroupautodelperm` answer 2568 for a voice
client in the Server Admin group, as `hostinfo` does. `serverprocessstop` is
not sent over a voice connection.

## Commands that return nothing here

`banadd`, `banclient` and `servertemppasswordadd` succeed without reporting an
id over the voice protocol; ServerQuery reports one.

## TeamSpeak 6 S3 file transfer

A TeamSpeak 6 server with S3 file transfer on (its extensions name `s3`) takes
seven more commands over the voice protocol. Each answer is a notification with
an underscore in its name that echoes the command's own `return_code`, and
most are the last line the command gets: no `error` follows. Measured on
TeamSpeak 6 6.0.0-beta13.1; TeamSpeak 3 has none of them, and answers each
with an `error` that carries no `return_code`.

| Command                         | Answer                                                                       |
| ------------------------------- | ---------------------------------------------------------------------------- |
| `s3ft_getpresignedurl`          | `notify_presigned_urls`, one row per file, then `error`                      |
| `s3ft_list_files`               | `notify_s3ft_file_list` (the list as base64 JSON), then `error`              |
| `s3ft_upload_done_notification` | `notify_s3ft_upload_done` with `success`, and no `error`                     |
| `s3ft_deletefile`               | `notify_s3ft_delete` with `success`, and no `error`; a refusal is an `error` |
| `s3ft_deletefiles`              | one `notify_s3ft_delete` for the batch, and no `error`                       |
| `s3ft_renamefile`               | `notify_s3ft_rename` with `success`, and no `error`                          |
| `s3ft_renamefiles`              | one `notify_s3ft_rename`, the last rename's `success`, and no `error`        |

A refusal of any of them is an `error` with the code and no answer. The
batches take the channel and its password on their first row and each file,
with its own `chid`, on a row of its own; a rename's row names `key_old` and
`key_new`.

## Measured

| Command                       | Answer                                                                            |
| ----------------------------- | --------------------------------------------------------------------------------- |
| `apikeyadd`                   | `notifyapikeyadd`                                                                 |
| `apikeylist`                  | `notifyapikeylist`                                                                |
| `banadd`                      | nothing                                                                           |
| `banclient`                   | nothing (the banned client's `notifyclientleftview` is a side effect)             |
| `banlist`                     | `notifybanlist`                                                                   |
| `bindinglist`                 | nameless rows                                                                     |
| `channelclientpermlist`       | `notifychannelclientpermlist`                                                     |
| `channelcreate`               | `notifychannelcreated`, own row only (the creator is also moved into the channel) |
| `channelfind`                 | nameless rows                                                                     |
| `channelgetdescription`       | `notifychanneledited`                                                             |
| `channelgroupadd`             | `notifychannelgrouplist`                                                          |
| `channelgroupclientlist`      | `notifychannelgroupclientlist`                                                    |
| `channelgroupcopy`            | `notifychannelgrouplist`                                                          |
| `channelgrouplist`            | `notifychannelgrouplist`                                                          |
| `channelgrouppermlist`        | `notifychannelgrouppermlist`                                                      |
| `channelinfo`                 | nameless rows                                                                     |
| `channellist`                 | nameless rows                                                                     |
| `channelpermlist`             | `notifychannelpermlist`                                                           |
| `clientdbfind`                | `notifyclientdbfind`                                                              |
| `clientdbinfo`                | nameless rows                                                                     |
| `clientdblist`                | `notifyclientdblist`                                                              |
| `clientfind`                  | nameless rows                                                                     |
| `clientgetdbidfromuid`        | `notifyclientdbidfromuid`                                                         |
| `clientgetids`                | `notifyclientids`                                                                 |
| `clientgetnamefromdbid`       | `notifyclientnamefromdbid`                                                        |
| `clientgetnamefromuid`        | `notifyclientnamefromuid`                                                         |
| `clientgetuidfromclid`        | `notifyclientuidfromclid`                                                         |
| `clientgetvariables`          | `notifyclientupdated`                                                             |
| `clientinfo`                  | nameless rows                                                                     |
| `clientlist`                  | nameless rows                                                                     |
| `clientpermlist`              | `notifyclientpermlist`                                                            |
| `clientsetserverquerylogin`   | `notifyclientserverqueryloginpassword`                                            |
| `complainlist`                | `notifycomplainlist`                                                              |
| `ftgetfileinfo`               | `notifyfileinfo`                                                                  |
| `ftgetfilelist`               | `notifyfilelist`, `notifyfilelistfinished`                                        |
| `ftinitdownload`              | after `error`: `notifystartdownload` (by `clientftfid`)                           |
| `ftinitupload`                | after `error`: `notifystartupload` (by `clientftfid`)                             |
| `ftlist`                      | `notifyfiletransferlist`                                                          |
| `getconnectioninfo`           | `notifyconnectioninfo`                                                            |
| `hostinfo`                    | nameless rows                                                                     |
| `instanceinfo`                | nameless rows                                                                     |
| `logview`                     | `notifyserverlog`                                                                 |
| `messageget`                  | `notifymessage`                                                                   |
| `messagelist`                 | `notifymessagelist`                                                               |
| `permfind`                    | `notifypermfind`                                                                  |
| `permget`                     | `notifypermget` on TS6, nameless rows on TS3                                      |
| `permidgetbyname`             | nameless rows                                                                     |
| `permissionlist`              | `notifypermissionlist`                                                            |
| `permoverview`                | `notifypermoverview`                                                              |
| `privilegekeyadd`             | `notifytokenadd`                                                                  |
| `privilegekeylist`            | `notifytokenlist`                                                                 |
| `servergetvariables`          | `notifyserverupdated`                                                             |
| `servergroupadd`              | `notifyservergrouplist`                                                           |
| `servergroupclientlist`       | `notifyservergroupclientlist`                                                     |
| `servergroupcopy`             | `notifyservergrouplist`                                                           |
| `servergrouplist`             | `notifyservergrouplist`                                                           |
| `servergrouppermlist`         | `notifyservergrouppermlist`                                                       |
| `servergroupsbyclientid`      | `notifyservergroupsbyclientid`                                                    |
| `serveridgetbyport`           | nameless rows                                                                     |
| `serverinfo`                  | nameless rows                                                                     |
| `serverrequestconnectioninfo` | `notifyserverconnectioninfo`                                                      |
| `servertemppasswordadd`       | nothing                                                                           |
| `servertemppasswordlist`      | `notifyservertemppasswordlist`                                                    |
| `tokenadd`                    | `notifytokenadd`                                                                  |
| `tokenlist`                   | `notifytokenlist`                                                                 |
| `version`                     | nameless rows                                                                     |
| `whoami`                      | nameless rows                                                                     |
