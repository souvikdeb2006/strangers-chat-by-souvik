# Stranger: Real-time Random Chat (Node.js + Socket.io)

```
stranger-server/
├── server.js        # Express + Socket.io: matching, relay, reports, stats
├── package.json
├── render.yaml      # optional: one-click Render blueprint
└── public/
    └── index.html   # the Stranger frontend (served by the same server)
```

## Run locally
```bash
npm install
npm start
# open http://localhost:3000 in two browser tabs and press Start Chatting in both
```

## Deploy on Render (Web Service)
1. Create a GitHub repo and push this folder (node_modules is git-ignored).
   ```bash
   git init && git add . && git commit -m "Stranger chat"
   git branch -M main
   git remote add origin https://github.com/<you>/stranger-chat.git
   git push -u origin main
   ```
2. Go to https://dashboard.render.com, then **New +**, then **Web Service**, and connect the repo.
3. Settings:
   | Field | Value |
   |---|---|
   | Runtime | Node |
   | Build Command | `npm install` |
   https://strangers-by-souvik.onrender.com/
   | Start Command | `npm start` |
   | Instance Type | Free (or Starter for always-on) |
   | Health Check Path | `/healthz` |
   | Environment | `NODE_VERSION` = `20` |
5. Click **Create Web Service**. After the build you get `https://<name>.onrender.com`; open it and chat.
   (Or use **New +, Blueprint** and Render reads `render.yaml` automatically.)

### Important notes
- **Free plan sleeps** after about 15 minutes without traffic, so the first visit can take around 50 seconds. Use Starter ($7/mo) to keep it awake.
- **Run exactly 1 instance.** Users and the matching queue live in memory. To scale to several instances, add Redis and `@socket.io/redis-adapter`.
- WebSockets work on Render out of the box. No extra config.
- Set `ALLOWED_ORIGIN` (env var) to your site URL if the frontend is hosted elsewhere. Then in public/index.html change `io()` to `io("https://<name>.onrender.com")`.
- Messages are never stored on the server; they are only relayed.

## Safety (add before going public)
Built in: 500-char limit, rate limit (6 msgs / 4 s), Report button, and a temporary 1-hour IP ban after 3 reports.
Strongly recommended: 18+ notice, profanity filter, CAPTCHA, Terms/Privacy page. Anonymous chat platforms attract abuse, so moderate.
