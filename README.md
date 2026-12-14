# First Contact · Pip

Pip explores one persistent Minecraft Java world, learns from the feedback it receives and leaves a record of its experiments in Obsidian. The [public spectator page](https://danieldesalvatore.com/pip/) has an event timeline, a discovery index and [a diary at sunrise](https://danieldesalvatore.com/pip/#diary). All action selection and training run locally.

## Start a session

Use Node.js 22 or later, Java 17 and a legally obtained vanilla Java Edition 1.16.5 server. Put the server at `server/server.jar`. The launcher checks for your existing EULA acceptance in `server/eula.txt`. Set `MC_JAVA_HOME` to the JDK home if Java is outside the Homebrew OpenJDK 17 location and your PATH. Install Chrome for the local camera, site checks and video rendering. The pinned npm dependencies include FFmpeg.

```sh
npm ci
npm start
```

The VS Code launcher is **First Contact • Explore**. The offline Survival server binds only to `127.0.0.1:25589` on Easy with monsters enabled. Keep it private. A matching local client can join under a different name, which can influence Pip's experiments. Use `npm start -- --steps 20` for a bounded run. Ctrl+C saves and exits. Restarting resumes the world and notebook. If Java exits or the machine shuts down, restart Pip and any separate publishing processes.

Open the [local spectator](http://127.0.0.1:3078/) to follow Pip’s goal, questions, predictions and results. The spectator shows a reconstructed view with health, food and hotbar. Game sounds are synthesized from events. The camera uses no microphone, webcam or desktop capture.

The broadcast shows a short notice while Pip is respawning. At dawn it shows the previous day’s experiment, surprise and practice counts for 12 seconds. The encoder opens a private `/cast` page on the running spectator. A single local WebSocket carries binary video to FFmpeg. Only the uploader sees the YouTube credential. Restart the spectator after updating its camera routes.

## How Pip learns

- **What Pip gets.** Mineflayer supplies controls, physics and structured observations. Pip samples nearby surfaces with short sight lines, senses movement, inventory, injury and nearby entities, and tries actions including use and placement. The inventory grid starts small. An observed interaction can reveal more input cells. Pip places candidate inputs, checks the server preview, takes a result or returns the inputs and measures what changed. There are no recipe lookups, supplied seed, routes, item meanings or required game milestones.
- **What learns from scratch.** A small network with 512 sparse inputs, 24 hidden units and three outputs learns action value, the chance of a visible effect and the chance of an inventory gain. It trains online and revisits recent samples. Its weights, random generator and evidence persist. Humans designed the controls, sensory features, reward signals, emergency responses and kinds of questions Pip can ask. This is a structured learning experiment. Pip does not learn perception from pixels.
- **What Pip can invent.** Pip can repeat a working layout and plan several steps from earlier results. It chooses again after each step. It cannot add a motor control or save an arbitrary sequence as a single action. The learner senses health and air. Only the spectator sees the food meter. Empty-hand use targets a surface and there is no eating control.
- **How it picks a goal.** Pip uses its own history of gains, patterns, interactions and losses to propose goals. It can test an unfamiliar combination, repeat a finding under different conditions or try to stay alive longer. A goal may continue into the next day. A quarter of safe goal draws reserve room for free exploration. Stalled goals can be put aside. A change after an action is evidence of an association and can be coincidental.
- **When a question rests.** Six consecutive completed trials with the same effect or lack of effect set a test aside. A contrary observation can reopen it even on a free step. Different wording and morning reviews use the same check. Travel comparisons and surveys use two agreeing studies under similar conditions. Changed movement comparisons, new labels and new regions can reopen them. Pip leaves six actions between routine studies and skips the adviser when there is no test. A project to try new layouts needs an untested arrangement that the current controls can actually offer. This says nothing about every possible arrangement.
- **Small differences.** The journal keeps both averages even when a different movement wins by a fraction of a block. If every measured move falls short of 0.6 blocks in two studies, Pip sets the comparison aside. Later free trials can reopen it. An incomplete travel study leaves a 32-step pause in the same conditions.
- **Unfinished experiments.** A stopped dig or skipped attempt can still teach timing and safety. It supplies no effect label, no surprise bonus and no evidence for a question. The first load derives completed trial counts from the recorded training steps. Raw attempts and prior training remain intact. The journal records the interruption source when available.
- **Older evidence.** When a test leaves the 1,024-entry working table, Pip retains its completed counts, run and step references in a compact index of up to 4,096 other tests. Reusing the test brings its counts back into working memory. Older details remain in the journal and recordings.
- **What Pip can see about space.** The network gets coarse ranges to visible surfaces by height and direction, a target’s relative position and its exposed face. Unseen directions are unknown. Pip can recall recent glimpses from the same cell for 24 decisions. The learner never reads the spectator map.
- **Where Pip looks.** Pip can look straight up, straight down or level while keeping the same heading. Horizontal turns return the gaze to level. The 72 sight lines rotate with the camera and stop at the first surface within ten blocks. Pip remembers coarse distances above and below separately. Each look has its own trial history. As with other turns, a measured effect means a different kind of surface entered view. The model learns from discoveries and subsequent outcomes without a special reward for looking or a rule about when to dig.
- **How Pip combines controls.** Pip can walk or jump forward, backward or sideways, or jump in place. It can also try an empty-hand interaction or placement after holding any of those movements for 2, 5 or 8 physics ticks. These are human-selected timing options. Pip has to choose the target and timing from what it can see. If the chosen face leaves sight or reach, the click is skipped and its effect stays unknown. The spectator reports the greatest rise observed while holding a stationary jump or before a timed jump click. Travel still measures horizontal distance after the action. An in-place jump is excluded from the six travel attempts used to assess mobility.
- **Learning from timing.** Each combination has its own trial history. The model compares timings for the same sampled target, with ordinary clicks still available. Trying another timing shares the original action’s novelty budget. Placement still needs a matching server response. Plain travel comparisons and ordinary interaction studies keep their original controls. A repeat experiment can revisit the exact combination. No target, material, building technique or direction is designated as useful.
- **How movement affects learning.** The last six settled movement attempts within 48 decisions supply a measured range. At most one move of 0.6 blocks and a span under two blocks suggests limited movement. At least three such moves across three separated positions spanning at least three blocks suggest greater mobility. Other windows remain uncertain. An initial reading earns nothing. A transition shares a return adjustment of −0.9 for a loss or +0.75 for a recovery across up to eight earlier changes near its onset. Each direction has a 48-decision cooldown. Damage, respawn and connection loss break the sequence. See `Learning.md` for the original steps and adjustments. These thresholds are human choices. There is no special reward or penalty for a particular surface, direction or escape strategy.
- **What counts as placed.** The observed label at the touched face must match the item. If something else appears, Pip remembers that response and can recall it on a later try. Different labels can also describe different forms of an item. Earlier counts include surface changes without a verified match. Those notes remain readable, but a new goal that relies on placement needs a confirmed example.
- **What counts as new.** Pip remembers confirmed edits and items held during the last 64 actions. Reversing a change to the same material in the same spot or regaining a familiar item loses its novelty bonus. Real discoveries still count. Any ordinary action taking over one second costs 0.03 reward per extra second, capped at 0.18. This excludes pauses between actions and leaves safety feedback intact. Mining remains available everywhere it was before. The journal links reversals to the original step.
- **Free exploration.** The viewer distinguishes a model pick from a random trial. Every control keeps a chance in ordinary exploration. After six steps near one spot, the extra free trials favor uncertain results that take less time to measure. The network still sees the approximate effect rate. No game labels receive a special weight.
- **How those extra trials work.** With `s` effects over `n` attempts, set `p = (s + 1) / (n + 2)`. Within the last 64 steps, count timed voluntary uses of the same control as `u`. Let `t` be mean seconds for the exact action key in that window, with a minimum and default of one. Weight the extra draws by `p × (1 − p) / (3 + u) / t`, averaging over each control’s available targets. This is a sampling heuristic. It lets Pip revisit a familiar action after a break. A different target gets its own time estimate. The extra weighting leaves the usual random trials, goal choices, safety responses and directed experiments alone.
- **Mining time.** The motor has a 12-second limit for every surface, within the 16-second connection deadline. The model receives no lookup of breaking times. An expired attempt is recorded separately from a safety interruption. Surface changes need a server update and are measured independently of inventory gains. Older notes saying “Digging stopped” include attempts canceled by the former seven-second limit.
- **Slow replies.** A menu counts when its contents arrive. An ordinary use can also be confirmed by a server update at the touched surface. If neither reply arrives within four seconds after settling, Pip reconnects without training on a presumed failure. A dig with no confirmed change gets up to 1.8 more seconds for a late update within the existing deadline. A refusal or injury can end that wait early. “Digging attempted” means no change was confirmed in that time.
- **What the language model does.** If Ollama is already serving `qwen3:8b` on the local loopback interface, this pretrained model can choose a proposed study and predict an outcome using anonymous object codes. The game measures the result. Pip falls back to local experiment selection when the adviser is unavailable. The optional [chat endpoint](https://docs.ollama.com/api/chat) is separate from the action network.
- **When the game falls behind.** Pip picks its own experiments locally for six minutes after two interrupted attempts in eight steps, a one-minute system load of twice the available processor count, or a game clock advancing at under half speed over at least ten seconds. This gives the optional study adviser time to idle. Play and training continue. The dawn diary has its own separate request.
- **Staying alive.** Injury, low air and death interrupt ordinary study. Pip compares recovery actions separately for ordinary steps, signs of a creature, and a clear sighting in reach. No response is designated a success in advance. A hostile encounter earns a bonus only after a matching hit and server credit. A whole night counts only with continuous evidence from nightfall to dawn. Interrupted nights receive no survival credit.
- **Creature senses.** A 140° horizontal sweep checks exposed points on monsters up to 24 blocks away. Pip can remember the last point it saw for six seconds. A real creature sound supplies a rough direction for two seconds. The network gets observations about direction, motion and distance. Attention to nearby movement can pause tasks before a hit, and a fresh observation delays the end of recovery. The game client’s hostile category limits which creatures can trigger this response. Contact still requires a fresh clear sighting within three blocks. The HUD distinguishes direct sight, memory and sound. The third-person camera can see things Pip has missed.
- **Learning which sounds deserve attention.** Pip observes what follows a noise for ten seconds. A burst of the same sound from one of eight directions starts only one check at a time. Each of the last 16 distinct sounds has its own counts. The model never sees a sound name. A sighting or injury counts as a warning. Low air interrupts the check. With up to eight recent outcomes for that sound and direction, Pip estimates the chance of a warning as `(warnings + 1) / (checks + 2)`. Below 20% the sound stays audible and available to the model while ordinary actions can continue. These settings are human choices. The observations come from play. A warning restores caution immediately. Moving four blocks from the local reference point, a gap of over two seconds in observation, a minute without the cue or reconnecting clears the relevant estimate. The journal retains the prior counts and records familiar cues heard during actions. No sound reveals an unseen creature’s identity or location.
- **At sunrise.** Pip reviews findings and failed predictions, rehearses up to 32 saved examples drawn from across the day and tries to repeat a feasible observation. Rehearsal does not increase the count of new experience. The first completed action of the next day seals the public account of the previous day.

## Notebook and diary

Open `Minecraft Field Notes` as a vault. Start in `First Contact/Thinking.md`.

| Note or folder | Purpose |
| --- | --- |
| Intention | Set `mode` to `run`, `pause` or `stop`. Set `focus` to `balanced`, `travel`, `interact` or `craft`. |
| Thinking, Goals, Questions | Follow the current decision, goal, competing possibilities and experiment. |
| Learning, Survival, Discoveries | Inspect measured effects, setbacks, recoveries and first observations. |
| Short-term memory | Today’s measured results, recent attempts and the previous sunrise’s selected test. |
| Long-term memory, Briefs | Repeated findings across different days, counterexamples and the short review for each completed day. |
| Journal | Full recent evidence, then a compact result under every original step heading. |
| Daily review, Reviews | Inspect the day's data, replayed examples and any subsequent replication. |
| Reflections | Read Pip’s first-person diary and follow the links to supporting steps. |
| Episodes | Play completed daily videos and inspect the publishing queue. |
| Memory | Machine-readable checkpoint reloaded between actions. Keep it with its matching save. |

Pause disconnects the player with Java still running. Stop shuts down the session. Return the mode to run before restarting. Keep personal notes in Intention or separate pages. Pip generates the other pages. Their prose does not control the agent.

### How memory changes at dawn

After the first recorded action of a new day, the background review sends up to 12 anonymous groups of measurements to local Qwen3 1.7B. It selects up to three. Qwen3 8B compares the shortlist with earlier results and chooses a follow-up. Both use [Ollama’s structured output](https://docs.ollama.com/capabilities/structured-outputs) on loopback. The replies can only select existing IDs. A missing model or invalid answer falls back to local rules. Earlier days are reconstructed from recorded outcomes, without inventing missing trials.

Pip keeps playing while the review runs. For up to 40 choices it leaves room for the result. The reviewer gets priority candidates that were possible at dawn. When none are available, the suggestion stays in the notebook. Pip checks the scene and its safety again before testing. The short-term note distinguishes the suggestion from the test that actually ran. The next brief links both measurements of a completed morning test to the earlier observation, even when neither result matched.

The study adviser can see measured counts from earlier days for a matching test. Only observations on two or more distinct days enter long-term patterns. The working index holds at most 23 records. Private briefs and raw journal text stay out of the public diary.

The journal compactor compresses closed, fully recorded pages after verifying a lossless copy. The current page, older unrecorded history, videos, original event logs and action checkpoint stay intact. Keep `runs/explorer/journal-archive` and `runs/explorer/sunrise` with the notebook and world.

- `node explorer/consolidate.mjs --step 43304` reads one full original entry locally.
- `node explorer/consolidate.mjs --notes-only` catches up missing briefs without compacting pages.
- `node explorer/consolidate.mjs --sunrise` retries a missed sunrise. Completed selections are reused.
- `node explorer/consolidate.mjs --restore` verifies and restores the archived pages, preserving edited summaries and disabling further compaction. After checking the restored files, move `runs/explorer/sunrise/keep-full-pages` aside to resume compaction.

The diary uses the same restricted event projection as the public timeline. Each entry pairs a finding with a reflection, a question for tomorrow and supporting steps. A second, independent call to the local model can supply a short question about life using only the theme and totals. Only a bounded English question that passes vocabulary and format checks can appear. A written prompt covers unavailable or unsuitable output. The page marks the source, earlier reconstructions and partial recordings. Reflections never feed back into action selection.

Run `npm run reflect` to catch up missing local entries. Repeated checks reuse questions saved against the same evidence. The website publisher can also catch up after an interruption. A day without a recording gets no invented entry. The archive starts with the first usable recording.

Search the archive by day, title or first discovery. The search runs in the reader’s browser. An entry can connect a last attempt before dawn to an earlier goal and recovery. When a story repeats, Pip can revisit a matching experiment from the last seven entries and link both measurements. Comparable results require the same question, type of observation and trial count. Other conditions can differ.

For days with a recorded uncertainty-weighted trial, the timeline and diary evidence include **Mining during free exploration**. It counts completed choices outside goals, studies and emergency responses. It separates model picks, uniform random trials and draws weighted by observed results. The final count shows how many free digs undid a confirmed placement in the last 64 steps. A reversal can be useful, for instance when collecting something after using it.

Once the timing-aware sampler has run, this report also shows the share of free exploration spent mining. The clock runs from the recorded choice to its result, including settling time. The sampler itself times only the action. The report omits the percentage if any start or end is missing, the interval is invalid or a single choice takes over 30 seconds. Older published entries keep their original evidence.

## Spectator page and YouTube Live

Read the [launch and rollback checklist](docs/launch.md) before enabling an external channel. Use separate terminals for the running player, timeline publisher and encoder.

1. Run `npm run capture -- 24` with the local player active to create or replace the labeled replay. Inspect the result in `runs/explorer/broadcast/replay.mp4`.
2. Run `npm run site:build` to assemble `dist/pip`. The build copies only selected assets and public JSON. Serve this directory over HTTP. Never serve the project, the notebook or the recordings.
3. For the authorized deployment, `npm run site:sync` updates public JSON over SFTP about every 15 seconds. The local file `runs/explorer/site.json` supplies enablement, host, user and absolute paths to the existing deployment identity and pinned host records. The remote directory must already exist. The script sends the summary last and never receives game commands. Stop it with Ctrl+C.
4. Verify the chosen channel, public visibility and audience in YouTube Studio, and check the camera with `npm run check:live`. Start `npm run live` and use the one-time [local setup form](http://127.0.0.1:3079/) within ten minutes. Use a YouTube [HLS ingestion](https://developers.google.com/youtube/data/live/guides/hls-ingestion) stream key. Keep that key out of commands, files, URLs in chat and the public site. The encoder produces 720p30 H.264 with stereo AAC.
5. Confirm Studio is receiving the correct feed, go live on the approved channel and verify public playback. Run `npm run embed -- '<public YouTube watch URL>'` to connect the website player. An active encoder acknowledgement is required. The site returns to the replay when the sender stops and the publisher updates. Use `npm run embed -- --clear` to remove the link manually. Stop the sender and check that the broadcast ended in Studio.

## Daily short videos

The recorder captures gameplay even when nobody is watching. At a day boundary the local renderer creates a vertical MP4 with captions, original game sounds and music. Inspect a day without finalizing it with `npm run film -- 5 --preview`. To retry a missing completed episode, use `npm run film -- 5`. Finalizing a day also refreshes the queue and may submit jobs if publishing was enabled.

`npm run queue` shows the local shortlist without making external requests. The three strongest eligible episodes from the previous New York date are assigned to 9 a.m., 2 p.m. and 7 p.m. Eastern. Ranking uses discoveries, breakthroughs, working layouts, surprises and exploration. Expired slots stay local.

Only after linking your own accounts, use `npm run connect` in an interactive terminal. It checks the [Upload-Post profile](https://docs.upload-post.com/api/user-profiles/), asks for the [ElevenLabs](https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps) key for the Talia stock voice, and asks for visibility, audience and explicit enablement. The keys are stored in a private local file. Enabling this feature can spend voice credits and schedule [uploads](https://docs.upload-post.com/api/upload-video/) to both TikTok and YouTube Shorts. `npm run publish` runs the enabled workflow manually. Check ambiguous requests against the provider and both platforms before retrying. `npm run disconnect` removes local credentials. It cannot cancel remote jobs.

## Verification and recovery

```sh
npm run lint
npm run typecheck
npm test
npm run check:world
npm run check:world -- --night
npm run check:audio
npm run check:live
npm run check:site
```

The world tests use an isolated Java server with disposable fixtures. The longer variant observes a full night. The audio check uses Chrome. The live check needs a running local spectator and exercises encoding without sending a stream to YouTube. The browser check uses real recordings and the replay, including the historical discovery of a crafting table on Day 5. The unit suite runs without a game save, accounts or API keys.

Stop Pip and publishers before backing up or restoring `runs/explorer/` and `Minecraft Field Notes/First Contact/` together. Protect the local accounts, deployment settings and publishing ledger. Never rewind the delivery ledger across real posts. The world, recordings, notebook and films grow over time. Recording pauses on low disk space.

There is no database migration. Existing notebooks retain their journal. A legacy notebook starts a new trainable policy at the next step. A change from the old distance-based objective resets the value output and replay buffer while retaining the learned representation and outcome predictors. Recent safety, goal and review history can be reconstructed from recorded steps. Roll back code and its matching stopped data together, reinstall with `npm ci`, then follow the site and channel rollback instructions in the launch checklist.
