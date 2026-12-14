# Pip launch gates

The operator approved the public /pip path at danieldesalvatore.com, the existing site's deployment identity for that path and timeline updates, and the 52 Agents YouTube Live channel. The deployment scope is a static spectator page plus a one-way journal. Commerce systems, other sites, users, DNS, SSH settings and the web server configuration are outside scope.

## Public page

1. Check the site key against its existing known-hosts file with strict checking. Confirm the host and homepage checksum. Refuse to overwrite an unrelated path.
2. Require `npm run lint`, `npm run typecheck`, `npm test` and `npm run check:site` using a real local spectator capture. Manually check desktop and phone layouts, playback, discovery search and timeline details. Test data stays out of the release.
3. Run `npm run site:build`. Review the explicit static file list, both font licenses and the projected JSON. Check that no raw recorder data, private notes, IPs, names of other players, chat, credentials, agent controls or coordinates are served. Check the recording contains only the rendered game camera and synthesized audio. The recording must display Replay. A YouTube ID must be the public video ID of an approved broadcast.
4. Install a new version in a dedicated directory outside the document root. Check file digests before pointing only the pip path to the release. Keep JSON in a separate private-to-writer directory of public projections. No package installation or web service restart is necessary.
5. Verify both the slash redirect and HTTPS page, homepage checksum, video range requests, JSON endpoints, absence of private files and advancing step numbers. Use `npm run check:site -- https://danieldesalvatore.com/pip/` for the deployed browser test.

To roll back, stop timeline publishing first. Repoint only the verified pip symlink to the previous approved release. For the first release unlink that symlink only. Leave the homepage, unrelated routes, game, world and local journal untouched. Keep releases outside the public tree for recovery.

## Diary

The operator requested public daily reflections. Only a completed day with a later recorded action can be published. Inspect the day index, review totals and cited evidence against the recording. Label partial and reconstructed days. Keep the live day open. Check that the local language model sees only a theme and counts and can contribute only a validated life question. Test the offline version, a torn recorder line, a concurrent writer and process restart. Never copy the notebook, cache, raw model output or unfiltered recording into the web directory.

Test the shareable link, archive, disclosure, phone and desktop views, evidence and return to the selected timeline. Verify archived entries on the public domain and check the first live sunrise after deployment. To withdraw diary data, stop the publisher, return to the preceding approved static release and run its preceding timeline publisher against the recordings. The website and game do not read edited Obsidian prose.

## Video

The user approved a dedicated 52 Agents channel and requested YouTube Live. Check Studio access, audience designation, public visibility and the channel identity before sending a stream. Test the encoder locally, verify the feed contains only gameplay, and check the actual watch page before changing the website player. A public watch URL and a private ingest credential must stay separate. Do not publish the ingest credential in a file served over HTTP, a process argument, the repository, logs or chat. On failure stop sending the feed, end the broadcast in Studio and clear the configured video ID to return to the labeled replay.

Use the operator's general audience setting for this broadcast. Run `npm run check:live` before opening the private setup form. Confirm HLS ingestion and a healthy connection in Studio. Only then enable the public watch link with `npm run embed -- <URL>`. Verify the private sender heartbeat and the website embed. Run `npm run embed -- --clear` to remove the embed.

ElevenLabs and Upload-Post are separate opt-in integrations for daily shorts. Do not purchase a plan or make a paid call without the operator's connected profile and explicit publishing enablement. Review pending requests before retrying any uncertain delivery. Disable the queue locally with `npm run disconnect` and check the provider dashboard for any previously scheduled posts.

## Game

Before enabling sunrise memory, verify a matched backup, the two local model selections and a complete archive and restore comparison on a copy. Run `node --test explorer/day-memory.test.mjs explorer/consolidate.test.mjs`. Confirm that the active page, trained checkpoint, links, recordings and edited notes are preserved. On rollback stop Pip, run `node explorer/consolidate.mjs --restore` and compare journal hashes with the backup. Resolve any separately edited page before retrying. Keep both archive and restored files. Revert the memory code without rewinding the world or training.

The review checks for a continuous sequence of recorded steps through the last closed day. When a recording is missing or incomplete, the last complete notes and index remain intact. A stale index cannot steer a new morning test. Check the affected recording against the matched backup, preserve any newer steps, and run `node explorer/consolidate.mjs --notes-only` after recovery. Check that `skipped` is zero before retrying compaction. Unchanged measurements reuse the original model selections.

Take a matched backup of the stopped world, recorder, journal and local publishing ledger before major changes. The private server runs in Survival on Easy, bound to loopback. Require `npm run check:world` for changes to window handling and reward attribution. That test uses an isolated temporary vanilla world. A deployment or a review never imports its fixtures into Pip's memory. Restore the paired save and notebook together to roll back a training change. Do not replay sent posts.
