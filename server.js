const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/ws' });

const PORT = process.env.PORT || 10000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'shared-leagues.json');
const CATALOG_FILE = path.join(__dirname, 'data.json');

const ROUND_MS = 60 * 60 * 1000;
const SCOUT_MS = 30 * 60 * 1000;
const MAX_TEAMS = 20;

const catalog = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
let leagues = {};

function id() {
  return crypto.randomUUID();
}

function pick(array) {
  return array[Math.floor(Math.random() * array.length)];
}

function clamp(number, min, max) {
  return Math.max(min, Math.min(max, number));
}

function money(number) {
  return Math.max(0, Math.round(number));
}

function persist() {
  fs.mkdirSync(DATA_DIR, { recursive: true });

  const temporaryFile = DB_FILE + '.tmp';

  fs.writeFileSync(
    temporaryFile,
    JSON.stringify(leagues)
  );

  fs.renameSync(temporaryFile, DB_FILE);
}

function load() {
  try {
    leagues = JSON.parse(
      fs.readFileSync(DB_FILE, 'utf8')
    );
  } catch {
    leagues = {};
  }
}

function sampleRoster(clubId, clubName) {
  const source = Array.isArray(catalog.samplePlayers)
    ? catalog.samplePlayers
    : [];

  const fallback = [
    ['Portero', 'POR', 70],
    ['Defensa derecho', 'DF', 68],
    ['Central', 'DF', 72],
    ['Central', 'DF', 71],
    ['Lateral izquierdo', 'DF', 69],
    ['Mediocentro', 'MC', 72],
    ['Mediocentro', 'MC', 70],
    ['Interior', 'MC', 73],
    ['Extremo derecho', 'ED', 74],
    ['Delantero', 'DC', 76],
    ['Extremo izquierdo', 'EI', 73],
    ['Portero suplente', 'POR', 64],
    ['Defensa suplente', 'DF', 65],
    ['Centrocampista suplente', 'MC', 66],
    ['Delantero suplente', 'DC', 67]
  ].map(([name, position, rating]) => ({
    name,
    position,
    rating
  }));

  const base = source.length >= 11
    ? source
    : fallback;

  return base.slice(0, 15).map((player, index) => {
    const rating = Number(player.rating) || 65;

    return {
      id: id(),
      name: player.name || `${clubName} ${index + 1}`,
      position: player.position || 'MC',
      rating: clamp(rating, 45, 95),
      age: Number(player.age) || 20 + Math.floor(Math.random() * 13),
      value: Math.max(
        150000,
        Math.round(rating ** 3 * 85)
      ),
      salary: Math.max(1000, Math.round(rating * 450)),
      energy: 100,
      form: 0,
      lastStats: null,
      listed: false
    };
  });
}

function makeTeam(club, index) {
  const clubId = club.id || `extra-${index + 1}`;
  const teamId = id();

  const team = {
    id: teamId,
    clubId,
    name: club.name,

    ownerId: null,
    managerName: null,
    isBot: true,

    points: 0,
    played: 0,
    wins: 0,
    draws: 0,
    losses: 0,

    goalsFor: 0,
    goalsAgainst: 0,
    goalDiff: 0,

    money: Number(club.budget) || 25000000,

    stadiumLevel: 1,
    capacity: 8000,
    ticketPrice: 18,

    formation: '4-3-3',
    mentality: 'balanced',
    pressing: 'medium',

    lineup: [],
    players: sampleRoster(teamId, club.name)
  };

  team.lineup = team.players
    .slice(0, 11)
    .map(player => player.id);

  return team;
}

