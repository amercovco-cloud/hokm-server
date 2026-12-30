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

io.on('connection', (socket) => {
  console.log('User connected:', socket.id);

  socket.on('create_room', ({ name, avatar, targetScore }) => {
    let code;
    do {
      code = String(Math.floor(1000 + Math.random() * 9000));
    } while (rooms.has(code));

    const room = {
      code,
      hostUid: socket.id,
      targetScore: targetScore || 7,
      players: [{ uid: socket.id, name, avatar, isBot: false }, null, null, null],
      gameState: null
    };
    rooms.set(code, room);
    socket.join(code);
    socket.emit('room_created', { code });
    io.to(code).emit('room_state', room);
  });

  socket.on('join_room', ({ code, name, avatar }) => {
    const room = rooms.get(code);
    if (!room) {
      socket.emit('error_msg', 'اتاقی با این کد پیدا نشد');
      return;
    }

    let seat = room.players.findIndex(p => p && p.uid === socket.id);
    if (seat === -1) {
      seat = room.players.findIndex(p => !p);
      if (seat === -1) {
        socket.emit('error_msg', 'این اتاق پر است');
        return;
      }
      room.players[seat] = { uid: socket.id, name, avatar, isBot: false };
    }

    socket.join(code);
    socket.emit('joined_room', { code, seat });
    io.to(code).emit('room_state', room);

    const count = room.players.filter(Boolean).length;
    if (count >= 4 && !room.gameState) {
      startGame(room);
    }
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
    io.to(code).emit('room_state', room);
    if (!room.gameState) {
      startGame(room);
    }
  });

  socket.on('sync_state', ({ code, gameState }) => {
    const room = rooms.get(code);
    if (!room) return;
    room.gameState = gameState;
    socket.to(code).emit('game_state', gameState);
  });

  socket.on('leave_room', ({ code }) => {
    const room = rooms.get(code);
    if (!room) return;
    const seat = room.players.findIndex(p => p && p.uid === socket.id);
    if (seat !== -1) {
      room.players[seat] = null;
    }
    socket.leave(code);
    io.to(code).emit('room_state', room);
  });

  socket.on('disconnect', () => {
    console.log('User disconnected:', socket.id);
    for (const [code, room] of rooms.entries()) {
      const seat = room.players.findIndex(p => p && p.uid === socket.id);
      if (seat !== -1) {
        room.players[seat] = null;
        io.to(code).emit('room_state', room);
      }
    }
  });
});

function startGame(room) {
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

  const hakem = Math.floor(Math.random() * 4);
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

  io.to(room.code).emit('game_state', room.gameState);
}

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log('Hokm server listening on port ' + PORT);
});
