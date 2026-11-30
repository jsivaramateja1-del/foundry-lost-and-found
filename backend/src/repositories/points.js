const { one, many, transaction } = require('../config/pg');

const POINTS = { return: 10, found_item: 2 };

const award = async (client, { userId, type, eventKey, itemId = null, claimId = null }) => {
  const points = POINTS[type];
  if (!points) throw new Error(`Unknown point event type: ${type}`);

  const inserted = await client.query(
    `insert into point_events (user_id, type, points, event_key, status, item, claim)
     values ($1,$2,$3,$4,'completed',$5,$6)
     on conflict (user_id, event_key) do nothing
     returning id`,
    [userId, type, points, eventKey, itemId, claimId]
  );
  if (inserted.rowCount === 0) return { credited: false };

  /* A hard ceiling keeps the column sane even if an award path is ever repeated
     more often than intended; the value written is always a positive integer. */
  const MAX_POINTS = 999999;
  const award = Math.max(0, Math.trunc(Number(points) || 0));
  await client.query(
    `update users
        set points = least(coalesce(points,0) + $2, $4),
            returns = returns + case when $3 = 'return' then 1 else 0 end
      where id = $1`,
    [userId, award, type, MAX_POINTS]
  );
  return { credited: true, points };
};

const awardOnce = (payload) => transaction((client) => award(client, payload));

const forUser = async (userId, limit = 50) =>
  many(`select id, type, points, event_key, status, created_at
          from point_events where user_id = $1
         order by created_at desc limit $2`, [userId, limit]);

const auditUser = async (userId) => {
  const row = await one(`
    select u.points as stored_points,
           coalesce(sum(pe.points) filter (where pe.status = 'completed'), 0)::int as ledger_points,
           count(pe.id) filter (where pe.status in ('pending','claimed'))::int as pending_events
      from users u left join point_events pe on pe.user_id = u.id
     where u.id = $1
     group by u.id, u.points`, [userId]);
  if (!row) return null;
  return {
    storedPoints: row.stored_points,
    ledgerPoints: row.ledger_points,
    pendingEvents: row.pending_events,
    inSync: row.stored_points === row.ledger_points
  };
};

const leaderboard = async (period = 'all', limit = 25) => {
  const window = {
    week: "and pe.created_at >= now() - interval '7 days'",
    month: "and pe.created_at >= now() - interval '30 days'",
    all: ''
  }[period];
  if (window === undefined) throw new Error('period must be week, month or all');

  return many(`
    select u.id, u.name, u.returns,
           sum(pe.points)::int as points,
           rank() over (order by sum(pe.points) desc, u.returns desc, u.id) as position
      from users u
      join point_events pe on pe.user_id = u.id and pe.status = 'completed' ${window}
     where u.role = 'student' and u.leaderboard_opt_out = false
     group by u.id, u.name, u.returns
     order by points desc, u.returns desc, u.id
     limit $1`, [limit]);
};

module.exports = { POINTS, award, awardOnce, forUser, auditUser, leaderboard };