function makeSchedule(teams) {
  let rotation = teams.map(team => team.id);

  if (rotation.length % 2) {
    rotation.push(null);
  }

  const n = rotation.length;
  const rounds = n - 1;
  const half = n / 2;

  const firstHalf = [];

  for (let round = 0; round < rounds; round++) {
    for (let i = 0; i < half; i++) {
      const a = rotation[i];
      const b = rotation[n - 1 - i];

      if (a && b) {
        firstHalf.push({
          round: round + 1,
          homeId: round % 2 ? b : a,
          awayId: round % 2 ? a : b,
          played: false
        });
      }
    }

    const fixed = rotation[0];
    const rest = rotation.slice(1);

    rest.unshift(rest.pop());
    rotation = [fixed, ...rest];
  }

  const secondHalf = firstHalf.map(fixture => ({
    round: fixture.round + rounds,
    homeId: fixture.awayId,
    awayId: fixture.homeId,
    played: false
  }));

  return [...firstHalf, ...secondHalf];
}

function ensureLeague(leagueId) {
  if (leagues[leagueId]) {
    return leagues[leagueId];
  }

  const source = catalog.leagues.find(
    league => league.id === leagueId
  );

  if (!source) {
    throw new Error('Competición no encontrada');
  }

  const clubs = [...source.clubs];

  while (clubs.length < MAX_TEAMS) {
    clubs.push({
      id: `extra-${clubs.length + 1}`,
      name: `Club invitado ${clubs.length + 1}`,
      budget: 18000000
    });
  }

  const teams = clubs
    .slice(0, MAX_TEAMS)
    .map(makeTeam);

  const now = Date.now();

  leagues[leagueId] = {
    id: leagueId,
    name: source.name,

    teams,
    fixtures: makeSchedule(teams),

    round: 1,
    nextKickoff: now + ROUND_MS,

    lastResults: [],
    market: [],
    transactions: [],
    scoutJobs: {},

    createdAt: now,
    season: 1,
    finished: false
  };

  persist();

  return leagues[leagueId];
}

function publicLeague(league, managerId) {
  const mine = league.teams.find(
    team => team.ownerId === managerId
  ) || null;

  const table = [...league.teams].sort((a, b) =>
    b.points - a.points ||
    b.goalDiff - a.goalDiff ||
    b.goalsFor - a.goalsFor
  );

  const teams = table.map(team => ({
    id: team.id,
    name: team.name,

    ownerId: team.ownerId,
    managerName: team.managerName,
    isBot: team.isBot,

    points: team.points,
    played: team.played,
    wins: team.wins,
    draws: team.draws,
    losses: team.losses,

    goalsFor: team.goalsFor,
    goalsAgainst: team.goalsAgainst,
    goalDiff: team.goalDiff
  }));

  const fixtures = league.fixtures.map(fixture => ({
    ...fixture,
    homeName: league.teams.find(
      team => team.id === fixture.homeId
    )?.name,
    awayName: league.teams.find(
      team => team.id === fixture.awayId
    )?.name
  }));

  const safeTeam = team => team
    ? {
        ...team,
        players: team.players.map(player => ({ ...player }))
      }
    : null;

  return {
    leagueId: league.id,
    leagueName: league.name,

    round: league.round,
    nextKickoff: league.nextKickoff,
    finished: league.finished,

    teams,
    fixtures,

    userClub: safeTeam(mine),

    lastResults: league.lastResults.slice(-10),

    market: league.market.filter(
      listing => !listing.sold
    ),

    transactions: league.transactions.slice(-12),

    scout: mine
      ? league.scoutJobs[managerId] || null
      : null
  };
}

function getLeague(leagueId) {
  const league = leagues[leagueId];

  if (!league) {
    throw new Error('Liga no inicializada');
  }

  return league;
}

function getOwnedTeam(league, managerId) {
  const team = league.teams.find(
    item => item.ownerId === managerId
  );

  if (!team) {
    throw new Error(
      'No tienes un club en esta competición'
    );
  }

  return team;
}

function broadcast(leagueId, payload) {
  const data = JSON.stringify(payload);

  for (const client of wss.clients) {
    if (
      client.readyState === WebSocket.OPEN &&
      client.leagueId === leagueId
    ) {
      client.send(data);
    }
  }
}

function broadcastState(league) {
  for (const client of wss.clients) {
    if (
      client.readyState === WebSocket.OPEN &&
      client.leagueId === league.id
    ) {
      client.send(JSON.stringify({
        type: 'state',
        state: publicLeague(league, client.managerId)
      }));
    }
  }
}

