const { many, one } = require('../config/pg');

async function audienceFor(itemId, userId) {
  /* The poster's name is public elsewhere - the board shows who reported an item -
     so there is nothing to protect by withholding it here. */
  const item = await one(
    `select i.reported_by, u.name as reporter_name, u.avatar_url as reporter_avatar
       from items i join users u on u.id = i.reported_by
      where i.id = $1`, [itemId]);
  if (!item) return null;

  const reporterId = item.reported_by;
  const isReporter = reporterId === userId;

  if (isReporter) {

    /* Claimants belong here too, and the order has to be deterministic - it was an
       unordered distinct, so the default correspondent could change between loads. */
    const rows = await many(
      `select id from (
         select m.sender_id as id, max(m.created_at) as at
           from messages m
          where m.item_id = $1 and m.recipient_id = $2
          group by m.sender_id
         union all
         select c.claimant as id, max(c.created_at) as at
           from claims c
          where c.item = $1
          group by c.claimant
       ) t
       group by id
       order by max(at) desc`,
      [itemId, reporterId]
    );
    return { isReporter: true, reporterId, reporterName: item.reporter_name, reporterAvatar: item.reporter_avatar, others: rows.map((r) => r.id) };
  }

  return { isReporter: false, reporterId, reporterName: item.reporter_name, reporterAvatar: item.reporter_avatar, others: [reporterId] };
}

async function threadFor(itemId, userId, withId) {
  const audience = await audienceFor(itemId, userId);
  if (!audience) return null;

  const other = withId || audience.others[0];
  if (!other) return [];

  return many(
    `select * from (
       select m.id::text as id, m.item_id, m.sender_id, m.recipient_id, m.body,
              m.image_url, m.read_at, m.created_at, s.name as sender_name
         from messages m
         join users s on s.id = m.sender_id
        where m.item_id = $1
          and ((m.sender_id = $2 and m.recipient_id = $3)
            or (m.sender_id = $3 and m.recipient_id = $2))
       union all
       select c.id::text as id, c.item as item_id, c.claimant as sender_id,
              i.reported_by as recipient_id,
              coalesce(nullif(btrim(c.message), ''), 'Claimed this item') as body,
              null::text as image_url,
              null::timestamptz as read_at, c.created_at, u.name as sender_name
         from claims c
         join items i on i.id = c.item
         join users u on u.id = c.claimant
        where c.item = $1
          and c.claimant in ($2, $3)
     ) t
     order by t.created_at asc`,
    [itemId, userId, other]
  );
}

async function conversationsFor(itemId, userId) {
  const audience = await audienceFor(itemId, userId);
  if (!audience) return null;

  if (!audience.isReporter) {
    const rows = await threadFor(itemId, userId, audience.reporterId);
    return [{ otherId: audience.reporterId, otherName: audience.reporterName || 'The person who posted it', otherAvatar: audience.reporterAvatar || null, count: rows.length, last: rows.length ? rows[rows.length - 1] : null }];
  }

  /* Someone who claimed but has not messaged still has a thread - the claim is
     shown inside it - so they belong in the rail too. Only people who had sent a
     message were listed, so a claim-only conversation opened from the top list
     was missing from the rail beside it. */
  const rows = await many(
    `select p.other_id, u.name as other_name, u.avatar_url as other_avatar,
            count(*)::int as n, max(p.created_at) as last_at
       from (
         select m.sender_id as other_id, m.created_at
           from messages m
          where m.item_id = $1 and m.recipient_id = $2
         union all
         select c.claimant as other_id, c.created_at
           from claims c
          where c.item = $1
       ) p
       join users u on u.id = p.other_id
      group by p.other_id, u.name, u.avatar_url
      order by last_at desc`,
    [itemId, userId]
  );
  return rows.map((r) => ({ otherId: r.other_id, otherName: r.other_name, otherAvatar: r.other_avatar || null, count: r.n, lastAt: r.last_at }));
}

