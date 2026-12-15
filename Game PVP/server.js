const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { WebSocketServer, WebSocket } = require("ws");

const PORT = process.env.PORT || 3000;
const indexFile = path.join(__dirname, "index.html");
const server = http.createServer((req, res) => {
  if (req.url !== "/") {
    res.writeHead(404).end("Not found");
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  fs.createReadStream(indexFile).pipe(res);
});

const wss = new WebSocketServer({ server });
const players = new Map();
const projectiles = [];
const elements = ["wind", "earth", "fire", "water"];
let nextId = 1;

const spells = {
  wind:  { speed: 500, damage: 12, radius: 7, color: "#b8f2e6" },
  earth: { speed: 220, damage: 32, radius: 13, color: "#b08968" },
  fire:  { speed: 360, damage: 24, radius: 9, color: "#ff6b35" },
  water: { speed: 300, damage: 17, radius: 12, color: "#4ea8de" }
};

function sendStates() {
  const statePlayers = [...players.values()].map(({ ws, ...p }) => p);
  const started = statePlayers.length === 2;

  for (const p of players.values()) {
    if (p.ws.readyState === WebSocket.OPEN) {
      p.ws.send(JSON.stringify({
        type: "state",
        yourId: p.id,
        started,
        players: statePlayers,
        projectiles
      }));
    }
  }
}

wss.on("connection", ws => {
  if (players.size >= 2) {
    ws.close(1013, "Arena is full");
    return;
  }

  const slot = players.size;
  const p = {
    id: String(nextId++),
    x: slot === 0 ? 140 : 660,
    y: 250,
    health: 100,
    score: 0,
    element: "fire",
    aimX: slot === 0 ? 1 : -1,
    aimY: 0,
    moveX: 0,
    moveY: 0,
    castRequested: false,
    lastCast: 0,
    ws
  };
  players.set(p.id, p);
  sendStates();

  ws.on("message", raw => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === "input") {
      p.moveX = Number.isFinite(msg.moveX) ? Math.max(-1, Math.min(1, msg.moveX)) : 0;
      p.moveY = Number.isFinite(msg.moveY) ? Math.max(-1, Math.min(1, msg.moveY)) : 0;

      if (Number.isFinite(msg.aimX) && Number.isFinite(msg.aimY)) {
        const length = Math.hypot(msg.aimX, msg.aimY) || 1;
        p.aimX = msg.aimX / length;
        p.aimY = msg.aimY / length;
      }
      if (elements.includes(msg.element)) p.element = msg.element;
    } else if (msg.type === "cast") {
      p.castRequested = true;
    }
  });

  ws.on("close", () => {
    players.delete(p.id);
    sendStates();
  });
});

let previousTime = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min((now - previousTime) / 1000, 0.05);
  previousTime = now;

  if (players.size === 2) {
    const activePlayers = [...players.values()];

    for (const p of activePlayers) {
      const length = Math.hypot(p.moveX, p.moveY) || 1;
      p.x = Math.max(20, Math.min(780, p.x + (p.moveX / length) * 220 * dt));
      p.y = Math.max(20, Math.min(480, p.y + (p.moveY / length) * 220 * dt));

      if (p.castRequested && now - p.lastCast >= 450) {
        const spell = spells[p.element];
        projectiles.push({
          owner: p.id,
          x: p.x + p.aimX * 22,
          y: p.y + p.aimY * 22,
          vx: p.aimX * spell.speed,
          vy: p.aimY * spell.speed,
          damage: spell.damage,
          radius: spell.radius,
          element: p.element
        });
        p.lastCast = now;
      }
      p.castRequested = false;
    }

    for (let i = projectiles.length - 1; i >= 0; i--) {
      const shot = projectiles[i];
      shot.x += shot.vx * dt;
      shot.y += shot.vy * dt;

      if (shot.x < 0 || shot.x > 800 || shot.y < 0 || shot.y > 500) {
        projectiles.splice(i, 1);
        continue;
      }

      const target = activePlayers.find(p => p.id !== shot.owner);
      if (target && Math.hypot(target.x - shot.x, target.y - shot.y) < 20 + shot.radius) {
        target.health -= shot.damage;
        if (target.health <= 0) {
          const attacker = players.get(shot.owner);
          if (attacker) attacker.score++;
          target.health = 100;
          target.x = target.x < 400 ? 140 : 660;
          target.y = 250;
        }
        projectiles.splice(i, 1);
      }
    }
  }

  sendStates();
}, 1000 / 30);

server.listen(PORT, () => {
  console.log(`Arena running at http://localhost:${PORT}`);
});