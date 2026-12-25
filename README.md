# Krikbuzz Live

Krikbuzz Live is a cricket match centre with ball-by-ball scores, reconnect replay, next-over predictions, fan chat, commentary, and questions about the current innings. The simulated match is always available as `demo`.

## Run locally

Start the app, Postgres, and Redis with Docker Compose.

```sh
docker compose up --build -d --wait
```

Open [localhost:3000](http://localhost:3000). The same origin serves the UI, API, and WebSocket. Compose binds its host ports to loopback. To use different ports, set `APP_PORT`, `POSTGRES_PORT`, or `REDIS_PORT` in your environment or local `.env`.

For development with Node.js 24 and Vite hot reload, copy `.env.example` to `.env` and use two terminals.

```sh
docker compose up -d --wait postgres redis
npm ci
npm start
```

```sh
npm run dev
```

Open [localhost:5173](http://localhost:5173). Vite forwards `/api` and `/ws` to the backend. If you change the Postgres or Redis host port, update the matching connection URL in `.env` before running the backend or integration tests.

| Settings | Purpose |
| --- | --- |
| `PORT` | Express port outside Compose. Defaults to 3000. |
| `DATABASE_URL`, `REDIS_URL` | Shared Postgres and Redis connections. Compose sets the internal URLs for its app container. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Optional admin seed. Set both before starting the app. The password needs at least eight characters. Signup always creates a fan. |
| `LLM_URL`, `LLM_MODEL`, `LLM_KEY` | Optional OpenAI-compatible base URL (typically ending in `/v1`) or chat completions URL, model name, and provider key. The server falls back to local match queries, commentary, and a moderation word list when the model is unavailable. |

## Deploy

The repository includes a `Dockerfile` and a Singapore-region `render.yaml` Blueprint. The Blueprint uses paid, always-on app and database plans and a private Redis-compatible Key Value service. Review the provisioned services and their monthly cost in the dashboard before applying it. [Render Blueprint reference](https://render.com/docs/blueprint-spec)

Connect the GitHub repository's `main` branch under **Blueprints → New Blueprint**. The Blueprint wires PostgreSQL and Key Value connection URLs into the web service. In the web service's environment settings, enter the admin and provider settings from the table if you want to enable them. Keep passwords and keys in hosting secrets.

Use the public HTTPS URL from Render for the match centre. Check `GET /api/health` and connect to `wss://<host>/ws?matchId=demo&since=0` on the same host. [WebSockets on Render](https://render.com/docs/websocket)

Docker users can also deploy the image to another always-on host. Route HTTPS and WebSocket upgrades to the app's single port and configure persistent Postgres and Redis services.

## Verify

```sh
npm run typecheck
npm run build
npm test
npm run test:contract
npm run test:load
```

The integration commands need reachable Postgres and Redis. They create isolated schemas and Redis namespaces. The load test connects 50 WebSocket clients across two app instances, measures each live delivery against its creation timestamp, reconnects 25 clients, checks the ordered sequence, then restarts the servers and checks the persisted match. It also commits a live delivery while deliberately holding a reconnecting client's replay open.

## Architecture and assumptions

- Express serves React and accepts WebSockets on the same port. Postgres owns the score, append-only balls, accounts, sessions, predictions, and chat history. Redis signals committed updates to replicas and applies a shared sliding chat limit.
- The simulator attempts one delivery every 2.5 seconds. A dedicated Postgres connection holds a session advisory lock, so one replica advances the simulator. Appending a ball also locks the match row and updates the score and any prediction settlement in one transaction. Admin simulation adds one delivery on demand.
- The demo alternates between Mumbai and Bengal. Each innings has up to 10 overs and ends after 60 legal deliveries or 10 wickets. The simulation uses independent innings with continuous numbering and always progresses to another innings. It models standard wides, no-balls, runs off the bat, and legal-ball wickets without a full playing-conditions engine.
- Overs in the prediction API are 1-based. A wide or no-ball at the start of an over still locks its prediction. The UI opens the next eligible over. Over totals include extras. An over cut short at innings end settles on its actual runs. Predictions for overs that never start earn no points.
- Public viewers can use the scoreboard, chat history, leaderboard, and match questions. Sending chat or predictions requires a fan session, and manual simulation requires an admin session. Bearer tokens expire after 30 days.
- Each completed innings has three stored-data highlights. The model can order them. The server computes the final score, top batter, and highest-scoring over.
- The production build is an installable PWA. After an online visit, the app shell and latest scorecard are available offline. The saved score is marked offline until the WebSocket reconnects.
- Fans can opt in to wicket alerts in a browser with Web Push. Generate a key pair locally with `npx web-push generate-vapid-keys`. Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and a contact URI in `VAPID_SUBJECT` such as `mailto:operator@example.com`. Use the production build on HTTPS or localhost. [Push API](https://developer.mozilla.org/en-US/docs/Web/API/Push_API)
- In a browser with speech recognition, the microphone button can submit a spoken Ask question. Only the recognized text is sent to this app's Ask API. The browser may use its own recognition service. [SpeechRecognition](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition)

### How does a reconnecting fan get missed balls?

The client reconnects with its last applied `seq`, using exponential backoff with jitter. The server captures its current delivery watermark and registers the socket for live events before it starts reading Postgres. It pages through the missed balls up to that watermark, then flushes balls queued during replay. A per-connection cursor suppresses duplicates. Each server also reconciles with Postgres periodically, so a lost Redis notification cannot open a sequence gap. Heartbeats and buffer limits evict dead or slow sockets, which can resume from their last applied ball.

### How is the AI stopped from inventing stats?

Ask accepts a defined set of current-innings queries. Model output must match the expected query and an exact known player name when a player is involved. The database provides the score, runs and wickets, overs, run rate, last ball, striker, individual runs, and top scorer. Top scorers are ranked by runs off the bat, with all tied leaders shown. Application code formats the answer. Commentary gives the model ball data and a choice of lines derived from that ball. The application validates the choice and publishes the line as a separate event. Unsupported questions and unknown players receive a refusal.

### What breaks first at 100,000 fans?

On a single small instance, persistent sockets and fan-out hit memory, file-descriptor, CPU, and egress limits first. At one ball every 2.5 seconds, 100,000 fans already mean about 40,000 ball deliveries per second before commentary or chat. Spread sockets across regional gateways, serve static assets at the edge, and measure event-loop delay, socket buffers, and published-to-delivered latency. Reconnect storms can then saturate Postgres with overlapping replay queries, so a shared recent-ball cache and admission controls are the next changes. Large participation can also make synchronous over settlement expensive. The checked load test covers 50 fans and does not establish capacity at 100,000.
