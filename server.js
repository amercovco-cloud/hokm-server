const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const rooms = new Map();

app.get('/', (req, res) => {
  res.send('Hokm Server is running');
});

function getPublicRooms() {
  const list = [];
  for (const [code, room] of rooms.entries()) {
    const count = room.players.filter(Boolean).length;
    if (count > 0 && count < 4 && !room.gameState && !room.cutting) {
      const host = room.players.find(p => p && p.uid === room.hostUid) || room.players.find(Boolean);
      list.push({
        code,
        hostName: host ? host.name : 'میزبان',
        count,
        targetScore: room.targetScore || 7,
        updatedAt: room.updatedAt || Date.now()
      });
    }
  }
  list.sort((a, b) => b.updatedAt - a.updatedAt);
  return list;
}

function broadcastRoomsList() {
  io.emit('rooms_list', getPublicRooms());
}

function cleanupRooms() {
  const now = Date.now();
  let changed = false;
  for (const [code, room] of rooms.entries()) {
    const activeSockets = Array.from(io.sockets.adapter.rooms.get(code) || []).length;
    const expired = (now - (room.updatedAt || 0)) > 30 * 60 * 1000;
    if (activeSockets === 0 || expired) {
      rooms.delete(code);
      changed = true;
    }
  }
  if (changed) broadcastRoomsList();
}

setInterval(cleanupRooms, 5000);
setInterval(broadcastRoomsList, 3000);

io.on('connection', (socket) => {
  socket.emit('rooms_list', getPublicRooms());

  socket.on('list_rooms', () => {
    socket.emit('rooms_list', getPublicRooms());
  });

  socket.on('create_room', ({ name, avatar, targetScore, playerId }) => {
    let code;
    do {
      code = String(Math.floor(1000 + Math.random() * 9000));
    } while (rooms.has(code));

    const uid = playerId || socket.id;
    const room = {
      code,
      hostUid: uid,
      targetScore: targetScore || 7,
      players: [{ uid, name, avatar, isBot: false }, null, null, null],
      gameState: null,
      cutting: null,
      updatedAt: Date.now()
    };
    rooms.set(code, room);
    socket.join(code);
    socket.emit('room_created', { code });
    io.to(code).emit('room_state', room);
    broadcastRoomsList();
  });

  socket.on('join_room', ({ code, name, avatar, playerId }) => {
    const room = rooms.get(code);
    if (!room) {
      socket.emit('error_msg', 'اتاقی با این کد پیدا نشد');
      return;
    }

    const uid = playerId || socket.id;
    let seat = room.players.findIndex(p => p && p.uid === uid);
    if (seat === -1) {
      seat = room.players.findIndex(p => !p);
      if (seat === -1) {
        socket.emit('error_msg', 'این اتاق پر است');
        return;
      }
      room.players[seat] = { uid, name, avatar, isBot: false };
    } else {
      room.players[seat].name = name;
      room.players[seat].avatar = avatar;
    }
    room.updatedAt = Date.now();

    socket.join(code);
    socket.emit('joined_room', { code, seat });
    io.to(code).emit('room_state', room);

    const count = room.players.filter(Boolean).length;
    if (count >= 4 && !room.gameState && !room.cutting) {
      startCutting(room);
    }
    broadcastRoomsList();
  });

  socket.on('fill_bots', ({ code }) => {
    const room = rooms.get(code);
    if (!room) return;
    const botNames = ['آرش', 'سارا', 'کیان', 'نگار'];
    const botAvatars = ['🦊', '😎', '🐺', '🦅'];
    for (let i = 0; i < 4; i++) {
      if (!room.players[i]) {
        room.players[i] = {
          uid: 'bot_' + i,
          name: botNames[i],
          avatar: botAvatars[i],
          isBot: true
        };
      }
    }
    room.updatedAt = Date.now();
    io.to(code).emit('room_state', room);
    if (!room.gameState && !room.cutting) {
      startCutting(room);
    }
    broadcastRoomsList();
  });

  socket.on('sync_state', ({ code, gameState }) => {
    const room = rooms.get(code);
    if (!room) return;
    room.gameState = gameState;
    room.updatedAt = Date.now();
    socket.to(code).emit('game_state', gameState);
  });

  socket.on('cut_sound', ({ code }) => {
    socket.to(code).emit('play_cut_sound');
  });

  socket.on('leave_room', ({ code, playerId }) => {
    const room = rooms.get(code);
    if (!room) return;
    const uid = playerId || socket.id;
    const seat = room.players.findIndex(p => p && p.uid === uid);
    if (seat !== -1) room.players[seat] = null;
    socket.leave(code);
    room.updatedAt = Date.now();
    io.to(code).emit('room_state', room);
    broadcastRoomsList();
  });

  socket.on('disconnect', () => {
    let changed = false;
    for (const [code, room] of rooms.entries()) {
      const seat = room.players.findIndex(p => p && p.uid === socket.id);
      if (seat !== -1) {
        room.players[seat] = null;
        room.updatedAt = Date.now();
        io.to(code).emit('room_state', room);
        changed = true;
      }
    }
    if (changed) broadcastRoomsList();
  });
});