function rosterStrength(team) {
  const eleven = team.lineup
    .map(playerId =>
      team.players.find(player => player.id === playerId)
    )
    .filter(Boolean);

  const chosen = eleven.length >= 7
    ? eleven
    : team.players.slice(0, 11);

  const energy = chosen.reduce(
    (sum, player) => sum + player.energy,
    0
  ) / Math.max(1, chosen.length);

  const average = chosen.reduce(
    (sum, player) => sum + player.rating,
    0
  ) / Math.max(1, chosen.length);

  return average * (0.82 + energy / 550);
}

function matchStats(team, opponent, goals) {
  const players = team.players;

  const attackers = players.filter(player =>
    ['DC', 'ED', 'EI', 'MC'].includes(player.position)
  );

  const goalSlots = Array.from(
    { length: goals },
    () => pick(attackers.length ? attackers : players)
  );

  return players.map(player => {
    const starter = team.lineup.includes(player.id);

    const minutes = starter
      ? Math.floor(70 + Math.random() * 21)
      : Math.floor(Math.random() * 25);

    const attempted = Math.floor(
      (starter ? 15 : 3) + Math.random() * 28
    );

    const completed = Math.floor(
      attempted * (0.68 + Math.random() * 0.27)
    );

    const shots = ['DC', 'ED', 'EI'].includes(player.position)
      ? Math.floor(Math.random() * 4)
      : Math.floor(Math.random() * 2);

    const scored = goalSlots.filter(
      item => item && item.id === player.id
    ).length;

    const stats = {
      minutes,

      passesAttempted: attempted,
      passesCompleted: completed,

      shots,
      shotsOnTarget: Math.min(
        shots,
        Math.floor(Math.random() * (shots + 1))
      ),

      goals: scored,
      assists: Math.random() < 0.1 ? 1 : 0,

      yellowCards: Math.random() < 0.09 ? 1 : 0,
      redCards: Math.random() < 0.006 ? 1 : 0,

      fouls: Math.floor(Math.random() * 3),

      dribblesAttempted: Math.floor(Math.random() * 6),
      dribblesCompleted: Math.floor(Math.random() * 4),

      interceptions: Math.floor(Math.random() * 5),
      tackles: Math.floor(Math.random() * 5),

      clearances: player.position === 'DF'
        ? Math.floor(Math.random() * 7)
        : 0,

      involvements: Math.floor(12 + Math.random() * 35)
    };

    stats.score = clamp(
      6 +
      (stats.passesCompleted / Math.max(1, stats.passesAttempted) - 0.75) * 3 +
      scored * 1.4 +
      stats.interceptions * 0.12 -
      stats.yellowCards * 0.5 +
      (Math.random() - 0.5),
      3,
      10
    );

    player.lastStats = stats;

    player.energy = clamp(
      player.energy - (starter ? 12 : 5),
      35,
      100
    );

    player.form = clamp(
      (player.form || 0) +
      (stats.score >= 7 ? 1 : stats.score < 5 ? -1 : 0),
      -5,
      5
    );

    return {
      playerId: player.id,
      name: player.name,
      position: player.position,
      ...stats
    };
  });
}

