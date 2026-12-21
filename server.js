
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
const DB_FILE = path.join(DATA_DIR, 'games.json');
const CATALOG_FILE = path.join(__dirname, 'data.json');

const HOUR = 60 * 60 * 1000;

let catalog = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
let games = {};

function persist() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DB_FILE, JSON.stringify(games, null, 2));
}

function load() {
    try {
        games = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    } catch {
        games = {};
    }
}

function pick(array) {
    return array[Math.floor(Math.random() * array.length)];
}

function clamp(number, min, max) {
    return Math.max(min, Math.min(max, number));
}

function makePlayer(player, clubId) {
    return {
        ...player,
        id: crypto.randomUUID(),
        clubId,
        lastStats: null,
        training: 0
    };
}

function createSquad(clubId) {
    return catalog.samplePlayers.map(player =>
        makePlayer(player, clubId)
    );
}

function makeTeam(name, isBot = true, clubInfo = null) {
    const id = crypto.randomUUID();

    return {
        id,
        name,
        isBot,
        points: 0,
        played: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        goalsFor: 0,
        goalsAgainst: 0,
        goalDiff: 0,
        money: clubInfo?.budget || 30000000,
        stadiumLevel: 1,
        capacity: 8000,
        players: createSquad(id),
        formation: '4-3-3',
        mentality: 'balanced',
        pressing: 'medium'
    };
}

function generateSchedule(teams) {
    const arr = teams.map(team => team.id);

    if (arr.length % 2) arr.push(null);

    const n = arr.length;
    const rounds = n - 1;
    const half = n / 2;

    const fixtures = [];
    let rotation = arr.slice();

    for (let r = 0; r < rounds; r++) {
        for (let i = 0; i < half; i++) {
            const a = rotation[i];
            const b = rotation[n - 1 - i];

            if (!a || !b) continue;

            fixtures.push({
                round: r + 1,
                homeId: r % 2 ? b : a,
                awayId: r % 2 ? a : b,
                played: false
            });
        }

        const fixed = rotation[0];
        const rest = rotation.slice(1);

        rest.unshift(rest.pop());
        rotation = [fixed, ...rest];
    }

    const firstHalf = fixtures.slice();

    firstHalf.forEach(fixture => {
        fixtures.push({
            round: fixture.round + rounds,
            homeId: fixture.awayId,
            awayId: fixture.homeId,
            played: false
        });
    });

    return fixtures;
}

function makeGame(username, leagueId) {
    const league = catalog.leagues.find(
        item => item.id === leagueId
    );

    if (!league) throw Error('Competición no encontrada');

    const clubs = [...league.clubs];
    const chosen = pick(clubs);

    const user = makeTeam(chosen.name, false, chosen);

    const teams = [user];
    const others = clubs.filter(club => club.id !== chosen.id);

    while (teams.length < 20) {
        const club = others.length
            ? others.shift()
            : {
                name: `Club Bot ${teams.length + 1}`,
                budget: 20000000
            };

        teams.push(makeTeam(club.name, true, club));
    }

    const gameId = crypto.randomUUID();
    const now = Date.now();

    const game = {
        gameId,
        username,
        leagueId,
        leagueName: league.name,
        userClubId: user.id,
        teams,
        fixtures: generateSchedule(teams),
        round: 1,
        nextKickoff: now + HOUR,
        createdAt: now,
        lastMatch: null,
        scout: null
    };

    games[gameId] = game;
    persist();

    return publicState(game);
}

function publicState(game) {
    const userClub = game.teams.find(
        team => team.id === game.userClubId
    );

    const teams = game.teams.map(team => ({
        id: team.id,
        name: team.name,
        points: team.points,
        played: team.played,
        goalDiff: team.goalDiff
    }));

    const fixtures = game.fixtures.map(fixture => ({
        ...fixture,
        homeName: game.teams.find(
            team => team.id === fixture.homeId
        )?.name,
        awayName: game.teams.find(
            team => team.id === fixture.awayId
        )?.name
    }));

    return {
        gameId: game.gameId,
        username: game.username,
        leagueName: game.leagueName,
        round: game.round,
        nextKickoff: game.nextKickoff,
        teams,
        fixtures,
        userClub,
        lastMatch: game.lastMatch,
        scout: game.scout
    };
}

