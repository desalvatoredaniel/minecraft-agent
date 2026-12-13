# First Contact

Pip is a local Minecraft Java explorer with a blank notebook. It picks one experiment, does it, measures what changed and reads the notebook again before deciding. There is no end goal. Open **Minecraft Field Notes** as an Obsidian vault and start with **First Contact/Thinking.md** to follow along.

## Run

Use Node.js 22 or later and Java 17. Put your vanilla Java Edition 1.16.5 server at `server/server.jar`. The launcher requires your existing acceptance in `server/eula.txt`. It never accepts the EULA for you. Set `MC_JAVA_HOME` if Java is outside Homebrew's OpenJDK 17 location and your PATH.

```sh
npm ci
npm start
```

The same launcher is available as **First Contact • Explore** in VS Code. It starts an offline, loopback-only server at `127.0.0.1:25589` with a new random Survival world on Peaceful. A matching local Java client can join under a different player name. Interacting with Pip or the world can affect its experiments.

Pip keeps going while the process is running. Use Ctrl+C to save and exit, or `npm start -- --steps 20` for a short session. Restarting resumes the same player, world and notebook. The player reconnects after a lost connection or death. If Java or the computer stops, run the launcher again. No login service or remote model is required.

## In Obsidian

| Note inside First Contact | What it does |
| --- | --- |
| **Intention** | Edit the two properties here. Pip checks them between actions. |
| **Thinking** | Watch the current question, previous evidence, position, inventory and recent trail. |
| **Discoveries** | Follow links from first sightings and trial counts to the actual journal entries. |
| **Journal** | Read the before and after observations, including failed experiments. Each page holds 100 attempts. |
| **Memory** | Machine-readable Markdown checkpoint. Pip reloads this before each decision. Keep it with the world save. |

Set **mode** to `pause` to disconnect Pip while leaving Java running, `run` to resume or `stop` to shut down. Change `stop` back to `run` before relaunching. Set **focus** to `balanced`, `travel`, `interact` or `craft` to favor different experiments. Pip ignores free text, other vault folders and previous agents' advice. Write personal notes in Intention or on separate pages. The other pages are generated.

## What it can learn

- Mineflayer 4.39.0 provides a body. It handles the protocol, physics, aiming, timed digging, item clicks and server updates. Pip samples visible collision surfaces and drops with short rays up to ten blocks away. It also senses its position, heading, health, wetness and inventory. It can miss non-solid vegetation and liquids. This is a structured view of the world, not a camera feed.
- Pip can walk, jump forward, turn, swim when wet, mine barehanded, approach a visible drop, place an item and try the inventory crafting grid. It has no supplied seed, targets, item meanings, survival guide, route planner, recipe queries or pretrained language model. Item and block names are labels.
- The policy starts with a preference for novelty and movement. It scores experiments with counts of attempts, observed effects, lost health and recently tried actions. It considers remembered headings and places, and whether it still carries a previously observed output. It can learn correlations from play. It cannot prove that every inventory change was caused by the last action.
- Crafting searches 2×2 layouts made of one or two distinct labels in stock. It reads the server preview only after placing the inputs, takes a result or returns the inputs, then checks the inventory. It cannot yet use larger crafting grids. Counts and examples change with experience. The scoring rules stay fixed.
- Working memory keeps the latest eight attempts, up to 512 map regions and 1,024 trial types. Earlier journal pages stay on disk. The world and journal can grow during long runs.

## Local data and checks

Back up `runs/explorer/world-server/` and `Minecraft Field Notes/First Contact/` together while stopped. To start over, move both aside and restart. The launcher leaves existing practice worlds alone. Game binaries, saves, previous runs and the entire vault are ignored by Git.

```sh
npm run lint
npm run typecheck
npm test
```

These checks exercise the learner, vault, player controls, inventory and launcher. A live run needs the local Java server and a free port. To verify persistence, run two brief sessions and check that the second starts at the next journal step and resumes the saved position. For rollback, stop Pip, keep the two data folders together, restore the previous revision and reinstall its dependencies. There are no database migrations.