function simulateFixture(league, fixture) {
  const home = league.teams.find(
    team => team.id === fixture.homeId
  );

  const away = league.teams.find(
    team => team.id === fixture.awayId
  );

  const homePower =
    rosterStrength(home) *
    (home.mentality === 'attack'
      ? 1.08
      : home.mentality === 'defense'
        ? 0.96
        : 1) *
    1.045;

  const awayPower =
    rosterStrength(away) *
    (away.mentality === 'attack'
      ? 1.08
      : away.mentality === 'defense'
        ? 0.96
        : 1);

  const homeGoals = clamp(
    Math.round(Math.random() * 2 + (homePower - awayPower) / 13),
    0,
    5
  );

  const awayGoals = clamp(
    Math.round(Math.random() * 2 + (awayPower - homePower) / 14),
    0,
    5
  );

  for (const team of [home, away]) {
    const goalsFor = team === home ? homeGoals : awayGoals;
    const goalsAgainst = team === home ? awayGoals : homeGoals;

    team.played++;
    team.goalsFor += goalsFor;
    team.goalsAgainst += goalsAgainst;
    team.goalDiff = team.goalsFor - team.goalsAgainst;

    if (goalsFor > goalsAgainst) {
      team.points += 3;
      team.wins++;
    } else if (goalsFor === goalsAgainst) {
      team.points++;
      team.draws++;
    } else {
      team.losses++;
    }
  }

  const homeStats = matchStats(home, away, homeGoals);
  const awayStats = matchStats(away, home, awayGoals);

  const events = [];

  for (let i = 0; i < homeGoals; i++) {
    events.push({
      minute: pick([8, 17, 26, 39, 51, 64, 76, 88]),
      text: `Gol de ${home.name}`
    });
  }

  for (let i = 0; i < awayGoals; i++) {
    events.push({
      minute: pick([12, 23, 34, 47, 59, 71, 83, 90]),
      text: `Gol de ${away.name}`
    });
  }

  events.sort((a, b) => a.minute - b.minute);

  const income = Math.round(
    home.capacity *
    home.ticketPrice *
    (0.35 + Math.random() * 0.4)
  );

  home.money += income;

  fixture.played = true;
  fixture.homeGoals = homeGoals;
  fixture.awayGoals = awayGoals;
  fixture.events = events;

  const result = {
    round: fixture.round,

    homeName: home.name,
    awayName: away.name,

    homeGoals,
    awayGoals,

    events,
    homeStats,
    awayStats
  };

  league.lastResults.push(result);

  return result;
}

function playRound(league) {
  if (league.finished || league.round > 38) {
    return;
  }

  const round = league.round;

  const fixtures = league.fixtures.filter(fixture =>
    fixture.round === round && !fixture.played
  );

  fixtures.forEach(fixture =>
    simulateFixture(league, fixture)
  );

  if (round >= 38) {
    league.finished = true;
    league.round = 38;
  } else {
    league.round++;
  }

  league.nextKickoff = Date.now() + ROUND_MS;

  persist();
  broadcastState(league);

  broadcast(league.id, {
    type: 'round-finished',
    round
  });
}

function requireBody(req, ...keys) {
  for (const key of keys) {
    if (
      req.body[key] === undefined ||
      req.body[key] === null ||
      req.body[key] === ''
    ) {
      throw new Error(`Falta el dato: ${key}`);
    }
  }
}

app.use(express.json({ limit: '100kb' }));
app.use(express.static(__dirname));

app.get('/api/config', (req, res) => {
  res.json({
    leagues: catalog.leagues.map(league => ({
      id: league.id,
      name: league.name,
      clubs: league.clubs.length
    }))
  });
});