function randomStats(player, minutes) {
    const position = player.position;
    const rating = player.rating;

    const attempted = Math.floor(
        12 + Math.random() * 40 + (position === 'MC' ? 15 : 0)
    );

    const completed = Math.floor(
        attempted * (0.68 + Math.random() * 0.27)
    );

    const shots = position === 'DC'
        ? Math.floor(Math.random() * 5)
        : Math.floor(Math.random() * 2);

    const goals = shots > 0 && Math.random() < (0.08 + rating / 150)
        ? 1
        : 0;

    const yellow = Math.random() < 0.08 ? 1 : 0;
    const red = Math.random() < 0.008 ? 1 : 0;

    const dribbles = Math.floor(Math.random() * 5);
    const fouls = Math.floor(Math.random() * 3);

    const interceptions = position === 'DF' || position === 'MC'
        ? Math.floor(Math.random() * 5)
        : Math.floor(Math.random() * 2);

    const score = clamp(
        6 +
        (completed / Math.max(1, attempted) - 0.75) * 3 +
        goals * 1.5 +
        interceptions * 0.15 -
        yellow * 0.7 -
        red * 2 +
        (Math.random() - 0.5) * 1.3,
        3,
        10
    );

    return {
        minutes,
        passesAttempted: attempted,
        passesCompleted: completed,
        shots,
        shotsOnTarget: Math.min(
            shots,
            Math.floor(Math.random() * (shots + 1))
        ),
        goals,
        assists: Math.random() < 0.08 ? 1 : 0,
        yellowCards: yellow,
        redCards: red,
        fouls,
        dribblesAttempted: dribbles + Math.floor(Math.random() * 3),
        dribblesCompleted: dribbles,
        interceptions,
        tackles: Math.floor(Math.random() * 5),
        clearances: position === 'DF'
            ? Math.floor(Math.random() * 7)
            : 0,
        involvements: Math.floor(15 + Math.random() * 35),
        score,
        heatmap: Array.from({ length: 12 }, () => ({
            x: Math.round(Math.random() * 100),
            y: Math.round(Math.random() * 100)
        }))
    };
}

function simulateFixture(game, fixture) {
    const home = game.teams.find(
        team => team.id === fixture.homeId
    );

    const away = game.teams.find(
        team => team.id === fixture.awayId
    );

    const strength = team =>
        team.players.reduce((sum, player) => sum + player.rating, 0) /
        Math.max(1, team.players.length);

    const tactic = team =>
        team.mentality === 'attack'
            ? 1.12
            : team.mentality === 'defense'
                ? 0.91
                : 1;

    const homePower = strength(home) * tactic(home) * 1.04;
    const awayPower = strength(away) * tactic(away);

    const homeGoals = clamp(
        Math.round(Math.random() * 2 + (homePower - awayPower) / 12),
        0,
        5
    );

    const awayGoals = clamp(
        Math.round(Math.random() * 2 + (awayPower - homePower) / 13),
        0,
        5
    );

    const events = [];

    for (let i = 0; i < homeGoals; i++) {
        events.push({
            minute: pick([7, 18, 29, 42, 55, 67, 78, 89]),
            text: `⚽ Gol de ${home.name}`
        });
    }

    for (let i = 0; i < awayGoals; i++) {
        events.push({
            minute: pick([11, 23, 36, 49, 61, 73, 84, 90]),
            text: `⚽ Gol de ${away.name}`
        });
    }

    events.sort((a, b) => a.minute - b.minute);

    for (const team of [home, away]) {
        const gf = team === home ? homeGoals : awayGoals;
        const ga = team === home ? awayGoals : homeGoals;

        team.played++;
        team.goalsFor += gf;
        team.goalsAgainst += ga;
        team.goalDiff = team.goalsFor - team.goalsAgainst;

        if (homeGoals === awayGoals) {
            team.points++;
            team.draws++;
        } else if (
            (team === home && homeGoals > awayGoals) ||
            (team === away && awayGoals > homeGoals)
        ) {
            team.points += 3;
            team.wins++;
        } else {
            team.losses++;
        }

        team.players.forEach(player => {
            const minutes = Math.random() < 0.12
                ? Math.floor(15 + Math.random() * 35)
                : 90;

            player.lastStats = randomStats(player, minutes);
        });
    }

    let income = 0;

    if (
        home.id === game.userClubId ||
        away.id === game.userClubId
    ) {
        const club = home.id === game.userClubId ? home : away;

        income = Math.round(
            club.capacity * (8 + Math.random() * 5)
        );

        club.money += income;
    }

    fixture.played = true;
    fixture.homeGoals = homeGoals;
    fixture.awayGoals = awayGoals;
    fixture.events = events;

    if (
        home.id === game.userClubId ||
        away.id === game.userClubId
    ) {
        game.lastMatch = {
            round: fixture.round,
            homeName: home.name,
            awayName: away.name,
            homeGoals,
            awayGoals,
            events,
            income,
            homeStats: teamStats(home),
            awayStats: teamStats(away)
        };

        broadcast(game.gameId, {
            type: 'match-event',
            event: {
                minute: 0,
                text: 'Comienza el partido'
            }
        });

        events.forEach(event => {
            broadcast(game.gameId, {
                type: 'match-event',
                event
            });
        });
    }
}

