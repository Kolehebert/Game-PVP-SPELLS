const crypto = require("node:crypto");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { WebSocketServer, WebSocket } = require("ws");

const PORT = process.env.PORT || 3000;
const indexFile = path.join(__dirname, "index.html");
const server = http.createServer((req, res) => {
  if (new URL(req.url, "http://localhost").pathname !== "/") {
    res.writeHead(404).end("Not found");
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  fs.createReadStream(indexFile).pipe(res);
});

const wss = new WebSocketServer({ server });
const rooms = new Map();
const elements = ["wind", "earth", "fire", "water"];
let nextId = 1;

const spells = {
  wind:  { speed: 500, damage: 12, radius: 7, color: "#b8f2e6" },
  earth: { speed: 220, damage: 32, radius: 13, color: "#b08968" },
  fire:  { speed: 360, damage: 24, radius: 9, color: "#ff6b35" },
  water: { speed: 300, damage: 17, radius: 12, color: "#4ea8de" }
};

function send(ws, message) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

function sendError(ws, message) {
  send(ws, { type: "error", message });
}

function sendRoomState(room) {
  const statePlayers = [...room.players.values()].map(
    ({ id, x, y, health, score, element }) => ({ id, x, y, health, score, element })
  );
  const started = statePlayers.length === 2;

  for (const p of room.players.values()) {
    send(p.ws, {
      type: "state",
      code: room.code,
      yourId: p.id,
      started,
      players: statePlayers,
      projectiles: room.projectiles
    });
  }
}

function createRoomCode() {
  const start = crypto.randomInt(10000);
  for (let offset = 0; offset < 10000; offset++) {
    const code = String((start + offset) % 10000).padStart(4, "0");
    if (!rooms.has(code)) return code;
  }
  return null;
}

function resetPlayer(p, slot) {
  p.x = slot === 0 ? 140 : 660;
  p.y = 250;
  p.health = 100;
  p.score = 0;
  p.element = "fire";
  p.aimX = slot === 0 ? 1 : -1;
  p.aimY = 0;
  p.moveX = 0;
  p.moveY = 0;
  p.castRequested = false;
  p.lastCast = 0;
}

function addPlayer(room, ws) {
  const p = { id: String(nextId++), ws, room };
  resetPlayer(p, room.players.size);
  room.players.set(p.id, p);
  ws.player = p;
  sendRoomState(room);
}

function createRoom(ws) {
  if (ws.player) {
    sendError(ws, "Leave your current room before creating another.");
    return;
  }

  const code = createRoomCode();
  if (code === null) {
    sendError(ws, "All room codes are in use. Try again later.");
    return;
  }

  const room = { code, players: new Map(), projectiles: [] };
  rooms.set(code, room);
  addPlayer(room, ws);
}

function joinRoom(ws, code) {
  if (ws.player) {
    sendError(ws, "Leave your current room before joining another.");
    return;
  }
  if (typeof code !== "string" || !/^\d{4}$/.test(code)) {
    sendError(ws, "Enter a 4-digit room code.");
    return;
  }

  const room = rooms.get(code);
  if (!room) {
    sendError(ws, "Room not found. Check the code or ask the host to create a room.");
    return;
  }
  if (room.players.size >= 2) {
    sendError(ws, "That room is full.");
    return;
  }

  addPlayer(room, ws);
}

function leaveRoom(ws, notify = false) {
  const p = ws.player;
  if (!p) {
    if (notify) send(ws, { type: "leftRoom" });
    return;
  }

  const room = p.room;
  room.players.delete(p.id);
  ws.player = null;

  if (room.players.size === 0) {
    rooms.delete(room.code);
  } else {
    room.projectiles.length = 0;
    [...room.players.values()].forEach(resetPlayer);
    sendRoomState(room);
  }

  if (notify) send(ws, { type: "leftRoom" });
}

wss.on("connection", ws => {
  ws.player = null;

  ws.on("message", raw => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!message || typeof message !== "object") return;

    if (message.type === "createRoom") {
      createRoom(ws);
      return;
    }
    if (message.type === "joinRoom") {
      joinRoom(ws, message.code);
      return;
    }
    if (message.type === "leaveRoom") {
      leaveRoom(ws, true);
      return;
    }

    const p = ws.player;
    if (!p) return;

    if (message.type === "input") {
      p.moveX = Number.isFinite(message.moveX) ? Math.max(-1, Math.min(1, message.moveX)) : 0;
      p.moveY = Number.isFinite(message.moveY) ? Math.max(-1, Math.min(1, message.moveY)) : 0;

      if (Number.isFinite(message.aimX) && Number.isFinite(message.aimY)) {
        const length = Math.hypot(message.aimX, message.aimY) || 1;
        p.aimX = message.aimX / length;
        p.aimY = message.aimY / length;
      }
      if (elements.includes(message.element)) p.element = message.element;
    } else if (message.type === "cast" && p.room.players.size === 2) {
      p.castRequested = true;
    }
  });

  ws.on("close", () => leaveRoom(ws));
});

function updateRoom(room, dt, now) {
  if (room.players.size !== 2) return;

  const activePlayers = [...room.players.values()];
  for (const p of activePlayers) {
    const length = Math.hypot(p.moveX, p.moveY) || 1;
    p.x = Math.max(20, Math.min(780, p.x + (p.moveX / length) * 220 * dt));
    p.y = Math.max(20, Math.min(480, p.y + (p.moveY / length) * 220 * dt));

    if (p.castRequested && now - p.lastCast >= 450) {
      const spell = spells[p.element];
      room.projectiles.push({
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

  for (let i = room.projectiles.length - 1; i >= 0; i--) {
    const shot = room.projectiles[i];
    shot.x += shot.vx * dt;
    shot.y += shot.vy * dt;

    if (shot.x < 0 || shot.x > 800 || shot.y < 0 || shot.y > 500) {
      room.projectiles.splice(i, 1);
      continue;
    }

    const target = activePlayers.find(p => p.id !== shot.owner);
    if (target && Math.hypot(target.x - shot.x, target.y - shot.y) < 20 + shot.radius) {
      target.health -= shot.damage;
      if (target.health <= 0) {
        const attacker = room.players.get(shot.owner);
        if (attacker) attacker.score++;
        target.health = 100;
        target.x = target.x < 400 ? 140 : 660;
        target.y = 250;
      }
      room.projectiles.splice(i, 1);
    }
  }
}

let previousTime = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min((now - previousTime) / 1000, 0.05);
  previousTime = now;

  for (const room of rooms.values()) {
    updateRoom(room, dt, now);
    sendRoomState(room);
  }
}, 1000 / 30);

server.listen(PORT, () => {
  console.log(`Arena running at http://localhost:${PORT}`);
});