app.post('/api/join', (req, res) => {
  try {
    requireBody(req, 'managerId', 'username', 'leagueId');

    const managerId = String(req.body.managerId).slice(0, 80);
    const username = String(req.body.username)
      .trim()
      .slice(0, 20) || 'Entrenador';

    const league = ensureLeague(String(req.body.leagueId));

    let team = league.teams.find(
      item => item.ownerId === managerId
    );

    if (!team) {
      const available = league.teams.filter(
        item => !item.ownerId
      );

      if (!available.length) {
        throw new Error(
          'Esta liga ya tiene sus 20 clubes ocupados. Prueba otra competición.'
        );
      }

      team = pick(available);

      team.ownerId = managerId;
      team.managerName = username;
      team.isBot = false;
    } else {
      team.managerName = username;
    }

    persist();

    res.json(publicLeague(league, managerId));
    broadcastState(league);

  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get('/api/state', (req, res) => {
  try {
    const league = getLeague(String(req.query.leagueId));

    res.json(
      publicLeague(league, String(req.query.managerId || ''))
    );

  } catch (error) {
    res.status(404).json({ error: error.message });
  }
});

app.post('/api/tactics', (req, res) => {
  try {
    requireBody(req, 'leagueId', 'managerId');

    const league = getLeague(req.body.leagueId);
    const team = getOwnedTeam(league, req.body.managerId);

    if (Date.now() > league.nextKickoff - 30000) {
      throw new Error(
        'Las tácticas están bloqueadas a 30 segundos del partido.'
      );
    }

    const formations = [
      '4-3-3',
      '4-4-2',
      '4-2-3-1',
      '3-5-2'
    ];

    if (!formations.includes(req.body.formation)) {
      throw new Error('Formación no válida');
    }

    team.formation = req.body.formation;

    team.mentality = [
      'balanced',
      'attack',
      'defense'
    ].includes(req.body.mentality)
      ? req.body.mentality
      : 'balanced';

    team.pressing = [
      'low',
      'medium',
      'high'
    ].includes(req.body.pressing)
      ? req.body.pressing
      : 'medium';

    if (Array.isArray(req.body.lineup)) {
      const valid = req.body.lineup.filter(playerId =>
        team.players.some(player => player.id === playerId)
      );

      team.lineup = [...new Set(valid)].slice(0, 11);
    }

    persist();
    broadcastState(league);

    res.json(publicLeague(league, req.body.managerId));

  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post('/api/scout', (req, res) => {
  try {
    requireBody(req, 'leagueId', 'managerId');

    const league = getLeague(req.body.leagueId);

    getOwnedTeam(league, req.body.managerId);

    league.scoutJobs[req.body.managerId] = {
      sentAt: Date.now(),
      readyAt: Date.now() + SCOUT_MS,
      ready: false,
      summary: null
    };

    persist();

    res.json(publicLeague(league, req.body.managerId));

  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post('/api/train', (req, res) => {
  try {
    requireBody(
      req,
      'leagueId',
      'managerId',
      'playerId',
      'focus'
    );

    const league = getLeague(req.body.leagueId);
    const team = getOwnedTeam(league, req.body.managerId);

    const player = team.players.find(
      item => item.id === req.body.playerId
    );

    if (!player) {
      throw new Error('Jugador no encontrado');
    }

    if (player.energy < 25) {
      throw new Error(
        'El jugador necesita descansar antes de entrenar.'
      );
    }

    if (Date.now() > league.nextKickoff - 30000) {
      throw new Error(
        'No puedes entrenar justo antes del partido.'
      );
    }

    const cost = 15000;

    if (team.money < cost) {
      throw new Error('No tienes suficiente presupuesto.');
    }

    const allowed = [
      'shooting',
      'passing',
      'defending',
      'fitness',
      'speed',
      'goalkeeping'
    ];

    if (!allowed.includes(String(req.body.focus))) {
      throw new Error('Entrenamiento no válido');
    }

    team.money -= cost;

    player.energy = clamp(
      player.energy - 12,
      0,
      100
    );

    player.trainingFocus = String(req.body.focus);

    if (Math.random() < 0.65) {
      player.rating = clamp(player.rating + 1, 45, 99);
    }

    player.value = Math.round(player.value * 1.04);

    persist();
    broadcastState(league);

    res.json(publicLeague(league, req.body.managerId));

  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post('/api/stadium', (req, res) => {
  try {
    requireBody(req, 'leagueId', 'managerId');

    const league = getLeague(req.body.leagueId);
    const team = getOwnedTeam(league, req.body.managerId);

    const cost = 250000 * team.stadiumLevel;

    if (team.money < cost) {
      throw new Error('No tienes suficiente presupuesto.');
    }

    team.money -= cost;
    team.stadiumLevel++;
    team.capacity += 2500;
    team.ticketPrice++;

    persist();
    broadcastState(league);

    res.json(publicLeague(league, req.body.managerId));

  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post('/api/market/list', (req, res) => {
  try {
    requireBody(
      req,
      'leagueId',
      'managerId',
      'playerId',
      'price'
    );

    const league = getLeague(req.body.leagueId);
    const team = getOwnedTeam(league, req.body.managerId);

    const player = team.players.find(
      item => item.id === req.body.playerId
    );

    if (!player) {
      throw new Error('Jugador no encontrado');
    }

    if (team.lineup.includes(player.id)) {
      throw new Error(
        'Saca al jugador del once antes de ponerlo en venta.'
      );
    }

    const price = money(Number(req.body.price));

    if (price < 10000) {
      throw new Error('Precio mínimo: 10.000 €');
    }

    if (league.market.some(listing =>
      listing.playerId === player.id && !listing.sold
    )) {
      throw new Error('Este jugador ya está en el mercado.');
    }

    league.market.push({
      id: id(),

      playerId: player.id,
      playerName: player.name,
      position: player.position,
      rating: player.rating,
      value: player.value,

      price,

      sellerId: team.id,
      sellerName: team.name,

      listedAt: Date.now(),
      sold: false
    });

    player.listed = true;

    persist();
    broadcastState(league);

    res.json(publicLeague(league, req.body.managerId));

  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post('/api/market/buy', (req, res) => {
  try {
    requireBody(
      req,
      'leagueId',
      'managerId',
      'listingId'
    );

    const league = getLeague(req.body.leagueId);
    const buyer = getOwnedTeam(league, req.body.managerId);

    const listing = league.market.find(item =>
      item.id === req.body.listingId && !item.sold
    );

    if (!listing) {
      throw new Error('El jugador ya no está disponible.');
    }

    if (listing.sellerId === buyer.id) {
      throw new Error('No puedes comprar tu propio jugador.');
    }

    if (buyer.money < listing.price) {
      throw new Error('No tienes suficiente presupuesto.');
    }

    const seller = league.teams.find(
      team => team.id === listing.sellerId
    );

    const player = seller?.players.find(
      item => item.id === listing.playerId
    );

    if (!seller || !player) {
      throw new Error('No se encuentra el jugador.');
    }

    if (buyer.players.length >= 25) {
      throw new Error('Tu plantilla ya tiene 25 jugadores.');
    }

    buyer.money -= listing.price;
    seller.money += listing.price;

    seller.players = seller.players.filter(
      item => item.id !== player.id
    );

    seller.lineup = seller.lineup.filter(
      playerId => playerId !== player.id
    );

    player.listed = false;

    buyer.players.push(player);

    listing.sold = true;
    listing.buyerName = buyer.name;

    league.transactions.push({
      id: id(),
      text: `${buyer.name} ficha a ${player.name} desde ${seller.name}`,
      amount: listing.price,
      at: Date.now()
    });

    persist();
    broadcastState(league);

    res.json(publicLeague(league, req.body.managerId));

  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get('/health', (req, res) => {
  res.json({
    ok: true,
    leagues: Object.keys(leagues).length
  });
});

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://localhost');

  const leagueId = url.searchParams.get('league');
  const managerId = url.searchParams.get('manager');

  try {
    const league = getLeague(leagueId);

    ws.leagueId = leagueId;
    ws.managerId = managerId;

    ws.send(JSON.stringify({
      type: 'state',
      state: publicLeague(league, managerId)
    }));

  } catch {
    ws.close();
  }
});

load();

setInterval(() => {
  let changed = false;

  for (const league of Object.values(leagues)) {
    if (
      !league.finished &&
      Date.now() >= league.nextKickoff
    ) {
      playRound(league);
      changed = true;
    }

    for (const [managerId, job] of Object.entries(
      league.scoutJobs || {}
    )) {
      if (!job.ready && Date.now() >= job.readyAt) {
        job.ready = true;

        job.summary =
          'Informe orientativo: el rival mantiene una estructura equilibrada. ' +
          'Observa especialmente las bandas y los espacios entre defensa y mediocampo.';

        changed = true;
      }
    }

    for (const team of league.teams) {
      for (const player of team.players) {
        if (
          player.energy < 100 &&
          Math.random() < 0.08
        ) {
          player.energy = clamp(
            player.energy + 1,
            0,
            100
          );
        }
      }
    }
  }

  if (changed) {
    persist();
  }

  for (const league of Object.values(leagues)) {
    broadcastState(league);
  }

}, 15000);

server.listen(PORT, () => {
  console.log(
    `Football Manager Online compartido escuchando en ${PORT}`
  );
});