function teamStats(team) {
    return {
        players: team.players.map(player => ({
            name: player.name,
            position: player.position,
            ...player.lastStats
        }))
    };
}

function broadcast(gameId, message) {
    const data = JSON.stringify(message);

    wss.clients.forEach(client => {
        if (
            client.readyState === WebSocket.OPEN &&
            client.gameId === gameId
        ) {
            client.send(data);
        }
    });
}

function playRound(game) {
    const round = game.round;

    const matches = game.fixtures.filter(
        fixture => fixture.round === round && !fixture.played
    );

    matches.forEach(fixture => simulateFixture(game, fixture));

    game.round = round >= 38 ? 38 : round + 1;
    game.nextKickoff = Date.now() + HOUR;

    persist();

    broadcast(game.gameId, {
        type: 'state',
        state: publicState(game)
    });
}

function findGame(id) {
    const game = games[id];

    if (!game) {
        throw Error('Partida no encontrada');
    }

    return game;
}

app.use(express.json());
app.use(express.static(__dirname));

app.get('/api/config', (req, res) => {
    res.json({
        leagues: catalog.leagues.map(league => ({
            id: league.id,
            name: league.name
        }))
    });
});

app.post('/api/new-game', (req, res) => {
    try {
        const game = makeGame(
            String(req.body.username || 'Entrenador').slice(0, 18),
            req.body.leagueId
        );

        res.json(game);
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/tactics', (req, res) => {
    try {
        const game = findGame(req.body.gameId);
        const team = game.teams.find(
            item => item.id === game.userClubId
        );

        if (Date.now() > game.nextKickoff - 30000) {
            throw Error('La alineación está bloqueada por el inicio del partido');
        }

        team.formation = req.body.formation;
        team.mentality = req.body.mentality;
        team.pressing = req.body.pressing;

        persist();
        res.json(publicState(game));
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/scout', (req, res) => {
    try {
        const game = findGame(req.body.gameId);

        game.scout = {
            sentAt: Date.now(),
            readyAt: Date.now() + 30 * 60 * 1000,
            ready: false,
            summary: null
        };

        persist();
        res.json(publicState(game));
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/upgrade-stadium', (req, res) => {
    try {
        const game = findGame(req.body.gameId);

        const team = game.teams.find(
            item => item.id === game.userClubId
        );

        if (team.money < 25000) {
            throw Error('No tienes suficiente dinero');
        }

        team.money -= 25000;
        team.stadiumLevel++;
        team.capacity += 3000;

        persist();
        res.json(publicState(game));
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.get('/health', (req, res) => {
    res.json({ ok: true });
});

wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://localhost');
    const id = url.searchParams.get('game');

    try {
        const game = findGame(id);

        ws.gameId = id;

        ws.send(JSON.stringify({
            type: 'state',
            state: publicState(game)
        }));
    } catch {
        ws.close();
    }
});

load();

setInterval(() => {
    for (const game of Object.values(games)) {
        if (
            game.round <= 38 &&
            Date.now() >= game.nextKickoff
        ) {
            playRound(game);
        }

        if (
            game.scout &&
            !game.scout.ready &&
            Date.now() >= game.scout.readyAt
        ) {
            game.scout.ready = true;

            game.scout.summary =
                'El rival muestra patrones de juego equilibrados y tendencia a atacar por bandas.';

            persist();

            broadcast(game.gameId, {
                type: 'state',
                state: publicState(game)
            });
        }
    }
}, 1000);

server.listen(PORT, () => {
    console.log(`Football Manager Online escuchando en ${PORT}`);
});
