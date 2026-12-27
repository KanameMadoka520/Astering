-- One logical bucket per key, always expiring. Use Redis time for every
-- instance. No caller-supplied names, keys or source code.
if redis.replicate_commands then redis.replicate_commands() end
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local limit, period, aligned, refund = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4])
local row = redis.call('HMGET', KEYS[1], 'until', 'hits')
local deadline, hits = tonumber(row[1]), tonumber(row[2])
if refund > 0 then
    if deadline == refund and deadline > now and hits and hits > 0 then
        redis.call('HINCRBY', KEYS[1], 'hits', -1)
    end
    return {1, 0, now, now}
end
if not deadline or deadline <= now then
    deadline = now + period
    if aligned == 1 then deadline = deadline - (now % period) end
    hits = 0
end
if hits >= limit then return {0, 0, deadline, now} end
hits = hits + 1
redis.call('HSET', KEYS[1], 'until', deadline, 'hits', hits)
redis.call('PEXPIREAT', KEYS[1], deadline)
return {1, limit - hits, deadline, now}
