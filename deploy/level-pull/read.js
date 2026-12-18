// Executed by reader.py in the pinned CUP release.
const { MongoClient } = require('mongodb');
const {
  PlayerLevelProjectionService,
} = require('./dist/player-ratings/player-level-projection.service.js');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
async function read() {
  let data = '';
  for await (const chunk of process.stdin) {
    data += chunk;
    if (data.length > 8192) throw Error();
  }
  const ids = JSON.parse(data);
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 100 ||
    !ids.every((id) => typeof id === 'string' && uuid.test(id)) ||
    new Set(ids.map((id) => id.toLowerCase())).size !== ids.length
  )
    throw Error();
  const client = new MongoClient(process.env.LEVEL_DB, {
    maxPoolSize: 1,
    serverSelectionTimeoutMS: 4000,
    socketTimeoutMS: 5000,
    readPreference: 'primary',
    readConcern: { level: 'majority' },
  });
  delete process.env.LEVEL_DB;
  const service = new PlayerLevelProjectionService({});
  try {
    const db = client.db('games');
    if (
      await db
        .collection('player_level_projection_outbox')
        .findOne({}, { projection: { _id: 1 }, maxTimeMS: 2000 })
    )
      throw Error();
    const rows = await db
      .collection('player_rating_state')
      .find(
        { clientId: { $in: ids } },
        {
          projection: {
            _id: 0,
            clientId: 1,
            ownership: 1,
            rating: 1,
            ratingNumeric: 1,
            lastEventId: 1,
            lastEventAt: 1,
            lastEventType: 1,
            padlHubProjectionRevision: 1,
          },
          maxTimeMS: 3500,
        },
      )
      .limit(ids.length + 1)
      .toArray();
    const result = new Map();
    for (const row of rows) {
      if (!ids.includes(row.clientId) || result.has(row.clientId)) throw Error();
      const p = service.payloadFromState(row);
      if (
        !p ||
        p.sourceRevision !== 0 ||
        typeof p.sourceEventId !== 'string' ||
        !/^[a-zA-Z0-9._:~-]{8,200}$/.test(p.sourceEventId) ||
        typeof p.occurredAt !== 'string' ||
        typeof p.level.numericValue !== 'number' ||
        typeof p.level.code !== 'string'
      ) {
        result.set(row.clientId, false);
      } else result.set(row.clientId, p);
    }
    return ids.map((id) => result.get(id) ?? null);
  } finally {
    await client.close();
  }
}
read()
  .then((values) => process.stdout.write(JSON.stringify(values)))
  .catch(() => {
    process.exitCode = 1;
  });