function startCutting(room) {
  if (room.cutting) return;
  const SUITS = ['S', 'H', 'D', 'C'];
  const RANKS = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
  const VALUES = { '2':2,'3':3,'4':4,'5':5,'6':6,'7':7,'8':8,'9':9,'10':10,'J':11,'Q':12,'K':13,'A':14 };

  const deck = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({ id: suit + rank, suit, rank, value: VALUES[rank] });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }

  // کارت‌ها یکی‌یکی و نوبتی بین ۴ بازیکن پخش می‌شوند تا اولین آس پیدا شود
  const cutCards = [];
  const sequence = []; // ترتیب پخش: { seat, card }
  let hakem = -1;
  let currentSeat = 0;

  // حداکثر ۵۲ کارت (کل دسته) را پخش می‌کنیم تا اولین آس پیدا شود
  // اما معمولاً در ۱۰-۲۰ کارت اول آس پیدا می‌شود
  let safety = 0;
  while (hakem === -1 && safety < 52) {
    safety++;
    const card = deck.pop();
    if (!card) break;
    sequence.push({ seat: currentSeat, card });
    if (cutCards.length < 4) {
      cutCards.push(card);
    }
    if (card.rank === 'A') {
      // اولین کسی که آس گرفت
      hakem = currentSeat;
      break;
    }
    currentSeat = (currentSeat + 1) % 4;
  }

  // اگر هیچ‌کس آس نگرفت (خیلی کم پیش می‌آید)، اولین کارت حاکم می‌شود
  if (hakem === -1) hakem = 0;

  room.cutting = {
    cards: cutCards,
    sequence,
    hakem,
    remainingDeck: deck,
    startedAt: Date.now()
  };
  room.updatedAt = Date.now();

  broadcastRoomsList();
  io.to(room.code).emit('cutting_start', {
    cards: cutCards,
    sequence,
    hakem
  });

  setTimeout(() => {
    if (rooms.get(room.code) && room.cutting) {
      startGame(room);
    }
  }, 2600);
}

function startGame(room) {
  const SUITS = ['S', 'H', 'D', 'C'];
  const RANKS = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
  const VALUES = { '2':2,'3':3,'4':4,'5':5,'6':6,'7':7,'8':8,'9':9,'10':10,'J':11,'Q':12,'K':13,'A':14 };

  const deck = room.cutting ? room.cutting.remainingDeck.slice() : [];
  const hakem = room.cutting ? room.cutting.hakem : Math.floor(Math.random() * 4);

  const hands = [[], [], [], []];
  for (let i = 0; i < 5; i++) {
    for (let s = 0; s < 4; s++) {
      hands[(hakem + s) % 4].push(deck.pop());
    }
  }

  room.gameState = {
    players: room.players,
    targetScore: room.targetScore,
    scores: [0, 0],
    round: 1,
    hakem,
    phase: 'hokm_select',
    hokm: null,
    deck,
    hands,
    currentTrick: [],
    playedCards: [],
    voidSuits: [[], [], [], []],
    tricks: [0, 0],
    turn: hakem,
    lastResult: null,
    dealStage: 1
  };
  room.cutting = null;
  room.updatedAt = Date.now();

  io.to(room.code).emit('game_state', room.gameState);
  broadcastRoomsList();
}

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log('Hokm server listening on port ' + PORT);
});