async function send(itemId, senderId, recipientId, body, image) {
  const audience = await audienceFor(itemId, senderId);
  if (!audience) return { ok: false, status: 403, error: 'That listing does not exist' };

  /* Someone who is not the reporter has exactly one possible correspondent: the
     reporter. The listing detail deliberately omits reportedBy for non-owners, so
     the caller often cannot name the recipient; default to the only valid one
     rather than rejecting a request that has no other correct answer. */
  if (!audience.isReporter) {
    if (recipientId && recipientId !== audience.reporterId) {
      return { ok: false, status: 400, error: 'You can only message the person who posted this item' };
    }
    recipientId = audience.reporterId;
  } else if (!audience.others.includes(recipientId)) {
    return { ok: false, status: 400, error: 'That person has not written to you about this item' };
  }
  if (senderId === recipientId) return { ok: false, status: 400, error: 'You cannot message yourself' };

  const text = String(body == null ? '' : body).trim();
  const photo = image == null ? '' : String(image);

  if (!text && !photo) return { ok: false, status: 400, error: 'Write a message or attach a photo' };
  if (text.length > 1000) return { ok: false, status: 400, error: 'That message is too long (max 1000 characters)' };
  if (photo) {
    if (!/^data:image\/(png|jpeg|webp);base64,/.test(photo)) {
      return { ok: false, status: 400, error: 'Attach a PNG, JPEG or WebP image' };
    }
    if (photo.length > 700 * 1024) {
      return { ok: false, status: 400, error: 'That photo is too large (max 700 KB after shrinking)' };
    }
  }

  const row = await one(
    `insert into messages (item_id, sender_id, recipient_id, body, image_url)
     values ($1,$2,$3,$4,$5)
     returning id, item_id, sender_id, recipient_id, body, image_url, read_at, created_at`,
    [itemId, senderId, recipientId, text, photo || null]
  );
  return { ok: true, message: row };
}

async function markRead(itemId, userId) {
  return many(
    `update messages set read_at = now()
      where item_id = $1 and recipient_id = $2 and read_at is null returning id`,
    [itemId, userId]
  );
}

async function unreadCount(userId) {
  const row = await one('select count(*)::int as n from messages where recipient_id = $1 and read_at is null', [userId]);
  return row ? row.n : 0;
}

module.exports = { audienceFor, threadFor, conversationsFor, send, markRead, unreadCount };

async function myConversations(userId) {
  return many(
    `with pairs as (
       select m.item_id,
              case when m.sender_id = $1 then m.recipient_id else m.sender_id end as other_id,
              'message'::text as kind,
              m.body, m.created_at, m.read_at, m.sender_id
         from messages m
        where m.sender_id = $1 or m.recipient_id = $1
       union all
       select c.item as item_id,
              case when c.claimant = $1 then i.reported_by else c.claimant end as other_id,
              'claim'::text as kind,
              coalesce(nullif(btrim(c.message), ''), 'Claimed this item') as body,
              c.created_at,
              null::timestamptz as read_at,
              c.claimant as sender_id
         from claims c
         join items i on i.id = c.item
        where (c.claimant = $1 or i.reported_by = $1)
     )
     select p.item_id,
            i.title as item_title,
            i.status as item_status,
            i.type as item_type,
            p.other_id,
            u.name as other_name,
            u.avatar_url as other_avatar,
            count(*)::int as message_count,
            max(p.created_at) as last_at,
            (array_agg(p.body order by p.created_at desc))[1] as last_body,
            count(*) filter (where p.kind = 'message' and p.sender_id <> $1 and p.read_at is null)::int as unread
       from pairs p
       join items i on i.id = p.item_id
       join users u on u.id = p.other_id
      group by p.item_id, i.title, i.status, i.type, p.other_id, u.name, u.avatar_url
      order by last_at desc
      limit 100`,
    [userId]
  );
}

module.exports.myConversations = myConversations;

async function markTyping(itemId, userId) {
  await one(
    `insert into typing (item_id, user_id, updated_at) values ($1,$2,now())
     on conflict (item_id, user_id) do update set updated_at = now()`,
    [itemId, userId]
  );
}

async function typingOn(itemId, userId) {
  const row = await one(
    `select count(*)::int as n from typing
      where item_id = $1 and user_id <> $2 and updated_at > now() - interval '5 seconds'`,
    [itemId, userId]
  );
  return !!(row && row.n > 0);
}

module.exports.markTyping = markTyping;
module.exports.typingOn = typingOn;

async function touchPresence(userId) {
  await one('update users set last_seen_at = now() where id = $1', [userId]);
}

async function presenceOf(userId) {
  const row = await one('select last_seen_at from users where id = $1', [userId]);
  return row ? row.last_seen_at : null;
}

module.exports.touchPresence = touchPresence;
module.exports.presenceOf = presenceOf;

/* A thread also shows the claim the claimant wrote, synthesised into the list
   with the claim's own id. Deleting one of those looked in the messages table,
   found nothing, and answered 404 - so a claimant could never remove their own
   claim text.
   The claim itself is kept, because it is the record the poster reviews and, once
   approved, the thing the handover hangs off. Only the text is cleared, and only
   while the claim is still pending. */
async function removeOwn(messageId, userId) {
  const row = await one(
    'delete from messages where id = $1 and sender_id = $2 returning id',
    [messageId, userId]
  );
  if (row) return true;

  const cleared = await one(
    `update claims set message = '', updated_at = now()
      where id = $1 and claimant = $2 and status = 'pending'
      returning id`,
    [messageId, userId]
  );
  return !!cleared;
}

module.exports.removeOwn = removeOwn;
